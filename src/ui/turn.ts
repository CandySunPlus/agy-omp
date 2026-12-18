import type { AcpPromptResult, AcpSessionUpdate, AcpTurnUsage } from "../acp/types.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { extractToolExitCode } from "./activity.ts";
import { buildActionButton, formatCompact, formatDuration } from "./composer.ts";
import { getToolDiff } from "./diff-util.ts";
import type { ToolBlock, TranscriptContext } from "./transcript.ts";

export const QUIET_MS = 20_000;
const WARNING_MS = 30_000;
const SLOW_MS = 60_000;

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

  constructor(readonly model: string, readonly startedAt: number, promptId: string, private render: () => void) {
    this.promptId = promptId;
    this.lastAt = startedAt;
    this.schedule(QUIET_MS);
  }

  // A streaming delta only advances lastAt. Recheck the actual gap at the
  // deadline, rather than replacing a timer on every token or polling at 1 Hz.
  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const gap = Date.now() - this.lastAt;
      if (gap >= QUIET_MS) {
        this.warned = true;
        this.render();
      }
      const next = gap < QUIET_MS ? QUIET_MS : gap < WARNING_MS ? WARNING_MS : SLOW_MS;
      if (gap < next) this.schedule(next - gap);
    }, delay);
    this.timer.unref();
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  resume(now: number): void {
    this.lastAt = now;
    if (this.warned) {
      this.warned = false;
      this.dispose();
      this.schedule(QUIET_MS);
      this.render();
    }
  }

  observe(update: AcpSessionUpdate, now: number): void {
    switch (update.sessionUpdate) {
      case "usage_update":
        // These are snapshots, including the final prompt result, never deltas.
        this.usage = update._meta?.antigravity?.turnUsage ?? this.usage;
        return;
      case "agent_message_chunk":
      case "agent_thought_chunk":
        if (update.content.type === "text" && !update.content.text) return;
        break;
      case "tool_call": case "tool_call_update": case "plan":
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
    let added = 0, removed = 0, done = 0, failed = 0, stopped = 0;
    for (const tool of this.tools) {
      if (tool.status === "pending" || tool.status === "in_progress") {
        tool.status = reason === "error" ? "failed" : "cancelled";
        tool.endedAt = now;
      }
      if (tool.approved === "denied" || tool.status === "cancelled") stopped++;
      else if (tool.status === "failed" || extractToolExitCode(tool)) failed++;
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
    id: `${id}.head`, k: "row", p: { key: "head", gap: "xs", align: "center" }, c: [
      { id: `${id}.spin`, k: "spinner", p: { key: "spin", role: "omp.assistant.request.spin", style: "orbit", tone } },
      { id: `${id}.label`, k: "text", p: { key: "label", text: label, tone } },
      { id: `${id}.age`, k: "elapsed", p: { key: "age", age: gap, format: "short" } },
    ],
  };
  return {
    id, k: ctx.supportsSectionKind ? "section" : "col",
    p: { key: id, role: "omp.assistant.request", ...(ctx.supportsSectionKind ? { head: head.id, collapsible: true, collapsed: gap < WARNING_MS } : {}) },
    c: [head,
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

export function buildTurnFooter(id: string, durationMs: number, turn: TurnSummary | undefined, ctx: TranscriptContext, locale: Locale): TspNode {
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
  const usage: TspNode = ctx.supportsSectionKind && title ? {
    id, k: "section", p: { key: "usage", role: "omp.turn.usage", head: text, collapsible: true, collapsed: true },
    c: [{ id: `${id}.detail`, k: "text", p: { key: "detail", text: title, tone: "muted" } }],
  } : {
    id, k: "row", p: { key: "usage", role: "omp.turn.usage", gap: "xs", align: "center", title },
    c: [
      { id: `${id}.icon`, k: "icon", p: { name: "clock", key: "icon" } },
      { id: `${id}.text`, k: "text", p: { text, key: "text" } },
    ],
  };
  if (!turn || turn.reason === "end_turn") return usage;
  const reason = t(locale, `turn.${turn.reason}`);
  const actions = [button(ctx, id, "retry", t(locale, "turn.retry"), `retry-turn=${turn.promptId}`)];
  if (turn.reason !== "cancelled") {
    actions.push(button(ctx, id, "model", t(locale, "turn.switch"), "open-model"));
    actions.push(button(ctx, id, "copy", t(locale, "turn.copyError"), `copy-error=${turn.promptId}`));
  }
  usage.id = `${id}.stats`;
  return {
    id, k: "col", p: { key: id, gap: "xs" }, c: [
      { id: `${id}.reason`, k: "text", p: { key: "reason", tone: turn.error ? "error" : "warning", text: turn.error ? `${reason}: ${turn.error}` : reason } },
      { id: `${id}.actions`, k: "row", p: { key: "actions", wrap: true, gap: "xs" }, c: actions },
      usage,
    ],
  };
}
