import { Database } from "bun:sqlite";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { DEFAULT_AGY_SETTINGS_PATH } from "./agy-settings.ts";
import { SubagentLog } from "./subagent-log.ts";
import type { AcpToolCallData } from "./types.ts";

export interface SubagentEvent {
  at: number;
  kind: "tool" | "message" | "result" | "error";
  text: string;
  tool?: string;
  endedAt?: number;
  state?: "run" | "done" | "failed" | "stopped";
}

export interface SubagentView {
  id: string;
  parentId?: string;
  conversationId?: string;
  typeName?: string;
  requests?: number;
  events?: readonly SubagentEvent[];
  earlierTools?: readonly SubagentEvent[];
  followUps?: { at: number; text: string }[];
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
  parent_conversation_id: string;
  status: string;
  killed: number;
  not_fully_idle: number;
  last_modified_time: string;
}

interface Delegation {
  view: SubagentView;
  child?: Child;
}

interface Child {
  id: string;
  parent: string;
  settleAfter?: number;
  log: SubagentLog;
  lastSeen: number;
  settledAt?: string;
  reports?: SubagentEvent[];
  answers?: SubagentEvent[];
  reportsChanged?: boolean;
}

interface Inbox {
  seen: Set<string>;
  modified?: number;
}

function delegation(id: string, parentId?: string): Delegation {
  return {
    view: {
      id, parentId, role: "Agent", state: "delegated",
      inputTokens: 0, outputTokens: 0, activities: [],
    },
  };
}

// Both databases belong to agy. Missing / locked files and schema changes must
// leave the ACP delegation usable rather than interrupting the conversation.
function summaries(base: string, parent: string): Map<string, Map<string, Summary>> {
  const rows = new Map<string, Map<string, Summary>>();
  try {
    using db = new Database(join(base, "conversation_summaries.db"), { readonly: true });
    // UNION, not UNION ALL: a corrupt cycle must terminate even before the
    // descriptor checks below. No transcript is opened on this evidence alone.
    const result = db.query<Summary, [string]>(`
      WITH RECURSIVE family(id) AS (
        SELECT ?
        UNION
        SELECT conversation_id FROM conversation_summaries JOIN family ON parent_conversation_id = family.id
      )
      SELECT conversation_id, parent_conversation_id, status, killed, not_fully_idle, last_modified_time
      FROM conversation_summaries JOIN family ON parent_conversation_id = family.id
    `).all(parent);
    for (const row of result) {
      if (typeof row.conversation_id !== "string" || !uuid.test(row.conversation_id) || row.conversation_id === parent) continue;
      let siblings = rows.get(row.parent_conversation_id);
      if (!siblings) rows.set(row.parent_conversation_id, siblings = new Map());
      siblings.set(row.conversation_id, row);
    }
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
  private readonly linked = new Map<string, Delegation>();
  private readonly inboxes = new Map<string, Inbox>();
  private pending?: Promise<boolean>;
  private controller = new AbortController();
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
      entry = delegation(call.toolCallId);
      this.entries.set(call.toolCallId, entry);
      this.history.push(entry.view);
    }
    if (entry.view.state === "stopped") return entry.view;
    if (!entry.view.model && "Model" in input && input.Model !== "inherit") entry.view.model = display(input.Model);
    if (!entry.view.prompt && "Prompt" in input) entry.view.prompt = display(input.Prompt);
    if (!entry.view.typeName && "TypeName" in input) entry.view.typeName = display(input.TypeName);
    if (entry.view.role === "Agent" && "Role" in input) entry.view.role = display(input.Role) ?? "Agent";
    if (call.status === "failed") {
      entry.view.state = "failed";
      entry.view.endedAt ??= Date.now();
      const error = call.content?.find(part => part.type === "content" && part.content.type === "text");
      const text = display(error?.type === "content" && error.content.type === "text" ? error.content.text : undefined);
      entry.view.result = text ?? display(call.rawOutput);
      if (text) entry.view.events = [
        ...(entry.view.events ?? []).filter(event => event.kind !== "error"),
        { kind: "error", at: entry.view.endedAt, text, state: "failed" },
      ];
      this.stopDescendants(entry.view.id);
    }
    if (!terminal(entry.view)) this.wake();
    return entry.view;
  }

  wake(): void {
    if (this.disposed || !this.onChange || !uuid.test(this.parent)) return;
    // ACP notifications can precede the step file, first summary or a
    // resumed child's transition out of idle.
    this.retryUntil = Date.now() + 5000;
    if (!this.timer && !this.refreshing) this.schedule(0);
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(async () => {
      this.timer = undefined;
      this.refreshing = true;
      try {
        const changed = await this.refresh();
        if (this.disposed) return;
        let active = false;
        for (const view of this.history) {
          if (view.state === "running") {
            active = true;
            break;
          }
        }
        if (changed || active) this.onChange?.();
        if (!this.disposed && (active || Date.now() < this.retryUntil)) this.schedule(800);
      } finally {
        this.refreshing = false;
      }
    }, delay);
    this.timer.unref();
  }

  get all(): readonly SubagentView[] {
    return this.history;
  }

  recordFollowUp(view: SubagentView, text: string, at: number): void {
    const prompt = display(text);
    if (!this.disposed && this.entries.get(view.id)?.view === view && prompt) {
      (view.followUps ??= []).push({ at, text: prompt });
    }
  }

  // Only the explicit child prompt's public ACP response belongs here. Keep
  // it distinct from send_message, which alone updates the parent receipt.
  recordAnswer(view: SubagentView, text: string, at: number): void {
    const entry = this.entries.get(view.id);
    if (this.disposed || entry?.view !== view || !entry.child || !Number.isFinite(at)) return;
    const child = entry.child;
    const answer = display(text);
    if (!answer || answer === child.reports?.at(-1)?.text) return;
    const answers = child.answers ??= [];
    answers.push({ kind: "message", at, text: answer });
    this.publishEvents(view, child);
    this.onChange?.();
  }

  private publishEvents(view: SubagentView, child: Child): void {
    const events = view.events?.filter(event => event.kind === "tool") ?? [];
    if (child.reports) events.push(...child.reports);
    if (child.answers) events.push(...child.answers);
    view.events = events.sort((a, b) => a.at - b.at);
  }

  private async readReplies(parent: string, siblings: Map<string, Summary>, signal: AbortSignal): Promise<void> {
    let inbox = this.inboxes.get(parent);
    if (!inbox) this.inboxes.set(parent, inbox = { seen: new Set() });
    const dir = join(this.base, "brain", parent, ".system_generated", "messages");
    // While active, new message files can share a directory timestamp on
    // coarse filesystems. Only use mtime to skip settled inboxes.
    let active = Date.now() < this.retryUntil;
    if (!active) {
      for (const row of siblings.values()) {
        if (row.not_fully_idle || row.status === "CASCADE_RUN_STATUS_RUNNING") {
          active = true;
          break;
        }
      }
    }
    const modified = active ? undefined : (await stat(dir).catch(() => undefined))?.mtimeMs;
    if ((!active && (modified === undefined || modified === inbox.modified)) || signal.aborted) return;
    const names = await readdir(dir).catch(() => undefined);
    if (!names) return;
    let incomplete = false;
    for (const name of names) {
      if (signal.aborted) return;
      if (!name.endsWith(".json") || inbox.seen.has(name)) continue;
      const msg = await readRecord(join(dir, name));
      if (!msg) {
        incomplete = true;
        continue;
      }
      if (signal.aborted) return;
      if (msg.hideFromUser || msg.recipient !== parent || msg.sourceMetadata?.tool?.toolCall?.name !== "send_message") {
        inbox.seen.add(name);
        continue;
      }
      const child = this.linked.get(msg.sender)?.child;
      if (child?.parent !== parent) continue;
      inbox.seen.add(name);
      const at = typeof msg.timestamp === "string" ? Date.parse(msg.timestamp) : NaN;
      if (!Number.isFinite(at)) continue;
      const text = display(msg.content);
      if (!text) continue;
      const reports = child.reports ??= [];
      reports.push({ kind: "result", at, text });
      reports.sort((a, b) => a.at - b.at);
      child.reportsChanged = true;
    }
    inbox.modified = incomplete ? undefined : modified;
  }

  private async link(parent: string, id: string, entry: Delegation, signal: AbortSignal): Promise<boolean> {
    const root = join(this.base, "brain", parent, ".system_generated");
    const descriptor = await readRecord(join(root, "subagents", `${id}.json`));
    const { view } = entry;
    if (signal.aborted || terminal(view) || descriptor?.conversationId !== id) return false;
    if (view.parentId && terminal(this.entries.get(view.parentId)!.view)) return false;
    const metadata = descriptor.subagentDescriptor;
    if (view.role === "Agent") view.role = display(metadata?.role) ?? "Agent";
    view.typeName ??= display(metadata?.typeName);
    view.conversationId = id;
    const path = join(this.base, "brain", id, ".system_generated", "logs", "transcript.jsonl");
    entry.child = { id, parent, log: new SubagentLog(path), lastSeen: Date.now() };
    this.linked.set(id, entry);
    const inbox = this.inboxes.get(parent);
    if (inbox) inbox.modified = undefined; // Reports can predate their sender's descriptor.
    return true;
  }

  private async linkRoots(rows: Map<string, Summary>, signal: AbortSignal): Promise<boolean> {
    let steps;
    let changed = false;
    for (const [id, entry] of this.entries) {
      if (signal.aborted) break;
      if (entry.child || entry.view.state !== "delegated") continue;
      steps ??= spawnSteps(this.base, this.parent);
      const idx = steps.get(id);
      if (idx === undefined) continue;
      const output = await readFile(join(this.root, "steps", String(idx), "output.txt"), "utf8").catch(() => "");
      const child = /^Created the following subagent:\s*\{\s*"conversationId":\s*"([^"]+)"/.exec(output)?.[1];
      if (!child || !rows.has(child) || this.linked.has(child)) continue;
      if (await this.link(this.parent, child, entry, signal)) changed = true;
    }
    return changed;
  }

  refresh(): Promise<boolean> {
    if (this.disposed || !uuid.test(this.parent) || !this.entries.size) return Promise.resolve(false);
    // Only one reader may advance a log cursor. A request arriving mid-read
    // must still see delegations and writes made after that snapshot.
    if (this.pending) return this.pending.then(() => this.refresh());
    this.pending = this.poll(this.controller.signal).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async poll(signal: AbortSignal): Promise<boolean> {
    const rows = summaries(this.base, this.parent);
    const roots = rows.get(this.parent);
    let changed = roots ? await this.linkRoots(roots, signal) : false;
    const reachable = new Set([this.parent]);
    const checked = new Set<string>();
    // Map iteration visits appended descendants, in parent-before-child order.
    // Only descend via a verified edge; a stale descriptor or an unrelated
    // summary alone must never authorize reading another conversation's log.
    for (const entry of this.linked.values()) {
      if (signal.aborted) break;
      const { view } = entry;
      const child = entry.child!;
      if (terminal(view)) continue;
      const siblings = rows.get(child.parent);
      const row = siblings?.get(child.id);
      if (!siblings || !row || !reachable.has(child.parent)) {
        // A historical view may remain visible but must not be addressable
        // unless the latest index still connects it to this session.
        if (view.conversationId) {
          view.conversationId = undefined;
          changed = true;
        }
        if (view.state === "running" && Date.now() - child.lastSeen >= 5000) {
          view.state = "delegated";
          changed = true;
        }
        continue;
      }
      if (!view.conversationId) {
        view.conversationId = child.id;
        changed = true;
      }
      child.lastSeen = Date.now();
      if (!checked.has(child.parent)) {
        checked.add(child.parent);
        await this.readReplies(child.parent, siblings, signal);
        if (signal.aborted || terminal(view)) continue;
      }
      if (await this.update(view, child, row, signal)) changed = true;
      if (signal.aborted || terminal(view)) continue;
      reachable.add(child.id);
      const descendants = rows.get(child.id);
      if (!descendants) continue;
      for (const id of descendants.keys()) {
        if (signal.aborted || terminal(view)) break;
        if (this.linked.has(id)) continue;
        const nested = delegation(`child_${id}`, view.id);
        if (!await this.link(child.id, id, nested, signal)) continue;
        this.entries.set(nested.view.id, nested);
        this.history.push(nested.view);
        changed = true;
      }
    }
    return changed;
  }

  private async update(view: SubagentView, child: Child, row: Summary, signal: AbortSignal): Promise<boolean> {
    const running = row.status === "CASCADE_RUN_STATUS_RUNNING" || row.not_fully_idle;
    const reply = child.reports?.at(-1);
    const state = row.killed ? "stopped"
      : running ? "running"
      : reply ? "reported"
      : row.status === "CASCADE_RUN_STATUS_IDLE" ? "idle" : "delegated";
    if (child.settledAt === row.last_modified_time && child.settledAt !== undefined &&
        state === view.state && !child.reportsChanged) return false;
    const updated = await child.log.refresh(view, signal).catch((error: NodeJS.ErrnoException) => {
      if (error.code) return false;
      throw error;
    });
    if (signal.aborted || terminal(view)) return false;
    // The idle summary can be committed before the last transcript flush.
    // Allow a short drain, then skip idle logs until their summary changes.
    if (state === "reported" || state === "idle") {
      if (!child.settleAfter || child.settledAt !== undefined) {
        child.settleAfter = Date.now() + 2000;
        this.retryUntil = Math.max(this.retryUntil, child.settleAfter);
      }
      child.settledAt = Date.now() >= child.settleAfter ? row.last_modified_time : undefined;
    } else {
      child.settleAfter = child.settledAt = undefined;
    }
    const modified = Date.parse(row.last_modified_time);
    const ended = state === "running" || state === "delegated" ? undefined
      : Math.max(view.endedAt ?? 0, reply?.at ?? 0, modified > 0 ? modified : 0) || undefined;
    const changed = updated || child.reportsChanged || view.state !== state || view.endedAt !== ended;
    if (changed) {
      if (child.reportsChanged || (updated && (child.reports || child.answers))) {
        // The inbox flush can race the end of the addressed ACP turn.
        const answer = child.answers?.at(-1);
        if (child.reportsChanged && answer && reply && answer.at >= reply.at && answer.text === reply.text) {
          child.answers?.pop();
        }
        this.publishEvents(view, child);
        child.reportsChanged = false;
      }
      if (!running && view.events?.some(event => event.state === "run")) {
        view.events = view.events.map(event => event.state !== "run" ? event
          : { ...event, state: state === "stopped" ? "stopped" : undefined });
      }
      view.state = state;
      view.result = reply?.text;
      view.endedAt = ended;
      if (state === "stopped") this.stopDescendants(view.id);
    }
    return changed;
  }

  private stopDescendants(id: string): void {
    const stopped = new Set([id]);
    for (const view of this.history) {
      if (!view.parentId || !stopped.has(view.parentId)) continue;
      stopped.add(view.id);
      if (view.state !== "running" && view.state !== "delegated") continue;
      view.state = "stopped";
      view.endedAt = Date.now();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.controller.abort();
    clearTimeout(this.timer);
  }

  interrupt(): void {
    this.controller.abort();
    this.controller = new AbortController();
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
