import { Database } from "bun:sqlite";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { DEFAULT_AGY_SETTINGS_PATH } from "./agy-settings.ts";
import { SubagentLog } from "./subagent-log.ts";
import type { AcpToolCallData } from "./types.ts";

export interface SubagentView {
  id: string;
  role: string;
  model?: string;
  prompt?: string;
  state: "delegated" | "running" | "reported" | "idle" | "stopped" | "failed";
  startedAt?: number;
  endedAt?: number;
  inputTokens: number;
  outputTokens: number;
  activities: string[];
  toolCount?: number;
  timeline?: string;
  result?: string;
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function terminal(view: SubagentView): boolean {
  return view.state === "failed" || view.state === "stopped";
}

function display(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const text = value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  if (!text) return;
  return redactSecretsInText(text, detectSecretsInText(text)).slice(0, 16000);
}

interface Summary {
  conversation_id: string;
  status: string;
  killed: number;
  not_fully_idle: number;
  last_modified_time: string;
}

interface Delegation {
  view: SubagentView;
  child?: { id: string; log: SubagentLog; lastSeen: number; settledAt?: string };
}

interface Reply {
  at: number;
  text: string;
}

// Both databases belong to agy. Missing / locked files and schema changes must
// leave the ACP delegation usable rather than interrupting the conversation.
function summaries(base: string, parent: string): Map<string, Summary> {
  const rows = new Map<string, Summary>();
  try {
    using db = new Database(join(base, "conversation_summaries.db"), { readonly: true });
    const result = db.query<Summary, [string]>(`
      SELECT conversation_id, status, killed, not_fully_idle, last_modified_time
      FROM conversation_summaries WHERE parent_conversation_id = ?
    `).all(parent);
    for (const row of result) rows.set(row.conversation_id, row);
  } catch {
    // The index may not be available yet.
  }
  return rows;
}

// Parallel siblings can share both role and spawnStepIndex. Match the exact
// ACP call ID in agy's tool metadata to the corresponding numbered output.
function spawnSteps(base: string, parent: string): Map<string, number> {
  const steps = new Map<string, number>();
  try {
    using db = new Database(join(base, "conversations", `${parent}.db`), { readonly: true });
    const rows = db.query<{ idx: number; header: Uint8Array }, []>(`
      SELECT idx, substr(metadata, 1, 160) AS header FROM steps
      WHERE instr(metadata, CAST('invoke_subagent' AS BLOB)) > 0
    `).all();
    for (const row of rows) {
      // In agy 1.6 metadata the call ID is followed by the length-delimited
      // tool name (field 2, 15 bytes). Never match an ID inside the prompt.
      const id = Buffer.from(row.header.buffer, row.header.byteOffset, row.header.byteLength)
        .toString("latin1").match(/call_[\w-]+(?=\x12\x0finvoke_subagent)/)?.[0];
      if (id) steps.set(id, row.idx);
    }
  } catch {
    // Do not guess a match by role or ordering.
  }
  return steps;
}

async function readRecord(path: string) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    // The producer may still be writing this file.
    return undefined;
  }
}

export class SubagentTracker {
  private readonly entries = new Map<string, Delegation>();
  private readonly history: SubagentView[] = [];
  private readonly seenMessages = new Set<string>();
  private readonly replies = new Map<string, Reply>();
  private readonly root: string;
  private disposed = false;
  private timer?: NodeJS.Timeout;
  private refreshing = false;
  private retryUntil = 0;

  constructor(
    readonly parent: string,
    private readonly base = dirname(DEFAULT_AGY_SETTINGS_PATH),
    private readonly onChange?: () => void,
  ) {
    this.root = join(base, "brain", parent, ".system_generated");
  }

  track(call: AcpToolCallData): SubagentView {
    const input = call.rawInput && typeof call.rawInput === "object" ? call.rawInput : {};
    let entry = this.entries.get(call.toolCallId);
    if (!entry) {
      entry = {
        view: {
          id: call.toolCallId,
          role: "Agent",
          state: "delegated",
          inputTokens: 0,
          outputTokens: 0,
          activities: [],
        },
      };
      this.entries.set(call.toolCallId, entry);
      this.history.push(entry.view);
    }
    if (entry.view.state === "stopped") return entry.view;
    if (!entry.view.model && "Model" in input && input.Model !== "inherit") entry.view.model = display(input.Model);
    if (!entry.view.prompt && "Prompt" in input) entry.view.prompt = display(input.Prompt);
    if (entry.view.role === "Agent" && "Role" in input) entry.view.role = display(input.Role) ?? "Agent";
    if (call.status === "failed") {
      entry.view.state = "failed";
      const error = call.content?.find(part => part.type === "content" && part.content.type === "text");
      entry.view.result = display(error?.type === "content" && error.content.type === "text"
        ? error.content.text : call.rawOutput);
    }
    if (!terminal(entry.view) && this.onChange && uuid.test(this.parent)) {
      // The ACP notification can precede the step file and the first summary.
      this.retryUntil = Date.now() + 5000;
      if (!this.timer && !this.refreshing) this.schedule(0);
    }
    return entry.view;
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      this.refreshing = true;
      try {
        const changed = await this.refresh();
        if (this.disposed) return;
        let active = false;
        let pending = false;
        for (const { view } of this.entries.values()) {
          if (view.state === "running") active = true;
          if (view.state === "delegated") pending = true;
        }
        if (changed || active) this.onChange?.();
        if (active || (pending && Date.now() < this.retryUntil)) this.schedule(800);
      } finally {
        this.refreshing = false;
      }
    }, delay);
    this.timer.unref();
  }

  get all(): readonly SubagentView[] {
    return this.history;
  }

  private async readReplies(): Promise<void> {
    const dir = join(this.root, "messages");
    const names = await readdir(dir).catch(() => []);
    for (const name of names) {
      if (!name.endsWith(".json") || this.seenMessages.has(name)) continue;
      const msg = await readRecord(join(dir, name));
      if (!msg) continue;
      this.seenMessages.add(name);
      if (msg.hideFromUser || msg.recipient !== this.parent || msg.sourceMetadata?.tool?.toolCall?.name !== "send_message") continue;
      const at = Date.parse(msg.timestamp);
      if (!Number.isFinite(at) || at <= (this.replies.get(msg.sender)?.at ?? 0)) continue;
      const text = display(msg.content);
      if (text) this.replies.set(msg.sender, { at, text });
    }
  }

  private async link(): Promise<void> {
    const steps = spawnSteps(this.base, this.parent);
    for (const [id, entry] of this.entries) {
      if (entry.child || entry.view.state !== "delegated") continue;
      const idx = steps.get(id);
      if (idx === undefined) continue;
      const output = await readFile(join(this.root, "steps", String(idx), "output.txt"), "utf8").catch(() => "");
      const child = /^Created the following subagent:\s*\{\s*"conversationId":\s*"([^"]+)"/.exec(output)?.[1];
      if (!child || !uuid.test(child)) continue;
      const descriptor = await readRecord(join(this.root, "subagents", `${child}.json`));
      if (descriptor?.conversationId !== child) continue;
      const path = join(this.base, "brain", child, ".system_generated", "logs", "transcript.jsonl");
      entry.child = { id: child, log: new SubagentLog(path), lastSeen: Date.now() };
    }
  }

  async refresh(): Promise<boolean> {
    if (this.disposed || !uuid.test(this.parent)) return false;
    for (const entry of this.entries.values()) {
      if (!entry.child && entry.view.state === "delegated") {
        await this.link();
        break;
      }
    }
    const rows = summaries(this.base, this.parent);
    await this.readReplies();
    let changed = false;
    for (const { view, child } of this.entries.values()) {
      if (this.disposed) break;
      if (!child || terminal(view)) continue;
      const row = rows.get(child.id);
      const reply = this.replies.get(child.id);
      if (row) child.lastSeen = Date.now();
      else if (view.state === "running" && Date.now() - child.lastSeen < 5000) continue;
      const running = row?.status === "CASCADE_RUN_STATUS_RUNNING" || row?.not_fully_idle;
      if (child.settledAt && child.settledAt === row?.last_modified_time &&
          !running && !row.killed && view.result === reply?.text) continue;
      const updated = await child.log.refresh(view).catch((error: NodeJS.ErrnoException) => {
        if (error.code) return false;
        throw error;
      });
      if (this.disposed) break;
      if (terminal(view)) continue; // Interrupted or rejected during the file read.
      const state = row?.killed ? "stopped"
        : running ? "running"
        : reply ? "reported"
        : row?.status === "CASCADE_RUN_STATUS_IDLE" ? "idle" : "delegated";
      child.settledAt = state === "reported" || state === "idle" ? row?.last_modified_time : undefined;
      const modified = row && Date.parse(row.last_modified_time);
      const ended = state === "running" ? undefined
        : Math.max(view.endedAt ?? 0, reply?.at ?? 0, modified && modified > 0 ? modified : 0) || undefined;
      if (updated || view.state !== state || view.result !== reply?.text || view.endedAt !== ended) {
        view.state = state;
        view.result = reply?.text;
        view.endedAt = ended;
        changed = true;
      }
    }
    return changed;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }

  interrupt(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.retryUntil = 0;
    for (const { view } of this.entries.values()) {
      if (view.state === "running" || view.state === "delegated") {
        view.state = "stopped";
        view.endedAt = Date.now();
      }
    }
  }
}
