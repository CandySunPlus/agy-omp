import { type AgyQuotaBucket, type AgyQuotaGroup, formatResetCountdown, selectActiveQuotaGroup } from "../acp/agy-usage.ts";
import { draftKind } from "../acp/drafts.ts";
import type { AcpToolCallData, AcpTurnUsage, AcpUsageUpdate } from "../acp/types.ts";
import { type Locale, type MessageKey, t } from "../i18n/index.ts";
import type { TspNode, TspScrollBy } from "../tsp/types.ts";
import { calendarStart, counters, type DailyUsage, daysAgo, localDay, modelName, reported } from "../usage-history.ts";
import { type ToolOutcome, toolOutcome } from "./activity.ts";
import { buildActionButton, formatCompact, formatDuration, wrapButtonsGroup } from "./composer.ts";
import { isTodoCall, ompToolUsage } from "./omp-tools.ts";
import { isOmpBash } from "./shell.ts";
import type { ContextPanelData, FileTreeNode, UsagePanelData } from "./overlays.ts";
import { mcpCall, record } from "./tool-input.ts";
import { outputValue } from "./tool-results.ts";
import type { ToolBlock, TranscriptItem } from "./transcript.ts";

export const usageScroll: Readonly<Record<string, TspScrollBy>> = {
  up: "line-up", down: "line-down", pageup: "page-up", pagedown: "page-down", home: "start", end: "end",
};

const labels: Record<keyof AcpTurnUsage, MessageKey> = {
  inputTokens: "turn.input", outputTokens: "turn.output", cachedReadTokens: "turn.cachedRead",
  cachedWriteTokens: "turn.cachedWrite", thoughtTokens: "turn.thought", totalTokens: "usage.total",
};

interface Totals extends AcpTurnUsage { turns: number }

function add(total: Totals, turns: number, usage?: AcpTurnUsage) {
  total.turns += turns;
  if (!usage) return;
  for (const key of counters) {
    const n = usage[key];
    if (reported(n)) total[key] = (total[key] ?? 0) + n;
  }
}

function describe(usage: AcpTurnUsage | undefined, locale: Locale): string {
  const parts: string[] = [];
  for (const key of counters) {
    const n = usage?.[key];
    if (reported(n)) parts.push(`${t(locale, labels[key])} ${n.toLocaleString(locale)}`);
  }
  return parts.join(" · ") || t(locale, "usage.unreported");
}

interface ToolUsage {
  name: string;
  completed: number;
  failed: number;
  stopped: number;
  bytes?: number;
  elapsedMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

// Keep OMP labels reserved for recognized calls. Never display arbitrary
// titles, arguments or MCP server names as native tools.
function toolName(tool: ToolBlock) {
  if (isOmpBash(tool)) return "omp_bash";
  if (isTodoCall(tool)) return "omp_todo";
  const { name } = tool;
  const draft = draftKind(name);
  if (draft) {
    const call = mcpCall(tool);
    if (call?.server === "omp" && call.method === `omp_${draft}`) return call.method;
  }
  if (/^(?:mcp(?:$|[._:/-])|(?:call_|execute_)mcp_tool$)/i.test(name)) return "mcp";
  return /^[a-zA-Z][\w.-]{0,63}$/.test(name) && !name.startsWith("omp_") ? modelName(name) : "";
}

function resultBytes(tool: Pick<AcpToolCallData, "content" | "rawOutput">) {
  let bytes: number | undefined;
  for (const part of tool.content ?? []) {
    if (part.type === "content" && part.content.type === "text" && typeof part.content.text === "string") {
      bytes = (bytes ?? 0) + Buffer.byteLength(part.content.text);
    }
  }
  // ACP often mirrors the same output in both fields. Never re-serialize a
  // structured object: its original encoding and byte length are unknown.
  if (bytes !== undefined) return bytes;
  const raw = outputValue(tool.rawOutput, "mcp");
  if (typeof raw === "string") return Buffer.byteLength(raw);
  const out = record(tool.rawOutput);
  if (typeof out?.stdout === "string") bytes = Buffer.byteLength(out.stdout);
  if (typeof out?.stderr === "string") bytes = (bytes ?? 0) + Buffer.byteLength(out.stderr);
  return bytes;
}

// ACP mutates the block but replaces content and raw snapshots. Local timing
// is read on every refresh and need not invalidate parsed result measurements.
const measurementFields: readonly (keyof ToolBlock)[] = [
  "content", "rawOutput", "rawInput", "status", "approved", "exitCode", "name", "title", "kind", "media",
];
type ToolMeasurement = Pick<ToolUsage, "bytes" | "elapsedMs" | "inputTokens" | "outputTokens"> & {
  label: string;
  outcome: ToolOutcome;
};
const measurements = new WeakMap<ToolBlock, ToolMeasurement & { snapshot: readonly unknown[] }>();

// A checklist replaces its tool cards. Retain measurements, never the previous plans.
export function completedTodo(call: AcpToolCallData, tool?: ToolBlock): ToolMeasurement {
  return {
    label: "omp_todo", outcome: "completed", bytes: resultBytes(tool ?? call),
    elapsedMs: tool?.endedAt == null ? undefined : tool.endedAt - tool.startedAt,
  };
}

function measureTool(tool: ToolBlock): ToolMeasurement {
  const m = measurements.get(tool);
  if (m && measurementFields.every((field, i) => m.snapshot[i] === tool[field])) return m;
  const omp = ompToolUsage(tool);
  const result = {
    snapshot: measurementFields.map(field => tool[field]),
    label: omp?.method ?? toolName(tool),
    outcome: toolOutcome(tool),
    bytes: omp?.bytes ?? resultBytes(tool), elapsedMs: omp?.elapsedMs,
    inputTokens: omp?.inputTokens, outputTokens: omp?.outputTokens,
  };
  measurements.set(tool, result);
  return result;
}

function toolUsage(calls: Map<string, ToolBlock>, todos?: ReadonlyMap<string, ToolMeasurement>) {
  const tools = new Map<string, ToolUsage>();
  function count(m: ToolMeasurement, elapsed = m.elapsedMs) {
    let row = tools.get(m.label);
    if (!row) {
      row = { name: m.label, completed: 0, failed: 0, stopped: 0 };
      tools.set(m.label, row);
    }
    row[m.outcome]++;
    if (elapsed != null && Number.isFinite(elapsed) && elapsed >= 0) row.elapsedMs = (row.elapsedMs ?? 0) + elapsed;
    if (reported(m.bytes)) row.bytes = (row.bytes ?? 0) + m.bytes;
    if (reported(m.inputTokens)) row.inputTokens = (row.inputTokens ?? 0) + m.inputTokens;
    if (reported(m.outputTokens)) row.outputTokens = (row.outputTokens ?? 0) + m.outputTokens;
  }
  for (const tool of calls.values()) {
    if (tool.status === "pending" || tool.status === "in_progress" || tool.pendingApproval) continue;
    count(measureTool(tool), tool.endedAt == null ? undefined : tool.endedAt - tool.startedAt);
  }
  for (const [id, todo] of todos ?? []) if (!calls.has(id)) count(todo);
  return [...tools.values()];
}

export interface SessionUsage {
  turnCount: number;
  totals: Totals;
  tools?: ToolUsage[];
  turns: Array<{
    model: string;
    at: number;
    durationMs?: number;
    firstMs?: number;
    usage?: AcpTurnUsage;
    tools: number;
    contextPct?: number;
  }>;
}

// Only finalized local turns supply ACP counters. Replayed tool results can
// still supply their own measurements, independent of the turn summary.
export function sessionUsage(
  items: readonly TranscriptItem[], enabled: boolean, todos?: ReadonlyMap<string, ToolMeasurement>,
): SessionUsage {
  let calls: Map<string, ToolBlock> | undefined;
  const session: SessionUsage = { turnCount: 0, totals: { turns: 0 }, turns: [] };
  for (const item of items) {
    if (item.kind === "prompt" && !item.isSteer) session.turnCount++;
    if (enabled && item.kind === "tool") (calls ??= new Map()).set(item.data.toolCallId, item.data);
    if (!enabled || (item.kind !== "reply" && item.kind !== "turn") || !item.turn) continue;
    const { model, usage, done, failed, stopped, contextPct } = item.turn;
    add(session.totals, 1, usage);
    session.turns.push({
      model: modelName(model), at: item.at, durationMs: item.durationMs, firstMs: item.turn.firstMs,
      usage, tools: done + failed + stopped, contextPct,
    });
  }
  if (calls || (enabled && todos?.size)) session.tools = toolUsage(calls ?? new Map(), todos);
  return session;
}

export function contextWindow(usage: AcpUsageUpdate | null, locale: Locale) {
  if (!usage || !reported(usage.used) || !reported(usage.size) || !usage.size) return;
  const { used, size } = usage;
  const ratio = Math.min(1, used / size);
  const pct = Math.round(used / size * 100);
  const free = Math.max(0, size - used);
  const amount = used.toLocaleString(locale);
  const detail = t(locale, "context.detail", { size: size.toLocaleString(locale), pct });
  return { used, size, ratio, pct, free, amount, detail, title: amount + detail };
}

export function tokenRows(usage: AcpTurnUsage, locale: Locale) {
  const rows: Array<{ k: string; v: string }> = [];
  for (const key of counters) {
    const n = usage[key];
    if (reported(n)) rows.push({ k: t(locale, labels[key]), v: n.toLocaleString(locale) });
  }
  return rows;
}

export function contextFacts(usage: AcpUsageUpdate | null, session: SessionUsage | undefined, locale: Locale) {
  const facts: Array<{ k: string; v: string }> = [];
  if (usage && reported(usage.size) && usage.size > 0 && reported(usage.used)) {
    facts.push({ k: t(locale, "usage.room"), v: Math.max(0, usage.size - usage.used).toLocaleString(locale) });
  }
  if (usage?.cost && Number.isFinite(usage.cost.amount)) {
    facts.push({ k: t(locale, "usage.cost"), v: `${usage.cost.amount} ${usage.cost.currency}` });
  }
  if (session?.turns.length) {
    facts.push({ k: t(locale, "usage.session", { count: session.totals.turns }), v: describe(session.totals, locale) });
    facts.push({ k: t(locale, "usage.latest"), v: describe(session.turns.at(-1)?.usage, locale) });
  }
  return facts;
}

const base = "layer.usage.body";

function text(id: string, value: string, role?: string, style = "dim"): TspNode {
  return { id, k: "text", p: {
    key: id.slice(id.lastIndexOf(".") + 1), ...(role ? { role } : {}),
    spans: [{ t: value, ...(style ? { s: style } : {}) }], wrap: "word",
  } };
}

function sectionHead(id: string, title: string, meta?: string): TspNode {
  return {
    id, k: "row", p: { key: "head", role: "omp.usage.section", gap: "sm", align: "center", wrap: true },
    c: [
      text(`${id}.title`, title, "omp.usage.section.title", "strong"),
      { id: `${id}.fill`, k: "spacer", p: { grow: 1 } },
      ...(meta ? [text(`${id}.meta`, meta, "omp.usage.section.meta")] : []),
    ],
  };
}

function tile(key: string, label: string, value: string, sub: string, spark?: TspNode, tone = "strong"): TspNode {
  const id = `${base}.stats.${key}`;
  return {
    id, k: "col", p: { key, role: "omp.usage.stat", gap: "xs", grow: 1 },
    c: [
      text(`${id}.label`, label, "omp.usage.stat.label"),
      { id: `${id}.figure`, k: "row", p: { key: "figure", gap: "md", align: "end" }, c: [
        text(`${id}.value`, value, "omp.usage.stat.value", tone), ...(spark ? [spark] : []),
      ] },
      text(`${id}.sub`, sub, "omp.usage.stat.sub"),
    ],
  };
}

function turnRow(turn: SessionUsage["turns"][number], index: number, locale: Locale, nativeRate: boolean, compact: boolean): TspNode {
  const id = `${base}.turn.${index}`;
  const { durationMs, firstMs, usage } = turn;
  const stamp = new Date(turn.at);
  const caption = [`#${index + 1}`, turn.model || t(locale, "common.unknown")];
  if (turn.contextPct != null) caption.push(t(locale, "turn.context", { pct: turn.contextPct }));
  caption.push(`${t(locale, "sessionInfo.stat.tools")} ${turn.tools}`);
  const time = stamp.toTimeString().slice(0, 8);
  const parts = [time.slice(0, 5)];
  if (durationMs != null && durationMs > 0) parts.push(`Δ ${formatDuration(durationMs)}`);
  parts.push(describe(usage, locale));
  // First ACP activity can be a plan or tool, not necessarily a generated token.
  if (firstMs != null) parts.push(t(locale, "turn.first", { time: formatDuration(firstMs) }));
  const metrics = [text(`${id}.metrics`, parts.join(" · "))];
  if (durationMs && durationMs > 0 && reported(usage?.outputTokens) && usage.outputTokens > 0) {
    const rate = (usage.outputTokens * 1000 / durationMs).toFixed(1);
    const title = t(locale, "usage.rateTitle");
    if (!compact) metrics.push(text(`${id}.separator`, " · "));
    metrics.push(nativeRate
      ? { id: `${id}.rate`, k: "rate", p: { key: "rate", value: Number(rate), unit: "tok/s", title } }
      : { id: `${id}.rate`, k: "text", p: { key: "rate", text: t(locale, "composer.rate", { rate }), title } });
  }
  return {
    id, k: "col", p: { key: `turn-${index}`, role: "omp.usage.step", gap: "none" },
    c: [
      text(`${id}.caption`, caption.join(" · "), undefined, "muted em"),
      { id: `${id}.row`, k: compact ? "col" : "row", p: {
        key: "row", gap: "none", ...(compact ? {} : { role: "omp.usage.turn", align: "baseline", wrap: true }),
        title: `${localDay(stamp)} ${time}`,
      }, c: metrics },
    ],
  };
}

function resultSize(bytes?: number): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const mib = bytes >= 1024 * 1024;
  return `${Number((bytes / (mib ? 1024 * 1024 : 1024)).toFixed(1))} ${mib ? "MiB" : "KiB"}`;
}

function toolSection(tools: ToolUsage[], data: UsagePanelData, locale: Locale): TspNode {
  const id = `${base}.tools`;
  const count = tools.reduce((sum, item) => sum + item.completed + item.failed + item.stopped, 0);
  const heading = tools.every(item => item.name.startsWith("omp_")) ? "usage.tools" : "usage.allTools";
  const summary = t(locale, count === 1 ? "usage.oneToolCall" : "usage.toolCalls", { count });
  const section: TspNode = {
    id, k: "section", p: {
      key: "tools", role: "omp.usage.tools", collapsible: true, collapsed: !data.toolsExpanded,
      head: [{ t: t(locale, heading), s: "strong" }, { t: `  ·  ${summary}`, s: "muted" }],
    },
  };
  if (!data.toolsExpanded) return section;

  const done = t(locale, "usage.toolDone");
  const failed = t(locale, "usage.toolFailed");
  const stopped = t(locale, "usage.toolStopped");
  const body: TspNode[] = [];
  // Tern drops columns that do not fit. Use the same values in stacked rows on small panes.
  const compact = (data.columns ?? 120) < 90;
  const rows = tools.map((tool, i) => ({
    id: `r${i}`,
    name: tool.name || t(locale, "common.unknown"),
    done: String(tool.completed),
    failed: { t: String(tool.failed), s: tool.failed ? "error" : "dim" },
    stopped: { t: String(tool.stopped), s: tool.stopped ? "warning" : "dim" },
    size: resultSize(tool.bytes), time: tool.elapsedMs == null ? "—" : formatDuration(tool.elapsedMs),
  }));
  if (data.supportsTableKind && !compact) {
    body.push({ id: `${id}.table`, k: "table", p: {
      key: "table",
      cols: [
        { id: "name", head: t(locale, "hub.tool"), mono: true, grow: 2 },
        { id: "done", head: done, align: "end", grow: 1 },
        { id: "failed", head: failed, align: "end", grow: 1 },
        { id: "stopped", head: stopped, align: "end", grow: 1 },
        { id: "size", head: t(locale, "usage.toolSize"), align: "end", grow: 1 },
        { id: "time", head: t(locale, "usage.toolTime"), align: "end", grow: 1 },
      ],
      rows: rows.map(({ id, failed, stopped, ...rest }) => ({
        id, cells: { ...rest, failed: [failed], stopped: [stopped] },
      })),
    } });
  } else {
    for (const { id: key, ...cells } of rows) {
      const row = `${id}.${key}`;
      body.push({ id: row, k: "col", p: { key, gap: "xs" }, c: [
        { id: `${row}.head`, k: "row", p: { key: "head", align: "baseline", gap: "sm", wrap: true }, c: [
          text(`${row}.name`, cells.name, "omp.usage.tool.name", ""),
          { id: `${row}.fill`, k: "spacer", p: { key: "fill", grow: 1 } },
          text(`${row}.metrics`, `${cells.size}   ·   ${cells.time}`, undefined, "mono"),
        ] },
        { id: `${row}.counts`, k: "text", p: { key: "counts", wrap: "word", spans: [
          { t: `${done} ${cells.done}  ·  `, s: "dim" },
          { t: `${failed} ${cells.failed.t}`, s: cells.failed.s },
          { t: "  ·  ", s: "dim" },
          { t: `${stopped} ${cells.stopped.t}`, s: cells.stopped.s },
        ] } },
      ] });
    }
  }
  const find = tools.find(tool => tool.name === "omp_find");
  if (find && (find.inputTokens != null || find.outputTokens != null)) {
    const tokens = (compact ? "\n" : "") + describe(find, locale);
    body.push(text(`${id}.find`, t(locale, "usage.findTokens", { tokens }), "omp.usage.footnote"));
  }
  section.c = body;
  return section;
}

function sessionNodes(data: UsagePanelData, locale: Locale): TspNode[] {
  const { session, sessionUsage: usage } = data;
  const facts = contextFacts(usage, session, locale);
  const window = contextWindow(usage, locale);
  if (window) facts.unshift({ k: t(locale, "usage.stat.contextUsed"), v: window.title });
  const nodes: TspNode[] = facts.length ? [{
    id: `${base}.session`, k: "kv", p: { key: "session", role: "omp.usage.facts", layout: "grid", items: facts },
  }] : [];
  if (!session || data.tab !== "details") return nodes;
  nodes.push(session.tools?.length
    ? toolSection(session.tools, data, locale)
    : text(`${base}.noTools`, t(locale, "usage.noTools"), "omp.usage.none"));
  if (!session.turns.length) return [...nodes, text(`${base}.noTurns`, t(locale, "usage.noTurns"), "omp.usage.none")];
  nodes.push(text(`${base}.reported`, t(locale, "usage.reported"), "omp.usage.footnote"));
  for (let i = session.turns.length - 1; i >= 0; i--) {
    nodes.push(turnRow(session.turns[i]!, i, locale, !!data.supportsRateKind, (data.columns ?? 120) < 100));
  }
  return nodes;
}

export interface Activity {
  stats: TspNode[];
  overview: TspNode[];
  details: TspNode[];
  empty: boolean;
}

function legend(locale: Locale): TspNode {
  const id = `${base}.legend`;
  return {
    id, k: "row", p: { key: "legend", role: "omp.usage.legend", gap: "sm", align: "center" },
    c: [
      text(`${id}.less`, t(locale, "usage.less")),
      { id: `${id}.scale`, k: "chart", p: {
        key: "scale", kind: "heatmap", cells: [[0, 0.25, 0.5, 0.75, 1]], token: "accent", size: "md",
      } },
      text(`${id}.more`, t(locale, "usage.moreActivity")),
    ],
  };
}

export function buildActivity(rows: DailyUsage[] | null, now: number, locale: Locale, chart: boolean, failed: boolean): Activity {
  const warning = failed || !rows
    ? [text(`${base}.historyError`, t(locale, "usage.historyError"), "omp.usage.none", "warning")] : [];
  if (!rows) return { stats: [], overview: warning, details: warning, empty: false };
  const days = new Map<string, Totals>();
  const models = new Map<string, Totals>();
  const start = calendarStart(now);
  const from = localDay(start), to = localDay(new Date(now)), month = localDay(daysAgo(now, 29));
  const yearTotals: Totals = { turns: 0 }, monthTotals: Totals = { turns: 0 };
  for (const row of rows) {
    if (row.day < from || row.day > to) continue;
    const day = days.get(row.day) ?? { turns: 0 };
    add(day, row.turns, row);
    days.set(row.day, day);
    add(yearTotals, row.turns, row);
    if (row.day >= month) {
      add(monthTotals, row.turns, row);
      const model = models.get(row.model) ?? { turns: 0 };
      add(model, row.turns, row);
      models.set(row.model, model);
    }
  }
  let peak = 0, busiest = "—";
  for (const [day, value] of days) if (value.turns > peak) { peak = value.turns; busiest = day; }
  const overview = [...warning], details = [...warning];
  const summary = t(locale, "usage.activity", { from, to });
  const children = [sectionHead(`${base}.activity.head`, t(locale, "sessionInfo.group.activity"), `${from} – ${to}`)];
  let longest = 0, streak = 0;
  const cells = chart ? Array.from({ length: 7 }, () => Array<number | null>(53).fill(null)) : [];
  const tips = chart ? Array.from({ length: 7 }, () => Array<string | null>(53).fill(null)) : [];
  const cols: Array<{ at: number; label: string }> = [];
  const monthName = chart ? new Intl.DateTimeFormat(locale, { month: "short" }) : undefined;
  const series: Array<{ value: number; title: string }> = [];
  let lastMonth = -1;
  for (let i = 0; i < 53 * 7; i++, start.setDate(start.getDate() + 1)) {
    const key = localDay(start);
    if (key > to) break;
    const day = days.get(key);
    if (day) longest = Math.max(longest, ++streak);
    else streak = 0;
    if (!chart) continue;
    const row = i % 7, week = Math.floor(i / 7);
    if (row === 0 && start.getMonth() !== lastMonth) {
      lastMonth = start.getMonth();
      if (cols.length && week - cols.at(-1)!.at <= 2) cols.pop();
      cols.push({ at: week, label: monthName!.format(start) });
    }
    const title = `${key} · ${t(locale, "usage.stat.turns")} ${day?.turns ?? 0}${day ? ` · ${describe(day, locale)}` : ""}`;
    cells[row]![week] = day ? Math.ceil(Math.sqrt(day.turns / peak) * 4) / 4 : 0;
    tips[row]![week] = title;
    if (key >= month) series.push({ value: day?.turns ?? 0, title });
  }
  if (chart) children.push({ id: `${base}.heatmap`, k: "chart", p: {
    key: "heatmap", kind: "heatmap", token: "accent", size: "md", summary, cells, tips, cols,
    rows: locale === "zh" ? ["一", "", "三", "", "五", "", ""] : ["M", "", "W", "", "F", "", ""],
  } });
  const active = t(locale, "usage.active", { days: days.size });
  children.push({
    id: `${base}.activity.foot`, k: "row", p: { key: "foot", role: "omp.usage.activity.foot", gap: "md", align: "center", wrap: true },
    c: [
      text(`${base}.streak`, days.size ? `${active} · ${t(locale, "usage.streak", { days: longest })}` : t(locale, "usage.empty")),
      { id: `${base}.activity.fill`, k: "spacer", p: { grow: 1 } },
      ...(chart ? [legend(locale)] : []),
    ],
  });
  overview.push({ id: `${base}.activity`, k: "col", p: { key: "activity", role: "omp.usage.activity", gap: "sm" }, c: children });
  const spark: TspNode | undefined = chart && monthTotals.turns
    ? { id: `${base}.spark`, k: "chart", p: { key: "spark", kind: "spark", token: "accent", series } } : undefined;
  const stats = [
    tile("year", t(locale, "usage.year"), yearTotals.turns.toLocaleString(locale), active),
    tile("month", t(locale, "usage.month"), monthTotals.turns.toLocaleString(locale), t(locale, "usage.stat.turns"), spark),
    tile("busiest", t(locale, "usage.peak"), peak ? peak.toLocaleString(locale) : "—", busiest),
  ];
  if (yearTotals.turns) {
    details.push({ id: `${base}.totals`, k: "kv", p: { key: "totals", role: "omp.usage.facts", layout: "grid", items:
      [yearTotals, monthTotals].map((total, i) => ({
        k: t(locale, i ? "usage.month" : "usage.year"), v: `${total.turns.toLocaleString(locale)} · ${describe(total, locale)}`,
      })),
    } });
  } else details.push(text(`${base}.emptyHistory`, t(locale, "usage.empty"), "omp.usage.none"));
  if (models.size) {
    const ranked = [...models].sort((a, b) => b[1].turns - a[1].turns);
    const title = t(locale, "usage.models");
    const colors = ["accent", "info", "success", "user", "muted"];
    const parts = ranked.map(([name, value], i) => ({
      label: `${name || t(locale, "common.unknown")} ${Math.round(value.turns * 100 / monthTotals.turns)}%`,
      value: value.turns / monthTotals.turns, token: colors[i % colors.length],
    }));
    const heading = text(`${base}.modelsTitle`, title);
    const breakdown: TspNode = { id: `${base}.models`, k: "kv", p: {
      key: "models", role: "omp.usage.facts", layout: "grid", items: ranked.map(([name, value]) => ({
        k: name || t(locale, "common.unknown"),
        v: `${value.turns} (${Math.round(value.turns * 100 / monthTotals.turns)}%) · ${describe(value, locale)}`,
      })),
    } };
    overview.push(heading, { id: `${base}.share`, k: "meter", p: { key: "share", value: 1, style: "bar", size: "sm", aria: title, parts } });
    if (chart) overview.push({
      id: `${base}.modelLegend`, k: "row", p: { key: "modelLegend", gap: "sm", wrap: true },
      c: parts.map((part, i) => ({ id: `${base}.model.${i}`, k: "text", p: {
        spans: [{ s: part.token, t: "● " }, { t: part.label }], wrap: "word",
      } })),
    });
    else overview.push(breakdown);
    details.push(heading, breakdown);
  }
  return { stats, overview, details, empty: !failed && !yearTotals.turns };
}

function pressure(bucket: AgyQuotaBucket) {
  return bucket.remainingPct <= 10 ? "error" : bucket.remainingPct <= 25 ? "warning" : "accent";
}

function windowLabel(bucket: AgyQuotaBucket, locale: Locale) {
  if (bucket.window === "5h") return t(locale, "usage.window.5h");
  if (bucket.window === "weekly") return t(locale, "usage.window.weekly");
  return bucket.name;
}

function left(bucket: AgyQuotaBucket, locale: Locale) {
  const tone = pressure(bucket);
  const pct = { s: tone === "accent" ? "mono" : `mono ${tone}`, t: `${bucket.remainingPct}%` };
  const [before, after] = t(locale, "usage.leftPct", { pct: bucket.remainingPct }).split(pct.t);
  return [...(before ? [{ s: "dim", t: before }] : []), pct, ...(after ? [{ s: "dim", t: after }] : [])];
}

function quotaWindow(id: string, bucket: AgyQuotaBucket, now: number, locale: Locale): TspNode {
  const reset = formatResetCountdown(bucket.resetTime, now, locale);
  const label = windowLabel(bucket, locale);
  const title = t(locale, "usage.chart.tooltip", {
    group: label, bucket: bucket.name, used: bucket.usedPct, rem: bucket.remainingPct,
  });
  return {
    id, k: "row", p: { key: id.slice(id.lastIndexOf(".") + 1), role: "omp.usage.window", gap: "md", align: "center", wrap: true },
    c: [
      { id: `${id}.label`, k: "text", p: {
        key: "label", role: "omp.usage.label", spans: [{ t: label }], truncate: "end", title: bucket.description || bucket.name,
      } },
      { id: `${id}.meter`, k: "meter", p: {
        key: "meter", value: bucket.usedFraction, style: "bar", size: "md", grow: 1, tone: pressure(bucket), title,
      } },
      { id: `${id}.pct`, k: "text", p: { key: "pct", role: "omp.usage.pct", spans: left(bucket, locale) } },
      ...(reset ? [{ id: `${id}.reset`, k: "text", p: {
        key: "reset", role: "omp.usage.reset", spans: [{ s: "dim", t: t(locale, "usage.resetsInInline", { time: reset }) }],
        title: new Date(bucket.resetTime!).toLocaleString(locale),
      } }] : []),
    ],
  };
}

function quotaGroup(group: AgyQuotaGroup, index: number, active: boolean, data: UsagePanelData, locale: Locale): TspNode {
  const id = `${base}.group.${index}`;
  const details = data.tab === "details";
  const buckets = group.buckets;
  const fullest = buckets.reduce<AgyQuotaBucket | undefined>((a, b) => !a || b.usedFraction > a.usedFraction ? b : a, undefined);
  const status = fullest ? pressure(fullest) : "dim";
  const label = fullest ? `${windowLabel(fullest, locale)} · ${t(locale, "usage.leftPct", { pct: fullest.remainingPct })}` : t(locale, "usage.noQuotas");
  const head: TspNode = {
    id: `${id}.head`, k: "row", p: { key: "head", ...(details ? { role: "omp.usage.report.head" } : {}), gap: "sm", align: details ? "baseline" : "center" },
    c: [
      { id: `${id}.dot`, k: "text", p: { key: "dot", role: "omp.usage.dot", title: label, aria: label,
        spans: [{ s: status === "accent" ? "success" : status, t: "●" }] } },
      { id: `${id}.name`, k: "text", p: {
        key: "name", role: "omp.usage.provider.name", truncate: "end", title: group.name,
        spans: [{ t: group.name }, ...(active ? [{ s: "accent", t: t(locale, "usage.groupActiveSuffix") }] : [])],
      } },
    ],
  };
  const who = [head];
  if (group.description) who.push(text(`${id}.meta`, group.description, "omp.usage.provider.meta"));
  const windows: TspNode[] = [];
  if (!buckets.length) windows.push(text(`${id}.none`, label, "omp.usage.none"));
  else if (details && data.supportsTableKind) {
    windows.push({ id: `${id}.limits`, k: "table", p: {
      key: "limits", role: "omp.usage.limits",
      cols: [
        { id: "limit", head: t(locale, "usage.md.colWindow"), grow: 1, priority: 4 },
        { id: "left", head: t(locale, "usage.md.colRemaining"), align: "end", priority: 3 },
        { id: "reset", head: t(locale, "usage.md.colResets"), align: "end", priority: 2 },
      ],
      rows: buckets.map((bucket, i) => ({ id: `r${i}`, cells: {
        limit: windowLabel(bucket, locale), left: left(bucket, locale),
        reset: formatResetCountdown(bucket.resetTime, data.now, locale) || "—",
      } })),
    } });
  } else {
    const maxWindows = 4;
    // Show the fullest four in provider order. Details never drops a window.
    const shown = !details && buckets.length > maxWindows
      ? new Set([...buckets].sort((a, b) => b.usedFraction - a.usedFraction).slice(0, maxWindows)) : null;
    buckets.forEach((bucket, i) => {
      if (!shown || shown.has(bucket)) windows.push(quotaWindow(`${id}.w${i}`, bucket, data.now, locale));
    });
    if (shown) windows.push({ id: `${id}.more`, k: "text", p: {
      key: "more", role: "omp.usage.more", text: t(locale, "usage.more", { count: buckets.length - maxWindows }),
      actions: { click: "toggle-usage" },
    } });
  }
  if (details) return {
    id, k: "col", p: { key: `group-${index}`, role: "omp.usage.report", gap: "sm" }, c: [...who, ...windows],
  };
  return {
    id, k: "row", p: { key: `group-${index}`, role: "omp.usage.provider", gap: "lg", align: "start", wrap: true },
    c: [
      { id: `${id}.who`, k: "col", p: { key: "who", role: "omp.usage.provider.head", gap: "xs", shrink: 1 }, c: who },
      { id: `${id}.windows`, k: "col", p: { key: "windows", role: "omp.usage.windows", grow: 1, gap: "sm" }, c: windows },
    ],
  };
}

function usageHead(data: UsagePanelData, locale: Locale): TspNode {
  const tab = data.tab ?? "overview";
  const items = [
    { id: "overview", label: t(locale, "usage.tab.overview") },
    { id: "details", label: t(locale, "usage.tab.details") },
  ];
  const checked: TspNode[] = [];
  if (data.loading) {
    checked.push({ id: `${base}.loading`, k: "spinner", p: {
      key: "loading", style: "dots", label: t(locale, data.snapshot?.groups.length ? "usage.refreshing" : "usage.loading"),
    } });
  } else if (data.snapshot?.error) {
    const { groups, fetchedAt } = data.snapshot;
    const stamp = new Date(fetchedAt);
    const day = localDay(stamp) === localDay(new Date(data.now)) ? "" : localDay(stamp) + " ";
    checked.push(text(`${base}.error`, groups.length
      ? t(locale, "usage.staleQuota", { time: day + stamp.toTimeString().slice(0, 5) })
      : t(locale, "usage.errorTitle")));
  } else if (data.snapshot?.fetchedAt) {
    const fetchedAt = data.snapshot.fetchedAt;
    if (data.supportsElapsedKind) {
      checked.push(text(`${base}.updated`, t(locale, "usage.updated")),
        { id: `${base}.elapsed`, k: "elapsed", p: { key: "elapsed", age: Math.max(0, data.now - fetchedAt), format: "clock" } },
        text(`${base}.ago`, t(locale, "usage.ago")));
    } else checked.push(text(`${base}.meta`, t(locale, "usage.updatedAt", { time: new Date(fetchedAt).toTimeString().slice(0, 8) })));
  }
  return {
    id: `${base}.head`, k: "row", p: { key: "head", role: "omp.usage.head", gap: "md", align: "center", wrap: true },
    c: [
      data.supportsTabsKind
        ? { id: `${base}.tabs`, k: "tabs", p: { key: "tabs", variant: "segmented", active: tab, items } }
        : { id: `${base}.switch`, k: "text", p: {
          key: "switch", text: items.map(item => item.id === tab ? `[${item.label}]` : item.label).join(" · ") + "  Tab",
          actions: { click: "toggle-usage" },
        } },
      { id: `${base}.fill`, k: "spacer", p: { grow: 1 } },
      { id: `${base}.checked`, k: "row", p: { key: "checked", gap: "xs", align: "baseline", shrink: 1 }, c: checked },
      buildActionButton({
        id: "layer.usage.foot.refresh", key: "refresh", act: "refresh-usage",
        label: t(locale, data.snapshot?.error && !data.loading ? "usage.retry" : "common.refresh"),
        keys: ["r"], icon: "refresh", variant: "default", title: t(locale, "usage.refreshTitle"), supportsButtonKind: data.supportsButtonKind,
      }),
    ],
  };
}

function usageBody(data: UsagePanelData, locale: Locale): TspNode[] {
  const { snapshot, activity } = data;
  const groups = snapshot?.groups ?? [];
  const active = snapshot && selectActiveQuotaGroup(snapshot, data.activeModelLabel);
  const reports = groups.map((group, i) => quotaGroup(group, i, group === active, data, locale));
  if (!reports.length && !snapshot?.error && !data.loading) {
    reports.push(text(`${base}.none`, t(locale, "usage.noQuotas"), "omp.usage.none"));
  }
  const session = sessionNodes(data, locale);
  if (data.tab === "details") return [...reports, ...(activity?.details ?? []), ...session];
  if (!groups.length && !snapshot?.error && !data.loading && activity?.empty && !session.length) return [{
    id: `${base}.empty`, k: "col", p: { key: "empty", role: "omp.usage.empty", gap: "sm", align: "center" },
    c: [
      { id: `${base}.empty.icon`, k: "icon", p: { key: "icon", name: "gauge" } },
      text(`${base}.empty.title`, t(locale, "usage.emptyTitle"), "omp.usage.empty.title", "strong"),
      text(`${base}.empty.body`, t(locale, "usage.emptyBody"), "omp.usage.empty.body"),
    ],
  }];
  let tightest: AgyQuotaBucket | undefined;
  let where = t(locale, "usage.noQuotas");
  for (const group of groups) for (const bucket of group.buckets) {
    if (!tightest || bucket.usedFraction > tightest.usedFraction) {
      tightest = bucket;
      where = `${windowLabel(bucket, locale)} · ${group.name}`;
    }
  }
  const stats = [...(activity?.stats ?? [])];
  if (tightest || !snapshot?.error) stats.unshift(tile("quota", t(locale, "usage.tightest"),
    tightest ? t(locale, "usage.leftPct", { pct: tightest.remainingPct }) : "—", where,
    undefined, tightest ? pressure(tightest) : "dim"));
  if (!activity?.stats.length) stats.push(tile("turns", t(locale, "usage.stat.turns"), String(data.turnCount), data.activeModelLabel));
  const nodes: TspNode[] = [
    { id: `${base}.stats`, k: "row", p: { key: "stats", role: "omp.usage.stats", gap: "md", wrap: true }, c: stats },
  ];
  if (reports.length) nodes.push({
    id: `${base}.limits`, k: "col", p: { key: "quotas", role: "omp.usage.quotas", gap: "md" },
    c: [sectionHead(`${base}.limits.head`, t(locale, "usage.rule.groups"), active?.name), ...reports],
  });
  if (data.supportsChartKind && tightest) {
    nodes.push({ id: `${base}.chart`, k: "chart", p: {
      key: "chart", kind: "bars", size: "sm", min: 0, max: 100, summary: t(locale, "usage.chart.summary"),
      marks: [
        { value: 75, tone: "warning", title: t(locale, "usage.chart.warn75") },
        { value: 90, tone: "error", title: t(locale, "usage.chart.crit90") },
      ],
      series: groups.flatMap(group => group.buckets.map(bucket => ({
        label: `${group.name} ${windowLabel(bucket, locale)}`, value: bucket.usedPct, tone: pressure(bucket),
        title: t(locale, "usage.chart.tooltip", { group: group.name, bucket: bucket.name, used: bucket.usedPct, rem: bucket.remainingPct }),
      }))),
    } });
  }
  if (data.supportsRuleKind) nodes.push({ id: `${base}.rule`, k: "rule", p: { key: "rule" } });
  if (activity) nodes.push(...activity.overview);
  nodes.push(...session);
  return nodes;
}

function panelFoot(name: "usage" | "context", data: UsagePanelData | ContextPanelData, locale: Locale): TspNode {
  const id = `layer.${name}.foot`;
  const buttons: TspNode[] = [];
  if (name === "context") buttons.push(buildActionButton({
    id: `${id}.settings`, key: "settings", label: t(locale, "common.settings"), act: "open-settings",
    keys: ["s"], icon: "gear", variant: "default", title: t(locale, "context.btn.settingsTitle"), supportsButtonKind: data.supportsButtonKind,
  }));
  buttons.push(buildActionButton({
    id: `${id}.close`, key: "close", label: t(locale, "common.close"), act: "close-overlay",
    ...(name === "usage" && "tab" in data && data.tab === "details" ? {} : { keys: ["escape"] }),
    variant: "primary", tone: "accent", title: t(locale, name === "context" ? "context.btn.closeTitle" : "common.close"),
    supportsButtonKind: data.supportsButtonKind,
  }));
  return {
    id, k: "row", p: { key: "foot", role: "omp.actions", align: "center", gap: "sm" },
    c: [
      { id: `${id}.fill`, k: "spacer", p: { grow: 1, key: "fill" } },
      ...wrapButtonsGroup(`${id}.buttons`, "buttons", buttons, data.supportsButtonsKind, t(locale, `${name}.actionsLabel`), "toolbar"),
    ],
  };
}

export function buildUsageOverlay(data: UsagePanelData, locale: Locale): TspNode {
  const tab = data.tab ?? "overview";
  return {
    id: "layer.usage", k: "overlay", p: {
      key: "usage", role: "omp.overlay.usage", anchor: "center", size: "lg", modal: true, lightDismiss: true,
      head: t(locale, "usage.head"), foot: "layer.usage.foot",
    },
    c: [
      { id: base, k: "col", p: { key: "body", role: "omp.usage.dashboard", gap: "lg" }, c: [
        usageHead(data, locale),
        { id: `${base}.${tab}`, k: "col", p: { key: tab, role: "omp.usage.body", gap: "lg" }, c: usageBody(data, locale) },
      ] },
      panelFoot("usage", data, locale),
    ],
  };
}

export function buildContextOverlay(
  data: ContextPanelData, locale: Locale, buildTree: (paths: readonly string[]) => FileTreeNode[],
): TspNode {
  const id = "layer.context.body";
  const window = contextWindow(data.usage, locale);
  const body: TspNode[] = [];
  if (window) {
    const { amount, detail, free, ratio, pct, title } = window;
    const room = t(locale, "context.free", { count: free.toLocaleString(locale) });
    body.push({
      id: `${id}.summary`, k: "row", p: { key: "summary", role: "omp.context.summary", align: "baseline", wrap: true },
      c: [
        { id: `${id}.used`, k: "text", p: {
          key: "used", role: "omp.context.used", grow: 1, wrap: "none", spans: [{ s: "strong", t: amount }, { s: "dim", t: detail }],
        } },
        { id: `${id}.room`, k: "text", p: { key: "room", role: "omp.context.room", wrap: "none", text: room } },
      ],
    }, {
      id: `${id}.meter`, k: "meter", p: {
        key: "bar", style: "bar", size: "lg", value: ratio, aria: title,
        parts: [
          { value: ratio, token: pct >= 85 ? "error" : pct >= 60 ? "warning" : "accent", label: title },
          { value: 1 - ratio, token: "track", label: room },
        ],
      },
    });
  } else if (data.supportsProgressKind) {
    body.push({ id: `${id}.progress`, k: "progress", p: { key: "progress", value: null, label: t(locale, "context.waitingTelemetry") } });
  } else body.push(text(`${id}.waiting`, t(locale, "context.waitingTelemetry")));
  body.push({ id: `${id}.stats`, k: "stats", p: { key: "stats", items: [
    { label: t(locale, "context.stat.window"), value: window ? formatCompact(window.size) : "—", sub: data.modelLabel },
    { label: t(locale, "context.stat.turns"), value: String(data.turnCount),
      sub: t(locale, "context.stat.turnsSub", { tools: data.toolCount, skills: data.skillCount }) },
  ] } });
  if (data.supportsRuleKind) body.push({ id: `${id}.rule`, k: "rule", p: { key: "rule", label: t(locale, "context.rule.details") } });
  const versions: string[] = [];
  if (data.agentVersion?.trim()) versions.push(`agy ${data.agentVersion.trim().replace(/^v/, "")}`);
  if (data.appVersion?.trim()) versions.push(`agy-omp ${data.appVersion.trim().replace(/^v/, "")}`);
  const items = [
    { k: t(locale, "context.kv.model"), v: data.modelLabel },
    ...contextFacts(data.usage, data.session, locale),
    ...(versions.length ? [{ k: t(locale, "context.kv.version"), v: versions.join(" · ") }] : []),
    ...(data.effortLabel ? [{ k: t(locale, "context.kv.effort"), v: data.effortLabel }] : []),
    { k: t(locale, "context.kv.mode"), v: data.modeLabel },
    ...(data.isOrchestrator ? [{ k: t(locale, "context.kv.orchestrator"), v: data.orchestratorSummary }] : []),
    { k: t(locale, "context.kv.sessionId"), v: data.sessionId ?? t(locale, "common.connecting") },
    { k: t(locale, "context.kv.workspace"), v: data.cwd },
    { k: t(locale, "context.kv.skills"), v: t(locale, "context.kv.skillsVal", { count: data.skillCount }) },
    { k: t(locale, "context.kv.tools"), v: t(locale, "context.kv.toolsVal", { count: data.toolCount }) },
  ];
  body.push({ id: `${id}.kv`, k: "kv", p: { key: "kv", layout: "grid", items } });
  if (data.touchedFiles?.length) {
    const paths = data.touchedFiles;
    body.push({
      id: `${id}.files`, k: "section", p: {
        key: "files", head: t(locale, "context.filesHead", { count: paths.length }), collapsible: true, collapsed: false,
      },
      c: data.supportsTreeKind
        ? [{ id: `${id}.files.tree`, k: "tree", p: { key: "tree", nodes: buildTree(paths) } }]
        : paths.map((path, i) => text(`${id}.files.${i}`, path, undefined, "path")),
    });
  }
  return {
    id: "layer.context", k: "overlay", p: {
      key: "context", role: "omp.overlay.context", anchor: "center", size: "md", modal: true, lightDismiss: true,
      head: [{ t: t(locale, "context.head"), s: "strong" }, { t: ` · ${data.modelLabel}`, s: "muted" }], foot: "layer.context.foot",
    },
    c: [
      { id, k: "col", p: { key: "body", role: "omp.context", gap: "md", grow: 1, min: { h: 0 } }, c: body },
      panelFoot("context", data, locale),
    ],
  };
}
