import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { type Locale, t } from "../i18n/index.ts";
import { allowedPath } from "../tools/contract.ts";
import { type FindHit, isToolName, type Match, type ToolDetails, type ToolName } from "../tools/results.ts";
import type { TspNode } from "../tsp/types.ts";
import { toolCancelled, toolFailed } from "./activity.ts";
import { mcpCall, record } from "./tool-input.ts";
import { outputValue } from "./tool-results.ts";
import type { ToolBlock } from "./transcript.ts";

type Fields = Record<string, unknown>;
type Span = { t: string; s?: string; href?: string };
type Meta = (string | Span[])[];
type Card = { base: string; cwd: string; locale: Locale; label: string; meta: Meta };
// Replays can omit fields. Share the producer's keys but trust no values until checked.
type Snapshot<K extends ToolName> = Partial<Record<keyof ToolDetails[K] | "text", unknown>>;

function json(source: string): { value: unknown; source: string } | undefined {
  try {
    return { value: JSON.parse(source), source };
  } catch {
    // ACP may prepend a tool label or wrap the MCP text in a Markdown fence.
    const start = source.indexOf("{");
    const end = source.lastIndexOf("}");
    if (start >= 0 && end > start) {
      source = source.slice(start, end + 1);
      try { return { value: JSON.parse(source), source }; } catch { /* Not a complete result. */ }
    }
  }
}

function presentable(tool: ToolBlock) {
  return !tool.pendingApproval && !tool.media?.length && !toolFailed(tool) && !toolCancelled(tool) &&
    tool.content.every(part => part.type === "content" && part.content.type === "text");
}

// The replay payload is self-contained. Never infer a tool from its result,
// dig into arbitrary nested objects or pair it with a nearby call by time.
function payload(tool: ToolBlock, method: ToolName): { d: Fields; source?: string } | undefined {
  if (!presentable(tool)) return;
  for (let value of [tool.rawOutput, tool.content]) {
    // A saved ACP text block may itself contain the MCP envelope or block array.
    for (let depth = 0; depth <= 2; depth++) {
      let source: string | undefined;
      if (typeof value === "string") {
        const parsed = json(value);
        if (!parsed) break;
        ({ value, source } = parsed);
      }
      const out = record(value);
      const result = record(out?.result) ?? out;
      if (result?.isError || result?.is_error || result?.error) return;
      const structured = result?.structuredContent ?? result?.structured_content;
      if (structured != null || result?.tool != null) {
        const parsed = typeof structured === "string" ? json(structured) : undefined;
        const d = structured == null ? result : record(parsed?.value ?? structured);
        if (!d || d.tool !== method || d.error || d.isError || d.is_error) return;
        return { d, source: d === out ? source : parsed?.source };
      }
      if (depth && !Array.isArray(value) && !result?.content && !result?.contents && result?.type !== "text") break;
      const next = outputValue(value, "mcp");
      if (next == null || next === value) break;
      value = next;
    }
  }
}

function ompIdentity(tool: ToolBlock) {
  const eager = /^mcp(?:__omp__|[._:/-]omp[._:/-])(omp_\w+)$/.exec(tool.name)?.[1];
  // ACP substitutes the call kind (often "execute") when it omits the name.
  if (!eager && tool.name !== tool.kind && !/^(?:tool|other|mcp|(?:call_|execute_)?mcp_tool)$/.test(tool.name)) return;
  const call = mcpCall(tool);
  const input = record(tool.rawInput);
  const server = call?.server ?? input?.ServerName ?? input?.serverName ?? input?.server;
  if (server != null && server !== "omp") return;
  const title = /^(?:(?:Run )?mcp_omp_|(?:MCP: )?omp(?:\/|: )|MCP Tool )(omp_\w+)$/.exec(tool.title)?.[1];
  const named = call?.method !== tool.name ? call?.method : undefined;
  const method = eager ?? (server === "omp" ? named : undefined) ?? title;
  if (!method || !isToolName(method) || (title && title !== method) || (named && named !== method)) return;
  if (input?.ToolName != null && input.ToolName !== method) return;
  // An unqualified lazy title alone cannot identify the server while running.
  if (!server && tool.title.startsWith("MCP Tool ") && tool.status !== "completed") return;
  return { method, args: call?.args ?? input?.Arguments ?? input };
}

export function ompToolUsage(tool: ToolBlock): {
  method: ToolName; bytes?: number; stats?: Fields; elapsedMs?: number;
} | undefined {
  const identity = ompIdentity(tool);
  if (!identity) return;
  const { method } = identity;
  const page = tool.status === "completed" ? payload(tool, method) : undefined;
  if (!page) return { method };
  const { d, source } = page;
  const bytes = source === undefined ? undefined : Buffer.byteLength(source);
  if (method === "omp_find" && typeof d.query === "string" && validFind(d)) {
    return { method, bytes, stats: record(d.stats), elapsedMs: count(d.elapsedMs) ? d.elapsedMs : undefined };
  }
  return { method, bytes };
}

export function ompCopyText(tool: ToolBlock): string | undefined {
  if (tool.status !== "completed") return;
  const identity = ompIdentity(tool);
  if (!identity) return;
  const { method } = identity;
  const page = payload(tool, method);
  if (!page) return;
  const { d } = page;
  // Don't let a malformed snapshot fall through to copying the wire envelope.
  if (typeof d[cards[method].target] !== "string") return "";
  const legacy = typeof d.text === "string" ? d.text : undefined;
  switch (method) {
    case "omp_read":
      return file(d.path) && validRead(d) ? clean(d.text) : "";
    case "omp_lsp":
      return file(d.path) && typeof d.operation === "string" && legacy !== undefined ? clean(legacy) : "";
    case "omp_glob":
      return validGlob(d) ? clean(legacy ?? d.files.join("\n")) : "";
    case "omp_grep":
    case "omp_ast_grep": {
      if (!validSearch(d)) return "";
      if (legacy !== undefined) return clean(legacy);
      const { groups, surrounding } = groupMatches(d.matches, d.context);
      const lines: string[] = [];
      for (const [path, rows] of groups) {
        for (const row of rows) {
          const sep = surrounding?.has(row) ? "-" : ":";
          // A prefix like "a.ts:2:" would hide line-initial credential assignments from the detector.
          const text = clean(row.text);
          lines.push(`${path}${sep}${row.line}${sep}${method === "omp_ast_grep" ? " " : ""}${text}`);
        }
      }
      return clean(lines.join("\n"));
    }
    case "omp_find": {
      if (!validFind(d)) return "";
      if (legacy !== undefined) return clean(legacy);
      const lines: string[] = [];
      for (const hit of d.hits) {
        lines.push(`${hit.rel} · score ${hit.contentScore.toFixed(2)}`);
        for (const r of hit.ranges) lines.push(`${hit.rel}:${r.start}-${r.end} ${r.p.toFixed(2)} ${r.snippet}`);
      }
      if (d.lexicalFallback?.length) {
        lines.push("Unranked literal matches:");
        for (const m of d.lexicalFallback) lines.push(`${m.rel}:${m.line} ${m.snippet}`);
      }
      return clean(lines.join("\n"));
    }
  }
}

function clean(text: string): string {
  return redactSecretsInText(text, detectSecretsInText(text));
}

function file(value: unknown): value is string {
  // A redacted path would still expose the original in its file URL.
  return typeof value === "string" && value.length > 0 && !/^(?:[a-z][\w+.-]*:|\\)/i.test(value) &&
    allowedPath(value) && !detectSecretsInText(value).length;
}

function href(cwd: string, path: string): string {
  return pathToFileURL(resolve(cwd, path)).href;
}

function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

function score(n: unknown): n is number {
  return typeof n === "number" && n >= 0 && n <= 1;
}

function node(parent: string, key: string, k: string, p: Fields, c?: TspNode[]): TspNode {
  return { id: `${parent}.${key}`, k, p: { key, ...p }, ...(c ? { c } : {}) };
}

function pathText(parent: string, path: string, cwd: string, chip = false) {
  const cut = path.lastIndexOf("/") + 1;
  const spans: Span[] = [];
  if (cut && !chip) spans.push({ t: path.slice(0, cut), s: "dim" });
  spans.push({ t: path.slice(cut), s: "strong", href: href(cwd, path) });
  return node(parent, "path", "text", { spans, title: path, truncate: "middle", lines: 1, shrink: 1 });
}

function fileRow(parent: string, key: string, path: string, cwd: string, chip = false) {
  const id = `${parent}.${key}`;
  return node(parent, key, "row", {
    role: chip ? "omp.tool.chip" : "omp.tool.file", gap: "xs", align: "center", title: path,
  }, [node(id, "icon", "icon", { name: "file" }), pathText(id, path, cwd, chip)]);
}

function notice(parent: string, key: string, text: string) {
  return node(parent, key, "text", { role: "omp.tool.notice", text, tone: "warning", wrap: "word" });
}

function isHit(value: unknown): value is FindHit {
  const hit = record(value);
  return !!hit && file(hit.rel) && score(hit.contentScore) && count(hit.linesSeen) &&
    typeof hit.truncated === "boolean" && (hit.nameScore === undefined || score(hit.nameScore)) && Array.isArray(hit.ranges) &&
    hit.ranges.every(value => {
      const r = record(value);
      return r && count(r.start) && r.start > 0 && count(r.end) && r.end >= r.start && score(r.p) && typeof r.snippet === "string";
    });
}

function validFind(d: Snapshot<"omp_find">): d is Snapshot<"omp_find"> & {
  hits: FindHit[]; lexicalFallback?: ToolDetails["omp_find"]["lexicalFallback"];
} {
  const { hits, lexicalFallback } = d;
  return Array.isArray(hits) && hits.every(isHit) &&
    (lexicalFallback === undefined || (Array.isArray(lexicalFallback) && lexicalFallback.every(value => {
      const m = record(value);
      return m && file(m.rel) && count(m.line) && m.line > 0 && typeof m.snippet === "string";
    })));
}

function findHit(base: string, index: number, hit: FindHit, cwd: string, locale: Locale) {
  const key = `hit${index}`;
  const id = `${base}.${key}`;
  const tone = hit.contentScore >= 0.7 ? "success" : hit.contentScore >= 0.4 ? "warning" : "muted";
  const value = hit.contentScore.toFixed(2);
  const judged = t(locale, "transcript.omp.judged", { count: hit.linesSeen });
  const partial = hit.truncated ? `, ${t(locale, "transcript.omp.partial")}` : "";
  const children = [node(id, "hit", "row", { role: "omp.tool.file" }, [
    node(`${id}.hit`, "score", "progress", {
      value: hit.contentScore, tone, title: t(locale, "transcript.omp.score", { value }), max: { w: 40 },
    }),
    pathText(`${id}.hit`, hit.rel, cwd),
    node(`${id}.hit`, "judged", "text", {
      spans: [{ s: tone, t: value }, { s: "muted", t: ` · ${judged}${partial}` }], truncate: "end", lines: 1, shrink: 1,
    }),
  ])];
  for (let i = 0; i < hit.ranges.length; i++) {
    const range = hit.ranges[i];
    children.push(node(id, `passage${i}`, "code", {
      path: hit.rel, text: clean(range.snippet), start: range.start, numbers: true, title: range.p.toFixed(2),
    }));
  }
  return node(base, key, "col", { role: "omp.tool.find.hit", gap: "xs" }, children);
}

function findResult({ base, cwd, locale, meta }: Card, d: Snapshot<"omp_find">) {
  if (!validFind(d)) return;
  const { hits, lexicalFallback } = d;
  const stats = record(d.stats);
  const timeout = record(d.timeout);
  const body: TspNode[] = [];
  const foot: string[] = [];
  const warn = (text: string) => meta.push([{ s: "warning", t: text }]);
  meta.push(t(locale, "transcript.tool.hits", { count: hits.length }));
  if (stats && count(stats.filesRead)) meta.push(t(locale, "transcript.tool.files", { count: stats.filesRead }));
  if (d.coverage === "unavailable" && (hits.length || lexicalFallback?.length)) {
    warn(t(locale, "transcript.omp.unavailable"));
  } else if (d.coverage === "partial") warn(t(locale, "transcript.omp.partial"));
  if (stats) {
    const total = count(stats.requests) ? `/${stats.requests}` : "";
    if (count(stats.failed) && stats.failed) warn(t(locale, "transcript.omp.failed", { count: `${stats.failed}${total}` }));
    if (count(stats.expired) && stats.expired) warn(t(locale, "transcript.omp.expired", { count: `${stats.expired}${total}` }));
    if (count(stats.requests)) foot.push(t(locale, "transcript.omp.requests", { count: stats.requests }));
    if (count(stats.inputTokens) && count(stats.outputTokens)) {
      foot.push(t(locale, "tray.tokens", { count: stats.inputTokens + stats.outputTokens }));
    }
    if (typeof stats.cost === "number" && Number.isFinite(stats.cost)) foot.push(`$${stats.cost.toFixed(4)}`);
  }
  if (timeout && count(timeout.verified) && count(timeout.passages)) {
    warn(t(locale, "transcript.omp.timeout", { count: `${timeout.verified}/${timeout.passages}` }));
  }
  // Tern expands individual cards locally, without requesting another snapshot.
  for (let i = 0; i < hits.length; i++) body.push(findHit(base, i, hits[i], cwd, locale));
  if (lexicalFallback?.length) {
    body.push(notice(base, "lexical", t(locale, "transcript.omp.lexical")));
    for (const match of lexicalFallback) {
      const key = `literal${body.length}`;
      const id = `${base}.${key}`;
      body.push(node(base, key, "col", { role: "omp.tool.search.file", gap: "xs" }, [
        fileRow(id, "file", match.rel, cwd),
        node(id, "code", "code", { text: clean(match.snippet), path: match.rel, numbers: true, start: match.line }),
      ]));
    }
  } else if (!hits.length) {
    body.push(notice(base, "empty", t(locale, d.coverage === "unavailable" ? "transcript.omp.unavailable" : "transcript.omp.noHits")));
  }
  if (score(d.threshold)) foot.push(`τ ${d.threshold.toFixed(2)}`);
  if (typeof d.elapsedMs === "number" && Number.isFinite(d.elapsedMs)) foot.push(`${(d.elapsedMs / 1000).toFixed(1)}s`);
  if (Array.isArray(d.keywords) && d.keywords.length && d.keywords.every(k => typeof k === "string")) {
    foot.push(t(locale, "transcript.omp.keywords", { value: clean(d.keywords.join(", ")) }));
  }
  if (foot.length) body.push(node(base, "stats", "text", { role: "omp.tool.stats", tone: "muted", wrap: "word", text: foot.join(" · ") }));
  return body;
}

function isMatch(value: unknown): value is Match {
  const row = record(value);
  return !!row && file(row.path) && count(row.line) && row.line > 0 && typeof row.text === "string";
}

function validSearch(d: Snapshot<"omp_grep">): d is { matches: Match[]; context?: Match[] } {
  const { matches, context } = d;
  return typeof d.truncated === "boolean" && Array.isArray(matches) && matches.every(isMatch) &&
    (context === undefined || (Array.isArray(context) && context.every(isMatch)));
}

function groupMatches(matches: Match[], context?: Match[]) {
  const groups = new Map<string, Match[]>();
  for (const match of matches) {
    const group = groups.get(match.path);
    if (group) group.push(match);
    else groups.set(match.path, [match]);
  }
  const surrounding = context?.length ? new Set(context) : undefined;
  if (surrounding) {
    for (const line of surrounding) groups.get(line.path)?.push(line);
    for (const rows of groups.values()) rows.sort((a, b) => a.line - b.line);
  }
  return { groups, surrounding };
}

function searchResult({ base, cwd, locale, meta }: Card, d: Snapshot<"omp_grep">) {
  if (!validSearch(d)) return;
  const { groups, surrounding } = groupMatches(d.matches, d.context);
  meta.push(t(locale, "transcript.tool.hits", { count: d.matches.length }), t(locale, "transcript.tool.files", { count: groups.size }));
  if (!d.matches.length) return [notice(base, "empty", t(locale, "transcript.omp.noMatches"))];
  const body: TspNode[] = [];
  for (const [path, rows] of groups) {
    const key = `file${body.length}`;
    const id = `${base}.${key}`;
    const url = href(cwd, path);
    const spans: Span[] = [];
    for (const match of rows) {
      const dim = surrounding?.has(match);
      if (spans.length) spans.push({ t: "\n" });
      spans.push({ t: String(match.line), s: dim ? "muted" : "accent", href: `${url}#L${match.line}` },
        { t: `  ${clean(match.text)}`, s: dim ? "mono muted" : "mono" });
    }
    body.push(node(base, key, "col", { role: "omp.tool.search.file", gap: "xs" }, [
      fileRow(id, "file", path, cwd), node(id, "matches", "text", { spans, wrap: "word" }),
    ]));
  }
  return body;
}

function validRead(d: Snapshot<"omp_read">): d is { text: string; start: number; end: number; totalLines: number } {
  return typeof d.text === "string" && count(d.start) && d.start > 0 && count(d.end) && count(d.totalLines) &&
    d.end <= d.totalLines && (d.totalLines ? d.end >= d.start : d.start === 1) && typeof d.truncated === "boolean";
}

function readResult(card: Card, d: Snapshot<"omp_read">) {
  const { base, cwd, locale, meta, label: path } = card;
  if (!validRead(d)) return;
  if (d.start > 1 || d.end < d.totalLines) card.label += `:${d.start}-${d.end}`;
  meta.push(t(locale, "transcript.omp.lines", { count: d.totalLines }));
  const markdown = /\.(?:md|markdown|mdx)$/i.test(path);
  return [node(base, "body", markdown ? "md" : "code", {
    text: clean(d.text), ...(markdown ? { cwd } : { path, start: d.start, numbers: true }),
  })];
}

function validGlob(d: Snapshot<"omp_glob">): d is { files: string[] } {
  return typeof d.truncated === "boolean" && Array.isArray(d.files) && d.files.every(file);
}

function globResult({ base, cwd, locale, meta }: Card, d: Snapshot<"omp_glob">) {
  if (!validGlob(d)) return;
  const { files } = d;
  const chips = files.length > 6;
  meta.push(t(locale, "transcript.tool.files", { count: files.length }));
  return files.length ? [node(base, "files", chips ? "row" : "col", {
    role: "omp.tool.files", gap: chips ? "xs" : "none", ...(chips ? { wrap: true } : {}),
  }, files.map((path, i) => fileRow(`${base}.files`, `f${i}`, path, cwd, chips)))] :
    [notice(base, "empty", t(locale, "transcript.omp.noFiles"))];
}

const cards = {
  omp_find: { target: "query", lines: 12, title: locale => t(locale, "transcript.tool.find"), render: findResult },
  omp_read: { target: "path", lines: 12, title: locale => t(locale, "transcript.tool.read"), render: readResult },
  omp_glob: { target: "pattern", lines: 8, title: () => "Glob", render: globResult },
  omp_grep: { target: "pattern", lines: 12, title: () => "Grep", render: searchResult },
  omp_ast_grep: { target: "pattern", lines: 6, title: () => "AST Grep", render: searchResult },
  omp_lsp: {
    target: "path", lines: 12,
    title: (_, d) => typeof d.operation === "string" ? `LSP ${clean(d.operation)}` : undefined,
    render: ({ base }, d) => {
      if (typeof d.text === "string") return [node(base, "body", "text", { text: clean(d.text), wrap: "word" })];
    },
  },
} satisfies { [K in ToolName]: {
  target: keyof ToolDetails[K] & ("path" | "query" | "pattern");
  lines: number;
  title: (locale: Locale, d: Snapshot<K>) => string | undefined;
  render: (card: Card, d: Snapshot<K>) => TspNode[] | undefined;
} };

function pageMeta(meta: Meta, locale: Locale, d: Fields) {
  const next = record(d.next);
  let args: string | undefined;
  if (next && count(next.offset) && next.start === undefined && next.column === undefined) {
    args = `offset=${next.offset}`;
  } else if (next && count(next.start) && next.start > 0 && next.offset === undefined &&
      (next.column === undefined || count(next.column))) {
    args = `start=${next.start}` + (next.column === undefined ? "" : `, column=${next.column}`);
  }
  if (args) meta.push([{ s: "warning", t: t(locale, "transcript.omp.next", { args }) }]);
  else if (d.truncated === true) meta.push([{ s: "warning", t: t(locale, "transcript.truncated") }]);
  if (typeof d.hint === "string" && d.hint) {
    meta.push([{ s: "warning", t: t(locale, "transcript.omp.hint", { value: clean(d.hint) }) }]);
  }
}

export function ompToolNode(baseId: string, tool: ToolBlock, cwd: string, expanded: boolean, locale: Locale): TspNode | undefined {
  const identity = ompIdentity(tool);
  if (!identity) return;
  const { method } = identity;
  const done = tool.status === "completed";
  if (!done && !presentable(tool)) return;
  const args = record(typeof identity.args === "string" ? json(identity.args)?.value : identity.args);
  const d = done ? payload(tool, method)?.d : args;
  if (!d) return;
  const { target: targetKind, lines, title: getTitle, render } = cards[method];
  const target = d[targetKind];
  const title = getTitle(locale, d);
  if (!title || typeof target !== "string" || (targetKind === "path" && !file(target))) return;
  const name = method.slice(4);
  const meta: Meta = [];
  const card = { base: baseId, cwd, locale, label: targetKind === "path" ? target : clean(target), meta };
  if (targetKind !== "path") {
    const scope = d.scopePath ?? args?.path;
    if (typeof scope === "string" && scope !== ".") meta.push(clean(scope));
  }
  const body = done ? render(card, d) : undefined;
  if (done && !body) return;
  if (done) pageMeta(meta, locale, d);
  const warning = meta.some(Array.isArray) || body?.[0]?.p?.role === "omp.tool.notice";
  return {
    id: baseId, k: "tool", p: {
      key: `tool:${tool.toolCallId}`, name, role: `omp.tool.${name}`, title, target: card.label, targetKind, access: "read",
      ...(targetKind === "path" ? { href: href(cwd, target) } : {}),
      status: done ? "done" : tool.status === "pending" ? "pending" : "running",
      frame: "inline", collapsible: !!body, collapsed: !expanded, preview: body ? { lines } : "none",
      at: tool.startedAt, ...(tool.endedAt !== undefined ? { took: Math.max(0, tool.endedAt - tool.startedAt) } : {}),
      ...(tool.approved ? { approved: tool.approved } : {}), ...(tool.intent ? { intent: tool.intent } : {}),
      ...(tool.note ? { note: tool.note } : {}), ...(warning ? { tone: "warning" } : {}),
      ...(meta.length ? { meta } : {}), ...(body ? { tools: [{ id: "copy", label: t(locale, "common.copy") }] } : {}),
    }, ...(body ? { c: body } : {}),
  };
}
