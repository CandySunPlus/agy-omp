import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildToolNode, type ToolBlock } from "../src/ui/transcript.ts";

function render(name: string, overrides: Partial<ToolBlock>, native = true) {
  return buildToolNode({
    id: "t", toolCallId: "tc", name, title: name, kind: "other", status: "completed",
    startedAt: 200, endedAt: 550, locations: [], content: [], ...overrides,
  }, {
    agentName: "agy", agentVersion: "1", cwd: "/project", modelLabel: "model", modeLabel: "mode",
    effortLabel: null, connecting: false, connectionError: null, items: [], now: 900,
    settings: { diffMode: "auto", foldThinking: false, toolPreviewLines: 5, showRate: false, showUsage: false },
    supportsJsonKind: native, supportsSectionKind: native,
  });
}

test("file figures use the completed snapshot and never interpret a failed or fence-breaking write", () => {
  const input = { TargetFile: "/project/example.mmd", CodeContent: "flowchart LR\nA --> B" };
  const figure = (overrides: Partial<ToolBlock>) =>
    render("write_to_file", { kind: "edit", rawInput: input, ...overrides }).c?.find(n => n.k === "md");
  expect(figure({})?.p?.text).toBe("```mermaid\nflowchart LR\nA --> B\n```");
  expect(figure({ status: "failed" })).toBeUndefined();
  expect(figure({ status: "in_progress" })).toBeUndefined();
  expect(figure({ rawInput: { ...input, CodeContent: "a\n```\n<img src=\"external\">" } })).toBeUndefined();
  expect(figure({ content: [{ type: "diff", path: "diagram.svg", newText: "<svg/>" }] })?.p?.text).toBe("```svg\n<svg/>\n```");
});

test("writes preview numbered source before the receipt without slicing expanded content", () => {
  const text = "  pass\r\n".repeat(10);
  const node = render("write_to_file", {
    rawInput: { TargetFile: "/project/loop.py", CodeContent: text }, rawOutput: "Written",
  });
  expect(node.p).toMatchObject({ target: "loop.py", meta: ["10 lines"], preview: { lines: 8 } });
  expect(node.c?.[0]).toMatchObject({ k: "code", p: { text, lang: "python", numbers: true } });
  expect(node.c?.[1]?.p?.text).toBe("Written");
  const figure = render("write", {
    rawInput: { file_path: "a.svg", content: "stale" },
    content: [{ type: "diff", path: "a.svg", newText: "<svg/>\n" }],
  });
  expect(figure.p).toMatchObject({ meta: ["1 line", "+1"], preview: { lines: 26 } });
  expect(figure.c?.[0]).toMatchObject({ k: "md", p: { text: "```svg\n<svg/>\n```" } });
  expect(figure.c?.[1]).toMatchObject({ k: "code", p: { text: "<svg/>\n" } });
  expect(JSON.stringify(figure)).not.toContain("stale");
  expect(render("write", { rawOutput: "Written" }).c?.[0]?.k).toBe("text");
});

test("overwriting a file shows the changed hunk, not a second full source preview", () => {
  const prefix = "unchanged preamble\n" + "context\n".repeat(5);
  const node = render("write_to_file", {
    kind: "edit", rawInput: { TargetFile: "a.ts", CodeContent: `${prefix}after` },
    content: [{ type: "diff", path: "a.ts", oldText: `${prefix}before`, newText: `${prefix}after` }],
  });
  expect(node.p?.meta).toEqual(["+1 −1"]);
  expect(node.c?.map(n => n.k)).toEqual(["diff"]);
  expect(JSON.stringify(node)).not.toContain("unchanged preamble");
});

test("partial patch rejections keep supplied changes and their totals alongside the error", () => {
  const node = render("apply_patch", {
    rawInput: { patch: "unapplied replacement" },
    rawOutput: { details: { rejected: "Could not apply third change" } },
    content: [
      { type: "diff", path: "a.ts", oldText: "a", newText: "b" },
      { type: "diff", path: "b.ts", oldText: "", newText: "c\nd" },
    ],
  });
  expect(node.p).toMatchObject({ status: "error", meta: ["Files: 2", "+3 −1"] });
  expect(node.c?.[0]?.p).toMatchObject({ role: "omp.tool.error", text: "Could not apply third change" });
  expect(node.c?.filter(n => n.k === "diff").map(n => n.p?.path)).toEqual(["a.ts", "b.ts"]);
  expect(JSON.stringify(node)).not.toContain("unapplied replacement");
});

test("grouped search previews link interleaved hits to their actual file and line", () => {
  const node = render("grep_search", {
    rawInput: { Query: "target", SearchPath: "/project/src" },
    rawOutput: "a.ts:7:target\nb.ts:2:target\na.ts:20:another target",
  });
  expect(node.p).toMatchObject({ target: "target", meta: ["Matches: 3"] });
  expect(node.c?.[0]?.p?.spans).toContainEqual({ t: "20", href: `${resolve("/project/src/a.ts")}#L20` });
  expect(node.c?.[1]?.p?.spans).toContainEqual({ t: "2", href: `${resolve("/project/src/b.ts")}#L2` });
  const files = render("find_by_name", { rawInput: { Pattern: "*.ts" }, rawOutput: ["src/a.ts", "src/b.ts"] });
  expect(files.p?.target).toBe("*.ts");
  expect(files.c?.[0]?.c?.[0]?.p?.spans).toContainEqual({ t: "b.ts", href: resolve("/project/src/b.ts") });
  const failed = render("grep", { status: "failed", rawOutput: "a.ts:7:permission denied" });
  expect(failed.c?.[0]?.p?.text).toBe("a.ts:7:permission denied");
});

test("web tools take precedence over read/search while retaining Markdown and source links", () => {
  const node = render("search_web", {
    kind: "search", rawInput: { Query: "example" },
    rawOutput: { results: [{ title: "Example", url: "https://example.com", snippet: "**result**" }] },
  });
  expect(node.c?.[0]?.p?.spans).toEqual([{ t: "Example", href: "https://example.com" }]);
  expect(node.c?.[1]).toMatchObject({ k: "md", p: { text: "**result**" } });
  const page = render("read_url_content", { kind: "read", rawInput: { Url: "https://example.com" }, rawOutput: "# Example" });
  expect(page.p?.href).toBe("https://example.com");
  expect(page.c?.[0]).toMatchObject({ k: "md", p: { text: "# Example" } });
});

test("MCP commands retain arguments and structured results even on hosts without JSON nodes", () => {
  const tool = { rawInput: { id: 17 }, rawOutput: { structuredContent: { found: true } } };
  const node = render("mcp__my_server__run_command", tool);
  expect(node.p).toMatchObject({ title: "my_server/run_command", target: "id=17" });
  expect(node.c?.[0]).toMatchObject({ k: "json", p: { value: { found: true } } });
  expect(node.c?.[1]).toMatchObject({ k: "section", p: { collapsed: true }, c: [{ k: "json", p: { value: { id: 17 } } }] });
  const fallback = render("mcp__my_server__run_command", tool, false);
  expect(fallback.p?.target).toBe("id=17");
  expect(fallback.c?.[0]).toMatchObject({ k: "code", p: { lang: "json", text: '{\n  "found": true\n}' } });
  expect(fallback.c?.at(-1)).toMatchObject({ k: "code", p: { lang: "json", text: '{\n  "id": 17\n}' } });
});

test("command completion strips only the matching ACP envelope and exposes failures in the tail", () => {
  const node = render("run_command", {
    rawInput: { CommandLine: "wc -l sample.ts", toolSummary: "Count lines" },
    rawOutput: { exit_code: 0, output: "1 sample.ts\r\n" },
    content: [{ type: "content", content: { type: "text", text: "Command exited with code 0.\n\nCommand output:\n1 sample.ts\r\n" } }],
  });
  expect(node.p).toMatchObject({ command: "wc -l sample.ts", target: "Count lines", exit: 0, took: 350 });
  expect(node.c?.[0]?.c?.[1]?.p?.text).toBe("1 sample.ts");
  const failed = render("bash", { rawOutput: { exit_code: 2, stdout: "x".repeat(25000), stderr: "syntax error" } });
  expect(failed.p).toMatchObject({ status: "error", exit: 2 });
  expect(failed.c?.[0]?.c?.[1]?.p?.text).toMatch(/syntax error$/);
});

test("failed reads keep the actual target and summarize duplicate ACP output once", () => {
  const text = "file does not exist";
  const node = render("read_file", {
    kind: "read", status: "failed", rawInput: { Path: "/project/a #1.ts:10-15" },
    rawOutput: text, content: [{ type: "content", content: { type: "text", text } }],
  });
  expect(node.p).toMatchObject({
    status: "error", frame: "inline", tone: "error", target: "a #1.ts:10-15", href: pathToFileURL(resolve("/project/a #1.ts")).href,
    intent: expect.stringContaining("a #1.ts:10-15 · file does not exist"), meta: [text], collapsible: false,
  });
  expect(node.c).toBeUndefined();
  const multiline = render("view_file", { rawOutput: { status: "FAILED", error: { message: "Error: not found\nTry another path." } } });
  expect(multiline.p?.meta).toEqual(["not found"]);
  expect(multiline.c?.[0]).toMatchObject({ k: "text", p: { role: "omp.tool.error", text: "not found\nTry another path." } });
});

test("cancelled or denied edits never claim changes or expose rejected contents", () => {
  for (const [status, expected] of [["cancelled", "cancelled"], ["permission_denied", "error"]]) {
    const node = render("edit", {
      rawOutput: { status, rejected: "rejected input" }, content: [{ type: "diff", path: "x", newText: "rejected input" }],
    });
    expect(node.p?.status).toBe(expected);
    expect(node.c).toBeUndefined();
    expect(node.p?.tools).toBeUndefined();
  }
});

test("MCP errors use only the diagnostic, and structured results supersede duplicated text", () => {
  const failed = render("mcp__docs__read", {
    rawInput: { arguments: { q: "api", token: "private" } },
    rawOutput: { result: { isError: true, contents: [{ type: "text", text: "Unavailable" }], _meta: "private" } },
  });
  expect(failed.p?.status).toBe("error");
  expect(failed.c?.[0]?.p).toMatchObject({ role: "omp.tool.error", text: "Unavailable" });
  expect(JSON.stringify(failed)).not.toContain("private");
  const result = render("mcp__docs__lookup", {
    rawOutput: { structuredContent: { hits: 2, nested: { password: "private" } } },
    content: [{ type: "content", content: { type: "text", text: '{"hits":2}' } }],
  });
  expect(result.c?.map(n => n.p?.value)).toEqual([{ hits: 2, nested: {} }]);
});

test("generic HTTP codes are not shell exits and raw envelopes are not printed", () => {
  const node = render("lookup", { rawOutput: { code: 200, output: "OK", thought: "private" } });
  expect(node.p?.status).toBe("done");
  expect(node.c?.[0]?.p?.text).toBe("OK");
  expect(JSON.stringify(node)).not.toContain("private");
});

test("multiple edits keep per-file links alongside the total diff", () => {
  const node = render("edit", { content: [
    { type: "diff", path: "a.ts", oldText: "a\n", newText: "b\n" },
    { type: "diff", path: "b.ts", oldText: "c\n", newText: "d\n" },
  ] });
  expect(node.p?.meta).toEqual(["Files: 2", "+2 −2"]);
  expect(node.c?.[2]?.p?.spans).toContainEqual({ t: "b.ts", href: pathToFileURL(resolve("/project/b.ts")).href, s: "path" });
});
