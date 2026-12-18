import {
  formatMcpScopeLabel,
  formatMcpStatusLabel,
  type McpInventorySnapshot,
  type McpScope,
  type McpServerRecord,
  type McpServerStatus,
} from "../acp/project-mcp.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { findSubstringHits } from "./log-viewer.ts";
import type { McpAddWizard } from "./mcp-add-wizard.ts";

export const MCP_VIEWER_PICKER_ID = "layer.mcp";

export type McpScopeFilter = "all" | McpScope;

export interface McpViewerState {
  wizard?: McpAddWizard;
  query: string;
  scopeFilter: McpScopeFilter;
  selectedId: string | null;
  statusMessage?: string;
  busy?: boolean;
}

export interface FilteredMcpRow {
  itemId: string;
  record: McpServerRecord;
  hits: Array<[number, number]>;
}

const STATUS_DOT: Record<McpServerStatus, string> = {
  active: "success",
  disabled: "muted",
  "disabled-by-setting": "muted",
  untrusted: "warning",
  unsupported: "error",
  error: "error",
};

const STATUS_BADGE_TONE: Record<McpServerStatus, string> = {
  active: "success",
  disabled: "muted",
  "disabled-by-setting": "muted",
  untrusted: "warning",
  unsupported: "error",
  error: "error",
};

export function createInitialMcpViewerState(
  snapshot: McpInventorySnapshot,
  initialQuery = "",
): McpViewerState {
  return {
    query: initialQuery,
    scopeFilter: "all",
    selectedId: snapshot.servers[0]?.id ?? null,
  };
}

/**
 * Filters unified MCP inventory records by scope tab and search query,
 * computing per-scope tab counts and label highlight ranges for `picker`.
 */
export function filterMcpRecords(
  snapshot: McpInventorySnapshot,
  state: McpViewerState,
): {
  rows: FilteredMcpRow[];
  counts: Record<McpScopeFilter, number>;
} {
  const counts: Record<McpScopeFilter, number> = {
    all: snapshot.servers.length,
    project: 0,
    global: 0,
    plugin: 0,
    client: 0,
  };
  for (const s of snapshot.servers) {
    counts[s.scope] += 1;
  }

  const needle = state.query.trim().toLowerCase();
  const rows: FilteredMcpRow[] = [];

  for (const record of snapshot.servers) {
    if (state.scopeFilter !== "all" && record.scope !== state.scopeFilter) {
      continue;
    }
    const hits = needle ? findSubstringHits(record.name, needle) : [];
    if (needle && hits.length === 0) {
      const haystack = [
        record.name,
        record.summary,
        record.sourcePath,
        record.pluginName ?? "",
        record.transport,
        record.status,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(needle)) continue;
    }
    rows.push({
      itemId: record.id,
      record,
      hits,
    });
  }

  return { rows, counts };
}

function buildRecordPreviewNodes(
  record: McpServerRecord,
  locale: Locale,
): TspNode[] {
  const statusLabel = formatMcpStatusLabel(record.status, locale);
  const scopeLabel = formatMcpScopeLabel(record.scope, locale);

  const nodes: TspNode[] = [
    {
      id: `${MCP_VIEWER_PICKER_ID}.pv.head`,
      k: "row",
      p: { key: "pv-head", align: "center", gap: "sm", wrap: true },
      c: [
        {
          id: `${MCP_VIEWER_PICKER_ID}.pv.title`,
          k: "text",
          p: { key: "title", spans: [{ t: record.name, s: "strong" }] },
        },
        {
          id: `${MCP_VIEWER_PICKER_ID}.pv.status`,
          k: "badge",
          p: {
            key: "status",
            text: statusLabel,
            tone: STATUS_BADGE_TONE[record.status],
          },
        },
        {
          id: `${MCP_VIEWER_PICKER_ID}.pv.scope`,
          k: "badge",
          p: {
            key: "scope",
            text: scopeLabel,
            tone: "muted",
          },
        },
      ],
    },
  ];

  const kvItems: Array<{ k: string; v: string }> = [
    { k: t(locale, "mcp.pv.scope"), v: scopeLabel },
    { k: t(locale, "mcp.pv.status"), v: statusLabel },
    { k: t(locale, "mcp.pv.transport"), v: record.transport },
    { k: t(locale, "mcp.pv.source"), v: record.sourcePath },
  ];
  if (record.pluginName) {
    kvItems.push({ k: t(locale, "mcp.pv.plugin"), v: record.pluginName });
  }
  if (record.envKeys.length > 0) {
    kvItems.push({ k: t(locale, "mcp.pv.envKeys"), v: record.envKeys.join(", ") });
  }
  if (record.headerKeys.length > 0) {
    kvItems.push({ k: t(locale, "mcp.pv.headerKeys"), v: record.headerKeys.join(", ") });
  }

  nodes.push({
    id: `${MCP_VIEWER_PICKER_ID}.pv.kv`,
    k: "kv",
    p: { key: "pv-kv", items: kvItems },
  });

  record.warnings.forEach((msg, idx) => {
    nodes.push({
      id: `${MCP_VIEWER_PICKER_ID}.pv.warn.${idx}`,
      k: "notice",
      p: {
        key: `pv-warn-${idx}`,
        tone: record.status === "error" || record.status === "unsupported" ? "error" : "warning",
        title: msg,
      },
    });
  });

  nodes.push({
    id: `${MCP_VIEWER_PICKER_ID}.pv.code`,
    k: "code",
    p: {
      key: `cfg:${record.id}`,
      text: JSON.stringify(record.redactedConfig, null, 2),
      lang: "json",
      wrap: true,
    },
  });

  return nodes;
}

/**
 * Builds the `/mcp` Tern `picker` sheet matching OMP's native picker/inspector layout:
 * scope filter tabs, `scope`/`transport`/`status` columns, status dots, badges, and redacted side preview.
 */
export function buildMcpViewerOverlay(
  state: McpViewerState,
  snapshot: McpInventorySnapshot,
  locale: Locale = "en",
): TspNode {
  const { rows, counts } = filterMcpRecords(snapshot, state);
  const hitsById: Record<string, Array<[number, number]>> = {};

  const items = rows.map(({ itemId, record, hits }) => {
    if (hits.length > 0) {
      hitsById[itemId] = hits;
    }

    const statusLabel = formatMcpStatusLabel(record.status, locale);
    const scopeLabel = formatMcpScopeLabel(record.scope, locale);
    const badges: Array<{ text: string; tone?: string }> = [
      { text: record.transport, tone: "muted" },
    ];
    if (record.status !== "active") {
      badges.push({ text: statusLabel, tone: STATUS_BADGE_TONE[record.status] });
    }
    if (record.shadowsGlobal) {
      badges.push({ text: t(locale, "mcp.badge.collision"), tone: "warning" });
    }

    const dot =
      record.status === "active" && record.warnings.length > 0
        ? "warning"
        : STATUS_DOT[record.status];

    return {
      id: itemId,
      label: record.name,
      detail: record.pluginName ? `[${record.pluginName}] ${record.summary}` : record.summary,
      dot,
      badges,
      mono: true,
      facts: {
        scope: scopeLabel,
        transport: record.transport,
        status: statusLabel,
      },
    };
  });

  const order: Array<string | { group: string; label: string; count?: number }> = [];
  if (state.scopeFilter === "all") {
    const scopeOrder: McpScope[] = ["project", "global", "plugin", "client"];
    for (const sc of scopeOrder) {
      const groupRows = rows.filter((r) => r.record.scope === sc);
      if (groupRows.length === 0) continue;
      order.push({
        group: sc,
        label: formatMcpScopeLabel(sc, locale),
        count: groupRows.length,
      });
      for (const gr of groupRows) {
        order.push(gr.itemId);
      }
    }
  } else {
    for (const r of rows) {
      order.push(r.itemId);
    }
  }

  const activeSelectedId =
    state.selectedId && rows.some((r) => r.itemId === state.selectedId)
      ? state.selectedId
      : (rows[0]?.itemId ?? null);

  const selectedRecord = activeSelectedId
    ? rows.find((r) => r.itemId === activeSelectedId)?.record
    : undefined;

  const previewChildren = selectedRecord ? buildRecordPreviewNodes(selectedRecord, locale) : [];

  const trustStateLabel =
    snapshot.mode === "off"
      ? t(locale, "mcp.subtitle.modeOff")
      : snapshot.mode === "always"
        ? t(locale, "mcp.subtitle.modeAlways")
        : snapshot.projectTrusted
          ? t(locale, "mcp.subtitle.trusted")
          : t(locale, "mcp.subtitle.untrusted");

  const activeCount = snapshot.servers.filter((s) => s.status === "active").length;
  const subtitle = t(locale, "mcp.subtitle", {
    active: activeCount,
    total: snapshot.servers.length,
    trust: trustStateLabel,
  });

  const tabs: Array<{ id: McpScopeFilter; label: string; count: number }> = [
    { id: "all", label: t(locale, "mcp.tab.all"), count: counts.all },
    { id: "project", label: t(locale, "mcp.tab.project"), count: counts.project },
    { id: "global", label: t(locale, "mcp.tab.global"), count: counts.global },
    { id: "plugin", label: t(locale, "mcp.tab.plugin"), count: counts.plugin },
    ...(counts.client > 0
      ? [{ id: "client" as const, label: t(locale, "mcp.tab.client"), count: counts.client }]
      : []),
  ];

  const actions: Array<Record<string, unknown>> = [];
  if (selectedRecord?.mutable && selectedRecord.status !== "disabled-by-setting") {
    const isDisabled = selectedRecord.status === "disabled";
    actions.push({
      id: "mcp-toggle",
      label: isDisabled ? t(locale, "mcp.action.enable") : t(locale, "mcp.action.disable"),
      keys: ["enter"],
      primary: true,
    });
  }
  actions.push({
    id: "mcp-add",
    label: t(locale, "mcp.add.title"),
    keys: ["ctrl", "a"],
  });
  actions.push({
    id: "mcp-reload",
    label: t(locale, "mcp.action.reload"),
    keys: ["r"],
  });
  if (snapshot.projectConfigFiles.length > 0 && snapshot.mode === "trusted") {
    actions.push({
      id: "mcp-trust",
      label: snapshot.projectTrusted
        ? t(locale, "mcp.action.untrust")
        : t(locale, "mcp.action.trust"),
      keys: ["t"],
    });
  }
  actions.push({
    id: "mcp-close",
    label: t(locale, "common.close"),
    keys: ["esc"],
    end: true,
  });

  return {
    id: MCP_VIEWER_PICKER_ID,
    k: "picker",
    p: {
      key: "mcp",
      icon: "layers",
      title: t(locale, "mcp.title"),
      subtitle,
      noun: t(locale, "mcp.noun"),
      size: "lg",
      layout: "rows",
      preview: selectedRecord ? "side" : "none",
      query: state.query,
      cursor: state.query.length,
      placeholder: t(locale, "mcp.placeholder"),
      tabs,
      tab: state.scopeFilter,
      columns: [
        { id: "scope", head: t(locale, "mcp.col.scope"), format: "dim", priority: 2 },
        { id: "transport", head: t(locale, "mcp.col.transport"), format: "dim", priority: 1 },
        { id: "status", head: t(locale, "mcp.col.status"), format: "dim", priority: 0 },
      ],
      items,
      order,
      hits: hitsById,
      ...(activeSelectedId ? { selected: activeSelectedId } : {}),
      total: snapshot.servers.length,
      empty: state.query ? t(locale, "mcp.emptyMatch") : t(locale, "mcp.empty"),
      ...(state.statusMessage ? { message: state.statusMessage } : {}),
      actions,
    },
    ...(previewChildren.length > 0 ? { c: previewChildren } : {}),
  };
}
