import { randomUUID } from "node:crypto";
import { bashPage, runBash, type BashSnapshot } from "../tools/bash.ts";
import type { ToolBlock } from "../ui/transcript.ts";

export const bashDefinition = {
  name: "omp_bash",
  description: "Run a non-interactive Bash command on the host from the workspace root, outside the agy sandbox. Requires approval unless YOLO is active. Use for tests, builds and Git, not file lookup or editing. Output is limited to 8400 JSON bytes per page. Use the head/tail preview. Only if needed, pass next.cursor alone this turn to read the omitted middle in order; do not rerun. Pages replace output[omitted.start:omitted.end] (UTF-16, end exclusive). If incomplete, only a preview was retained. Background jobs are managed by the user in /jobs. Never retry a denied command elsewhere.",
  inputSchema: {
    type: "object", additionalProperties: false,
    properties: {
      command: { type: "string", minLength: 1, maxLength: 16000, description: "Required unless reading a cursor." },
      cursor: { type: "string", description: "Pass next.cursor alone, without command, timeout or background." },
      timeout: { type: "integer", minimum: 1, maximum: 3600, description: "Seconds until termination (default 120, or 3600 in background)." },
      background: { type: "boolean", description: "Return after launch and keep running in this session. Do not append &." },
    },
  },
} as const;

export interface BashHost {
  approve(tool: ToolBlock, request: BashRequest, signal: AbortSignal): Promise<boolean>;
  update(tool: ToolBlock, snapshot: BashSnapshot): void;
}

export interface BashRequest { command: string; background: boolean; timeout: number }
function input(value: unknown): BashRequest | undefined {
  if (!value || typeof value !== "object" || "cursor" in value) return;
  const { command, background = false, timeout = background ? 3600 : 120 } = value as Record<string, unknown>;
  // Never approve a different command from the one visible on the permission card.
  if (typeof command !== "string" || !command.trim() || command.length > 16000 ||
      /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(command) ||
      typeof background !== "boolean" || typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 3600) return;
  return { command, background, timeout };
}

function pageCursor(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || !("cursor" in value) || typeof value.cursor !== "string") return;
  // agy adds a display summary even when the model supplies only a cursor.
  for (const key in value) {
    if (key !== "cursor" && !(key === "toolSummary" && "toolSummary" in value && typeof value.toolSummary === "string")) return;
  }
  return value.cursor;
}

// Each retained output is bounded by capture. Keep one single-use cursor per
// output and evict the least recently read stream when the turn gets busy.
const MAX_STREAMS = 8;
type Stream = { owner: string; text: string; offset: number; tool?: ToolBlock };

function same(a: BashRequest, b: BashRequest | undefined) {
  return a.command === b?.command && a.background === b.background && a.timeout === b.timeout;
}

// ACP and MCP have unrelated request IDs. Bind only a unique, still-live ACP invocation
// in this turn, consume it once, and keep background lifetimes independent of the HTTP response.
export class BashSession {
  private readonly pending = new Map<string, { tool: ToolBlock; request: BashRequest; allowed?: boolean }>();
  private readonly running = new Map<string, { stop: AbortController; done: Promise<BashSnapshot> }>();
  private readonly streams = new Map<string, Stream>();

  constructor(private readonly cwd: string, private readonly host: BashHost) {}

  observe(tool: ToolBlock, start: boolean) {
    const id = tool.toolCallId;
    if (tool.status !== "in_progress" && tool.status !== "pending") {
      this.pending.delete(id);
      return;
    }
    if (start && tool.name === "mcp_omp_omp_bash" && !this.running.has(id)) {
      const request = input(tool.rawInput);
      if (request) this.pending.set(id, { tool, request });
      const cursor = pageCursor(tool.rawInput);
      const stream = cursor && this.streams.get(cursor);
      if (stream) stream.tool = tool;
    }
  }

  permission(id: string, rawInput: unknown) {
    const entry = this.pending.get(id);
    if (entry && same(entry.request, input(rawInput ?? entry.tool.rawInput))) return entry;
  }

  isPage(id: string, rawInput: unknown): boolean {
    for (const [cursor, { tool }] of this.streams) {
      if (tool?.toolCallId === id && (tool.status === "pending" || tool.status === "in_progress") &&
          pageCursor(tool.rawInput) === cursor && pageCursor(rawInput ?? tool.rawInput) === cursor) return true;
    }
    return false;
  }

  endTurn() {
    this.pending.clear();
    this.streams.clear();
  }

  private save(owner: string, text: string, offset: number) {
    if (this.streams.size >= MAX_STREAMS) this.streams.delete(this.streams.keys().next().value!);
    const cursor = randomUUID();
    this.streams.set(cursor, { owner, text, offset });
    return { cursor };
  }

  private read(args: Record<string, unknown>, owner: string) {
    const cursor = pageCursor(args);
    if (!cursor) throw new Error("Pass next.cursor alone, without command, timeout or background.");
    const stream = this.streams.get(cursor);
    if (!stream || stream.owner !== owner) throw new Error("Invalid or expired Bash cursor.");
    const { output, nextOffset } = bashPage(stream.text, stream.offset);
    this.streams.delete(cursor);
    const next = nextOffset === undefined ? undefined : this.save(owner, stream.text, nextOffset);
    return { tool: "omp_bash", output, next };
  }

  stop(id: string) { this.running.get(id)?.stop.abort(); }

  stopAll() {
    this.endTurn();
    for (const job of this.running.values()) job.stop.abort();
  }

  async drain() {
    await Promise.allSettled(Array.from(this.running.values(), job => job.done));
  }

  async call(args: Record<string, unknown>, signal: AbortSignal, owner: string) {
    if ("cursor" in args) return this.read(args, owner);
    const request = input(args);
    if (!request) throw new Error("Expected a visible Bash command and a timeout of 1–3600 seconds.");
    let match;
    for (const entry of this.pending.values()) {
      if (!same(request, entry.request)) continue;
      if (match) throw new Error("Ambiguous concurrent Bash calls; run commands separately.");
      match = entry;
    }
    if (!match || !same(request, input(match.tool.rawInput)) || match.allowed === false) {
      throw new Error("No matching active Bash call. Do not retry via another tool.");
    }
    const { tool } = match;
    const id = tool.toolCallId;
    this.pending.delete(id);
    if (this.running.size >= 8) throw new Error("Too many running commands; check /jobs.");
    if (!match.allowed && !await this.host.approve(tool, request, signal)) {
      throw new Error("Host Bash denied. Do not retry via another tool.");
    }
    signal.throwIfAborted();
    if (tool.status !== "in_progress" || !same(request, input(tool.rawInput))) throw new Error("Bash call changed or ended.");

    const { command, background, timeout } = request;
    const stop = new AbortController();
    const started = background ? Promise.withResolvers<BashSnapshot>() : undefined;
    const publish = (state: BashSnapshot) => {
      const snapshot = background ? { ...state, jobId: id } : state;
      this.host.update(tool, snapshot);
      started?.resolve(snapshot);
      return snapshot;
    };
    let overflow: { middle: string; omitted: { start: number; end: number } } | undefined;
    const done = runBash(command, {
      cwd: this.cwd, timeout, signal: background ? stop.signal : AbortSignal.any([signal, stop.signal]), onUpdate: publish,
      onOverflow: background ? undefined : (middle, omitted) => { overflow = { middle, omitted }; },
    }).catch((): BashSnapshot => ({ tool: "omp_bash", status: "failed", output: "Unable to run Bash.", elapsedMs: 0 }))
      .then(publish).finally(() => this.running.delete(id));
    this.running.set(id, { stop, done });
    if (!started) {
      const snapshot = await done;
      if (!overflow || signal.aborted || stop.signal.aborted) return snapshot;
      return { ...snapshot, omitted: overflow.omitted, next: this.save(owner, overflow.middle, 0) };
    }
    const cancel = () => stop.abort();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await started.promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
}
