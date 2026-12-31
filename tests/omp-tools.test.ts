import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ompCopyText, ompToolNode, ompToolUsage } from "../src/ui/omp-tools.ts";
import type { ToolBlock } from "../src/ui/transcript.ts";

const cwd = resolve("/project");
function tool(method: string, details: Record<string, unknown>, overrides: Partial<ToolBlock> = {}): ToolBlock {
  return {
    id: "item", toolCallId: "1", name: `mcp_omp_${method}`, title: `Run mcp_omp_${method}`,
    kind: "other", status: "completed", startedAt: 100, endedAt: 900, locations: [], content: [],
    rawOutput: { result: { structuredContent: { tool: method, text: "duplicate wire summary", ...details } } },
    ...overrides,
  };
}

function render(method: string, details: Record<string, unknown>, overrides: Partial<ToolBlock> = {}, expanded = false) {
  return ompToolNode("main.tool:1", tool(method, details, overrides), cwd, expanded, "en");
}

const hit = {
  rel: "src/a #1.ts", linesSeen: 38, contentScore: 0.718, truncated: true,
  ranges: [5, 10, 15, 20].map(start => ({ start, end: start + 1, p: 0.853, snippet: `line ${start}\n  next` })),
};

test("collapsed Find previews retain every ranked hit and passage for local expansion", () => {
  const details = {
    query: "retry budget", hits: [hit, ...[0.4, 0.39, 0.3, 0.2, 0.1].map((contentScore, i) => ({ ...hit, contentScore, rel: `src/${i}.ts` }))],
    keywords: ["retries"], elapsedMs: 2300, threshold: 0.1,
    stats: { requests: 4, filesRead: 25, inputTokens: 100, outputTokens: 12, cost: 0.02 },
  };
  const folded = render("omp_find", details, {
    content: [{ type: "content", content: { type: "text", text: "duplicate ACP summary" } }],
  })!;
  expect(folded.p).toMatchObject({ target: "retry budget", targetKind: "query", collapsed: true, preview: { lines: 12 } });
  const hits = folded.c!.filter(n => n.p?.role === "omp.tool.find.hit");
  expect(hits.map(n => n.c![0].c![0].p?.tone)).toEqual(["success", "warning", "muted", "muted", "muted", "muted"]);
  const row = hits[0].c![0].c!;
  expect(row[0]).toMatchObject({ k: "progress", p: { value: 0.718, title: "score 0.72" } });
  expect(row[1].p?.spans).toContainEqual({ t: "a #1.ts", s: "strong", href: pathToFileURL(resolve(cwd, hit.rel)).href });
  expect(row[2].p?.spans).toContainEqual({ t: " · 38 lines judged, partial", s: "muted" });
  for (const result of hits) expect(result.c!.filter(n => n.k === "code").map(n => n.p?.start)).toEqual([5, 10, 15, 20]);
  expect(hits[0].c![1].p).toMatchObject({ path: hit.rel, text: "line 5\n  next", numbers: true, title: "0.85" });
  expect(folded.c!.at(-1)?.p?.text).toContain("$0.0200");
  expect(folded.c!.at(-1)?.p?.text).toContain("retries");
  expect(JSON.stringify(folded)).not.toContain("duplicate");
  const full = render("omp_find", details, {}, true)!;
  expect(full.p?.collapsed).toBe(false);
  expect(full.c).toEqual(folded.c);
});

test("partial find results retain their warnings; literal fallbacks never acquire invented ranks", () => {
  const partial = render("omp_find", {
    query: "save", hits: [hit], coverage: "partial", timeout: { verified: 3, passages: 5 },
    stats: { requests: 8, expired: 2, failed: 1 },
  })!;
  expect(partial.p?.tone).toBe("warning");
  expect(JSON.stringify(partial.p?.meta)).toContain("Timed out, 3/5 passages verified");
  expect(JSON.stringify(partial.p?.meta)).toContain("1/8 requests failed");
  expect(JSON.stringify(partial.p?.meta)).toContain("2/8 requests ran out of time");
  const literal = render("omp_find", {
    query: "save", hits: [], coverage: "unavailable", lexicalFallback: [{ rel: "a.ts", line: 6, snippet: "save()" }],
  })!;
  expect(literal.c![0].p?.text).toContain("Unranked");
  expect(literal.c![1].c![1]).toMatchObject({ k: "code", p: { text: "save()", start: 6 } });
  expect(JSON.stringify(literal)).not.toContain("progress");
  expect(render("omp_find", { query: "save", hits: [] })?.c?.[0].p?.text).toBe("No relevant passages found");
});

test("lazy arguments render while running; replay recovers fenced MCP text with no raw input", () => {
  const running = render("omp_find", {}, {
    name: "call_mcp_tool", status: "in_progress", endedAt: undefined, title: "MCP Tool omp_find",
    rawInput: { ServerName: "omp", ToolName: "omp_find", Arguments: '{"query":"who loads the file?"}' }, rawOutput: undefined,
  });
  expect(running?.p).toMatchObject({ name: "find", target: "who loads the file?", status: "running", collapsible: false });
  const text = JSON.stringify({ tool: "omp_find", query: "load", hits: [hit], text: "duplicate" });
  for (const kind of ["other", "execute"] as const) {
    const replay = render("omp_find", {}, {
      kind, name: kind, title: kind === "other" ? "Run mcp_omp_omp_find" : "MCP Tool omp_find", rawOutput: undefined,
      content: [{ type: "content", content: { type: "text", text: "Output:\n```json\n" + text + "\n```" } }],
    });
    expect(replay?.p?.target).toBe("load");
    expect(replay?.c?.[0].c?.[1].p?.text).toBe(hit.ranges[0].snippet);
  }
  const embedded = render("omp_find", {}, { rawOutput: { contents: [{ type: "text", text }] } });
  expect(embedded?.p?.name).toBe("find");
});

test("untrusted calls, pending decisions, errors and incompatible details are left to the generic presenter", () => {
  const details = { query: "read", hits: [hit] };
  for (const overrides of [
    { name: "mcp_other_omp_find", rawInput: { ServerName: "omp", ToolName: "omp_find" } },
    { name: "other", title: "MCP Tool omp_find", rawInput: { ServerName: "foreign", ToolName: "omp_find" } },
    { name: "bash", title: "Run mcp_omp_omp_find" }, { name: "tool", title: "explain omp_find" },
    { rawInput: { ToolName: "omp_read", ServerName: "omp" } }, { approved: "denied" },
    { pendingApproval: { title: "Allow?", options: [], selectedOptionId: "" } },
    { status: "failed" }, { status: "cancelled" },
    { rawOutput: { result: { isError: true, structuredContent: { ...details, tool: "omp_find" } } } },
    { rawOutput: { structuredContent: { ...details, tool: "omp_read" } } },
  ] satisfies Partial<ToolBlock>[]) expect(render("omp_find", details, overrides)).toBeUndefined();
  for (const broken of [{ contentScore: "0.7" }, { ranges: [null] }, { rel: "../other.ts" }, { rel: ".env" }]) {
    expect(render("omp_find", { query: "read", hits: [{ ...hit, ...broken }] })).toBeUndefined();
  }
});

function compact(method: string, details: Record<string, unknown>) {
  const text = JSON.stringify({ tool: method, ...details });
  return tool(method, {}, { rawOutput: { result: { content: [{ type: "text", text }] } } });
}

test("live and saved content-only Grep pages copy ordered context without envelopes or credentials", () => {
  const secret = "ghp_" + "Ab12".repeat(9);
  const text = JSON.stringify({
    tool: "omp_grep", pattern: "save", truncated: true, next: { offset: 8 }, hint: `Read ${secret}`,
    matches: [{ path: "a.ts", line: 3, text: "save(文)" }, { path: "b.ts", line: 1, text: "password=Ab12Cd34Ef56Gh78; save()" }],
    context: [{ path: "a.ts", line: 4, text: "end" }, { path: "a.ts", line: 2, text: secret }],
    headers: { hidden: "private" },
  });
  const content = [{ type: "text", text }];
  for (const overrides of [
    { rawOutput: { result: { content } } },
    { rawOutput: JSON.stringify({ content }) },
    { rawOutput: undefined, name: "execute", kind: "execute", title: "MCP Tool omp_grep",
      content: [{ type: "content", content: { type: "text", text: "Output:\n```json\n" + text + "\n```" } }] },
    { rawOutput: undefined, name: "other", content: [
      { type: "content", content: { type: "text", text: JSON.stringify({ result: { content } }) } },
    ] },
  ] satisfies Partial<ToolBlock>[]) {
    const block = tool("omp_grep", {}, overrides);
    const card = ompToolNode("t", block, cwd, false, "zh");
    expect(card?.p?.target).toBe("save");
    expect(JSON.stringify(card?.p?.meta)).toContain("下一页：offset=8");
    expect(JSON.stringify(card?.p?.meta)).toContain("提示：Read [REDACTED:github-token]");
    expect(JSON.stringify(card)).not.toContain("private");
    expect(JSON.stringify(card)).not.toContain(secret);
    expect(ompCopyText(block)).toBe("a.ts-2-[REDACTED:github-token]\na.ts:3:save(文)\na.ts-4-end\nb.ts:1:password=[REDACTED:credential]; save()");
    expect(ompToolUsage(block)).toMatchObject({ method: "omp_grep", bytes: Buffer.byteLength(text) });
  }
});

test("compact Find copies every scored range and separates unranked matches", () => {
  const stats = { requests: 3, inputTokens: 12 };
  const ranked = compact("omp_find", { query: "click", hits: [hit], stats, elapsedMs: 900 });
  expect(ompToolUsage(ranked)).toMatchObject({ method: "omp_find", inputTokens: 12, elapsedMs: 900 });
  const copied = ompCopyText(ranked);
  expect(copied).toContain("src/a #1.ts · score 0.72");
  expect(copied).toContain("src/a #1.ts:20-21 0.85 line 20\n  next");
  const literal = compact("omp_find", { query: "click", hits: [], lexicalFallback: [
    { rel: "a.ts", line: 3, snippet: "click()" },
  ] });
  expect(ompCopyText(literal)).toBe("Unranked literal matches:\na.ts:3 click()");
  expect(ompToolNode("t", literal, cwd, false, "en")?.c?.[1].c?.[1].p?.text).toBe("click()");
});

test("Find copy redacts assignments before adding location prefixes", () => {
  const snippet = "password=Ab12Cd34Ef56Gh78; click()";
  const block = compact("omp_find", {
    query: "click", hits: [{ ...hit, ranges: [{ ...hit.ranges[0], snippet }] }],
    lexicalFallback: [{ rel: "a.ts", line: 3, snippet }],
  });
  const copied = ompCopyText(block);
  expect(copied).toContain("src/a #1.ts:5-6 0.85 password=[REDACTED:credential]; click()");
  expect(copied).toContain("a.ts:3 password=[REDACTED:credential]; click()");
});

test("Find usage keeps measured bytes and only exposes individually validated counters", () => {
  const details = {
    query: "文", hits: [], elapsedMs: 1.5,
    stats: { requests: 3, inputTokens: 0, outputTokens: 7, private: "ignored" },
  };
  const bytes = Buffer.byteLength(JSON.stringify({ tool: "omp_find", ...details }));
  expect(ompToolUsage(compact("omp_find", details))).toStrictEqual({
    method: "omp_find", bytes, elapsedMs: 1.5, inputTokens: 0, outputTokens: 7,
  });
  const partial = { ...details, elapsedMs: -1, stats: { inputTokens: 1.5, outputTokens: 0 } };
  expect(ompToolUsage(compact("omp_find", partial))).toStrictEqual({
    method: "omp_find", bytes: Buffer.byteLength(JSON.stringify({ tool: "omp_find", ...partial })), outputTokens: 0,
  });
  const legacy = { ...details, stats: { inputTokens: 10, outputTokens: -1 } };
  expect(ompToolUsage(tool("omp_find", legacy))).toStrictEqual({ method: "omp_find", elapsedMs: 1.5, inputTokens: 10 });
  const invalid = { ...details, elapsedMs: Infinity, stats: { inputTokens: -1, outputTokens: Number.MAX_SAFE_INTEGER + 1 } };
  expect(ompToolUsage(tool("omp_find", invalid))).toStrictEqual({ method: "omp_find" });
  const broken = { ...details, hits: [null] };
  expect(ompToolUsage(compact("omp_find", broken))).toStrictEqual({
    method: "omp_find", bytes: Buffer.byteLength(JSON.stringify({ tool: "omp_find", ...broken })),
  });
});

test("compact Glob and multiline AST copy only the result, preserving repeated locations", () => {
  expect(ompCopyText(compact("omp_glob", { pattern: "*", files: ["a.ts", "b.ts"], truncated: false }))).toBe("a.ts\nb.ts");
  const ast = compact("omp_ast_grep", { pattern: "f($X)", truncated: true, hint: "Read the matching line.", matches: [
    { path: "a.ts", line: 7, text: "f(x)" }, { path: "a.ts", line: 7, text: "f(\n  y)" },
  ] });
  expect(ompCopyText(ast)).toBe("a.ts:7: f(x)\na.ts:7: f(\n  y)");
  expect(JSON.stringify(ompToolNode("t", ast, cwd, false, "en")?.p?.meta)).toContain("Hint: Read the matching line.");
});

test("Read and LSP keep the original text separate from their continuation arguments", () => {
  for (const [block, next] of [
    [compact("omp_read", { path: "a.ts", start: 2, end: 2, totalLines: 3, text: "  分段", truncated: true,
      next: { start: 2, column: 5 } }), "start=2, column=5"],
    [compact("omp_read", { path: "a.ts", start: 2, end: 2, totalLines: 3, text: "  分段", truncated: true,
      next: { start: 3 } }), "start=3"],
    [compact("omp_lsp", { path: "a.ts", operation: "references", text: "  分段", truncated: true,
      next: { offset: 4 } }), "offset=4"],
  ] as const) {
    const card = ompToolNode("t", block, cwd, false, "en");
    expect(card?.p?.tone).toBe("warning");
    expect(JSON.stringify(card?.p?.meta)).toContain(`Next page: ${next}`);
    expect(card?.c?.[0].p?.text).toBe("  分段");
    expect(ompCopyText(block)).toBe("  分段");
  }
});

test("cards ignore malformed and cross-tool cursors without losing truncation or legacy text", () => {
  const read = { path: "a.ts", start: 1, end: 1, totalLines: 3 };
  const glob = { pattern: "*", files: ["a.ts"] };
  const search = { pattern: "f", matches: [] };
  const lsp = { path: "a.ts", operation: "hover" };
  const unsafe = Number.MAX_SAFE_INTEGER + 1;
  for (const [method, details, next] of [
    ["omp_read", read, { offset: 0 }],
    ["omp_read", read, { start: 2, offset: 0 }],
    ["omp_read", read, { start: 0 }],
    ["omp_read", read, { start: 1.5 }],
    ["omp_read", read, { start: unsafe }],
    ["omp_read", read, { start: 2, column: 0 }],
    ["omp_read", read, { start: 2, column: unsafe }],
    ["omp_glob", glob, { start: 1 }],
    ["omp_glob", glob, { offset: -1 }],
    ["omp_grep", search, { offset: 1, column: 1 }],
    ["omp_grep", search, { offset: unsafe }],
    ["omp_ast_grep", search, { start: 1, column: 2 }],
    ["omp_lsp", lsp, { start: 2 }],
    ["omp_lsp", lsp, { offset: 1.5 }],
    ["omp_find", { query: "q", hits: [] }, { offset: 1 }],
    ["omp_find", { query: "q", hits: [] }, { start: 2 }],
  ] as const) {
    const block = tool(method, { ...details, truncated: true, next, text: "legacy" });
    const meta = JSON.stringify(ompToolNode("t", block, cwd, false, "en")?.p?.meta);
    expect(meta).not.toContain("Next page:");
    expect(meta.toLowerCase()).toContain("truncated");
    expect(ompCopyText(block)).toBe("legacy");
  }
  for (const [method, details] of [
    ["omp_glob", glob], ["omp_grep", search], ["omp_ast_grep", search], ["omp_lsp", lsp],
  ] as const) {
    const card = render(method, { ...details, truncated: true, next: { offset: 0 } });
    expect(JSON.stringify(card?.p?.meta)).toContain("Next page: offset=0");
  }
});

test("untrusted compact rows, mixed methods and malformed paging data never supply clipboard or card fields", () => {
  for (const block of [
    compact("omp_glob", { pattern: "*", files: [".env"], truncated: false }),
    compact("omp_grep", { pattern: "*", matches: [], context: [{ path: "a", line: "1", text: "private" }], truncated: false }),
    compact("omp_find", { query: "q", hits: [], lexicalFallback: [{ rel: "../a", line: 1, snippet: "private" }], stats: { requests: 3 } }),
    compact("omp_read", { path: "../a", start: 1, end: 1, totalLines: 1, truncated: false, text: "private" }),
    compact("omp_lsp", { operation: "hover", path: "a", text: { value: "private" } }),
    tool("omp_lsp", { path: "a", text: "private" }),
    tool("omp_grep", { pattern: 3, matches: [], truncated: false, text: "private" }),
    tool("omp_find", { query: "q", hits: [null], text: "private", stats: { inputTokens: 1 } }),
  ]) {
    expect(ompToolNode("t", block, cwd, false, "en")).toBeUndefined();
    expect(ompCopyText(block)).toBe("");
    expect(ompToolUsage(block)?.inputTokens).toBeUndefined();
  }
  const block = compact("omp_find", { query: "q", hits: [], stats: { requests: 3 }, next: { offset: "private" }, hint: ["private"] });
  expect(JSON.stringify(ompToolNode("t", block, cwd, false, "en"))).not.toContain("private");
  expect(ompToolUsage({ ...block, status: "failed" })).toEqual({ method: "omp_find" });
  expect(ompToolUsage({ ...block, status: "cancelled" })).toEqual({ method: "omp_find" });
  expect(ompToolUsage({ ...block, name: "mcp_other_omp_find" })).toBeUndefined();
  expect(ompCopyText(tool("omp_glob", {}, { rawOutput: block.rawOutput }))).toBeUndefined();
});

test("Glob switches from linked path rows to wrapped chips above six files", () => {
  const files = Array.from({ length: 7 }, (_, i) => `src/${i}.ts`);
  const list = render("omp_glob", { pattern: "*.ts", files: files.slice(0, 6), truncated: false });
  expect(list?.c?.[0].k).toBe("col");
  expect(list?.c?.[0].c?.[5].p?.role).toBe("omp.tool.file");
  const chips = render("omp_glob", { pattern: "*.ts", files, truncated: true });
  expect(chips?.p?.tone).toBe("warning");
  expect(chips?.c?.[0]).toMatchObject({ k: "row", p: { wrap: true } });
  expect(chips?.c?.[0].c?.[6].p).toMatchObject({ role: "omp.tool.chip", title: "src/6.ts" });
  expect(chips?.c?.[0].c?.[6].c?.[1].p?.spans).toContainEqual({ s: "strong", t: "6.ts", href: pathToFileURL(resolve(cwd, files[6])).href });
});

test("Grep groups interleaved paths and links exact lines, keeping context separate from matches", () => {
  const node = render("omp_grep", {
    pattern: "arg", truncated: false, matches: [
      { path: "a.ts", line: 7, text: "arg" }, { path: "b.ts", line: 2, text: "arg2" }, { path: "a.ts", line: 10, text: "arg3" },
    ], context: [{ path: "a.ts", line: 6, text: "before" }],
  })!;
  expect(node.p?.meta).toContain("Matches: 3");
  const url = pathToFileURL(resolve(cwd, "a.ts")).href;
  expect(node.c![0].c![1].p?.spans).toMatchObject([
    { t: "6", href: `${url}#L6`, s: "muted" }, { t: "  before" }, { t: "\n" },
    { t: "7", href: `${url}#L7` }, { t: "  arg" }, { t: "\n" }, { t: "10", href: `${url}#L10` }, { t: "  arg3" },
  ]);
  expect(node.c![1].c![1].p?.spans).toContainEqual({ s: "accent", t: "2", href: `${pathToFileURL(resolve(cwd, "b.ts")).href}#L2` });
  const ast = render("omp_ast_grep", { pattern: "f($X)", truncated: true, matches: [
    { path: "a.ts", line: 3, text: "f(x)" }, { path: "a.ts", line: 3, text: "f(\n  y)" },
  ] });
  expect(ast?.p).toMatchObject({ title: "AST Grep", tone: "warning" });
  expect(ast?.c?.[0].c?.[1].p?.spans).toContainEqual({ s: "mono", t: "  f(\n  y)" });
  expect(render("omp_grep", { pattern: "arg", matches: [], truncated: false })?.p?.tone).toBe("warning");
});

test("source, filenames, signatures and copy preserve ordinary token and password identifiers", () => {
  const path = "src/token=parser.ts";
  const text = "function parse(token: string, password: string) { return token; }";
  const details = { path, start: 1, end: 1, totalLines: 1, truncated: false, text };
  const read = render("omp_read", details);
  expect(read?.p?.target).toBe(path);
  expect(read?.c?.[0].p).toMatchObject({ path, text });
  expect(ompCopyText(tool("omp_read", details))).toBe(text);
  const hover = "(parameter) token: string";
  expect(render("omp_lsp", { operation: "hover", path, text: hover })?.c?.[0].p?.text).toBe(hover);
  const query = "token: string";
  const find = render("omp_find", { query, hits: [{ ...hit, ranges: [{ ...hit.ranges[0], snippet: text }] }] });
  expect(find?.p?.target).toBe(query);
  expect(find?.c?.[0].c?.[1].p?.text).toBe(text);
  const grep = render("omp_grep", { pattern: query, truncated: false, matches: [{ path, line: 1, text }] });
  expect(grep?.c?.[0].c?.[1].p?.spans).toContainEqual({ s: "mono", t: `  ${text}` });
});

test("structured and replayed Find cards and copy redact credentials without hiding adjacent code", () => {
  const secret = "ghp_" + "Ab12".repeat(9);
  const text = `const token: string = "${secret}";`;
  const snippet = 'const token: string = "[REDACTED:github-token]";';
  const details = { query: secret, hits: [{ ...hit, ranges: [{ ...hit.ranges[0], snippet: text }] }], text };
  const replay = JSON.stringify({ tool: "omp_find", ...details });
  for (const block of [
    tool("omp_find", details),
    tool("omp_find", {}, { rawOutput: undefined, content: [
      { type: "content", content: { type: "text", text: "```json\n" + replay + "\n```" } },
    ] }),
  ]) {
    const card = ompToolNode("main.tool:1", block, cwd, false, "en");
    expect(card?.c?.[0].c?.[1].p?.text).toBe(snippet);
    expect(JSON.stringify(card)).not.toContain(secret);
    expect(ompCopyText(block)).toBe(snippet);
  }
  expect(render("omp_glob", { pattern: "*", truncated: false, files: [`src/${secret}.ts`] })).toBeUndefined();
});

test("Read uses numbered code for ranges and Markdown for documents; LSP output stays plain", () => {
  const details = { path: "src/f.ts", start: 17, end: 18, totalLines: 43, truncated: false, text: "export {}\n// fin" };
  const read = render("omp_read", details);
  expect(read?.p).toMatchObject({ target: "src/f.ts:17-18", href: pathToFileURL(resolve(cwd, details.path)).href });
  expect(read?.c?.[0]).toMatchObject({ k: "code", p: { start: 17, numbers: true, path: details.path, text: details.text } });
  const markdown = render("omp_read", { ...details, path: "README.md", text: "# Heading", truncated: true });
  expect(markdown?.p?.tone).toBe("warning");
  expect(markdown?.c?.[0]).toMatchObject({ k: "md", p: { text: "# Heading", cwd } });
  const lsp = render("omp_lsp", { operation: "hover", path: "lib/f.ts", text: "**type**" });
  expect(lsp?.p).toMatchObject({ title: "LSP hover", target: "lib/f.ts" });
  expect(lsp?.c?.[0]).toMatchObject({ k: "text", p: { text: "**type**" } });
});
