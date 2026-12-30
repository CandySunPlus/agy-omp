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

function json(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    // ACP may prepend a tool label or wrap the MCP text in a Markdown fence.
    const start = value.indexOf("{");
    const end = value.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(value.slice(start, end + 1)); } catch { /* Not a complete result. */ }
    }
  }
}

// The replay payload is self-contained. Never infer a tool from its result,
// dig into arbitrary nested objects or pair it with a nearby call by time.
function payload(tool: ToolBlock): Fields | undefined {
  const raw = json(tool.rawOutput);
  const out = record(raw);
  const result = record(out?.result) ?? out;
  if (result?.isError || result?.is_error || result?.error) return;
  const structured = result?.structuredContent ?? result?.structured_content;
  if (structured != null) return record(json(structured));
  if (result?.tool != null) return result;
  for (const source of [raw, tool.content]) {
    const value = json(outputValue(source, "mcp"));
    const block = record(value);
    if (block?.tool != null) return block;
    // Some replays stringify an MCP content array or envelope in ACP text.
    if (Array.isArray(value) || block?.content || block?.contents) {
      const decoded = record(json(outputValue(value, "mcp")));
      if (decoded?.tool != null) return decoded;
    }
  }
}

function ompCall(tool: ToolBlock) {
  if (tool.pendingApproval || tool.media?.length || toolFailed(tool) || toolCancelled(tool)) return;
  if (tool.content.some(part => part.type !== "content" || part.content.type !== "text")) return;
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
  const args = record(json(call?.args ?? input?.Arguments ?? input));
  const done = tool.status === "completed";
  const d = done ? payload(tool) : args;
  if (!d || (done && (d.tool !== method || d.error || d.isError || d.is_error))) return;
  return { method, args, d, done };
}

export function ompCopyText(tool: ToolBlock): string | undefined {
  if (tool.status !== "completed") return;
  const call = ompCall(tool);
  if (call && typeof call.d.text === "string") return clean(call.d.text);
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
  const shown = Math.min(hit.ranges.length, 3);
  for (let i = 0; i < shown; i++) {
    const range = hit.ranges[i];
    children.push(node(id, `passage${i}`, "code", {
      path: hit.rel, text: clean(range.snippet), start: range.start, numbers: true, title: range.p.toFixed(2),
    }));
  }
  return node(base, key, "col", { role: "omp.tool.find.hit", gap: "xs" }, children);
}

function findResult({ base, cwd, locale, meta }: Card, d: Snapshot<"omp_find">) {
  const hits = d.hits;
  if (!Array.isArray(hits) || !hits.every(isHit)) return;
  const stats = record(d.stats);
  const timeout = record(d.timeout);
  const body: TspNode[] = [];
  const foot: string[] = [];
  const warn = (text: string) => meta.push([{ s: "warning", t: text }]);
  meta.push(t(locale, "transcript.tool.hits", { count: hits.length }));
  if (stats && count(stats.filesRead)) meta.push(t(locale, "transcript.tool.files", { count: stats.filesRead }));
  if (d.coverage === "unavailable" && (hits.length || (Array.isArray(d.lexicalFallback) && d.lexicalFallback.length))) {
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
  if (!hits.length) {
    if (Array.isArray(d.lexicalFallback) && d.lexicalFallback.length) {
      body.push(notice(base, "lexical", t(locale, "transcript.omp.lexical")));
      for (const match of d.lexicalFallback) {
        if (!file(match?.rel) || !count(match.line) || !match.line || typeof match.snippet !== "string") return;
        const key = `literal${body.length}`;
        const id = `${base}.${key}`;
        body.push(node(base, key, "col", { role: "omp.tool.search.file", gap: "xs" }, [
          fileRow(id, "file", match.rel, cwd),
          node(id, "code", "code", { text: clean(match.snippet), path: match.rel, numbers: true, start: match.line }),
        ]));
      }
    } else body.push(notice(base, "empty", t(locale, d.coverage === "unavailable" ? "transcript.omp.unavailable" : "transcript.omp.noHits")));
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

function searchResult({ base, cwd, locale, meta }: Card, d: Snapshot<"omp_grep">) {
  const { matches, context } = d;
  if (typeof d.truncated !== "boolean" || !Array.isArray(matches) || !matches.every(isMatch)) return;
  if (context !== undefined && (!Array.isArray(context) || !context.every(isMatch))) return;
  const groups = new Map<string, Match[]>();
  for (const match of matches) {
    const group = groups.get(match.path);
    if (group) group.push(match);
    else groups.set(match.path, [match]);
  }
  meta.push(t(locale, "transcript.tool.hits", { count: matches.length }), t(locale, "transcript.tool.files", { count: groups.size }));
  if (!matches.length) return [notice(base, "empty", t(locale, "transcript.omp.noMatches"))];
  if (context) for (const line of context) groups.get(line.path)?.push(line);
  const surrounding = context?.length ? new Set<Match>(context) : undefined;
  const body: TspNode[] = [];
  for (const [path, rows] of groups) {
    const key = `file${body.length}`;
    const id = `${base}.${key}`;
    const url = href(cwd, path);
    const spans: Span[] = [];
    if (surrounding) rows.sort((a, b) => a.line - b.line);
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

function readResult(card: Card, d: Snapshot<"omp_read">) {
  const { base, cwd, locale, meta, label: path } = card;
  if (typeof d.text !== "string" || !count(d.start) || !d.start || !count(d.end) || !count(d.totalLines) ||
      d.end > d.totalLines || (d.totalLines ? d.end < d.start : d.start !== 1) || typeof d.truncated !== "boolean") return;
  if (d.start > 1 || d.end < d.totalLines) card.label += `:${d.start}-${d.end}`;
  meta.push(t(locale, "transcript.omp.lines", { count: d.totalLines }));
  const markdown = /\.(?:md|markdown|mdx)$/i.test(path);
  return [node(base, "body", markdown ? "md" : "code", {
    text: clean(d.text), ...(markdown ? { cwd } : { path, start: d.start, numbers: true }),
  })];
}

function globResult({ base, cwd, locale, meta }: Card, d: Snapshot<"omp_glob">) {
  const { files } = d;
  if (typeof d.truncated !== "boolean" || !Array.isArray(files) || !files.every(file)) return;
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

export function ompToolNode(baseId: string, tool: ToolBlock, cwd: string, expanded: boolean, locale: Locale): TspNode | undefined {
  const call = ompCall(tool);
  if (!call) return;
  const { method, args, d, done } = call;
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
  if (done && d.truncated === true) meta.push([{ s: "warning", t: t(locale, "transcript.truncated") }]);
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
