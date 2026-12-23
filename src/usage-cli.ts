import {
  type AgyQuotaBucket,
  type AgyQuotaSnapshot,
  fetchAgyUsage,
  formatResetCountdown,
  formatUsageMarkdown,
  selectActiveQuotaGroup,
} from "./acp/agy-usage.ts";
import { type Locale, t } from "./i18n/index.ts";
import {
  counters,
  type DailyUsage,
  daysAgo,
  localDay,
  reported,
  UsageHistory,
} from "./usage-history.ts";

export interface UsageCliDay {
  day: string;
  turns: number;
  totalTokens?: number;
  intensity: number;
}

export interface UsageCliSummary {
  turns: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface UsageCliBucket {
  id: string;
  name: string;
  window: string;
  remainingFraction: number;
  remainingPct: number;
  usedPct: number;
  resetTime: string | null;
  resetsIn: string;
  resetsInCompact: string;
}

export interface UsageCliGroup {
  name: string;
  active: boolean;
  buckets: UsageCliBucket[];
}

export interface UsageCliReport {
  fetchedAt: number;
  activeGroup: string | null;
  primaryRemainingPct: number | null;
  primaryRemainingFraction: number | null;
  tone: "accent" | "warn" | "error" | "muted";
  summaryText: string;
  groups: UsageCliGroup[];
  quotaError?: string;
  historyAvailable: boolean;
  today: UsageCliSummary;
  last7Days: UsageCliDay[];
  series: number[];
  total7Days: UsageCliSummary;
  activeDays30: number;
}

export interface BuildUsageReportInput {
  snapshot: AgyQuotaSnapshot | null;
  rows: DailyUsage[] | null;
  activeModel?: string;
  nowMs?: number;
  locale?: Locale;
}

export function formatCompactResetCountdown(
  resetTime: string | null,
  nowMs = Date.now(),
): string {
  if (!resetTime) return "";
  const targetMs = Date.parse(resetTime);
  if (!Number.isFinite(targetMs)) return "";
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return "";

  const totalMins = Math.floor(diffMs / 60_000);
  if (totalMins < 1) return "<1m";

  const totalHours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return hours > 0 ? `${days}d${hours}h` : `${days}d`;
  }
  if (totalHours >= 1) {
    return mins > 0 ? `${totalHours}h${mins}m` : `${totalHours}h`;
  }
  return `${totalMins}m`;
}

export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0";
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(value));
}

function summarizeRows(rows: readonly DailyUsage[]): UsageCliSummary {
  const summary: UsageCliSummary = { turns: 0 };
  for (const row of rows) {
    summary.turns += row.turns;
    for (const key of counters) {
      const value = row[key];
      if (reported(value)) {
        summary[key] = (summary[key] ?? 0) + value;
      }
    }
  }
  return summary;
}

function toneForRemaining(pct: number | null): "accent" | "warn" | "error" | "muted" {
  if (pct == null || !Number.isFinite(pct)) return "muted";
  if (pct <= 10) return "error";
  if (pct <= 25) return "warn";
  return "accent";
}

function formatBucketSummaryText(
  buckets: readonly AgyQuotaBucket[],
  locale: Locale,
): string {
  const b5h = buckets.find((b) => b.window === "5h");
  const bWeekly = buckets.find((b) => b.window === "weekly");
  const parts: string[] = [];
  if (b5h) parts.push(t(locale, "usage.summary.5h", { pct: b5h.remainingPct }));
  if (bWeekly) parts.push(t(locale, "usage.summary.wk", { pct: bWeekly.remainingPct }));
  if (parts.length === 0 && buckets.length > 0) {
    const first = buckets[0]!;
    parts.push(`${first.window || first.name} ${first.remainingPct}%`);
  }
  return parts.join(" · ");
}

export function buildUsageReport(input: BuildUsageReportInput): UsageCliReport {
  const nowMs = input.nowMs ?? Date.now();
  const locale = input.locale ?? "en";
  const activeModel = input.activeModel ?? "";
  const snapshot = input.snapshot;
  const rows = input.rows;

  const hasGroups = snapshot != null && snapshot.groups.length > 0;
  const activeGroupObj = hasGroups ? selectActiveQuotaGroup(snapshot, activeModel) : null;

  const groups: UsageCliGroup[] = hasGroups
    ? snapshot.groups.map((g) => ({
        name: g.name,
        active: activeGroupObj != null && g.name === activeGroupObj.name,
        buckets: g.buckets.map((b) => ({
          id: b.id,
          name: b.name,
          window: b.window,
          remainingFraction: b.remainingFraction,
          remainingPct: b.remainingPct,
          usedPct: b.usedPct,
          resetTime: b.resetTime,
          resetsIn: formatResetCountdown(b.resetTime, nowMs, locale),
          resetsInCompact: formatCompactResetCountdown(b.resetTime, nowMs),
        })),
      }))
    : [];

  let primaryRemainingPct: number | null = null;
  let primaryRemainingFraction: number | null = null;
  if (activeGroupObj && activeGroupObj.buckets.length > 0) {
    let minBucket = activeGroupObj.buckets[0]!;
    for (let i = 1; i < activeGroupObj.buckets.length; i++) {
      const candidate = activeGroupObj.buckets[i]!;
      if (candidate.remainingFraction < minBucket.remainingFraction) {
        minBucket = candidate;
      }
    }
    primaryRemainingPct = minBucket.remainingPct;
    primaryRemainingFraction = minBucket.remainingFraction;
  }

  const historyAvailable = rows !== null;
  const safeRows = rows ?? [];
  const todayKey = localDay(new Date(nowMs));
  const byDay = new Map<string, DailyUsage[]>();
  for (const row of safeRows) {
    let list = byDay.get(row.day);
    if (!list) {
      list = [];
      byDay.set(row.day, list);
    }
    list.push(row);
  }

  const dayKeys7: string[] = [];
  for (let offset = 6; offset >= 0; offset--) {
    dayKeys7.push(localDay(daysAgo(nowMs, offset)));
  }

  const raw7Days = dayKeys7.map((day) => {
    const daySummary = summarizeRows(byDay.get(day) ?? []);
    return { day, ...daySummary };
  });
  const maxTurns = raw7Days.reduce((max, item) => Math.max(max, item.turns), 0);
  const last7Days: UsageCliDay[] = raw7Days.map((item) => ({
    day: item.day,
    turns: item.turns,
    ...(reported(item.totalTokens) ? { totalTokens: item.totalTokens } : {}),
    intensity: maxTurns > 0 ? Math.min(1, item.turns / maxTurns) : 0,
  }));
  const series = last7Days.map((d) => Number(d.intensity.toFixed(4)));

  const daySet7 = new Set(dayKeys7);
  const rows7 = safeRows.filter((row) => daySet7.has(row.day));
  const total7Days = summarizeRows(rows7);
  const today = summarizeRows(byDay.get(todayKey) ?? []);

  const daySet30 = new Set<string>();
  for (let offset = 29; offset >= 0; offset--) {
    daySet30.add(localDay(daysAgo(nowMs, offset)));
  }
  const activeDaySet = new Set<string>();
  for (const row of safeRows) {
    if (daySet30.has(row.day) && row.turns > 0) {
      activeDaySet.add(row.day);
    }
  }

  const quotaError =
    snapshot?.error && !hasGroups
      ? snapshot.error
      : snapshot == null
        ? undefined
        : !hasGroups
          ? t(locale, "usage.md.noData")
          : undefined;

  let summaryText = "—";
  if (activeGroupObj && activeGroupObj.buckets.length > 0) {
    summaryText = formatBucketSummaryText(activeGroupObj.buckets, locale);
  } else if (historyAvailable) {
    summaryText = `${today.turns}t`;
  }

  return {
    fetchedAt: snapshot?.fetchedAt ?? nowMs,
    activeGroup: activeGroupObj?.name ?? null,
    primaryRemainingPct,
    primaryRemainingFraction,
    tone: toneForRemaining(primaryRemainingPct),
    summaryText,
    groups,
    ...(quotaError ? { quotaError } : {}),
    historyAvailable,
    today,
    last7Days,
    series,
    total7Days,
    activeDays30: activeDaySet.size,
  };
}

export function formatUsageCliText(
  report: UsageCliReport,
  snapshot: AgyQuotaSnapshot | null,
  activeModel: string,
  nowMs: number,
  locale: Locale,
): string {
  const sections: string[] = [];
  if (snapshot) {
    sections.push(formatUsageMarkdown(snapshot, activeModel, nowMs, locale));
  }
  if (report.historyAvailable) {
    const todayTokens = reported(report.today.totalTokens)
      ? ` · ${formatCompactTokens(report.today.totalTokens)} tok`
      : "";
    const weekTokens = reported(report.total7Days.totalTokens)
      ? ` · ${formatCompactTokens(report.total7Days.totalTokens)} tok`
      : "";
    const lines =
      locale === "zh"
        ? [
            `- 今日：${report.today.turns} 轮${todayTokens}`,
            `- 近 7 天：${report.total7Days.turns} 轮${weekTokens}`,
            `- 近 30 天活跃：${report.activeDays30} 天`,
          ]
        : [
            `- Today: ${report.today.turns} turns${todayTokens}`,
            `- Last 7 days: ${report.total7Days.turns} turns${weekTokens}`,
            `- Active days (30d): ${report.activeDays30}`,
          ];
    sections.push(lines.join("\n"));
  } else {
    sections.push(t(locale, "usage.historyError"));
  }
  return sections.join("\n\n");
}

export interface UsageCliArgs {
  json: boolean;
  showHelp: boolean;
  activeModel: string;
  agyBinary?: string;
  language?: "auto" | "en" | "zh";
}

export function parseUsageCliArgs(
  argv: string[],
  normalizeLang: (raw: string | undefined) => "auto" | "en" | "zh" | undefined,
): UsageCliArgs {
  let json = false;
  let showHelp = false;
  let activeModel = "";
  let agyBinary: string | undefined;
  let language: "auto" | "en" | "zh" | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      showHelp = true;
    } else if (a === "--json") {
      json = true;
    } else if (a === "--model" && i + 1 < argv.length) {
      activeModel = argv[++i]!;
    } else if (a.startsWith("--model=")) {
      activeModel = a.slice("--model=".length);
    } else if (a === "--agy-bin" && i + 1 < argv.length) {
      agyBinary = argv[++i]!;
    } else if (a.startsWith("--agy-bin=")) {
      agyBinary = a.slice("--agy-bin=".length);
    } else if (a === "--lang" && i + 1 < argv.length) {
      language = normalizeLang(argv[++i]);
    } else if (a.startsWith("--lang=")) {
      language = normalizeLang(a.slice("--lang=".length));
    }
  }

  return { json, showHelp, activeModel, agyBinary, language };
}

export async function collectUsageCliResult(opts: {
  activeModel?: string;
  agyBinary?: string;
  locale: Locale;
  historyPath?: string;
  nowMs?: number;
}): Promise<{ report: UsageCliReport; snapshot: AgyQuotaSnapshot; ok: boolean }> {
  const nowMs = opts.nowMs ?? Date.now();
  const history = new UsageHistory(opts.historyPath);
  const snapshot = await fetchAgyUsage({
    binary: opts.agyBinary,
    locale: opts.locale,
  });
  const rows = history.read(nowMs);
  const report = buildUsageReport({
    snapshot,
    rows,
    activeModel: opts.activeModel,
    nowMs,
    locale: opts.locale,
  });
  const ok = snapshot.groups.length > 0 || report.historyAvailable;
  return { report, snapshot, ok };
}
