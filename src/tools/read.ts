import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { detectSecretsInText } from "../editor/secrets.ts";
import { type Tool, workspacePath } from "./contract.ts";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_LINES = 500;
const MAX_BYTES = 32 * 1024;

function lineNumber(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error("Line numbers must be positive integers");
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

function excerpt(source: string, path: string, start: number, last: number) {
  let totalLines = 0;
  let end = start - 1;
  let truncated = false;
  let from = 0;
  let to = 0;
  // Count past the output window without allocating an array for every line.
  for (let pos = 0; pos < source.length;) {
    const newline = source.indexOf("\n", pos);
    const stop = newline === -1 ? source.length : newline;
    totalLines++;
    if (totalLines >= start && totalLines <= last && !truncated) {
      if (totalLines === start) from = pos;
      if (totalLines - start >= MAX_LINES) truncated = true;
      else {
        to = stop;
        end = totalLines;
      }
    }
    pos = stop + 1;
  }
  if (start > Math.max(1, totalLines)) throw new Error(`Start exceeds file length (${totalLines} lines)`);
  let text = source.slice(from, to);
  if (Buffer.byteLength(text) > MAX_BYTES) {
    truncated = true;
    // Buffer.write stops before an incomplete UTF-8 code point. Prefer complete lines.
    const buffer = Buffer.allocUnsafe(MAX_BYTES);
    const written = buffer.write(text);
    const boundary = buffer.lastIndexOf(10, written - 1);
    text = buffer.toString("utf8", 0, boundary < 0 ? written : boundary);
    end = start;
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) end++;
  }
  return { text, details: { path, start, end, totalLines, truncated } };
}

export const readTool: Tool = {
  name: "omp_read",
  description: "Read a workspace UTF-8 text file (including Markdown) by inclusive 1-based lines. Returns up to 500 lines or 32 KiB; file limit 8 MiB. Symlinks and credentials are blocked.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      start: { type: "integer", minimum: 1 },
      end: { type: "integer", minimum: 1 },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async run(args, { cwd, signal }) {
    signal.throwIfAborted();
    const start = lineNumber(args.start, 1);
    const end = lineNumber(args.end, Number.MAX_SAFE_INTEGER);
    if (end < start) throw new Error("End must not precede start");
    if (typeof args.path !== "string" || !args.path) throw new Error("Expected a file path");
    const file = await workspacePath(cwd, args.path, "file");
    const path = relative(await realpath(cwd), file);
    if (relative(cwd, resolve(cwd, args.path)) !== path) throw new Error("Symlinks are not allowed");
    return excerpt(await readText(file, signal), path, start, end);
  },
};
