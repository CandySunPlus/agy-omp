import { expect, test } from "bun:test";
import { DraftStream, type DraftView } from "../src/acp/draft-stream.ts";
import { t } from "../src/i18n/index.ts";
import { draftReview } from "../src/ui/draft.ts";
import { buildToolNode, type ToolBlock, type TranscriptContext } from "../src/ui/transcript.ts";

const ctx: TranscriptContext = {
  agentName: "agy", agentVersion: "1.6", cwd: "/project", modelLabel: "model", modeLabel: "mode",
  effortLabel: null, connecting: false, connectionError: null, items: [], now: 900, locale: "en",
  settings: { diffMode: "split", foldThinking: false, toolPreviewLines: 3, showRate: false, showUsage: false },
};
const approval: NonNullable<ToolBlock["pendingApproval"]> = {
  title: "raw-ticket", selectedOptionId: "once",
  options: [{ optionId: "once", name: "Once", kind: "allow_once" }],
};
function call(draft?: DraftView, overrides?: Partial<ToolBlock>): ToolBlock {
  return {
    id: "id", toolCallId: "call", name: `mcp_omp_omp_${draft?.kind ?? "write"}`, title: "raw-ticket",
    kind: "other", status: "in_progress", startedAt: 0, locations: [], draft,
    content: [{ type: "content", content: { type: "text", text: "raw-ticket" } }],
    rawInput: { ticket: "raw-ticket" }, rawOutput: { nextTicket: "raw-ticket" }, ...overrides,
  };
}

test("live write follows the tail, but inline approval shows every file and line instead of the MCP envelope", () => {
  const after = "first\n" + "  text\n".repeat(4000) + "last";
  const draft: DraftView = { kind: "write", live: true, files: [
    { path: "src/例子.ts", after, eol: "crlf", finalNewline: false },
    { path: "other.py", after: "print(42)\n" },
  ] };
  const live = buildToolNode(call(draft), ctx);
  expect(live.p).toMatchObject({ status: "running", collapsed: false });
  expect(live.c![1]).toMatchObject({ k: "code", p: { lang: "typescript", text: "…\n  text\n  text\nlast" } });
  expect(live.c![3]).toMatchObject({ k: "code", p: { lang: "python", text: "print(42)\n" } });
  const node = buildToolNode(call(draft, { pendingApproval: approval }), { ...ctx, locale: "zh" });
  expect(node.p).toMatchObject({ status: "ask", collapsed: false, preview: "none", ask: { text: t("zh", "draft.review") } });
  expect(node.c![1]!.p?.text).toBe(after);
  expect(node.c![3]!.p?.text).toBe("print(42)\n");
  expect(JSON.stringify(node)).not.toContain("raw-ticket");
  const review = draftReview(draft);
  expect(review).toContain("src/例子.ts · CRLF · finalNewline=false");
  expect(review).toContain("+first\n" + "+  text\n".repeat(4000) + "+last");
  expect(review).toContain("other.py");
  expect(review).toEndWith("print(42)\n");
});

test("live edit bounds both sides while keeping the latest incomplete line visible", () => {
  const draft: DraftView = { kind: "edit", live: true, files: [
    { path: "a.py", before: "a\nb\nc\nd", after: "1\n2\n3\npartial" },
  ] };
  const live = buildToolNode(call(draft), ctx);
  expect(live.c![1]).toMatchObject({ k: "diff", p: { stream: true, lang: "python", hunks: [
    { lines: ["-…", "-b", "-c", "-d", "+…", "+2", "+3", "+partial"] },
  ] } });
  expect(draftReview(draft)).toContain("-a\n-b\n-c\n-d\n+1\n+2\n+3\n+partial");
});

test("streamed removals and additions keep a stable window through blank lines, long lines and marker chunks", () => {
  const ticket = "0123456789ab";
  const stream = new DraftStream(ticket);
  const long = "𐐀".repeat(4501);
  const push = (text: string) => {
    stream.push(text);
    const node = buildToolNode(call(stream.view), ctx).c![1]!;
    expect(node.p?.mode).toBe("unified");
    return (node.p?.hunks as { lines: string[] }[])[0]!.lines;
  };
  push(`<<<EDIT ${ticket} a.ts>>>\n`);
  for (const [side, prefix] of ["-", "+"].entries()) {
    const rows = (text: string) => push(text).filter(line => line.startsWith(prefix));
    expect(rows("a\nb\nc\nd\n")).toEqual([prefix + "…", prefix + "b", prefix + "c", prefix + "d"]);
    expect(rows("\n")).toEqual([prefix + "…", prefix + "c", prefix + "d", prefix]);
    expect(rows("e")).toEqual([prefix + "…", prefix + "d", prefix, prefix + "e"]);
    const clipped = rows(long);
    expect(clipped).toHaveLength(4);
    expect(clipped[1]).toBe(prefix + "d");
    expect(clipped[3]).toStartWith(prefix + "…𐐀");
    expect(clipped[3]).toEndWith("𐐀");
    expect(clipped[3]!.length).toBeLessThan(8192);
    expect(rows("\n<<<")).toEqual(clipped);
    expect(rows(`${side === 0 ? "WITH" : "END"} ${ticket}>>>\n`)).toEqual(clipped);
  }
  const files = stream.finish("edit", ["a.ts"]);
  const reviewed = buildToolNode(call({ kind: "edit", files, live: false }, { pendingApproval: approval }), ctx);
  expect(reviewed.c![1]?.p).toMatchObject({ mode: "split", hunks: [
    { lines: ["-a", "-b", "-c", "-d", "-", "-e" + long, "+a", "+b", "+c", "+d", "+", "+e" + long] },
  ] });
});

test("literal edits keep blank lines, matched line numbers and deletions throughout review and expansion", () => {
  const draft: DraftView = { kind: "edit", live: false, files: [
    { path: "a.ts", line: 45, before: "  old\n\n  end", after: "  new\n" },
    { path: "b.ts", line: 8, before: "remove", after: "" },
  ] };
  const node = buildToolNode(call(draft, { pendingApproval: approval }), ctx);
  expect(node.c![1]).toMatchObject({ k: "diff", p: { mode: "split", hunks: [
    { oldStart: 45, newStart: 45, lines: ["-  old", "-", "-  end", "+  new", "+"] },
  ] } });
  expect(node.c![3]).toMatchObject({ k: "diff", p: { hunks: [{ oldStart: 8, lines: ["-remove"] }] } });
  expect(draftReview(draft)).toBe("@@ EDIT a.ts:45 @@\n-  old\n-\n-  end\n+  new\n+\n\n@@ EDIT b.ts:8 @@\n-remove");
  const done = call(draft, { status: "completed" });
  expect(buildToolNode(done, ctx).p).toMatchObject({ status: "done", collapsed: true, collapsible: true });
  const expanded = buildToolNode(done, { ...ctx, toolsExpandedAll: true });
  expect(expanded.p?.collapsed).toBe(false);
  expect(expanded.c).toEqual(node.c);
});

test("discarded drafts cannot present stale approval or success, even without an ACP error body", () => {
  const draft: DraftView = { kind: "edit", live: false, files: [] };
  for (const overrides of [{ status: "failed" }, { approved: "denied" },
    { status: "completed", draft: { ...draft, error: "source changed" } }] satisfies Partial<ToolBlock>[]) {
    const node = buildToolNode(call(draft, { content: [], rawOutput: undefined, pendingApproval: approval, ...overrides }), ctx);
    expect(node.p?.status).toBe("error");
    expect(node.p?.ask).toBeUndefined();
    expect(node.p?.title).toContain(t("en", "draft.discarded"));
  }
  const cancelled = buildToolNode(call(draft, { status: "cancelled", rawOutput: undefined, content: [] }), ctx);
  expect(cancelled.p?.status).toBe("cancelled");
  expect(JSON.stringify(buildToolNode(call(undefined, { status: "completed" }), ctx))).not.toContain("raw-ticket");
});

test("growing one line through the draft budget never shrinks the visible edit", () => {
  const context = { ...ctx, settings: { ...ctx.settings, toolPreviewLines: 10 } };
  const last = (length: number) => {
    const draft: DraftView = { kind: "edit", live: true, files: [
      { path: "long.txt", before: "old", after: "one\n\ntwo\n" + "x".repeat(length) + "!" },
    ] };
    const diff = buildToolNode(call(draft), context).c![1]!;
    const lines = (diff.p?.hunks as { lines: string[] }[])[0]!.lines;
    expect(lines.slice(0, -1)).toEqual(["-old", "+one", "+", "+two"]);
    return lines.at(-1)!;
  };
  const before = last(7680);
  const after = last(8640);
  expect(after.length).toBeGreaterThanOrEqual(before.length);
  expect(after).toEndWith("!");
});
