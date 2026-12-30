import { runBash, type BashSnapshot } from "../tools/bash.ts";
import type { ToolBlock } from "../ui/transcript.ts";

export const bashDefinition = {
  name: "omp_bash",
  description: "Run a non-interactive Bash command on the host from the workspace root, outside the agy sandbox. Requires approval unless YOLO is active. Use for tests, builds and Git, not file lookup or editing. Output is bounded; background jobs are managed by the user in /jobs. Never retry a denied command elsewhere.",
  inputSchema: {
    type: "object", required: ["command"], additionalProperties: false,
    properties: {
      command: { type: "string", minLength: 1, maxLength: 16000 },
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
  if (!value || typeof value !== "object") return;
  const { command, background = false, timeout = background ? 3600 : 120 } = value as Record<string, unknown>;
  // Never approve a different command from the one visible on the permission card.
  if (typeof command !== "string" || !command.trim() || command.length > 16000 ||
      /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(command) ||
      typeof background !== "boolean" || typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 3600) return;
  return { command, background, timeout };
}

function same(a: BashRequest, b: BashRequest | undefined) {
  return a.command === b?.command && a.background === b.background && a.timeout === b.timeout;
}

// ACP and MCP have unrelated request IDs. Bind only a unique, still-live ACP invocation
// in this turn, consume it once, and keep background lifetimes independent of the HTTP response.
export class BashSession {
  private readonly pending = new Map<string, { tool: ToolBlock; request: BashRequest; allowed?: boolean }>();
  private readonly running = new Map<string, { stop: AbortController; done: Promise<BashSnapshot> }>();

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
    }
  }

  permission(id: string, rawInput: unknown) {
    const entry = this.pending.get(id);
    if (entry && same(entry.request, input(rawInput ?? entry.tool.rawInput))) return entry;
  }

  endTurn() { this.pending.clear(); }

  stop(id: string) { this.running.get(id)?.stop.abort(); }

  stopAll() {
    this.endTurn();
    for (const job of this.running.values()) job.stop.abort();
  }

  async drain() {
    await Promise.allSettled(Array.from(this.running.values(), job => job.done));
  }

  async call(args: Record<string, unknown>, signal: AbortSignal) {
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
    const done = runBash(command, {
      cwd: this.cwd, timeout, signal: background ? stop.signal : AbortSignal.any([signal, stop.signal]), onUpdate: publish,
    }).catch((): BashSnapshot => ({ tool: "omp_bash", status: "failed", output: "Unable to run Bash.", elapsedMs: 0 }))
      .then(publish).finally(() => this.running.delete(id));
    this.running.set(id, { stop, done });
    if (!started) return done;
    const cancel = () => stop.abort();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await started.promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
}
