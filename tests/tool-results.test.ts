import { expect, test } from "bun:test";
import { buildToolNode, type ToolBlock } from "../src/ui/transcript.ts";

function render(name: string, overrides: Partial<ToolBlock>, native = true) {
  return buildToolNode({
    id: "t", toolCallId: "tc", name, title: name, kind: "other", status: "completed",
    startedAt: 200, endedAt: 550, locations: [], content: [], ...overrides,
  }, {
    agentName: "agy", agentVersion: "1", cwd: "/project", modelLabel: "model", modeLabel: "mode",
    effortLabel: null, connecting: false, connectionError: null, items: [], now: 900,
    settings: { diffMode: "auto", foldThinking: false, toolPreviewLines: 5, showRate: false, showUsage: false },
    supportsJsonKind: native,
  });
}

test("grouped search previews link interleaved hits to their actual file and line", () => {
  const node = render("grep_search", {
    rawInput: { Query: "target", SearchPath: "/project/src" },
    rawOutput: "a.ts:7:target\nb.ts:2:target\na.ts:20:another target",
  });
  expect(node.p).toMatchObject({ target: "target", meta: ["Matches: 3"] });
  expect(node.c?.[0]?.p?.spans).toContainEqual({ t: "20", href: "/project/src/a.ts#L20" });
  expect(node.c?.[1]?.p?.spans).toContainEqual({ t: "2", href: "/project/src/b.ts#L2" });
  const files = render("find_by_name", { rawInput: { Pattern: "*.ts" }, rawOutput: ["src/a.ts", "src/b.ts"] });
  expect(files.p?.target).toBe("*.ts");
  expect(files.c?.[0]?.p?.spans).toContainEqual({ t: "b.ts", href: "/project/src/b.ts" });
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
  expect(node.p).toMatchObject({ title: "MCP · my_server", target: "run_command" });
  expect(node.c?.filter(n => n.k === "json").map(n => n.p?.value)).toEqual([{ id: 17 }, { found: true }]);
  const fallback = render("mcp__my_server__run_command", tool, false);
  expect(fallback.c?.at(-1)).toMatchObject({ k: "code", p: { lang: "json", text: '{\n  "found": true\n}' } });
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

test("multiple edits keep per-file links alongside the total diff", () => {
  const node = render("edit", { content: [
    { type: "diff", path: "a.ts", oldText: "a\n", newText: "b\n" },
    { type: "diff", path: "b.ts", oldText: "c\n", newText: "d\n" },
  ] });
  expect(node.p?.meta).toEqual(["Files: 2", "+2 −2"]);
  expect(node.c?.[2]?.p?.spans).toContainEqual({ t: "b.ts", href: "file:///project/b.ts", s: "path" });
});
