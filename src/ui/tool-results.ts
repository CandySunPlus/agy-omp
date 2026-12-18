import { dirname, relative, resolve } from "node:path";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { readHeader, record } from "./tool-input.ts";
import type { ToolBlock } from "./transcript.ts";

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
    nodes.push({ id: `${id}.${key}`, k: "text", p: { key, spans } });
  }
  if (notes.length) nodes.push({ id: `${id}.notes`, k: "text", p: { key: "notes", spans: notes, tone: "muted" } });
  return { nodes, summary: t(locale, name === "grep" ? "transcript.tool.hits" : "transcript.tool.files", { count: hits }) };
}

export function webResults(output: unknown, id: string, cwd: string): TspNode[] | undefined {
  const raw = record(output);
  const rows = raw?.results ?? raw?.sources ?? (Array.isArray(output) ? output : [output]);
  if (!Array.isArray(rows)) return;
  const nodes: TspNode[] = [];
  function markdown(text: string) {
    const key = `md.${nodes.length}`;
    nodes.push({ id: `${id}.${key}`, k: "md", p: { key, text, cwd } });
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
      nodes.push({ id: `${id}.${key}`, k: "text", p: { key, spans: [{ t: title, href: url }] } });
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
  if (native && value && typeof value === "object") return { id, k: "json", p: { key, value, open: 1 } };
  if (typeof value === "string") return { id, k: "code", p: { key, text: value } };
  return { id, k: "code", p: { key, text: JSON.stringify(value, null, 2), lang: "json" } };
}
