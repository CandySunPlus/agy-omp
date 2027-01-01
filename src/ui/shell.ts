import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { type Locale, t } from "../i18n/index.ts";
import { escapeLength } from "../omp/utils/ansi-escape.ts";
import type { BashSnapshot } from "../tools/bash.ts";
import type { TspNode } from "../tsp/types.ts";
import { mcpCall, record } from "./tool-input.ts";
import type { ToolBlock } from "./transcript.ts";

// ACP may omit the name on replay and substitute the kind. An explicit
// foreign call always wins over a lookalike title or payload.
export function isOmpBash(tool: { name?: string | null; title?: string | null; rawInput?: unknown }): boolean {
  const name = "mcp_omp_omp_bash";
  if (tool.name !== name && !((tool.title === `Run ${name}` || tool.title === name) &&
    (!tool.name || tool.name === "tool" || tool.name === "other" || tool.name === "execute" || tool.name === "mcp"))) return false;
  const input = record(tool.rawInput);
  const server = input?.ServerName ?? input?.serverName ?? input?.server_name ?? input?.server;
  const method = input?.ToolName ?? input?.toolName ?? input?.tool_name ?? input?.mcpToolName;
  return (server == null || server === "omp") && (method == null || method === "omp_bash");
}

function isBashSnapshot(value: unknown): value is BashSnapshot {
  const data = record(value);
  return data?.tool === "omp_bash" && typeof data.output === "string" &&
    (data.status === "running" || data.status === "completed" || data.status === "failed" || data.status === "cancelled") &&
    typeof data.elapsedMs === "number" && Number.isFinite(data.elapsedMs) && data.elapsedMs >= 0 &&
    (data.exitCode === undefined || Number.isSafeInteger(data.exitCode)) &&
    (data.pid === undefined || Number.isSafeInteger(data.pid)) &&
    (data.truncated === undefined || typeof data.truncated === "boolean") &&
    (data.jobId === undefined || (typeof data.jobId === "string" && !!data.jobId && !/[\s\x00-\x1f]/.test(data.jobId)));
}

// An unfinished MCP result may already contain the complete continuation token.
const continuation = /"next"\s*:\s*\{\s*"cursor"\s*:/;

// Re-rendering history on every clock tick must not reparse the same MCP text.
const savedBash = new WeakMap<ToolBlock, { source: string; result: ShellResult }>();

function bashResult(tool: ToolBlock): ShellResult {
  const input = record(tool.rawInput);
  const args = input?.command !== undefined || input?.cursor !== undefined ? input : record(mcpCall(tool)?.args);
  const page = typeof args?.cursor === "string" && args.command === undefined;
  const raw = record(tool.rawOutput);
  const envelope = record(raw?.result) ?? raw;
  // A continuation is a read, never a process receipt, even if its output looks like one.
  if (page && envelope?.tool === "omp_bash" && typeof envelope.output === "string") {
    return { page, text: envelope.output, exitCode: undefined, exited: false };
  }
  let bash = !page && isBashSnapshot(tool.rawOutput) ? tool.rawOutput : undefined;
  let text = "";
  let body: string | undefined;
  if (!bash) {
    const content = tool.content.length ? tool.content : envelope?.content ?? envelope?.contents;
    const part = Array.isArray(content) && content.length === 1 ? record(content[0]) : undefined;
    const block = part?.type === "content" ? record(part.content) : part;
    text = block?.type === "text" && typeof block.text === "string" ? block.text
      : typeof tool.rawOutput === "string" ? tool.rawOutput : "";
    if (!text || tool.status === "pending" || tool.status === "in_progress") {
      return { page, text: page || continuation.test(text) ? "" : text, exitCode: undefined, exited: false };
    }
    const saved = savedBash.get(tool);
    if (saved?.source === text && !!saved.result.page === page) return saved.result;
    // Only a complete JSON value, never a fenced excerpt or a line of stdout.
    try {
      const parsed: unknown = JSON.parse(text);
      if (page) {
        const data = record(parsed);
        body = data?.tool === "omp_bash" && typeof data.output === "string" ? data.output : "";
      } else if (isBashSnapshot(parsed)) bash = parsed;
    } catch { /* Show non-JSON diagnostics as plain text. */ }
    if (!bash && body === undefined && continuation.test(text)) body = "";
  }
  const result = bash ? { text: bash.output, exitCode: bash.exitCode, exited: bash.status !== "running", bash }
    : { page, text: body ?? text, exitCode: undefined, exited: false };
  if (text) savedBash.set(tool, { source: text, result });
  return result;
}

const defaults = {
  view: "pseudo", layers: { color: true, inline: true, idioms: true, effects: true, unwrap: true },
  split: false, playing: false, speed: 1, expandedNodes: [],
};
const preferences = new WeakMap<ToolBlock, typeof defaults>();

/** Presentation controls only. ACP supplies no shell journal to seek, play or inspect. */
export function applyShellAction(tool: ToolBlock, value: string): boolean {
  const current = preferences.get(tool) ?? defaults;
  if (value === "view:raw" || value === "view:pseudo") {
    preferences.set(tool, { ...current, view: value.slice(5) });
  } else if (value === "split") {
    preferences.set(tool, { ...current, split: !current.split });
  } else if (value.startsWith("layer:")) {
    const key = value.slice(6) as keyof typeof defaults.layers;
    if (!Object.hasOwn(current.layers, key)) return false;
    preferences.set(tool, { ...current, layers: { ...current.layers, [key]: !current.layers[key] } });
  } else return false;
  return true;
}

interface Segment {
  text: string;
  range: [number, number];
  style?: string;
  language?: string;
}

interface Row {
  id: string;
  depth: number;
  range: [number, number];
  role: "raw" | "stmt";
  segments: Segment[];
  effects: { kind: string; glyph: string; label: string; why: string }[];
}

// Read source only. Preserve quoting, escapes and UTF-16 offsets; never evaluate expansions.
// Complex shell constructs stay verbatim rather than guessing their statement boundaries.
function shellRows(script: string, prefs: typeof defaults, raw: boolean): Row[] {
  const rows: Row[] = [];
  const { layers } = prefs;
  const literal = /<<|\$\(|`|\\\n/.test(script);
  const lines = script.split("\n");
  let offset = 0;
  for (const line of lines) {
    let segments: Segment[] = [];
    let effects: Row["effects"] = [];
    let start = offset;
    let command = true;
    let program = "";
    let inline = false;
    function flush(end: number) {
      rows.push({ id: `source:${start}`, depth: 0, range: [start, end], role: raw || literal ? "raw" : "stmt", segments, effects });
      segments = [];
      effects = [];
      start = end;
    }
    if (literal) {
      segments.push({ text: line, range: [offset, offset + line.length] });
    } else {
      const last = offset + line.trimEnd().length;
      const tokens = /\s+|#.*|&&|\|\||\d*>>?&\d+|&>>?|\d*>>?|[;|&<()]|(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\;|&<()])+|./gs;
      for (const match of line.matchAll(tokens)) {
        const word = match[0];
        // An incomplete/multiline quote makes the remaining statement boundaries ambiguous.
        if (word === "'" || word === '"') {
          let start = 0;
          return lines.map((text): Row => {
            const range: [number, number] = [start, start + text.length];
            start += text.length + 1;
            return { id: `source:${range[0]}`, depth: 0, role: "raw", range, segments: [{ text, range }], effects: [] };
          });
        }
        const lo = offset + match.index!;
        const hi = lo + word.length;
        const segment: Segment = { text: word, range: [lo, hi] };
        const chain = /^(?:;|&&|\|\||&)$/.test(word);
        let style: string | undefined;
        if (chain || word === "|" || word === "(") {
          style = "op";
          command = true;
          inline = false;
          if (!raw && layers.idioms && (word === "&&" || word === "||")) {
            const space = segments.length && !/\s$/.test(segments.at(-1)!.text) ? " " : "";
            segment.text = space + (word === "&&" ? "and" : "or");
            style = "kw";
          }
        } else if (/^\s/.test(word)) {
          if (!raw && !segments.length && start !== offset) continue;
        } else if (word.startsWith("#")) style = "comment";
        else if (/^(?:\d*>|<|\))/.test(word)) style = "op";
        else if (command && /^[a-zA-Z_]\w*=/.test(word)) style = "var";
        else if (command) {
          style = "cmd";
          program = word.split("/").at(-1)!;
          command = false;
        } else if (word.startsWith("-")) {
          style = "flag";
          inline = /^-[a-z]*[ce]$/.test(word);
        } else {
          if (/^['"]/.test(word)) style = "str";
          else if (word.startsWith("$")) style = "var";
          else if (/^\d+$/.test(word)) style = "num";
          else if (word.includes("/")) style = "path";
          if (!raw && inline && layers.inline && style === "str") {
            if (/^(?:ba|z)?sh$/.test(program) && layers.unwrap) segment.language = "bash";
            else if (/^python[\d.]*$/.test(program)) segment.language = "python";
            else if (program === "node" || program === "bun") segment.language = "javascript";
          }
          inline = false;
        }
        if (layers.effects) {
          const kind = style === "cmd" && /^(?:curl|wget|ssh)$/.test(program) ? "network"
            : style === "cmd" && program === "rm" ? "destructive"
            : style === "cmd" && program === "sudo" ? "privilege"
            : word === "&" ? "background" : /^\d*>>?$/.test(word) ? "write" : undefined;
          if (kind) effects.push({ kind, glyph: kind === "destructive" ? "!" : "↗", label: kind, why: word });
        }
        if (layers.color && style) segment.style = style;
        if (segment.language === "bash" && /^'[^']*'$/.test(word)) {
          // A single-quoted -c argument is literal. Show its inner statements without
          // claiming that any of them executed or dropping the wrapper from the source.
          segments.push({ text: "'", range: [lo, lo + 1], style: segment.style });
          const inner = shellRows(word.slice(1, -1), prefs, false);
          for (const row of inner) {
            for (const token of row.segments) {
              token.range[0] += lo + 1;
              token.range[1] += lo + 1;
              token.language = "bash";
              segments.push(token);
            }
            effects.push(...row.effects);
            if (row !== inner.at(-1)) flush(row.range[1] + lo + 1);
          }
          segments.push({ text: "'", range: [hi - 1, hi], style: segment.style });
        } else segments.push(segment);
        if (!raw && chain && hi < last) flush(hi);
      }
    }
    flush(offset + line.length);
    offset += line.length + 1;
  }
  return rows;
}

// These are hints about literal commands, never a basis for auto-approval.
// Always show the original shell source, including text the lexer cannot parse.
export function shellApprovalNotes(command: string, input: Record<string, unknown>, locale: Locale): string[] {
  const cwd = input.Cwd ?? input.cwd ?? input.WorkingDirectory ?? input.working_directory;
  const notes = typeof cwd === "string" && cwd ? [`cwd: ${shellText(cwd)}`] : [];
  if (command.length > 24000) return notes;
  const seen = new Set<string>();
  for (const row of shellRows(command, defaults, false)) {
    for (const { kind, why } of row.effects) {
      if (seen.has(kind)) continue;
      seen.add(kind);
      const label = kind === "network" ? "approval.network" : kind === "destructive" ? "approval.removal"
        : kind === "privilege" ? "approval.privilege" : kind === "write" ? "approval.redirect" : "approval.background";
      notes.push(`${why} · ${t(locale, label)}`);
    }
  }
  return notes;
}

// The same command is redrawn on clock ticks and output updates. Only its status changes.
const frames = new WeakMap<ToolBlock, {
  command: string; preferences: typeof defaults; rows: Row[]; original: Row[];
}>();

export function shellInput(id: string, tool: ToolBlock, command: string, cwd: string | undefined, native: boolean, executing: boolean): TspNode {
  const approval = tool.pendingApproval && isOmpBash(tool);
  const shared = { key: "input", role: "omp.tool.bash.command", lang: "bash", ...(!approval ? { preview: { lines: 6 } } : {}) };
  if (approval || !native || command.length > 24000) {
    return { id, k: "code", p: { ...shared, wrap: true, text: command } };
  }
  const prefs = preferences.get(tool) ?? defaults;
  let frame = frames.get(tool);
  if (!frame || frame.command !== command || frame.preferences !== prefs) {
    const raw = prefs.view === "raw";
    frame = {
      command, preferences: prefs, rows: shellRows(command, prefs, raw),
      original: !raw && prefs.split ? shellRows(command, prefs, true) : [],
    };
    frames.set(tool, frame);
  }
  return {
    id, k: "shell",
    p: {
      ...shared, ...(cwd ? { cwd: shellText(cwd) } : {}),
      presentation: {
        preferences: prefs, rows: frame.rows, original: frame.original,
        // Output belongs to the run box. There are no per-command records on ACP.
        output: "", watches: [], executing: executing && !tool.pendingApproval,
        timeline: { length: 0, cursor: 0, elapsedNs: 0, durationNs: 0 },
      },
    },
  };
}

export function shellCwd(project: string, cwd?: string): string | undefined {
  if (!cwd) return;
  const path = resolve(project, cwd);
  const local = relative(project, path);
  if (!local) return;
  if (!isAbsolute(local) && !/^\.\.(?:[\\/]|$)/.test(local)) return local;
  const home = homedir();
  return path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** Only SGR colors/styles belong in an ANSI output node. Drop OSC links/clipboard, cursor controls and C1. */
export function shellText(text: string, ansi = false): string {
  const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
  let clean = "";
  let from = 0;
  for (let match; (match = controls.exec(text));) {
    const at = match.index;
    const size = escapeLength(text, at);
    if (size) {
      controls.lastIndex = at + size;
      if (ansi && size <= 64 && /^\x1b\[[\d;:]*m$/.test(text.slice(at, at + size))) continue;
    }
    clean += text.slice(from, at);
    if (match[0] === "\r" && text[at + 1] !== "\n") clean += "\n";
    from = controls.lastIndex;
  }
  return from ? clean + text.slice(from) : text;
}

function exitNumber(value: unknown): number | undefined {
  if (typeof value === "string" && /^-?\d+$/.test(value)) value = Number(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return value;
}

export function structuredExitCode(tool: ToolBlock | undefined, raw: Record<string, unknown> | undefined) {
  return exitNumber(tool?.exitCode) ?? exitNumber(raw?.exitCode) ?? exitNumber(raw?.exit_code) ??
    exitNumber(raw?.exitStatus) ?? exitNumber(raw?.exit_status) ?? exitNumber(raw?.ExitCode);
}

// Only the leading ACP receipt can supply an exit. stdout and stderr are
// program streams, even if they contain a verbatim copy of a receipt.
const exitHeader = /^(?:Duration: [^\r\n]+\r?\n)?Command exited with code (-?\d+)\.\r?\n\r?\nCommand output:(?:\r?\n|$)/;

export interface ShellResult {
  bash?: BashSnapshot;
  page?: boolean;
  text: string;
  exitCode: number | undefined;
  /** A receipt finishes a job; a structured code alone can acknowledge dispatch. */
  exited: boolean;
}

export function shellResult(tool: ToolBlock | undefined, raw = record(tool?.rawOutput)): ShellResult {
  if (tool && isOmpBash(tool)) return bashResult(tool);
  // A bare code can be an HTTP or application code outside a shell result.
  const explicit = structuredExitCode(tool, raw) ?? exitNumber(raw?.code);
  let text = "";
  if (tool) {
    for (const part of tool.content) {
      if (part.type !== "content" || part.content.type !== "text" || !part.content.text) continue;
      text = text ? `${text}\n${part.content.text}` : part.content.text;
    }
  }
  const output = raw?.output ?? raw?.Output ?? (!tool?.media?.length && tool?.rawOutput);
  // ACP can provide an already-unwrapped display alongside the raw receipt.
  const displayed = text ? exitHeader.exec(text) : null;
  const header = displayed ?? (typeof output === "string" ? exitHeader.exec(output) : null);
  if (header) {
    const code = exitNumber(header[1]);
    if (code !== undefined && (explicit === undefined || explicit === code)) {
      if (displayed || !text) text = header.input.slice(header[0].length);
      return { text, exitCode: code, exited: true };
    }
  }
  if (!text && typeof output === "string") text = output;
  if (!text && typeof raw?.stdout === "string") text = raw.stdout;
  return { text, exitCode: explicit, exited: false };
}

export interface ShellOutput {
  bash?: BashSnapshot;
  page?: boolean;
  text: string;
  exitCode: number | undefined;
  truncated: boolean;
}

export function shellOutput(tool: ToolBlock, locale: Locale): ShellOutput {
  const raw = record(tool.rawOutput);
  const result = shellResult(tool, raw);
  let text = result.text.trimEnd();
  if (!result.bash) {
    const error = record(raw?.error)?.message ?? raw?.error;
    for (const tail of [raw?.stderr, error, !text ? raw?.message : undefined]) {
      if (typeof tail !== "string" || !tail.trim() || text.endsWith(tail.trimEnd())) continue;
      text = text ? `${text}\n${tail.trimEnd()}` : tail.trimEnd();
    }
  }
  text = shellText(text, true);
  const truncated = text.length > 24000;
  if (truncated) {
    // Never cut a surrogate pair or leave a partial SGR at either edge of the omission.
    const marker = `\n${t(locale, "transcript.truncated")}\n`;
    const head = text.slice(0, 12000).replace(/(?:\x1b(?:\[[\d;:]*)?|[\ud800-\udbff])$/, "");
    const reset = head.includes("\x1b") ? "\x1b[0m" : "";
    let split = text.length - 12000 + marker.length + reset.length;
    const before = text.slice(split - 64, split);
    if (/\x1b(?:\[[\d;:]*)?$/.test(before)) split = text.indexOf("m", split) + 1;
    text = head + reset + marker + text.slice(split).replace(/^[\udc00-\udfff]/, "");
  }
  return { text, exitCode: result.exitCode, bash: result.bash, page: result.page, truncated: truncated || (result.bash ?? raw)?.truncated === true };
}
