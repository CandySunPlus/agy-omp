import type { DraftView } from "../acp/draft-stream.ts";
import type { DraftFile } from "../tools/draft-contract.ts";
import type { TspNode } from "../tsp/types.ts";
import type { DiffHunk } from "./diff-util.ts";
import type { TranscriptContext } from "./transcript.ts";

function flags(file: DraftFile): string {
  const line = file.line == null ? "" : `:${file.line}`;
  const eol = file.eol ? ` · ${file.eol.toUpperCase()}` : "";
  const final = file.finalNewline == null ? "" : ` · finalNewline=${file.finalNewline}`;
  return line + eol + final;
}

// Keep the growing tail in view without re-splitting the entire stream every tick.
// Never use this window for approval or the saved transcript.
function tail(text: string, lines: number): string {
  // DraftStream already removed the marker separator. A trailing LF here
  // represents a real blank line and takes one slot even before the next chunk.
  let start = text.length + 1;
  for (let i = 0; i < lines && start; i++) {
    start = start > 1 ? text.lastIndexOf("\n", start - 2) + 1 : 0;
  }
  const prefix = start ? "…\n" : "";
  const visible = text.slice(start);
  // Apply the same per-line budget from the first chunk. Switching at the
  // total budget would suddenly collapse an already wrapped line.
  const width = Math.floor(8192 / lines);
  if (visible.length <= width) return prefix + visible;
  return prefix + visible.split("\n").map(line => {
    if (line.length <= width) return line;
    let from = line.length - width;
    const unit = line.charCodeAt(from);
    if (unit >= 0xdc00 && unit <= 0xdfff) from++;
    return "…" + line.slice(from);
  }).join("\n");
}

// A literal edit replaces one whole range. Preserve even unchanged interior
// lines and terminal blank lines; a context diff can conceal both at review.
const prepared = new WeakMap<DraftFile, DiffHunk[]>();
function hunks(file: DraftFile, limit?: number): DiffHunk[] {
  const cached = limit ? undefined : prepared.get(file);
  if (cached) return cached;
  const lines: string[] = [];
  function append(prefix: string, text: string) {
    if (!text) return;
    for (const line of (limit ? tail(text, limit) : text).split("\n")) lines.push(prefix + line);
  }
  append("-", file.before ?? "");
  append("+", file.after);
  const start = file.line ?? 1;
  const result = [{ oldStart: start, newStart: start, lines }];
  if (!limit) prepared.set(file, result);
  return result;
}

export function draftReview(view: DraftView): string {
  return view.files.map(file => {
    const header = `@@ ${view.kind.toUpperCase()} ${file.path}${flags(file)} @@`;
    // Mark additions so literal source cannot masquerade as another file header.
    const body = view.kind === "edit" ? hunks(file)[0]!.lines.join("\n") : file.after.replace(/^(?=.)/gms, "+");
    return `${header}\n${body}`;
  }).join("\n\n");
}

export function draftBody(
  base: string, view: DraftView, ctx: TranscriptContext, streaming: boolean,
  language: (path: string) => string | undefined,
): TspNode[] {
  const nodes: TspNode[] = [];
  const limit = streaming ? Math.max(3, ctx.settings.toolPreviewLines || 10) : undefined;
  // Before both sides are complete, split layout would keep re-pairing rows.
  const mode = streaming ? "unified" : ctx.settings.diffMode;
  for (const [i, file] of view.files.entries()) {
    const key = `file.${i}`;
    const lang = language(file.path);
    nodes.push({
      id: `${base}.${key}`, k: "text",
      p: { key, role: "omp.tool.edit.file", wrap: "word", spans: [
        { t: file.path, s: "path" }, { t: flags(file), s: "muted" },
      ] },
    });
    const props = { path: file.path, ...(lang ? { lang } : {}), ...(streaming ? { stream: true } : {}) };
    if (view.kind === "edit") {
      nodes.push({
        id: `${base}.diff.${i}`, k: "diff",
        p: { key: `diff.${i}`, ...props, hunks: hunks(file, limit), ...(mode !== "auto" ? { mode } : {}) },
      });
    } else {
      const text = limit ? tail(file.after, limit) : file.after;
      nodes.push({
        id: `${base}.source.${i}`, k: ctx.supportsCodeKind === false ? "text" : "code",
        p: { key: `source.${i}`, role: "omp.tool.write.source", ...props, numbers: !limit || text === file.after, text },
      });
    }
  }
  return nodes;
}
