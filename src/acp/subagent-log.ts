import type { Stats } from "node:fs";
import { open } from "node:fs/promises";
import { win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import type { SubagentView } from "./subagents.ts";

const MAX_ACTIVITIES = 64;
const MAX_LINE = 2 * 1024 * 1024;
const CHUNK_SIZE = 64 * 1024;
const OVERLAP = 128;

function toolFilename(path: unknown): string {
  if (typeof path !== "string" || path.length > 4096) return "";
  // CLI versions may encode each tool argument as a JSON string inside args.
  if (path.startsWith('"')) {
    try {
      path = JSON.parse(path);
    } catch (error) {
      if (error instanceof SyntaxError) return "";
      throw error;
    }
    if (typeof path !== "string") return "";
  }
  // win32.basename accepts both path separators.
  return win32.basename(path).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim();
}

class Transcript {
  model?: string;
  startedAt?: number;
  endedAt?: number;
  inputTokens = 0;
  outputTokens = 0;
  private toolCount = 0;
  private activities: { label: string; at?: number }[] = [];
  private timeline?: string;
  private decoder = new StringDecoder("utf8");
  private partial: string | null = "";

  consume(bytes: Buffer): void {
    const text = this.decoder.write(bytes);
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf("\n", start);
      const end = newline === -1 ? text.length : newline;
      // Discard oversized records through their delimiter, even across polls.
      if (this.partial !== null) {
        if (this.partial.length + end - start > MAX_LINE) this.partial = null;
        else this.partial += text.slice(start, end);
      }
      if (newline === -1) break;
      if (this.partial) this.record(this.partial);
      this.partial = "";
      start = newline + 1;
    }
  }

  private record(line: string): void {
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    if (typeof row?.type !== "string") return;
    let at: number | undefined;
    if (typeof row.created_at === "string") {
      const time = Date.parse(row.created_at);
      if (Number.isFinite(time)) {
        at = time;
        if (this.startedAt === undefined || time < this.startedAt) {
          this.startedAt = time;
          this.timeline = undefined;
        }
        this.endedAt = Math.max(this.endedAt ?? time, time);
      }
    }
    if (row.type !== "PLANNER_RESPONSE") return;
    if (row.model !== this.model && typeof row.model === "string" &&
        /^[\w./:-]{1,128}$/.test(row.model) && !detectSecretsInText(row.model).length) {
      this.model = row.model;
    }
    if (Number.isSafeInteger(row.input_tokens) && row.input_tokens > 0) this.inputTokens += row.input_tokens;
    if (Number.isSafeInteger(row.output_tokens) && row.output_tokens > 0) this.outputTokens += row.output_tokens;
    if (!Array.isArray(row.tool_calls)) return;
    for (const call of row.tool_calls) {
      if (typeof call?.name !== "string" || !/^[\w.:-]{1,80}$/.test(call.name)) continue;
      const file = toolFilename(call.args?.Path);
      const label = file ? `${call.name} ${file}` : call.name;
      if (this.activities.length === MAX_ACTIVITIES) this.activities.shift();
      this.activities.push({ label: redactSecretsInText(label, detectSecretsInText(label)).slice(0, 120), at });
      this.toolCount++;
      this.timeline = undefined;
    }
  }

  publish(view: SubagentView): boolean {
    if (view.state === "stopped" || view.state === "failed") return false;
    const start = this.startedAt;
    if (!this.timeline && this.activities.length) {
      this.timeline = this.activities.map(({ label, at }) =>
        start !== undefined && at !== undefined ? `+${Math.floor((at - start) / 1000)}s  ${label}` : label,
      ).join("\n");
    }
    const toolsChanged = view.timeline !== this.timeline || (view.toolCount ?? 0) !== this.toolCount;
    if (!toolsChanged && view.inputTokens === this.inputTokens && view.outputTokens === this.outputTokens &&
        view.model === this.model && view.startedAt === this.startedAt && view.endedAt === this.endedAt) return false;
    if (toolsChanged) {
      view.activities = this.activities.map(activity => activity.label);
      view.timeline = this.timeline;
      view.toolCount = this.toolCount;
    }
    view.inputTokens = this.inputTokens;
    view.outputTokens = this.outputTokens;
    view.model = this.model;
    view.startedAt = this.startedAt;
    view.endedAt = this.endedAt;
    return true;
  }
}

export class SubagentLog {
  private previous?: Stats;
  private readonly tail = Buffer.alloc(OVERLAP);
  private transcript?: Transcript;

  constructor(private readonly path: string) {}

  async refresh(view: SubagentView): Promise<boolean> {
    let file;
    try {
      file = await open(this.path, "r");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw error;
    }
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return false;
      const prev = this.previous;
      const sameFile = prev && prev.dev === stat.dev && prev.ino === stat.ino;
      if (sameFile && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs && prev.ctimeMs === stat.ctimeMs) {
        return false;
      }
      // Invalidate the cursor until the whole snapshot has been consumed. A short
      // read (concurrent truncate) must not leave a partially updated view.
      this.previous = undefined;
      let pos = sameFile && stat.size > prev.size ? prev.size : 0;
      // Read a small overlap in case the writer truncated and regrew the same inode.
      const overlap = Math.min(OVERLAP, pos);
      const buffer = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(overlap, stat.size - pos)));
      if (overlap) {
        const { bytesRead } = await file.read(buffer, 0, overlap, pos - overlap);
        if (bytesRead !== overlap) return false;
        if (!buffer.subarray(0, overlap).equals(this.tail.subarray(0, overlap))) pos = 0;
      }
      const transcript = pos && this.transcript ? this.transcript : new Transcript();
      while (pos < stat.size) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - pos), pos);
        if (!bytesRead) return false;
        transcript.consume(buffer.subarray(0, bytesRead));
        const retained = Math.min(pos, Math.max(0, OVERLAP - bytesRead));
        if (retained) this.tail.copyWithin(0, Math.min(pos, OVERLAP) - retained, Math.min(pos, OVERLAP));
        buffer.copy(this.tail, retained, Math.max(0, bytesRead - OVERLAP), bytesRead);
        pos += bytesRead;
      }
      this.previous = stat;
      this.transcript = transcript;
      return transcript.publish(view);
    } finally {
      await file.close();
    }
  }
}
