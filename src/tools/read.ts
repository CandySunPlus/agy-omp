import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { detectSecretsInText } from "../editor/secrets.ts";
import { fitsTool, MAX_TOOL_BYTES, type Tool, type ToolResult, workspacePath } from "./contract.ts";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_LINES = 500;

function lineNumber(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("Line and column numbers must be positive integers");
  }
  return value;
}

async function readText(path: string, signal: AbortSignal): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Expected a regular file");
    if (stat.size > MAX_FILE_BYTES) throw new Error("File exceeds the 8 MiB read limit");
    // Bound the read even if a writer appends after stat().
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("File size changed during read");
    signal.throwIfAborted();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset));
    if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) throw new Error("Cannot read binary files");
    // Check before slicing: a range may only contain the body of a private key.
    if (detectSecretsInText(text).length) throw new Error("File contains potential credentials");
    return text.replace(/\r\n?/g, "\n");
  } finally {
    await file.close();
  }
}

type Page = ToolResult<"omp_read">;

// Try the entire range first. Only search shorter prefixes if the actual
// JSON (including the path, escaping, and next cursor) doesn't fit.
function largestPage(limit: number, page: (count: number) => Page | undefined): Page | undefined {
  let best: Page | undefined;
  let low = 1;
  let high = limit;
  let count = high;
  while (low <= high) {
    const result = page(count);
    if (result && fitsTool("omp_read", result)) {
      best = result;
      low = count + 1;
    } else {
      high = count - 1;
    }
    count = Math.floor((low + high) / 2);
  }
  return best;
}

function splitsPair(source: string, index: number): boolean {
  const unit = source.charCodeAt(index);
  return unit >= 0xdc00 && unit <= 0xdfff;
}

function excerpt(source: string, path: string, start: number, last: number, column: number): Page {
  let totalLines = 0;
  let from = 0;
  const stops: number[] = [];
  // Count the whole file, retaining only line boundaries in this window.
  for (let pos = 0; pos < source.length;) {
    const newline = source.indexOf("\n", pos);
    const stop = newline === -1 ? source.length : newline;
    totalLines++;
    if (totalLines === start) {
      from = pos + column - 1;
      if (column > 1 && (from >= stop || splitsPair(source, from))) throw new Error("Invalid column on start line");
    }
    if (totalLines >= start && totalLines <= last && stops.length < MAX_LINES) stops.push(stop);
    pos = stop + 1;
  }
  if (start > Math.max(1, totalLines)) throw new Error(`Start exceeds file length (${totalLines} lines)`);
  if (!totalLines) {
    if (column > 1) throw new Error("Invalid column on start line");
    return { text: "", details: { path, start, end: 0, totalLines, truncated: false } };
  }

  const complete = largestPage(stops.length, count => {
    const to = stops[count - 1]!;
    if (to - from > MAX_TOOL_BYTES) return;
    const end = start + count - 1;
    const truncated = end < Math.min(last, totalLines);
    const details: Page["details"] = { path, start, end, totalLines, truncated };
    // A caller merges next into the original args, including any old column.
    if (truncated) details.next = column === 1 ? { start: end + 1 } : { start: end + 1, column: 1 };
    return { text: source.slice(from, to), details };
  });
  if (complete) return complete;

  // Only split if even the first line cannot fit. Never serialize a huge
  // line or cut a UTF-16 surrogate pair in half.
  const partial = largestPage(Math.min(MAX_TOOL_BYTES, stops[0]! - from - 1), count => {
    const to = from + count;
    const cut = splitsPair(source, to) ? to - 1 : to;
    const next = { start, column: column + cut - from };
    return {
      text: source.slice(from, cut),
      details: { path, start, end: start, totalLines, truncated: true, next },
    };
  });
  if (!partial?.text) throw new Error("Read result cannot fit the response limit");
  return partial;
}

export const readTool: Tool<"omp_read"> = {
  name: "omp_read",
  description: "Read a workspace UTF-8 file by inclusive 1-based lines. Up to 500 lines per page; merge next into the original args until absent, keeping end. Only oversized lines split across pages. File limit 8 MiB; symlinks and credentials blocked.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      start: { type: "integer", minimum: 1 },
      end: { type: "integer", minimum: 1, description: "Last line requested, inclusive; defaults to EOF." },
      column: { type: "integer", minimum: 1, description: "1-based UTF-16 column on start only. Omit initially; use next.column to resume." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async run(args, { cwd, signal }) {
    signal.throwIfAborted();
    const start = lineNumber(args.start, 1);
    const end = lineNumber(args.end, Number.MAX_SAFE_INTEGER);
    const column = lineNumber(args.column, 1);
    if (end < start) throw new Error("End must not precede start");
    const { target, rel } = await workspacePath(cwd, args.path, "file");
    return excerpt(await readText(target, signal), rel, start, end, column);
  },
};
