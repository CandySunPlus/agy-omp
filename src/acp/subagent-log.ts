import type { Stats } from "node:fs";
import { open } from "node:fs/promises";
import { win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import type { SubagentEvent, SubagentView } from "./subagents.ts";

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
  private requests = 0;
  private toolCount = 0;
  private activities: { label: string; event?: SubagentEvent; step?: number }[] = [];
  // Keep the HUD bounded. Only Agent Hub reads the older public tool labels.
  private earlier?: SubagentEvent[];
  private eventsChanged = false;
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
    // agy 1.6 emits one GENERIC step per planner tool, in call order.
    // Don't pair by arrival order: incomplete logs can omit arbitrary steps.
    if (row.type === "GENERIC" && Number.isSafeInteger(row.step_index) && at !== undefined) {
      const activity = this.activities.findLast(item => item.step === row.step_index);
      if (!activity?.event || activity.event.at > at) return;
      const event = activity.event;
      const state = row.status === "DONE" ? "done" : row.status === "FAILED" || row.status === "ERROR" ? "failed"
        : row.status === "CANCELED" || row.status === "CANCELLED" ? "stopped" : undefined;
      if (state) {
        activity.event = { ...event, endedAt: at, state };
        this.eventsChanged = true;
      }
      return;
    }
    if (row.type !== "PLANNER_RESPONSE") return;
    this.requests++;
    if (row.model !== this.model && typeof row.model === "string" &&
        /^[\w./:-]{1,128}$/.test(row.model) && !detectSecretsInText(row.model).length) {
      this.model = row.model;
    }
    if (Number.isSafeInteger(row.input_tokens) && row.input_tokens > 0) this.inputTokens += row.input_tokens;
    if (Number.isSafeInteger(row.output_tokens) && row.output_tokens > 0) this.outputTokens += row.output_tokens;
    for (const activity of this.activities) {
      activity.step = undefined;
      if (activity.event?.state === "run") {
        // A newer planner step superseded this call, but its outcome is unknown.
        activity.event = { ...activity.event, state: undefined };
        this.eventsChanged = true;
      }
    }
    if (!Array.isArray(row.tool_calls)) return;
    for (const [index, call] of row.tool_calls.entries()) {
      if (typeof call?.name !== "string" || !/^[\w.:-]{1,80}$/.test(call.name) || detectSecretsInText(call.name).length) continue;
      const file = call.name === "read_file" ? toolFilename(call.args?.Path) : "";
      const rawLabel = file ? `${call.name} ${file}` : call.name;
      const label = redactSecretsInText(rawLabel, detectSecretsInText(rawLabel)).slice(0, 120);
      const step = Number.isSafeInteger(row.step_index) && row.step_index >= 0 ? row.step_index + index + 1 : undefined;
      if (this.activities.length === MAX_ACTIVITIES) {
        const oldest = this.activities.shift()!.event;
        if (oldest) (this.earlier ??= []).push(oldest);
      }
      this.activities.push({
        label, step,
        event: at === undefined ? undefined : {
          at, kind: "tool", text: label, tool: call.name, ...(step !== undefined ? { state: "run" } : {}),
        },
      });
      this.eventsChanged = true;
      this.toolCount++;
      this.timeline = undefined;
    }
  }

  publish(view: SubagentView): boolean {
    if (view.state === "stopped" || view.state === "failed") return false;
    const start = this.startedAt;
    if (!this.timeline && this.activities.length) {
      this.timeline = this.activities.map(({ label, event }) =>
        start !== undefined && event ? `+${Math.floor((event.at - start) / 1000)}s  ${label}` : label,
      ).join("\n");
    }
    const toolsChanged = view.timeline !== this.timeline || (view.toolCount ?? 0) !== this.toolCount;
    if (!toolsChanged && !this.eventsChanged && (view.requests ?? 0) === this.requests &&
        view.inputTokens === this.inputTokens && view.outputTokens === this.outputTokens &&
        view.model === this.model && view.startedAt === this.startedAt && view.endedAt === this.endedAt) return false;
    if (toolsChanged) {
      view.activities = this.activities.map(activity => activity.label);
      view.timeline = this.timeline;
      view.toolCount = this.toolCount;
    }
    if (toolsChanged || this.eventsChanged) {
      const events: SubagentEvent[] = [];
      for (const { event } of this.activities) if (event) events.push(event);
      if (this.earlier) view.earlierTools = this.earlier;
      else delete view.earlierTools;
      view.events = events;
      this.eventsChanged = false;
    }
    view.requests = this.requests;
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

  async refresh(view: SubagentView, signal?: AbortSignal): Promise<boolean> {
    let file;
    try {
      file = await open(this.path, "r");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw error;
    }
    let snapshot: Stats;
    let transcript: Transcript;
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
      transcript = pos && this.transcript ? this.transcript : new Transcript();
      while (pos < stat.size) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - pos), pos);
        if (!bytesRead || signal?.aborted) return false;
        transcript.consume(buffer.subarray(0, bytesRead));
        const retained = Math.min(pos, Math.max(0, OVERLAP - bytesRead));
        if (retained) this.tail.copyWithin(0, Math.min(pos, OVERLAP) - retained, Math.min(pos, OVERLAP));
        buffer.copy(this.tail, retained, Math.max(0, bytesRead - OVERLAP), bytesRead);
        pos += bytesRead;
      }
      snapshot = stat;
    } finally {
      await file.close();
    }
    if (signal?.aborted) return false;
    this.previous = snapshot;
    this.transcript = transcript;
    return transcript.publish(view);
  }
}
