import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { buildActionButton, formatCompact, wrapButtonsGroup } from "./composer.ts";
import { contextFacts, type SessionUsage } from "./usage-dashboard.ts";
import type { AcpUsageUpdate } from "../acp/types.ts";

export const SESSION_INFO_OVERLAY_ID = "layer.sessionInfo";

export interface SessionInfoData {
  sessionId: string | null;
  cwd: string;
  agentName: string;
  agentVersion: string;
  modelLabel: string;
  effortLabel: string | null;
  modeLabel: string;
  isOrchestrator: boolean;
  orchestratorSummary: string;
  startedAt: number;
  now: number;
  turnCount: number;
  promptCount: number;
  replyCount: number;
  thoughtCount: number;
  toolCount: number;
  touchedFilesCount: number;
  skillCount: number;
  logCount: number;
  mcpSummary?: string;
  usage: AcpUsageUpdate | null;
  session?: SessionUsage;
  ternTerm?: string | null;
  ternVersion?: string | null;
  supportedFeatures?: string[];
  supportsProgressKind?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  locale?: Locale;
}

function kvPair(label: string, value: string | Array<{ t: string; s?: string }>): {
  k: string;
  v: string | Array<{ t: string; s?: string }>;
} {
  return { k: label, v: value };
}

export function formatSessionDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

/**
 * Formats a plain-text session summary suitable for copying via OSC 52.
 */
export function formatSessionInfoSummary(data: SessionInfoData): string {
  const lines = [
    `Session: ${data.sessionId ?? "connecting"}`,
    `Workspace: ${data.cwd}`,
    `Model: ${data.modelLabel}${data.effortLabel ? ` (${data.effortLabel})` : ""}`,
    `Mode: ${data.modeLabel}`,
    `Uptime: ${formatSessionDuration(data.now - data.startedAt)}`,
    `Activity: ${data.turnCount} turns, ${data.promptCount} prompts, ${data.replyCount} replies, ${data.toolCount} tools, ${data.touchedFilesCount} files`,
  ];
  if (data.isOrchestrator && data.orchestratorSummary) {
    lines.push(`Orchestrator: ${data.orchestratorSummary}`);
  }
  if (data.mcpSummary) {
    lines.push(`MCP: ${data.mcpSummary}`);
  }
  if (data.usage && data.usage.size > 0) {
    const pct = Math.round((Math.max(0, data.usage.used) / data.usage.size) * 100);
    lines.push(
      `Context: ${formatCompact(Math.max(0, data.usage.used))} / ${formatCompact(data.usage.size)} (${pct}%)`,
    );
  }
  for (const { k, v } of contextFacts(data.usage, data.session, data.locale ?? "en")) {
    lines.push(`${k}: ${v}`);
  }
  return lines.join("\n");
}

function buildIdentityField(opts: {
  key: string;
  label: string;
  value: string;
  copyAct?: string;
  copyTitle?: string;
  style?: string;
}): TspNode {
  const base = `${SESSION_INFO_OVERLAY_ID}.id.${opts.key}`;
  const valueText: TspNode = {
    id: `${base}.text`,
    k: "text",
    p: {
      key: "text",
      grow: 1,
      shrink: 1,
      truncate: "middle",
      spans: [{ t: opts.value, ...(opts.style ? { s: opts.style } : {}) }],
    },
  };

  const rightNode: TspNode = opts.copyAct
    ? {
        id: `${base}.copy`,
        k: "row",
        p: {
          key: "value",
          role: "omp.info.copy",
          align: "center",
          gap: "sm",
          grow: 1,
          shrink: 1,
          ...(opts.copyTitle ? { title: opts.copyTitle } : {}),
          actions: { click: opts.copyAct },
        },
        c: [
          valueText,
          {
            id: `${base}.copy.ic`,
            k: "icon",
            p: { key: "ic", role: "omp.info.copy.ic", name: "copy" },
          },
        ],
      }
    : valueText;

  return {
    id: base,
    k: "row",
    p: { key: opts.key, role: "omp.info.field", align: "center", gap: "md" },
    c: [
      {
        id: `${base}.labelWrap`,
        k: "col",
        p: { key: "label", shrink: 0, min: { w: "10ch" } },
        c: [
          {
            id: `${base}.label`,
            k: "text",
            p: {
              key: "t",
              shrink: 0,
              wrap: "none",
              spans: [{ s: "muted", t: opts.label }],
            },
          },
        ],
      },
      rightNode,
    ],
  };
}

/**
 * Builds the `/session` structured info overlay matching OMP's `omp.overlay.sessionInfo`
 * layout: copyable identity block, context window bar, and two-column metric groups.
 */
export function buildSessionInfoOverlay(data: SessionInfoData): TspNode {
  const locale = data.locale ?? "en";
  const used = data.usage ? Math.max(0, data.usage.used) : 0;
  const size = data.usage ? Math.max(0, data.usage.size) : 0;
  const ratio = size > 0 ? Math.min(1, used / size) : 0;
  const pct = size > 0 ? Math.min(100, Math.round(ratio * 100)) : 0;

  const bodyChildren: TspNode[] = [
    {
      id: `${SESSION_INFO_OVERLAY_ID}.identity`,
      k: "col",
      p: { key: "identity", role: "omp.info.identity", gap: "xs" },
      c: [
        buildIdentityField({
          key: "id",
          label: t(locale, "sessionInfo.field.id"),
          value: data.sessionId ?? t(locale, "common.connecting"),
          style: "mono",
          ...(data.sessionId
            ? {
                copyAct: "session-copy-id",
                copyTitle: t(locale, "sessionInfo.copyIdTitle"),
              }
            : {}),
        }),
        buildIdentityField({
          key: "cwd",
          label: t(locale, "sessionInfo.field.cwd"),
          value: data.cwd,
          style: "path",
          copyAct: "session-copy-cwd",
          copyTitle: t(locale, "sessionInfo.copyCwdTitle"),
        }),
        buildIdentityField({
          key: "duration",
          label: t(locale, "sessionInfo.field.duration"),
          value: formatSessionDuration(Math.max(0, data.now - data.startedAt)),
          style: "mono muted",
        }),
      ],
    },
  ];

  const contextChildren: TspNode[] = [
    {
      id: `${SESSION_INFO_OVERLAY_ID}.context.head`,
      k: "row",
      p: { key: "head", role: "omp.info.contextHead", align: "baseline" },
      c: [
        {
          id: `${SESSION_INFO_OVERLAY_ID}.context.label`,
          k: "text",
          p: {
            key: "label",
            grow: 1,
            shrink: 1,
            truncate: "end",
            spans: [{ t: t(locale, "sessionInfo.contextHead") }],
          },
        },
        {
          id: `${SESSION_INFO_OVERLAY_ID}.context.readout`,
          k: "text",
          p: {
            key: "readout",
            shrink: 0,
            wrap: "none",
            spans:
              size > 0
                ? [
                    { s: "mono muted", t: `${formatCompact(used)} / ${formatCompact(size)}` },
                    { t: "  " },
                    { s: "mono strong", t: `${pct}%` },
                  ]
                : [{ s: "muted", t: t(locale, "common.na") }],
          },
        },
      ],
    },
  ];

  if (size > 0) {
    contextChildren.push({
      id: `${SESSION_INFO_OVERLAY_ID}.context.meter`,
      k: "meter",
      p: {
        key: "meter",
        style: "bar",
        size: "md",
        value: ratio,
        thresholds: { warn: 0.7, bad: 0.9 },
        title: `${used.toLocaleString("en-US")} / ${size.toLocaleString("en-US")} tokens`,
      },
    });
  } else if (data.supportsProgressKind) {
    contextChildren.push({
      id: `${SESSION_INFO_OVERLAY_ID}.context.progress`,
      k: "progress",
      p: {
        key: "progress",
        value: null,
        label: t(locale, "sessionInfo.contextWaiting"),
      },
    });
  }

  const facts = contextFacts(data.usage, data.session, locale);
  if (facts.length) {
    contextChildren.push({
      id: `${SESSION_INFO_OVERLAY_ID}.context.facts`,
      k: "kv",
      p: { key: "facts", items: facts },
    });
  }

  bodyChildren.push({
    id: `${SESSION_INFO_OVERLAY_ID}.context`,
    k: "col",
    p: { key: "context", role: "omp.info.context", gap: "xs" },
    c: contextChildren,
  });

  const conversationItems = [
    kvPair(t(locale, "sessionInfo.stat.turns"), [{ s: "mono", t: String(data.turnCount) }]),
    kvPair(t(locale, "sessionInfo.stat.prompts"), [{ s: "mono", t: String(data.promptCount) }]),
    kvPair(t(locale, "sessionInfo.stat.replies"), [{ s: "mono", t: String(data.replyCount) }]),
    kvPair(t(locale, "sessionInfo.stat.thoughts"), [{ s: "mono", t: String(data.thoughtCount) }]),
  ];

  const activityItems = [
    kvPair(t(locale, "sessionInfo.stat.tools"), [{ s: "mono", t: String(data.toolCount) }]),
    kvPair(t(locale, "sessionInfo.stat.files"), [{ s: "mono", t: String(data.touchedFilesCount) }]),
    kvPair(t(locale, "sessionInfo.stat.skills"), [{ s: "mono", t: String(data.skillCount) }]),
    kvPair(t(locale, "sessionInfo.stat.logs"), [{ s: "mono", t: String(data.logCount) }]),
  ];

  bodyChildren.push({
    id: `${SESSION_INFO_OVERLAY_ID}.stats`,
    k: "row",
    p: { key: "stats", role: "omp.info.stats", align: "start", gap: "lg", wrap: true },
    c: [
      {
        id: `${SESSION_INFO_OVERLAY_ID}.stats.c0`,
        k: "col",
        p: { key: "c0", role: "omp.info.column", grow: 1 },
        c: [
          {
            id: `${SESSION_INFO_OVERLAY_ID}.stats.c0.group`,
            k: "section",
            p: { key: "conv", role: "omp.info.group", head: t(locale, "sessionInfo.group.conversation") },
            c: [
              {
                id: `${SESSION_INFO_OVERLAY_ID}.stats.c0.kv`,
                k: "kv",
                p: { key: "nums", role: "omp.info.nums", layout: "grid", items: conversationItems },
              },
            ],
          },
        ],
      },
      {
        id: `${SESSION_INFO_OVERLAY_ID}.stats.c1`,
        k: "col",
        p: { key: "c1", role: "omp.info.column", grow: 1 },
        c: [
          {
            id: `${SESSION_INFO_OVERLAY_ID}.stats.c1.group`,
            k: "section",
            p: { key: "act", role: "omp.info.group", head: t(locale, "sessionInfo.group.activity") },
            c: [
              {
                id: `${SESSION_INFO_OVERLAY_ID}.stats.c1.kv`,
                k: "kv",
                p: { key: "nums", role: "omp.info.nums", layout: "grid", items: activityItems },
              },
            ],
          },
        ],
      },
    ],
  });

  const ternDesc = data.ternTerm
    ? `${data.ternTerm}${data.ternVersion ? ` ${data.ternVersion}` : ""}`
    : t(locale, "common.unknown");
  const runtimeItems = [
    kvPair(t(locale, "sessionInfo.kv.model"), [{ s: "mono", t: data.modelLabel }]),
    ...(data.effortLabel
      ? [kvPair(t(locale, "sessionInfo.kv.effort"), [{ s: "mono", t: data.effortLabel }])]
      : []),
    kvPair(t(locale, "sessionInfo.kv.mode"), [{ s: "mono", t: data.modeLabel }]),
    ...(data.mcpSummary
      ? [kvPair(t(locale, "sessionInfo.kv.mcp"), [{ s: "mono", t: data.mcpSummary }])]
      : []),
    ...(data.isOrchestrator && data.orchestratorSummary
      ? [kvPair(t(locale, "sessionInfo.kv.orchestrator"), [{ s: "mono accent", t: data.orchestratorSummary }])]
      : []),
    kvPair(t(locale, "sessionInfo.kv.acp"), [{ s: "mono", t: `${data.agentName} ${data.agentVersion}`.trim() }]),
    kvPair(t(locale, "sessionInfo.kv.tern"), [{ s: "mono", t: ternDesc }]),
  ];

  const runtimeChildren: TspNode[] = [
    {
      id: `${SESSION_INFO_OVERLAY_ID}.runtime.kv`,
      k: "kv",
      p: { key: "kv", role: "omp.info.kv", layout: "grid", items: runtimeItems },
    },
  ];
  if (data.supportedFeatures && data.supportedFeatures.length > 0) {
    runtimeChildren.push({
      id: `${SESSION_INFO_OVERLAY_ID}.runtime.note`,
      k: "text",
      p: {
        key: "note",
        role: "omp.info.note",
        wrap: "word",
        spans: [{ s: "dim mono", t: `TSP features: ${data.supportedFeatures.join(", ")}` }],
      },
    });
  }

  bodyChildren.push({
    id: `${SESSION_INFO_OVERLAY_ID}.runtime`,
    k: "section",
    p: { key: "runtime", role: "omp.info.group", head: t(locale, "sessionInfo.group.runtime") },
    c: runtimeChildren,
  });

  const footButtons: TspNode[] = [
    buildActionButton({
      id: `${SESSION_INFO_OVERLAY_ID}.foot.copy`,
      key: "copy",
      label: t(locale, "sessionInfo.btn.copySummary"),
      act: "session-copy-summary",
      icon: "copy",
      variant: "default",
      title: t(locale, "sessionInfo.btn.copySummaryTitle"),
      supportsButtonKind: data.supportsButtonKind,
    }),
    buildActionButton({
      id: `${SESSION_INFO_OVERLAY_ID}.foot.context`,
      key: "context",
      label: t(locale, "sessionInfo.btn.context"),
      act: "session-open-context",
      icon: "chart",
      variant: "default",
      supportsButtonKind: data.supportsButtonKind,
    }),
    buildActionButton({
      id: `${SESSION_INFO_OVERLAY_ID}.foot.logs`,
      key: "logs",
      label: t(locale, "sessionInfo.btn.logs"),
      act: "session-open-logs",
      icon: "terminal",
      variant: "default",
      supportsButtonKind: data.supportsButtonKind,
    }),
    buildActionButton({
      id: `${SESSION_INFO_OVERLAY_ID}.foot.close`,
      key: "close",
      label: t(locale, "common.close"),
      act: "close-overlay",
      keys: ["escape"],
      variant: "primary",
      tone: "accent",
      title: t(locale, "picker.action.closeTitle"),
      supportsButtonKind: data.supportsButtonKind,
    }),
  ];

  return {
    id: SESSION_INFO_OVERLAY_ID,
    k: "overlay",
    p: {
      key: "sessionInfo",
      role: "omp.overlay.sessionInfo",
      anchor: "center",
      size: "lg",
      modal: true,
      lightDismiss: true,
      head: t(locale, "sessionInfo.head"),
      meta: data.modelLabel,
      foot: `${SESSION_INFO_OVERLAY_ID}.foot`,
    },
    c: [
      {
        id: `${SESSION_INFO_OVERLAY_ID}.body`,
        k: "col",
        p: { key: "body", gap: "sm" },
        c: bodyChildren,
      },
      {
        id: `${SESSION_INFO_OVERLAY_ID}.foot`,
        k: "row",
        p: { key: "foot", align: "center", gap: "sm", role: "omp.actions" },
        c: [
          { id: `${SESSION_INFO_OVERLAY_ID}.foot.fill`, k: "spacer", p: { grow: 1, key: "fill" } },
          ...wrapButtonsGroup(
            `${SESSION_INFO_OVERLAY_ID}.foot.buttons`,
            "buttons",
            footButtons,
            data.supportsButtonsKind,
            t(locale, "sessionInfo.actionsLabel"),
            "toolbar",
          ),
        ],
      },
    ],
  };
}
