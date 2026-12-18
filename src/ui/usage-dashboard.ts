import type { AcpTurnUsage, AcpUsageUpdate } from "../acp/types.ts";
import { type Locale, type MessageKey, t } from "../i18n/index.ts";
import type { TspNode, TspScrollBy } from "../tsp/types.ts";
import { counters, type DailyUsage, daysAgo, localDay, modelName, reported } from "../usage-history.ts";
import { formatCompact, formatDuration } from "./composer.ts";
import type { TranscriptItem } from "./transcript.ts";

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

export interface SessionUsage {
  turnCount: number;
  totals: Totals;
  turns: Array<{ model: string; durationMs?: number; usage?: AcpTurnUsage; tools: number; contextPct?: number }>;
}

// Replayed prompts count toward conversation length, never toward measured
// usage. Only the terminal reply/standalone turn has a finalized snapshot.
export function sessionUsage(items: readonly TranscriptItem[], enabled: boolean): SessionUsage {
  const session: SessionUsage = { turnCount: 0, totals: { turns: 0 }, turns: [] };
  for (const item of items) {
    if (item.kind === "prompt" && !item.isSteer) session.turnCount++;
    if (!enabled || (item.kind !== "reply" && item.kind !== "turn") || !item.turn) continue;
    const { model, usage, done, failed, stopped, contextPct } = item.turn;
    add(session.totals, 1, usage);
    session.turns.push({ model: modelName(model), durationMs: item.durationMs, usage, tools: done + failed + stopped, contextPct });
  }
  return session;
}

export function contextFacts(usage: AcpUsageUpdate | null, session: SessionUsage | undefined, locale: Locale) {
  const facts: Array<{ k: string; v: string }> = [];
  if (usage && usage.size > 0 && reported(usage.used)) {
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

function kv(key: string, items: Array<{ k: string; v: string }>): TspNode {
  return { id: `layer.usage.body.${key}`, k: "kv", p: { key, items } };
}

function note(key: string, text: string, tone = "muted"): TspNode {
  return { id: `layer.usage.body.${key}`, k: "text", p: { key, text, tone, wrap: "word", role: "omp.usage.footnote" } };
}

export function sessionNodes(session: SessionUsage, usage: AcpUsageUpdate | null, details: boolean, locale: Locale): TspNode[] {
  const facts = contextFacts(usage, session, locale);
  if (usage && usage.size > 0 && reported(usage.used)) facts.unshift({ k: t(locale, "usage.stat.contextUsed"), v: `${formatCompact(usage.used)} / ${formatCompact(usage.size)}` });
  const nodes = facts.length ? [kv("session", facts)] : [];
  if (!details) return nodes;
  if (!session.turns.length) return [...nodes, note("noTurns", t(locale, "usage.noTurns"))];
  nodes.push(note("reported", t(locale, "usage.reported")));
  const items = [];
  for (let i = session.turns.length - 1; i >= 0; i--) {
    const turn = session.turns[i]!;
    const parts = [turn.model || t(locale, "common.unknown")];
    if (turn.durationMs != null) parts.push(formatDuration(turn.durationMs));
    if (turn.contextPct != null) parts.push(t(locale, "turn.context", { pct: turn.contextPct }));
    parts.push(`${t(locale, "sessionInfo.stat.tools")} ${turn.tools}`);
    items.push({ k: `#${i + 1}`, v: `${parts.join(" · ")} · ${describe(turn.usage, locale)}` });
  }
  nodes.push(kv("turns", items));
  return nodes;
}

export interface Activity {
  overview: TspNode[];
  details: TspNode[];
}

export function buildActivity(rows: DailyUsage[] | null, now: number, locale: Locale, chart: boolean, failed: boolean): Activity {
  const warning = failed || !rows ? [note("historyError", t(locale, "usage.historyError"), "warning")] : [];
  if (!rows) return { overview: warning, details: warning };
  const days = new Map<string, Totals>();
  const models = new Map<string, Totals>();
  const month = localDay(daysAgo(now, 29));
  let yearTurns = 0, monthTurns = 0;
  for (const row of rows) {
    const day = days.get(row.day) ?? { turns: 0 };
    add(day, row.turns, row);
    days.set(row.day, day);
    yearTurns += row.turns;
    if (row.day >= month) {
      monthTurns += row.turns;
      const model = models.get(row.model) ?? { turns: 0 };
      add(model, row.turns, row);
      models.set(row.model, model);
    }
  }
  let peak = 0, busiest = "—";
  for (const [day, value] of days) if (value.turns > peak) { peak = value.turns; busiest = day; }
  const overview: TspNode[] = [...warning, {
    id: "layer.usage.body.activityStats", k: "stats", p: { key: "activityStats", items: [
      { label: t(locale, "usage.year"), value: String(yearTurns), sub: t(locale, "usage.active", { days: days.size }) },
      { label: t(locale, "usage.month"), value: String(monthTurns), sub: t(locale, "usage.stat.turns") },
      { label: t(locale, "usage.peak"), value: peak ? String(peak) : "—", sub: busiest },
    ] },
  }];
  const details = [...warning];
  if (!yearTurns) overview.push(note("empty", t(locale, "usage.empty")));
  const summary = t(locale, "usage.activity", { from: localDay(daysAgo(now, 364)), to: localDay(new Date(now)) });
  overview.push(note("range", summary));
  if (chart && yearTurns) {
    const start = daysAgo(now, 364);
    const offset = (start.getDay() + 6) % 7;
    const cells = Array.from({ length: 7 }, () => [] as (number | null)[]);
    const tips = Array.from({ length: 7 }, () => [] as (string | null)[]);
    const cols: Array<{ at: number; label: string }> = [];
    const monthName = new Intl.DateTimeFormat(locale, { month: "short" });
    for (let i = 0; i < Math.ceil((365 + offset) / 7) * 7; i++) {
      const n = i - offset, row = i % 7;
      if (n < 0 || n >= 365) { cells[row]!.push(null); tips[row]!.push(null); continue; }
      const date = daysAgo(now, 364 - n);
      const key = localDay(date), day = days.get(key);
      if (date.getDate() === 1) cols.push({ at: Math.floor(i / 7), label: monthName.format(date) });
      cells[row]!.push(day ? Math.max(0.25, Math.sqrt(day.turns / peak)) : 0);
      tips[row]!.push(`${key} · ${t(locale, "usage.stat.turns")} ${day?.turns ?? 0}${day ? ` · ${describe(day, locale)}` : ""}`);
    }
    overview.push({ id: "layer.usage.body.heatmap", k: "chart", p: {
      key: "heatmap", kind: "heatmap", token: "accent", size: "md", summary, cells, tips, cols,
      rows: locale === "zh" ? ["一", "", "三", "", "五", "", "日"] : ["Mon", "", "Wed", "", "Fri", "", "Sun"],
    } });
  }
  if (models.size) {
    const ranked = [...models].sort((a, b) => b[1].turns - a[1].turns);
    const title = t(locale, "usage.models");
    if (chart) overview.push(note("shareTitle", title), { id: "layer.usage.body.share", k: "chart", p: {
      key: "share", kind: "bars", size: "sm", summary: title,
      series: ranked.map(([name, value]) => ({ label: name || t(locale, "common.unknown"), value: value.turns, title: describe(value, locale) })),
    } });
    const breakdown = [note("modelsTitle", title), kv("models", ranked.map(([name, value]) => ({
      k: name || t(locale, "common.unknown"),
      v: `${value.turns} (${Math.round(value.turns * 100 / monthTurns)}%) · ${describe(value, locale)}`,
    })))];
    if (!chart) overview.push(...breakdown);
    details.push(...breakdown);
  }
  return { overview, details };
}
