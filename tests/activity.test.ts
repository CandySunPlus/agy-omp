import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildActivity } from "../src/ui/activity.ts";
import { buildToolNode, type ToolBlock, type TranscriptItem } from "../src/ui/transcript.ts";
import { TurnTrace } from "../src/ui/turn.ts";

function call(id: string, overrides: Partial<ToolBlock> = {}): Extract<TranscriptItem, { kind: "tool" }> {
  return {
    kind: "tool",
    id: `tool:${id}`,
    at: 100,
    data: {
      id,
      toolCallId: id,
      kind: "read",
      name: "read",
      title: "Read",
      status: "completed",
      startedAt: 100,
      endedAt: 200,
      locations: [{ path: `/project/${id}.ts` }],
      content: [],
      ...overrides,
    },
  };
}

function render(tool: ToolBlock, toolsExpandedAll = false) {
  return buildToolNode(tool, {
    agentName: "agy",
    agentVersion: "1",
    cwd: "/project",
    modelLabel: "model",
    modeLabel: "mode",
    effortLabel: null,
    connecting: false,
    connectionError: null,
    items: [],
    settings: { diffMode: "auto", foldThinking: false, toolPreviewLines: 5, showRate: false, showUsage: false },
    toolsExpandedAll,
    now: 500,
  });
}

test("turn counts match shell failures and partial edits without interpreting unrelated results", () => {
  const text = "Duration: 1s\r\nCommand exited with code 3.\r\n\r\nCommand output:\r\nfailed";
  const trace = new TurnTrace("model", 100, "prompt", () => {});
  const track = (id: string, overrides: Partial<ToolBlock>) => {
    const item = call(id, overrides);
    trace.track(item.data);
    return render(item.data);
  };
  const shell = track("shell", { kind: "execute", name: "run_command",
    content: [{ type: "content", content: { type: "text", text } }] });
  expect(shell.p).toMatchObject({ status: "error", exit: 3 });
  for (const [id, rawOutput] of [
    ["edit", { rejected: "Bad hunk" }],
    ["apply_patch", { rejected: " ", details: { rejected: "Bad hunk" } }],
  ] as const) {
    const edit = track(id, { kind: "other", name: id, rawOutput,
      content: [{ type: "diff", path: "ok.ts", oldText: "a", newText: "b" }] });
    expect(edit.p).toMatchObject({ status: "error", meta: ["+1 −1"] });
    expect(edit.c?.[0]?.p?.text).toBe("Bad hunk");
    expect(edit.c?.[1]?.k).toBe("diff");
  }
  track("denied", { kind: "edit", approved: "denied", rawOutput: { rejected: "Denied" } });
  track("cancelled", { kind: "edit", status: "cancelled", rawOutput: { rejected: "Aborted" } });
  expect(track("blank", { kind: "edit", rawOutput: { rejected: "\n" } }).p?.status).toBe("done");
  expect(track("read", { rawOutput: text }).p?.status).toBe("done");
  expect(track("mcp", { kind: "edit", name: "mcp__docs__edit",
    rawOutput: { rejected: "a record", details: { rejected: "another" } } }).p?.status).toBe("done");
  expect(track("command", { kind: "execute", name: "mcp__docs__run_command", rawOutput: text }).p?.status).toBe("done");
  expect(trace.finish(500, false)).toMatchObject({ done: 4, failed: 3, stopped: 2 });
});

test("live counts keep pending questions separate and stop denied or cancelled failures", () => {
  const trace = new TurnTrace("model", 100, "prompt", () => {});
  trace.observe({ sessionUpdate: "plan", entries: [] }, 200);
  const question = call("question", { name: "ask_question", status: "pending", endedAt: undefined }).data;
  const running = call("run", { status: "in_progress", endedAt: undefined }).data;
  trace.track(question);
  trace.track(running);
  trace.track(call("cancelled", { status: "failed", rawOutput: { status: "aborted", error: "stopped" } }).data);
  trace.track(call("failed", { exitCode: 1 }).data);
  expect(trace.progress(31_000)).toMatchObject({ reads: 0, running: 2, failed: 1, stopped: 1 });
  running.status = "failed";
  running.approved = "denied";
  trace.track(running);
  expect(trace.progress(32_000)).toMatchObject({ reads: 0, running: 1, failed: 1, stopped: 2 });
  expect(trace.finish(33_000, false)).toMatchObject({ done: 0, failed: 1, stopped: 2 });
  expect(question.status).toBe("pending");
});

describe("exploration activity", () => {
  test("keeps native tool details and timing as a mixed run grows", () => {
    const items = [
      call("a", { intent: "Inspect exports", rawOutput: "export const value = 1" }),
      call("b", { kind: "search", name: "grep", rawInput: { Query: "value" }, endedAt: 400 }),
      call("c", { kind: "other", name: "list_dir" }),
    ];
    const group = buildActivity(items, 0, "en", render)!;
    expect(group.count).toBe(3);
    expect(group.node.k).toBe("tool");
    expect(group.node.p).toMatchObject({
      title: "Explored in 3 steps", target: "a.ts …", collapsed: true, at: 100, took: 300,
    });
    expect(group.node.c?.[0]?.p).toMatchObject({ intent: "Inspect exports", target: "a.ts" });
    expect(group.node.c?.[0]?.c?.[0]?.p?.text).toBe("export const value = 1");
    expect(group.node.c?.[1]?.p?.target).toBe("value");

    items.push(call("d", { endedAt: undefined }));
    const grown = buildActivity(items, 0, "zh", (tool) => render(tool, true))!;
    expect(grown.node.id).toBe(group.node.id);
    expect(grown.node.p?.key).toBe(group.node.p?.key);
    expect(grown.node.p).toMatchObject({ title: "探索了 4 步", collapsed: false });
    expect(grown.node.p?.took).toBeUndefined();
    expect(grown.node.c?.map((node) => node.id)).toEqual(["main.tool:a", "main.tool:b", "main.tool:c", "main.tool:d"]);
    expect(grown.node.c?.[0]?.p?.collapsed).toBe(false);
  });

  test("groups selectors per file without discarding repeated calls or numbered excerpts", () => {
    const read = (id: string, file: string, start: number) => call(id, {
      name: "read_file", locations: [], rawInput: { Path: `/project/${file}` },
      content: [{ type: "content", content: { type: "text",
        text: `Showing lines ${start}-${start + 1} of 50\n${start}:   const n = 3;\n${start + 1}: return n;`,
      } }],
    });
    const items = [read("a", "mod.ts", 10), read("b", "mod.ts", 10)];
    const pair = buildActivity(items, 0, "en", render)!;
    expect(pair.node.p).toMatchObject({ target: "mod.ts:10-11", href: pathToFileURL(resolve("/project/mod.ts")).href, meta: ["2 reads"] });
    expect(pair.node.c?.map(n => n.id)).toEqual(["main.tool:a", "main.tool:b"]);
    expect(pair.node.c?.[0]?.c?.[0]?.p).toMatchObject({ text: "  const n = 3;\nreturn n;", start: 10, lang: "typescript" });

    items.push(read("c", "other.ts", 5), read("d", "mod.ts", 30));
    const group = buildActivity(items, 0, "en", render)!;
    expect(group.count).toBe(4);
    expect(group.node.p?.meta).toEqual(["Files: 2"]);
    expect(group.node.c?.[0]?.p?.target).toBe("mod.ts:10-11,30-31");
    expect(group.node.c?.[0]?.c?.map(n => n.id)).toEqual(["main.tool:a", "main.tool:b", "main.tool:d"]);
    expect(group.node.c?.[1]?.p?.target).toBe("other.ts:5-6");
  });

  test("short runs stay separate and work never crosses a non-exploration step", () => {
    const boundaries: TranscriptItem[] = [
      call("x", { status: "in_progress" }),
      call("x", { status: "pending" }),
      call("x", { status: "failed" }),
      call("x", { status: "cancelled" }),
      call("x", { approved: "denied" }),
      call("x", { approved: "once" }),
      call("x", { kind: "search", name: "search_web" }),
      call("x", { kind: "read", name: "mcp__docs__read" }),
      call("x", { pendingApproval: { title: "Allow?", options: [], selectedOptionId: "" } }),
      call("x", { rawOutput: { exit_code: 1 } }),
      call("x", { rawOutput: { isError: true } }),
      call("x", { rawOutput: { status: "cancelled" } }),
      call("x", { rawOutput: { status: "failed" } }),
      call("x", { rawOutput: { success: false } }),
      call("x", { rawOutput: { error: { message: "Not found" } } }),
      call("x", { kind: "edit" }),
      call("x", { kind: "execute", name: "grep" }),
      call("x", { kind: "other", name: "search_and_replace" }),
      call("x", { content: [{ type: "diff", path: "x", newText: "changed" }] }),
      { id: "plan", kind: "plan", at: 300, entries: [], status: "done" },
      { id: "reply", kind: "reply", at: 300, text: "Update", live: false },
    ];
    for (const boundary of boundaries) {
      const items = [call("a"), call("b"), boundary, call("c"), call("d"), call("e"), boundary];
      expect(buildActivity(items, 0, "en", render)).toBeUndefined();
      expect(buildActivity(items, 2, "en", render)).toBeUndefined();
      expect(buildActivity(items, 3, "en", render)?.count).toBe(3);
    }
  });
});
