import { dirname, relative, resolve } from "node:path";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { editRejection } from "./activity.ts";
import { readHeader, record } from "./tool-input.ts";
import type { ToolBlock } from "./transcript.ts";

// Transport fields are not tool output. In particular, never ship a raw MCP
// envelope, binary block, reasoning trace or credential to the JSON viewer.
const PRIVATE_FIELD = /^(?:_.*|thoughts?|thinking|reasoning(?:_?content)?|signature|thoughtSignature|rawInput|headers?|env|environment|credentials?|authorization|cookie|blob|base64|stack(?:Trace)?)$|(?:api[_-]?key|private[_-]?key|secret|password|passwd|token)$/i;

function cleanText(text: string): string {
  const visible = text.replace(/\b(authorization|api[_-]?key|password|token|secret)(\s*[:=]\s*)(?:Bearer\s+)?[^\s&,;]+/gi, "$1$2[redacted]");
  return redactSecretsInText(visible, detectSecretsInText(visible));
}

export function safeToolOutput(raw: unknown): unknown {
  if (typeof raw === "string") return cleanText(raw);
  if (Array.isArray(raw)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < raw.length; i++) {
      const item = safeToolOutput(raw[i]);
      if (item !== raw[i]) (copy ??= raw.slice())[i] = item;
    }
    return copy ?? raw;
  }
  const obj = record(raw);
  if (!obj) return raw;
  if (typeof obj.type === "string" && /^(?:thought|thinking|reasoning|redacted_thinking)$/.test(obj.type)) return null;
  let copy: Record<string, unknown> | undefined;
  for (const key of Object.keys(obj)) {
    if (PRIVATE_FIELD.test(key) || (key === "data" && (obj.type === "image" || obj.type === "audio"))) {
      delete (copy ??= { ...obj })[key];
      continue;
    }
    const value = safeToolOutput(obj[key]);
    if (value !== obj[key]) (copy ??= { ...obj })[key] = value;
  }
  return copy ?? obj;
}

// Only summarize the already-filtered argument tree. Never put a nested
// request, payload or multiline prompt on the tool header.
export function argumentSummary(args: Record<string, unknown>, locale: Locale): string {
  let summary = "";
  for (const key of Object.keys(args)) {
    const value = args[key];
    let label: string;
    if (typeof value === "string") {
      const line = value.replace(/\s+/g, " ");
      label = JSON.stringify(line.length > 24 ? `${line.slice(0, 23)}…` : line);
    } else if (Array.isArray(value)) {
      label = `[${t(locale, "transcript.tool.items", { count: value.length })}]`;
    } else if (value && typeof value === "object") {
      label = `{${t(locale, "transcript.tool.keys", { count: Object.keys(value).length })}}`;
    } else label = String(value);
    const pair = `${summary ? ", " : ""}${key}=${label}`;
    if (summary.length + pair.length > 160) return `${summary}…`;
    summary += pair;
  }
  return summary;
}

function contentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return;
  let text = "";
  for (const entry of content) {
    const part = record(entry);
    const block = part?.type === "content" ? record(part.content) : part;
    if (block?.type === "text" && typeof block.text === "string") {
      text += text ? `\n${block.text}` : block.text;
    }
  }
  return text || undefined;
}

export function outputValue(raw: unknown, name: string): unknown {
  const out = record(raw);
  if (!out) return Array.isArray(raw) ? contentText(raw) ?? raw : raw;
  const result = name === "mcp" ? record(out.result) ?? out : out;
  const content = result.content ?? result.contents;
  const value = result.structuredContent ?? result.structured_content ?? contentText(content) ??
    result.text ?? result.output ?? result.result ?? result.message;
  if (value != null) return value;
  // A bare custom tool can return JSON directly. Never fall back to printing
  // a read, edit or MCP transport envelope just because no text was supplied.
  if (content == null && result.status == null && (name === "tool" || name === "mcp")) return result;
}

function errorMessage(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  const obj = record(value);
  if (!obj) return;
  const message = obj.message ?? obj.errorMessage ?? obj.error_message ?? obj.reason ?? obj.detail ?? obj.description;
  if (typeof message !== "string" || !message.trim()) return;
  const code = obj.code;
  return (typeof code === "number" || typeof code === "string") && code && !message.includes(String(code))
    ? `${code}: ${message}` : message;
}

export function toolErrorText(tool: ToolBlock, fallback: string): string {
  const out = record(tool.rawOutput);
  const result = record(out?.result) ?? out;
  let message = editRejection(tool, out) ?? errorMessage(out?.error) ?? errorMessage(result?.error) ?? errorMessage(result);
  message ??= contentText(tool.content) || contentText(result?.content ?? result?.contents) ||
    contentText(tool.rawOutput) || contentText(result?.output) || contentText(result?.text) || contentText(result?.stderr);
  if (!message) return fallback;
  if (/^\s*[\[{]/.test(message)) {
    try {
      const parsed: unknown = JSON.parse(message);
      message = errorMessage(record(parsed)?.error) ?? errorMessage(parsed) ?? JSON.stringify(safeToolOutput(parsed), null, 2);
    } catch {
      // The tool may emit plain text beginning with a bracket.
    }
  }
  return cleanText(message.replace(/^Error:\s*/i, "").trim()) || fallback;
}

// Only strip ACP's line prefixes if the whole numbered excerpt is intact.
export function readExcerpt(text: string) {
  const header = readHeader.exec(text);
  if (!header) return;
  const start = Number(header[1]);
  const lines = text.slice(header[0].length).split(/\r?\n/);
  if (lines.length !== Number(header[2]) - start + 1) return;
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*(\d+): ?/.exec(lines[i]);
    if (!match || Number(match[1]) !== start + i) return;
    lines[i] = lines[i].slice(match[0].length);
  }
  return { start, text: lines.join("\n") };
}

type Span = { t: string; s?: string; href?: string };

export function searchResults(tool: ToolBlock, name: string, cwd: string, locale: Locale, id: string) {
  const groups = new Map<string, Span[]>();
  const notes: Span[] = [];
  const input = record(tool.rawInput);
  const scope = input?.SearchPath ?? input?.SearchDirectory ?? input?.cwd;
  const root = typeof scope === "string" ? resolve(cwd, scope) : cwd;
  let hits = 0;
  function hit(path: string, line?: number, snippet?: string) {
    const file = resolve(root, path);
    const key = line ? file : dirname(file);
    let spans = groups.get(key);
    if (!spans) {
      spans = [{ t: relative(cwd, key) || ".", s: "path", href: key }];
      groups.set(key, spans);
    }
    spans.push({ t: "\n  " }, { t: line ? String(line) : relative(key, file), href: line ? `${file}#L${line}` : file });
    if (snippet) spans.push({ t: `  ${snippet}` });
    hits++;
  }

  function parse(text: string) {
    const lines = text.split(/\r?\n/);
    let owner: string | undefined;
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i];
      if (!row.trim()) continue;
      const detail = owner && /^\s*L?(\d+):(.*)$/.exec(row);
      const match = /^(.+?):L?(\d+):(.*)$/.exec(row);
      if (owner && detail) hit(owner, Number(detail[1]), detail[2]);
      else if (match && !match[1].includes("://")) hit(match[1], Number(match[2]), match[3]);
      else if (/^(?:Found |Showing |Total |Results |Truncated|\.\.\.)/i.test(row)) notes.push({ t: `${row}\n` });
      else if (/^\S.*:$/.test(row) && !row.includes("://") && /^\s*L?\d+:/.test(lines[i + 1] ?? "")) {
        owner = row.slice(0, -1);
      } else if (!/[:<>]/.test(row) && (/[/.\\]/.test(row) || (name !== "grep" && !/\s/.test(row)))) {
        hit(row.trim());
      } else return false;
    }
    return true;
  }

  if (tool.content.length) {
    for (const part of tool.content) {
      if (part.type !== "content" || part.content.type !== "text" || !part.content.text || !parse(part.content.text)) return;
    }
  } else if (typeof tool.rawOutput === "string") {
    if (!parse(tool.rawOutput)) return;
  } else {
    const raw = record(tool.rawOutput);
    const rows = raw?.matches ?? raw?.results ?? raw?.files ?? tool.rawOutput ?? tool.locations;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (typeof row === "string") {
        if (!parse(row)) return;
      } else {
        const item = record(row);
        const path = item?.path ?? item?.file;
        if (typeof path !== "string") return;
        const line = item?.lineNumber ?? item?.line;
        const text = item?.text ?? item?.snippet ?? item?.match;
        hit(path, typeof line === "number" ? line : undefined, typeof text === "string" ? text : undefined);
      }
    }
  }
  if (!hits) return;
  const nodes: TspNode[] = [];
  for (const spans of groups.values()) {
    const key = `hits.${nodes.length}`;
    const base = `${id}.${key}`;
    nodes.push(name === "find" ? { id: base, k: "col", p: { key, role: "omp.tool.find.hit", gap: "xs" },
      c: [{ id: `${base}.path`, k: "text", p: { key: "path", spans, wrap: "word" } }],
    } : { id: base, k: "text", p: {
      key, role: name === "grep" ? "omp.tool.search.file" : "omp.tool.files", spans,
    } });
  }
  if (notes.length) nodes.push({ id: `${id}.notes`, k: "text", p: {
    key: "notes", role: "omp.tool.stats", spans: notes, tone: "muted",
  } });
  return { nodes, summary: t(locale, name === "grep" ? "transcript.tool.hits" : "transcript.tool.files", { count: hits }) };
}

export function webResults(output: unknown, id: string, cwd: string, markdownSupported = true): TspNode[] | undefined {
  const raw = record(output);
  const rows = raw?.results ?? raw?.sources ?? (Array.isArray(output) ? output : [output]);
  if (!Array.isArray(rows)) return;
  const nodes: TspNode[] = [];
  function markdown(text: string) {
    const key = `md.${nodes.length}`;
    nodes.push({ id: `${id}.${key}`, k: markdownSupported ? "md" : "text", p: {
      key, role: "omp.tool.excerpt", text, ...(markdownSupported ? { cwd } : {}),
    } });
  }
  if (typeof raw?.answer === "string") markdown(raw.answer);
  if (raw?.sources && typeof raw.content === "string") markdown(raw.content);
  for (const row of rows) {
    if (typeof row === "string") {
      markdown(row);
      continue;
    }
    const item = record(row);
    const url = item?.url ?? item?.link ?? item?.href;
    const body = item?.markdown ?? item?.snippet ?? item?.content ?? item?.text ?? item?.description;
    if (typeof url === "string" && /^https?:\/\//i.test(url)) {
      const key = `source.${nodes.length}`;
      const title = typeof item?.title === "string" ? item.title : url;
      nodes.push({ id: `${id}.${key}`, k: "text", p: {
        key, role: "omp.tool.source", spans: [{ t: title, href: url }], lines: 2, truncate: "end",
      } });
    } else if (typeof body !== "string") return;
    if (typeof body === "string") markdown(body);
  }
  return nodes.length ? nodes : undefined;
}

export function jsonResult(value: unknown, id: string, key: string, native?: boolean): TspNode {
  if (typeof value === "string" && /^\s*[\[{]/.test(value)) {
    try {
      value = JSON.parse(value);
    } catch {
      // MCP text can also be Markdown or incomplete streamed JSON.
    }
  }
  value = safeToolOutput(value);
  if (native && value && typeof value === "object") return { id, k: "json", p: { key, value, open: 1 } };
  if (typeof value === "string") return { id, k: "code", p: { key, text: value } };
  return { id, k: "code", p: { key, text: JSON.stringify(value, null, 2), lang: "json" } };
}
