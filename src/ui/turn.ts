import type { AcpPromptResult, AcpSessionUpdate, AcpTurnUsage } from "../acp/types.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { toolOutcome } from "./activity.ts";
import { buildActionButton, formatCompact, formatDuration } from "./composer.ts";
import { getToolDiff } from "./diff-util.ts";
import { fleetLive } from "./fleet.ts";
import type { ToolBlock, TranscriptContext } from "./transcript.ts";

export const QUIET_MS = 20_000;
const WARNING_MS = 30_000;
const SLOW_MS = 60_000;
const PROGRESS_MS = 30_000;

export type TurnOutcome = AcpPromptResult | { stopReason: "error"; error: string };

interface Trace {
  model: string;
  events: number;
  firstMs?: number;
  lastEvent?: string;
  longestMs: number;
  usage?: AcpTurnUsage;
}

export interface TurnSummary extends Trace {
  promptId: string;
  reason: TurnOutcome["stopReason"];
  error?: string;
  contextPct?: number;
  done: number;
  failed: number;
  stopped: number;
  files: number;
  added: number;
  removed: number;
}

export function isPendingQuestionTool(tool: ToolBlock): boolean {
  if (tool.status !== "pending" || tool.pendingApproval) return false;
  const name = tool.name.trim().toLowerCase();
  const title = tool.title.trim().toLowerCase();
  if (name === "ask_question" || title === "ask_question" || title === "run ask_question") {
    return true;
  }
  return Boolean(
    tool.rawInput &&
      typeof tool.rawInput === "object" &&
      !Array.isArray(tool.rawInput) &&
      Array.isArray((tool.rawInput as Record<string, unknown>).questions),
  );
}

/** One visible turn can have several concurrent session/prompt calls (steering). */
export class TurnTrace implements Trace {
  events = 0;
  firstMs?: number;
  lastEvent?: string;
  longestMs = 0;
  usage?: AcpTurnUsage;
  lastAt: number;
  private timer?: ReturnType<typeof setTimeout>;
  private warned = false;
  private resultId = -1;
  outcome?: TurnOutcome;
  promptId: string;
  private tools = new Set<ToolBlock>();
  directTodos = 0;
  private feedbackAt: number;
  private working = false;
  private counts?: ReturnType<typeof countActivity>;

  constructor(readonly model: string, readonly startedAt: number, promptId: string, private render: () => void) {
    this.promptId = promptId;
    this.lastAt = startedAt;
    this.feedbackAt = startedAt;
    this.schedule(QUIET_MS);
  }

  // Share one wake-up between transport silence and lack of public text. Tool
  // traffic postpones the former, never the latter. No per-delta timer churn.
  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const now = Date.now();
      const gap = now - this.lastAt;
      const progressIn = this.feedbackAt + PROGRESS_MS - now;
      if (gap >= QUIET_MS) this.warned = true;
      if (this.warned || (this.working && progressIn <= 0)) this.render();
      const next = gap < QUIET_MS ? QUIET_MS : gap < WARNING_MS ? WARNING_MS : SLOW_MS;
      const delay = Math.min(next > gap ? next - gap : Infinity, progressIn > 0 ? progressIn : Infinity);
      if (delay !== Infinity) this.schedule(delay);
    }, delay);
    this.timer.unref();
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  resume(now: number, afterApproval = false): void {
    this.lastAt = now;
    if (afterApproval) {
      this.feedbackAt = now;
      this.counts = undefined;
    }
    if (this.warned) {
      this.warned = false;
      this.dispose();
      this.schedule(QUIET_MS);
      this.render();
    }
  }

  resetFeedback(now: number): void {
    this.feedbackAt = now;
    this.working = false;
  }

  progress(now: number) {
    if (!this.working || now - this.feedbackAt < PROGRESS_MS) return;
    return this.counts ??= countActivity(this.tools);
  }

  observe(update: AcpSessionUpdate, now: number): void {
    switch (update.sessionUpdate) {
      case "usage_update":
        // These are snapshots, including the final prompt result, never deltas.
        this.usage = update._meta?.antigravity?.turnUsage ?? this.usage;
        return;
      case "agent_message_chunk":
        if (update.content.type === "text" && !update.content.text) return;
        if (update.content.type !== "text" || update.content.text?.trim()) this.resetFeedback(now);
        break;
      case "agent_thought_chunk":
        if (update.content.type === "text" && !update.content.text) return;
        this.working = true;
        break;
      case "tool_call": case "tool_call_update": case "plan":
        this.working = true;
        break;
      case "compaction_update": case "compaction_summary_chunk": case "notice":
        break;
      default: return;
    }
    this.events++;
    this.firstMs ??= now - this.startedAt;
    this.longestMs = Math.max(this.longestMs, now - this.lastAt);
    this.lastEvent = update.sessionUpdate;
    this.resume(now);
  }

  track(tool: ToolBlock): void {
    this.tools.add(tool);
    this.counts = undefined;
  }

  runningTool(): string | undefined {
    for (const tool of this.tools) {
      if (tool.status === "pending" || tool.status === "in_progress") return tool.name;
    }
  }

  // A superseded request may report cancellation *after* its successor finished.
  record(id: number, promptId: string, outcome: TurnOutcome): void {
    if (id < this.resultId) return;
    this.resultId = id;
    this.promptId = promptId;
    this.outcome = outcome;
    if (outcome.stopReason !== "error" && outcome.usage) this.usage = outcome.usage;
  }

  finish(now: number, cancelled: boolean, contextPct?: number): TurnSummary {
    this.dispose();
    const result = this.outcome;
    const reason = cancelled ? "cancelled" : result?.stopReason ?? "end_turn";
    const paths = new Set<string>();
    let added = 0, removed = 0, done = this.directTodos, failed = 0, stopped = 0;
    for (const tool of this.tools) {
      if (reason === "end_turn" && isPendingQuestionTool(tool)) continue;
      if (tool.status === "pending" || tool.status === "in_progress") {
        tool.status = reason === "error" ? "failed" : "cancelled";
        tool.endedAt = now;
      }
      const outcome = toolOutcome(tool);
      if (outcome === "stopped") stopped++;
      else if (outcome === "failed") failed++;
      else {
        done++;
        for (const part of tool.content) {
          if (part.type !== "diff") continue;
          paths.add(part.path);
          const diff = getToolDiff(part);
          added += diff.added;
          removed += diff.removed;
        }
      }
    }
    return {
      promptId: this.promptId, reason, model: this.model, events: this.events,
      error: !cancelled && result?.stopReason === "error" ? result.error : undefined,
      lastEvent: this.lastEvent, firstMs: this.firstMs,
      longestMs: Math.max(this.longestMs, now - this.lastAt), usage: this.usage, contextPct,
      files: paths.size, added, removed, done, failed, stopped,
    };
  }
}

function countActivity(tools: Set<ToolBlock>) {
  const counts = { reads: 0, edits: 0, commands: 0, other: 0, failed: 0, stopped: 0, running: 0 };
  for (const tool of tools) {
    const outcome = toolOutcome(tool);
    if (outcome !== "completed") counts[outcome]++;
    else if (tool.status !== "completed") counts.running++;
    else if (tool.kind === "read" || tool.name === "read_file") counts.reads++;
    else if (tool.kind === "edit" || tool.content.some(p => p.type === "diff")) counts.edits++;
    else if (tool.kind === "execute" || tool.name === "run_command") counts.commands++;
    else counts.other++;
  }
  return counts;
}

// A note/notice folds into Tern's work group. Keep one separate visible block
// outside transcript history, copy, retry and the model's message stream.
export function buildProgressNode(trace: TurnTrace, now: number, locale: Locale, step?: string): TspNode | undefined {
  const counts = trace.progress(now);
  if (!counts) return;
  const id = `main.progress:${trace.promptId}`;
  const parts = [];
  for (const key of ["reads", "edits", "commands", "other", "failed", "stopped", "running"] as const) {
    if (counts[key]) parts.push(t(locale, `turn.progress.${key}`, { count: counts[key] }));
  }
  const spans = [{ t: `${t(locale, "turn.progress")}  `, s: "accent strong" }];
  if (step) spans.push({ t: step, s: "strong" });
  if (parts.length) spans.push({ t: (step ? " · " : "") + parts.join(" · "), s: "muted" });
  else if (!step) spans.push({ t: t(locale, "turn.progress.waiting"), s: "muted" });
  return {
    id, k: "col", p: { key: id, role: "omp.activity", chatPart: "reply" },
    c: [{ id: `${id}.summary`, k: "text", p: { key: "summary", spans, wrap: "word" } }],
  };
}

function facts(trace: Trace, locale: Locale, showUsage: boolean): string {
  const parts = [trace.model, t(locale, "turn.events", { count: trace.events })];
  if (trace.firstMs !== undefined) parts.push(t(locale, "turn.first", { time: formatDuration(trace.firstMs) }));
  if (trace.lastEvent) parts.push(t(locale, "turn.last", { event: trace.lastEvent }));
  if (trace.longestMs >= WARNING_MS) parts.push(t(locale, "turn.pause", { time: formatDuration(trace.longestMs) }));
  const lines = [parts.join(" · ")];
  const u = trace.usage;
  if (u && showUsage) {
    const counters = [
      ["input", u.inputTokens], ["output", u.outputTokens], ["thought", u.thoughtTokens],
      ["cachedRead", u.cachedReadTokens], ["cachedWrite", u.cachedWriteTokens],
    ] as const;
    const tokens = counters.flatMap(([name, count]) => count == null ? [] : [`${t(locale, `turn.${name}`)} ${count}`]);
    if (u.totalTokens != null) tokens.push(`${u.totalTokens} tok`);
    if (tokens.length) lines.push(tokens.join(" · "));
  }
  return lines.join("\n");
}

export function requestReport(trace: TurnTrace, now: number, locale: Locale, showUsage: boolean): string {
  // Deliberately exclude prompt, arguments, stdout, error bodies and workspace paths.
  return `${formatDuration(now - trace.startedAt)} · ${t(locale, "turn.quiet")} ${formatDuration(now - trace.lastAt)}\n${facts(trace, locale, showUsage)}`;
}

function button(ctx: TranscriptContext, id: string, key: string, label: string, act: string): TspNode {
  return buildActionButton({ id: `${id}.${key}`, key, label, act, supportsButtonKind: ctx.supportsButtonKind });
}

export function buildWaitingNode(trace: TurnTrace, ctx: TranscriptContext, locale: Locale): TspNode | undefined {
  const gap = ctx.now - trace.lastAt;
  if (gap < QUIET_MS) return;
  const id = `main.wait:${trace.promptId}`;
  const tone = gap >= WARNING_MS ? "warning" : "muted";
  const tool = trace.runningTool();
  const label = tool ? t(locale, "turn.tool", { tool }) : t(locale, trace.events ? "turn.quiet" : "turn.initial");
  const head: TspNode = {
    id: `${id}.head`, k: "row", p: { key: "head", role: "omp.marker.request", gap: "xs", align: "center" }, c: [
      { id: `${id}.spin`, k: "spinner", p: { key: "spin", role: "omp.assistant.request.spin", style: "orbit", tone } },
      { id: `${id}.label`, k: "text", p: { key: "label", text: label, tone } },
      { id: `${id}.age`, k: "elapsed", p: { key: "age", age: gap, format: "short" } },
    ],
  };
  return {
    id, k: ctx.supportsSectionKind ? "section" : "col",
    p: { key: id, role: "omp.assistant.request", ...(ctx.supportsSectionKind ? { head: head.id, collapsible: true, collapsed: gap < WARNING_MS } : {}) },
    c: [head,
      ...(ctx.subagents?.filter(fleetLive).map(agent => ({
        id: `${id}.agent.${agent.id}`, k: "text", p: {
          role: "omp.wait.agent", truncate: "end", text: `${agent.role} · ${t(locale, `subagent.${agent.state}`)}`,
          actions: { click: `fleet.thread=${agent.id}` },
        },
      })) ?? []),
      { id: `${id}.details`, k: "text", p: { key: "details", tone: "muted", text: facts(trace, locale, ctx.settings.showUsage) } },
      { id: `${id}.actions`, k: "row", p: { key: "actions", role: "omp.assistant.request.actions", wrap: true, gap: "xs" }, c: [
        button(ctx, id, "logs", t(locale, "sessionInfo.btn.logs"), "session-open-logs"),
        button(ctx, id, "copy", t(locale, "turn.copyReport"), "copy-request"),
        button(ctx, id, "stop", t(locale, "common.stop"), "cancel-turn"),
        button(ctx, id, "retry", `${t(locale, "turn.stopRetry")} (F5)`, "restart-request"),
      ] },
    ],
  };
}

export function buildTurnFooter(id: string, durationMs: number, turn: TurnSummary | undefined, ctx: TranscriptContext, locale: Locale, answerId?: string): TspNode {
  const parts = [formatDuration(durationMs)];
  const details: string[] = [];
  if (turn) {
    const usage = ctx.settings.showUsage ? turn.usage : undefined;
    if (usage?.inputTokens != null) parts.push(`↑${formatCompact(usage.inputTokens)}`);
    if (usage?.outputTokens != null) parts.push(`↓${formatCompact(usage.outputTokens)}`);
    if (usage?.cachedReadTokens) parts.push(`${t(locale, "turn.cachedRead")} ${formatCompact(usage.cachedReadTokens)}`);
    if (turn.files) parts.push(`${t(locale, "turn.files", { count: turn.files })} +${turn.added} −${turn.removed}`);
    if (turn.firstMs !== undefined && turn.firstMs >= SLOW_MS) parts.push(t(locale, "turn.first", { time: formatDuration(turn.firstMs) }));
    else if (turn.longestMs >= SLOW_MS) parts.push(t(locale, "turn.pause", { time: formatDuration(turn.longestMs) }));
    details.push(facts(turn, locale, ctx.settings.showUsage));
    const total = turn.done + turn.failed + turn.stopped;
    if (total) details.push(t(locale, "turn.calls", { total, done: turn.done, failed: turn.failed, stopped: turn.stopped }));
    if (ctx.settings.showUsage && turn.contextPct != null) details.push(t(locale, "turn.context", { pct: turn.contextPct }));
  }
  const text = parts.join(" · ");
  const title = details.join("\n");
  const summary: TspNode = ctx.supportsSectionKind && title ? {
    id: `${id}.summary`, k: "section", p: { key: "summary", head: text, collapsible: true, collapsed: true },
    c: [{ id: `${id}.detail`, k: "text", p: { key: "detail", text: title, tone: "muted" } }],
  } : { id: `${id}.text`, k: "text", p: { text, key: "text" } };
  const line: TspNode[] = [];
  if (answerId) {
    const label = t(locale, "transcript.reply.copy");
    line.push({
      id: `${id}.copy`, k: "icon", p: {
        key: "copy", name: "copy", role: "omp.turn.copy", title: label, aria: label,
        actions: { click: `copy-answer=${answerId}` },
      },
    }, { id: `${id}.dot`, k: "text", p: { key: "dot", text: "·" } });
  }
  line.push(summary);
  const usage: TspNode = {
    id, k: "row", p: { key: "usage", role: "omp.turn.usage", gap: "xs", align: "center", title }, c: line,
  };
  if (!turn || turn.reason === "end_turn") return usage;
  const reason = t(locale, `turn.${turn.reason}`);
  const actions = [button(ctx, id, "retry", t(locale, "turn.retry"), `retry-turn=${turn.promptId}`)];
  if (turn.reason !== "cancelled") {
    actions.push(button(ctx, id, "model", t(locale, "turn.switch"), "open-model"));
    actions.push(button(ctx, id, "copy", t(locale, "turn.copyError"), `copy-error=${turn.promptId}`));
  }
  usage.id = `${id}.stats`;
  const failed = turn.reason === "error";
  const head: TspNode[] = [{ id: `${id}.reason`, k: "text", p: {
    key: "reason", wrap: "word",
    ...(turn.reason === "cancelled"
      ? { role: "omp.assistant.abort", spans: [{ t: reason, s: "error" }] }
      : { tone: failed ? "error" : "warning", text: reason }),
  } }];
  // AcpClient appends the JSON-RPC code to the message. Preserve the original for Copy.
  const code = turn.error?.match(/ \((-?\d+)\)$/);
  if (code) head.push({ id: `${id}.code`, k: "badge", p: { key: "code", role: "omp.error.code", text: code[1], tone: "error" } });
  const children: TspNode[] = [{ id: `${id}.head`, k: "row", p: { key: "head", gap: "sm" }, c: head }];
  if (turn.error) {
    const message = code ? turn.error.slice(0, code.index) : turn.error;
    children.push({ id: `${id}.message`, k: "text", p: {
      key: "message", role: "omp.error.message", spans: [{ t: message, s: "mono" }], wrap: "word",
    } });
  }
  if (failed) for (const action of actions) action.p!.role = "omp.error.action";
  children.push({ id: `${id}.actions`, k: "row", p: {
    key: "actions", ...(failed ? { role: "omp.error.actions" } : {}), wrap: true, gap: "sm",
  }, c: actions }, usage);
  return {
    id, k: failed ? "card" : "col",
    p: { key: id, gap: "xs", ...(failed ? { role: "omp.error", tone: "error" } : {}) },
    c: children,
  };
}
