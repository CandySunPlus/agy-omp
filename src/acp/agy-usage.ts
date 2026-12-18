import { type Locale, t } from "../i18n/index.ts";

export interface AgyQuotaBucket {
  id: string;
  name: string;
  description?: string;
  window: "5h" | "weekly" | string;
  remainingFraction: number;
  usedFraction: number;
  remainingPct: number;
  usedPct: number;
  resetTime: string | null;
}

export interface AgyQuotaGroup {
  name: string;
  description?: string;
  buckets: AgyQuotaBucket[];
}

export interface AgyQuotaSnapshot {
  fetchedAt: number;
  description?: string;
  groups: AgyQuotaGroup[];
  error?: string;
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function inferWindowFromName(name: string): "5h" | "weekly" | string {
  const low = name.toLowerCase();
  if (low.includes("5-hour") || low.includes("5 hour") || low.includes("five hour") || low.includes("5h")) {
    return "5h";
  }
  if (low.includes("weekly") || low.includes("week")) {
    return "weekly";
  }
  return low;
}

function parseTsvFallback(text: string, fetchedAt: number): AgyQuotaSnapshot | null {
  const groupMap = new Map<string, AgyQuotaBucket[]>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.includes("\t")) continue;
    const cols = line.split("\t");
    if (cols.length < 3) continue;
    const groupName = cols[0]!.trim();
    const bucketName = cols[1]!.trim();
    const pctMatch = /(\d+(?:\.\d+)?)\s*%/.exec(cols[2] ?? "");
    if (!groupName || !bucketName || !pctMatch) continue;
    const pctNum = Math.max(0, Math.min(100, Number(pctMatch[1])));
    const remainingFraction = clamp01(pctNum / 100);
    const remainingPct = Math.round(remainingFraction * 100);
    const usedFraction = clamp01(1 - remainingFraction);
    const usedPct = 100 - remainingPct;
    const resetRaw = (cols[3] ?? "").trim();
    const win = inferWindowFromName(bucketName);
    const list = groupMap.get(groupName) ?? [];
    list.push({
      id: `${groupName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${win}`,
      name: bucketName,
      window: win,
      remainingFraction,
      usedFraction,
      remainingPct,
      usedPct,
      resetTime: resetRaw || null,
    });
    groupMap.set(groupName, list);
  }
  if (groupMap.size === 0) return null;
  const groups: AgyQuotaGroup[] = [];
  for (const [name, buckets] of groupMap) {
    groups.push({ name, buckets });
  }
  return { fetchedAt, groups };
}

export function parseAgyUsageJson(raw: string, fetchedAt = Date.now()): AgyQuotaSnapshot | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: Record<string, any> | null = null;
  try {
    parsed = JSON.parse(trimmed) as Record<string, any>;
  } catch {
    // Handle leading non-JSON log lines by slicing from first '{' to last '}'
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as Record<string, any>;
      } catch {
        // Fall through to line-by-line JSON / TSV fallback
      }
    }
    if (!parsed) {
      for (const line of trimmed.split(/\r?\n/)) {
        const l = line.trim();
        if (!l.startsWith("{")) continue;
        try {
          parsed = JSON.parse(l) as Record<string, any>;
          break;
        } catch {
          // continue
        }
      }
    }
  }

  if (parsed && typeof parsed === "object") {
    const data = parsed.command?.data;
    if (data && Array.isArray(data.groups)) {
      const groups: AgyQuotaGroup[] = [];
      for (const g of data.groups) {
        if (!g || typeof g !== "object" || typeof g.name !== "string") continue;
        const buckets: AgyQuotaBucket[] = [];
        if (Array.isArray(g.buckets)) {
          for (const b of g.buckets) {
            if (!b || typeof b !== "object") continue;
            const name = typeof b.name === "string" ? b.name : String(b.id ?? "Quota");
            const win =
              typeof b.window === "string" && b.window.trim()
                ? b.window.trim()
                : inferWindowFromName(name);
            const rawRem =
              typeof b.remaining_fraction === "number"
                ? b.remaining_fraction
                : typeof b.remainingFraction === "number"
                  ? b.remainingFraction
                  : 1;
            const remainingFraction = clamp01(rawRem);
            const remainingPct = Math.round(remainingFraction * 100);
            const usedFraction = clamp01(1 - remainingFraction);
            const usedPct = 100 - remainingPct;
            const resetTime =
              typeof b.reset_time === "string" && b.reset_time.trim()
                ? b.reset_time.trim()
                : typeof b.resetTime === "string" && b.resetTime.trim()
                  ? b.resetTime.trim()
                  : null;
            buckets.push({
              id: typeof b.id === "string" ? b.id : `${g.name}-${win}`,
              name,
              ...(typeof b.description === "string" && b.description.trim()
                ? { description: b.description.trim() }
                : {}),
              window: win,
              remainingFraction,
              usedFraction,
              remainingPct,
              usedPct,
              resetTime,
            });
          }
        }
        groups.push({
          name: g.name,
          ...(typeof g.description === "string" && g.description.trim()
            ? { description: g.description.trim() }
            : {}),
          buckets,
        });
      }
      if (groups.length > 0) {
        return {
          fetchedAt,
          ...(typeof data.description === "string" && data.description.trim()
            ? { description: data.description.trim() }
            : {}),
          groups,
        };
      }
    }

    if (typeof parsed.response === "string") {
      const fromTsv = parseTsvFallback(parsed.response, fetchedAt);
      if (fromTsv) return fromTsv;
    }
  }

  return parseTsvFallback(trimmed, fetchedAt);
}

export function selectActiveQuotaGroup(
  snapshot: AgyQuotaSnapshot,
  activeModel: string,
): AgyQuotaGroup | null {
  if (!snapshot.groups || snapshot.groups.length === 0) return null;
  const q = activeModel.trim().toLowerCase();
  if (q) {
    // 1. Direct match against group description (which lists model names)
    const cleanQ = q.replace(/\s*\([^)]*\)\s*/g, " ").trim();
    const byDesc = snapshot.groups.find((g) => {
      const desc = g.description?.toLowerCase() ?? "";
      return (desc && desc.includes(q)) || (cleanQ && desc.includes(cleanQ));
    });
    if (byDesc) return byDesc;

    // 2. Heuristic match for 3P (Claude/GPT) vs Gemini/Orchestrator
    if (/(claude|gpt|opus|sonnet|haiku|o1|o3|o4)/i.test(q)) {
      const thirdParty = snapshot.groups.find((g) => /(claude|gpt|3p)/i.test(g.name));
      if (thirdParty) return thirdParty;
    }
    if (/(gemini|orchestrator|neon|carbon|argon|hydrogen)/i.test(q)) {
      const gemini = snapshot.groups.find((g) => /gemini/i.test(g.name));
      if (gemini) return gemini;
    }
  }
  return snapshot.groups[0] ?? null;
}

export function formatResetCountdown(
  resetTime: string | null,
  nowMs = Date.now(),
  locale: Locale = "en",
): string {
  if (!resetTime) return "";
  const targetMs = Date.parse(resetTime);
  if (!Number.isFinite(targetMs)) return "";
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return "";

  const totalMins = Math.floor(diffMs / 60_000);
  if (totalMins < 1) return t(locale, "usage.countdown.subMin");

  const totalHours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return hours > 0
      ? t(locale, "usage.countdown.daysHours", { days, hours })
      : t(locale, "usage.countdown.days", { days });
  }
  if (totalHours >= 1) {
    return mins > 0
      ? t(locale, "usage.countdown.hoursMins", { hours: totalHours, mins })
      : t(locale, "usage.countdown.hours", { hours: totalHours });
  }
  return t(locale, "usage.countdown.mins", { mins: totalMins });
}

export function formatQuotaSummarySeg(
  snapshot: AgyQuotaSnapshot,
  activeModel: string,
  nowMs = Date.now(),
  locale: Locale = "en",
): { text: string; tone?: "warning" | "error"; tooltip: string } | null {
  const active = selectActiveQuotaGroup(snapshot, activeModel);
  if (!active || active.buckets.length === 0) return null;

  const b5h = active.buckets.find((b) => b.window === "5h");
  const bWeekly = active.buckets.find((b) => b.window === "weekly");

  const parts: string[] = [];
  if (b5h) parts.push(t(locale, "usage.summary.5h", { pct: b5h.remainingPct }));
  if (bWeekly) parts.push(t(locale, "usage.summary.wk", { pct: bWeekly.remainingPct }));
  if (parts.length === 0) {
    const first = active.buckets[0]!;
    parts.push(`${first.window || first.name} ${first.remainingPct}%`);
  }

  const minRem = Math.min(...active.buckets.map((b) => b.remainingPct));
  const tone: "warning" | "error" | undefined =
    minRem <= 10 ? "error" : minRem <= 25 ? "warning" : undefined;

  const tipLines: string[] = [];
  for (const g of snapshot.groups) {
    const isAct = g.name === active.name;
    const bucketSummary = g.buckets
      .map((b) => {
        const w =
          b.window === "5h"
            ? t(locale, "usage.window.short.5h")
            : b.window === "weekly"
              ? t(locale, "usage.window.short.weekly")
              : b.name;
        const reset = formatResetCountdown(b.resetTime, nowMs, locale);
        return reset
          ? `${w} ${b.remainingPct}% (${t(locale, "usage.resetsInInline", { time: reset })})`
          : `${w} ${b.remainingPct}%`;
      })
      .join(" · ");
    tipLines.push(
      t(locale, "usage.summary.tipLine", {
        name: g.name,
        active: isAct ? t(locale, "usage.groupActiveSuffix") : "",
        summary: bucketSummary,
      }),
    );
  }
  tipLines.push(t(locale, "usage.summary.tipHint"));

  return {
    text: parts.join(" · "),
    ...(tone ? { tone } : {}),
    tooltip: tipLines.join("\n"),
  };
}

export function formatUsageMarkdown(
  snapshot: AgyQuotaSnapshot,
  activeModel = "",
  nowMs = Date.now(),
  locale: Locale = "en",
): string {
  if (snapshot.error || snapshot.groups.length === 0) {
    return t(locale, "usage.md.error", {
      error: snapshot.error || t(locale, "usage.md.noData"),
    });
  }

  const active = selectActiveQuotaGroup(snapshot, activeModel);
  const rows: string[] = [
    `| ${t(locale, "usage.md.colGroup")} | ${t(locale, "usage.md.colWindow")} | ${t(locale, "usage.md.colRemaining")} | ${t(locale, "usage.md.colResets")} |`,
    "| --- | --- | --- | --- |",
  ];

  for (const g of snapshot.groups) {
    const groupLabel =
      active && g.name === active.name
        ? `**${g.name}**${t(locale, "usage.groupActiveSuffix")}`
        : g.name;
    for (const b of g.buckets) {
      const winLabel =
        b.window === "5h"
          ? t(locale, "usage.table.win5h")
          : b.window === "weekly"
            ? t(locale, "usage.table.winWeekly")
            : b.name;
      const reset = formatResetCountdown(b.resetTime, nowMs, locale) || t(locale, "usage.full");
      rows.push(`| ${groupLabel} | ${winLabel} | **${b.remainingPct}%** | ${reset} |`);
    }
  }

  const summaryParts = active
    ? active.buckets.map((b) => {
        const w =
          b.window === "5h"
            ? t(locale, "usage.window.short.5h")
            : b.window === "weekly"
              ? t(locale, "usage.window.short.weekly")
              : b.name;
        return `**${w} ${b.remainingPct}%**`;
      })
    : [];
  const headline =
    active && summaryParts.length > 0
      ? t(locale, "usage.md.headlineWithSummary", {
          group: active.name,
          summary: summaryParts.join(" · "),
        })
      : t(locale, "usage.md.headline");

  return `${headline}\n\n${rows.join("\n")}`;
}

export async function fetchAgyUsage(opts?: {
  binary?: string;
  timeoutMs?: number;
  locale?: Locale;
  signal?: AbortSignal;
}): Promise<AgyQuotaSnapshot> {
  const bin = opts?.binary ?? "agy";
  const timeoutMs = opts?.timeoutMs ?? 12_000;
  const locale = opts?.locale ?? "en";
  const signal = opts?.signal;
  const fetchedAt = Date.now();

  if (signal?.aborted) {
    return {
      fetchedAt,
      groups: [],
      error: "Aborted",
    };
  }

  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  try {
    proc = Bun.spawn([bin, "usage", "--json"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    });

    const timeoutPromise = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });

    const resultPromise = (async () => {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc!.stdout as ReadableStream<Uint8Array>).text(),
        new Response(proc!.stderr as ReadableStream<Uint8Array>).text(),
        proc!.exited,
      ]);
      return { stdout, stderr, exitCode };
    })();

    const racers: Array<
      Promise<"timeout" | "aborted" | { stdout: string; stderr: string; exitCode: number }>
    > = [resultPromise, timeoutPromise];

    if (signal) {
      const abortPromise = new Promise<"aborted">((resolve) => {
        onAbort = () => resolve("aborted");
        if (signal.aborted) {
          resolve("aborted");
        } else {
          signal.addEventListener("abort", onAbort, { once: true });
        }
      });
      racers.push(abortPromise);
    }

    const raced = await Promise.race(racers);
    if (raced === "aborted") {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      return {
        fetchedAt,
        groups: [],
        error: "Aborted",
      };
    }
    if (raced === "timeout") {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      return {
        fetchedAt,
        groups: [],
        error: t(locale, "usage.fetchTimeout", {
          secs: Math.round(timeoutMs / 1000),
          bin,
        }),
      };
    }

    const parsed = parseAgyUsageJson(raced.stdout, fetchedAt);
    if (parsed && parsed.groups.length > 0) {
      return parsed;
    }

    const errDetail = raced.stderr.trim() || raced.stdout.trim() || `exit code ${raced.exitCode}`;
    return {
      fetchedAt,
      groups: [],
      error: errDetail.slice(0, 200),
    };
  } catch (err) {
    return {
      fetchedAt,
      groups: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
