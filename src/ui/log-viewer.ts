import { formatLogEntryJson, type LogEntry, type LogLevel } from "../diagnostics/logger.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";

export const LOG_VIEWER_PICKER_ID = "layer.logs";

export type LogLevelFilter = "all" | LogLevel;

export interface LogViewerState {
  query: string;
  levelFilter: LogLevelFilter;
  selectedId: string | null;
  checkedIds: string[];
  statusMessage?: string;
}

export interface FilteredLogRow {
  itemId: string;
  entry: LogEntry;
  hits: Array<[number, number]>;
}

const LEVEL_TONES: Record<LogLevel, string> = {
  error: "error",
  warn: "warning",
  info: "info",
  debug: "muted",
};

export function findSubstringHits(text: string, needle: string): Array<[number, number]> {
  if (!needle) return [];
  const lower = text.toLowerCase();
  const out: Array<[number, number]> = [];
  for (
    let at = lower.indexOf(needle);
    at !== -1;
    at = lower.indexOf(needle, at + needle.length)
  ) {
    out.push([at, at + needle.length]);
    if (out.length >= 8) break;
  }
  return out;
}

export function createInitialLogViewerState(entries: readonly LogEntry[]): LogViewerState {
  const newest = entries.length > 0 ? entries[entries.length - 1] : undefined;
  return {
    query: "",
    levelFilter: "all",
    selectedId: newest ? `log:${newest.id}` : null,
    checkedIds: [],
  };
}

/**
 * Filters diagnostic log entries newest-first by level and search query,
 * computing per-level tab counts and highlight ranges for `picker`.
 */
export function filterLogEntries(
  entries: readonly LogEntry[],
  state: LogViewerState,
): {
  rows: FilteredLogRow[];
  counts: Record<LogLevelFilter, number>;
} {
  const counts: Record<LogLevelFilter, number> = {
    all: entries.length,
    error: 0,
    warn: 0,
    info: 0,
    debug: 0,
  };
  for (const e of entries) {
    counts[e.level] += 1;
  }

  const needle = state.query.trim().toLowerCase();
  const rows: FilteredLogRow[] = [];

  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (state.levelFilter !== "all" && entry.level !== state.levelFilter) {
      continue;
    }
    const label = entry.message;
    const hits = needle ? findSubstringHits(label, needle) : [];
    if (needle && hits.length === 0) {
      const haystack = `${entry.source} ${entry.level} ${entry.raw}`.toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    rows.push({
      itemId: `log:${entry.id}`,
      entry,
      hits,
    });
  }

  return { rows, counts };
}

function summarizeFields(fields?: Record<string, unknown>): string | undefined {
  if (!fields) return undefined;
  const pairs = Object.entries(fields).map(([key, val]) => {
    const formatted = typeof val === "string" ? val : JSON.stringify(val);
    return `${key}=${formatted}`;
  });
  return pairs.length > 0 ? pairs.join(" ").replace(/\s+/g, " ").slice(0, 140) : undefined;
}

/**
 * Builds the `/logs` Tern `picker` sheet matching OMP's `apps/log-viewer/log-viewer.tsx`:
 * level filter tabs, `source` & `time` columns, level dots, multi-select actions, and JSON preview below.
 */
export function buildLogViewerOverlay(
  state: LogViewerState,
  entries: readonly LogEntry[],
  locale: Locale = "en",
): TspNode {
  const { rows, counts } = filterLogEntries(entries, state);
  const hitsById: Record<string, Array<[number, number]>> = {};

  const items = rows.map((row) => {
    if (row.hits.length > 0) {
      hitsById[row.itemId] = row.hits;
    }
    const detail = summarizeFields(row.entry.fields);
    return {
      id: row.itemId,
      label: row.entry.message.replace(/\s+/g, " "),
      ...(detail ? { detail } : {}),
      dot: LEVEL_TONES[row.entry.level],
      facts: {
        source: row.entry.source,
        time: row.entry.ts,
      },
    };
  });

  const order: Array<string | { group: string; label: string; count?: number }> = [];
  if (items.length > 0) {
    order.push({
      group: "session",
      label: t(locale, "logs.group.session"),
      count: items.length,
    });
    for (const it of items) {
      order.push(it.id);
    }
  }

  const activeSelectedId =
    state.selectedId && items.some((it) => it.id === state.selectedId)
      ? state.selectedId
      : (items[0]?.id ?? null);

  const selectedEntry = activeSelectedId
    ? rows.find((r) => r.itemId === activeSelectedId)?.entry
    : undefined;

  const previewChildren: TspNode[] = selectedEntry
    ? [
        {
          id: `${LOG_VIEWER_PICKER_ID}.preview`,
          k: "code",
          p: {
            key: `entry:${selectedEntry.id}`,
            text: formatLogEntryJson(selectedEntry),
            lang: "json",
            wrap: true,
          },
        },
      ]
    : [];

  const subtitleParts = [
    t(locale, "logs.subtitle", { visible: rows.length, total: entries.length }),
    state.checkedIds.length > 0
      ? t(locale, "logs.subtitleSelected", { count: state.checkedIds.length })
      : undefined,
  ].filter(Boolean);

  return {
    id: LOG_VIEWER_PICKER_ID,
    k: "picker",
    p: {
      key: "logs",
      role: "omp.app.logs",
      icon: "terminal",
      title: t(locale, "logs.title"),
      subtitle: subtitleParts.join(" · "),
      noun: t(locale, "logs.noun"),
      size: "lg",
      layout: "rows",
      preview: selectedEntry ? "below" : "none",
      query: state.query,
      cursor: state.query.length,
      placeholder: t(locale, "logs.placeholder"),
      tabs: [
        { id: "all", label: t(locale, "logs.tab.all"), count: counts.all },
        { id: "error", label: t(locale, "logs.tab.error"), count: counts.error },
        { id: "warn", label: t(locale, "logs.tab.warn"), count: counts.warn },
        { id: "info", label: t(locale, "logs.tab.info"), count: counts.info },
        { id: "debug", label: t(locale, "logs.tab.debug"), count: counts.debug },
      ],
      tab: state.levelFilter,
      columns: [
        { id: "source", head: t(locale, "logs.col.source"), format: "dim", priority: 1 },
        { id: "time", head: t(locale, "logs.col.time"), format: "time", priority: 0 },
      ],
      items,
      order,
      hits: hitsById,
      ...(activeSelectedId ? { selected: activeSelectedId } : {}),
      current: state.checkedIds,
      total: entries.length,
      empty: state.query ? t(locale, "logs.emptyMatch") : t(locale, "logs.empty"),
      ...(state.statusMessage ? { message: state.statusMessage } : {}),
      actions: [
        {
          id: "logs-copy",
          label: t(locale, "logs.action.copy"),
          keys: ["ctrl", "c"],
          primary: true,
        },
        {
          id: "logs-select-all",
          label: t(locale, "logs.action.all"),
          keys: ["ctrl", "a"],
        },
        {
          id: "logs-refresh",
          label: t(locale, "logs.action.refresh"),
          keys: ["r"],
        },
        {
          id: "logs-clear",
          label: t(locale, "logs.action.clear"),
          danger: true,
        },
        {
          id: "logs-close",
          label: t(locale, "common.close"),
          keys: ["esc"],
          end: true,
        },
      ],
    },
    ...(previewChildren.length > 0 ? { c: previewChildren } : {}),
  };
}
