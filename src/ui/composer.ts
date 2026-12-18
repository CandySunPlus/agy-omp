import { type AgyQuotaSnapshot, formatQuotaSummarySeg } from "../acp/agy-usage.ts";
import type { AcpPlanEntry, AcpUsageUpdate } from "../acp/types.ts";
import { type AttachedImage, formatImageMeta, type PastedTextChip } from "../editor/clipboard.ts";
import type { EditorDecor } from "../editor/state.ts";
import { type Locale, localeFromSettings, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import type { UiSettings } from "./transcript.ts";

export interface ComposerContext {
  draftText: string;
  cursor: number;
  decor: EditorDecor[];
  ghost?: string;
  attachedImages?: AttachedImage[];
  pastedTexts?: PastedTextChip[];
  busy: boolean;
  connecting: boolean;
  workingLabel: string;
  turnStartedAt: number | null;
  queuedPrompts: string[];
  hasPendingPermission: boolean;
  hasModalOverlay: boolean;
  modelLabel: string;
  modeLabel: string;
  isYoloMode?: boolean;
  effortLevel: string | null;
  hasModeOption: boolean;
  hasEffortOption: boolean;
  isOrchestrator?: boolean;
  orchestratorSummary?: string | null;
  usage: AcpUsageUpdate | null;
  quota?: AgyQuotaSnapshot | null;
  tokensPerSec: number;
  supportsRateKind?: boolean;
  planEntries?: AcpPlanEntry[];
  settings: UiSettings;
  locale?: Locale;
  now: number;
}

export const DRAFT_EDITOR_ID = "dock.composer.line.input";

/**
 * Builds the `dock` region matching Tern's built-in `tern acp` (`omp.editor` / `omp.composer.*`)
 * structure: `dock.hud` (`omp.working`), `dock.queue`, and `dock.composer` (`omp.editor`) with
 * top-edge context meter, attachments chips row, `dock.composer.line.input`, and `dock.composer.bar`.
 */
export function buildDockRegion(ctx: ComposerContext): TspNode {
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const dockChildren: TspNode[] = [];
  const queuedMode =
    ctx.settings.queuedMessages === "send-immediately" ? "send-immediately" : "queue";

  // 1. Active working status row (`dock.hud` -> `omp.working`)
  if (ctx.busy && ctx.turnStartedAt !== null) {
    dockChildren.push({
      id: "dock.hud",
      k: "col",
      p: {
        key: "hud",
        role: "omp.hud.status",
      },
      c: [
        {
          id: "dock.hud.working",
          k: "row",
          p: {
            align: "center",
            gap: "sm",
            key: "working",
            role: "omp.working",
          },
          c: [
            {
              id: "dock.hud.working.spinner",
              k: "spinner",
              p: {
                key: "spinner",
                style: "starburst",
                tone: "accent",
              },
            },
            {
              id: "dock.hud.working.elapsed",
              k: "elapsed",
              p: {
                key: "elapsed",
                age: Math.max(0, ctx.now - ctx.turnStartedAt),
                format: "short",
              },
            },
            {
              id: "dock.hud.working.sep",
              k: "text",
              p: {
                text: "·",
                key: "sep",
                role: "omp.working.sep",
              },
            },
            {
              id: "dock.hud.working.label",
              k: "shimmer",
              p: {
                spans: [{ t: ctx.workingLabel || t(locale, "common.working"), s: "muted" }],
                key: "label",
                mode: "classic",
                palette: {
                  high: "accent",
                  low: "dim",
                  mid: "muted",
                },
                role: "omp.working.label",
              },
            },
            {
              id: "dock.hud.working.fill",
              k: "row",
              p: {
                grow: 1,
                key: "fill",
              },
            },
            {
              id: "dock.hud.working.stop",
              k: "row",
              p: {
                align: "center",
                gap: "xs",
                key: "stop",
                role: "omp.working.stop",
                title: t(locale, "composer.stopTitle"),
                actions: { click: "cancel-turn" },
              },
              c: [
                {
                  id: "dock.hud.working.stop.k",
                  k: "kbd",
                  p: { keys: ["esc"], key: "k" },
                },
                {
                  id: "dock.hud.working.stop.t",
                  k: "text",
                  p: { text: t(locale, "common.stop"), key: "t" },
                },
              ],
            },
          ],
        },
      ],
    });
  }

  // 2. Queued prompts list (`dock.queue`)
  if (ctx.queuedPrompts.length > 0) {
    const count = ctx.queuedPrompts.length;
    const queueItems: TspNode[] = ctx.queuedPrompts.map((raw, idx) => {
      const qid = `dock.queue.q${idx}`;
      const preview = raw.replace(/\s+/g, " ").trim();
      const rowChildren: TspNode[] = [
        {
          id: `${qid}.icon`,
          k: "icon",
          p: { name: "corner-down-right", key: "icon" },
        },
        {
          id: `${qid}.text`,
          k: "text",
          p: {
            text: preview,
            grow: 1,
            key: "text",
            truncate: "end",
            wrap: "none",
          },
        },
      ];

      if (idx === 0 && count > 1) {
        rowChildren.push({
          id: `${qid}.n`,
          k: "badge",
          p: {
            text: t(locale, "composer.queuedCount", { count }),
            key: "n",
            role: "omp.queue.count",
            title: t(locale, "composer.queuedTitle", { count }),
          },
        });
      }

      if (idx === count - 1) {
        rowChildren.push({
          id: `${qid}.edit`,
          k: "row",
          p: {
            align: "center",
            gap: "xs",
            key: "edit",
            role: "omp.queue.edit",
            title: t(locale, "common.edit"),
            actions: { click: "edit-last-queued" },
          },
          c: [
            {
              id: `${qid}.edit.k`,
              k: "kbd",
              p: { keys: ["alt", "up"], key: "k" },
            },
            {
              id: `${qid}.edit.t`,
              k: "text",
              p: { text: t(locale, "common.edit"), key: "t" },
            },
          ],
        });
      }

      return {
        id: qid,
        k: "row",
        p: {
          align: "center",
          gap: "sm",
          key: `q${idx}`,
          role: "omp.queue.item",
          title: t(locale, "composer.queuedItemTitle"),
          actions: { click: `edit-queued:${idx}` },
        },
        c: rowChildren,
      };
    });

    dockChildren.push({
      id: "dock.queue",
      k: "col",
      p: {
        gap: "xs",
        key: "queue",
        role: "omp.queue",
      },
      c: queueItems,
    });
  }

  // 2b. Todo HUD pill (`dock.todo` -> `checklist` in `hud` mode)
  if (ctx.settings.showTodoHud !== false && ctx.planEntries && ctx.planEntries.length > 0) {
    dockChildren.push({
      id: "dock.todo",
      k: "row",
      p: {
        key: "todo-hud-row",
        role: "omp.hud",
        chatPart: "hud",
        align: "center",
      },
      c: [
        { id: "dock.todo.fill", k: "spacer", p: { grow: 1, key: "fill" } },
        {
          id: "dock.todo.checklist",
          k: "checklist",
          p: {
            key: "todo-hud",
            mode: "hud",
            phases: [
              {
                id: "plan",
                items: ctx.planEntries.map((entry, idx) => ({
                  id: `p${idx}`,
                  text: entry.content,
                  status:
                    entry.status === "completed"
                      ? "done"
                      : entry.status === "in_progress"
                        ? "active"
                        : "pending",
                })),
              },
            ],
          },
        },
      ],
    });
  }

  // 3. Composer card (`dock.composer`, role = "omp.editor", composerPart = "composer")
  const composerChildren: TspNode[] = [];

  // Top-edge context usage meter
  if (ctx.settings.showUsage && ctx.usage && ctx.usage.size > 0) {
    const used = Math.max(0, ctx.usage.used);
    const size = ctx.usage.size;
    const ratio = Math.min(1, used / size);
    const pct = Math.min(100, Math.round(ratio * 100));
    composerChildren.push({
      id: "dock.composer.context",
      k: "meter",
      p: {
        key: "context",
        role: "omp.composer.context",
        style: "bar",
        value: ratio,
        label: `${pct}%`,
        total: formatCompact(size),
        thresholds: { warn: 0.6, bad: 0.85 },
        title: t(locale, "composer.contextTitle", {
          pct,
          used: formatCompact(used),
          size: formatCompact(size),
        }),
      },
    });
  }

  // Attachment chips row (pasted/dropped images + collapsed large text pastes)
  const chipNodes: TspNode[] = [];
  for (const img of ctx.attachedImages ?? []) {
    chipNodes.push({
      id: `dock.composer.chips.img:${img.id}`,
      k: "attachment",
      p: {
        key: `img:${img.id}`,
        variant: ctx.settings.attachmentStyle ?? "tile",
        name: img.name,
        mime: img.mimeType,
        size: img.size,
        meta: formatImageMeta(img),
        blob: img.blobId,
        removable: true,
        ...(img.path ? { path: img.path } : {}),
      },
    });
  }
  for (const paste of ctx.pastedTexts ?? []) {
    const preview = paste.content
      .split("\n", 4)
      .map((line) => line.slice(0, 14))
      .join("\n");
    const countLabel =
      paste.lineCount > 1
        ? t(locale, "composer.pasteLines", { count: paste.lineCount })
        : t(locale, "composer.pasteChars", { count: paste.charCount });
    chipNodes.push({
      id: `dock.composer.chips.paste:${paste.n}`,
      k: "card",
      p: {
        key: `paste:${paste.n}`,
        role: "omp.composer.chip",
        kind: "paste",
        expansion: paste.content,
        tone: "accent",
        head: [{ t: t(locale, "composer.pasteChipTitle", { n: paste.n }), s: "strong" }],
        title: t(locale, "composer.pastePreviewHint"),
        actions: {
          click: `preview-paste=${paste.n}`,
          menu: [
            {
              id: `remove-paste=${paste.n}`,
              label: t(locale, "common.remove"),
              icon: "x",
              danger: true,
            },
          ],
        },
      },
      c: [
        {
          id: `dock.composer.chips.paste:${paste.n}.preview`,
          k: "text",
          p: {
            key: "preview",
            spans: [{ t: preview, s: "muted" }],
            wrap: "none",
            lines: 4,
          },
        },
        {
          id: `dock.composer.chips.paste:${paste.n}.meta`,
          k: "text",
          p: {
            key: "meta",
            spans: [{ t: countLabel, s: "dim" }],
            wrap: "none",
          },
        },
      ],
    });
  }

  composerChildren.push({
    id: "dock.composer.chips",
    k: "row",
    p: {
      gap: "sm",
      hidden: chipNodes.length === 0,
      key: "chips",
      role: "omp.composer.chips",
      composerPart: "attachments",
      wrap: true,
    },
    ...(chipNodes.length > 0 ? { c: chipNodes } : {}),
  });

  const editorPlaceholder = ctx.busy
    ? queuedMode === "send-immediately"
      ? t(locale, "composer.placeholder.busySteer")
      : t(locale, "composer.placeholder.busyQueue")
    : t(locale, "composer.placeholder");

  // Editor input row
  composerChildren.push({
    id: "dock.composer.line",
    k: "row",
    p: {
      align: "start",
      gap: "sm",
      key: "line",
      role: "omp.composer.line",
      composerPart: "fold-row",
    },
    c: [
      {
        id: DRAFT_EDITOR_ID,
        k: "editor",
        p: {
          key: "input",
          text: ctx.draftText,
          cursor: ctx.cursor,
          ...(ctx.decor.length > 0 ? { decor: ctx.decor } : {}),
          ...(ctx.ghost ? { ghost: ctx.ghost } : {}),
          placeholder: editorPlaceholder,
          sendable: !ctx.connecting && !ctx.hasPendingPermission && !ctx.hasModalOverlay,
          readonly: ctx.connecting,
          maxLines: 18,
        },
      },
    ],
  });

  // Composer bottom bar
  const barChildren: TspNode[] = [];

  // Model selector chip (+ effort ring or model icon)
  const modelChildren: TspNode[] = [];
  if (ctx.effortLevel) {
    modelChildren.push({
      id: "dock.composer.bar.model.effort",
      k: "effort",
      p: {
        level: normalizeEffortLevel(ctx.effortLevel),
        key: "effort",
        role: "omp.composer.model.effort",
        title: t(locale, "composer.effortTitle", { level: capitalize(ctx.effortLevel) }),
        actions: { click: ctx.hasEffortOption ? "cycle-effort" : "open-effort" },
      },
    });
  } else {
    modelChildren.push({
      id: "dock.composer.bar.model.icon",
      k: "icon",
      p: { name: "cpu", key: "icon" },
    });
  }
  modelChildren.push({
    id: "dock.composer.bar.model.name",
    k: "text",
    p: { text: ctx.modelLabel, key: "name", wrap: "none" },
  });
  modelChildren.push({
    id: "dock.composer.bar.model.chev",
    k: "icon",
    p: { name: "chev", key: "chev" },
  });

  barChildren.push({
    id: "dock.composer.bar.model",
    k: "row",
    p: {
      align: "center",
      gap: "xs",
      key: "model",
      role: "omp.composer.model",
      composerPart: "model",
      title: t(locale, "composer.modelTitle", { model: ctx.modelLabel }),
      actions: { click: "open-model" },
    },
    c: modelChildren,
  });

  // Mode selector chip
  if (!ctx.connecting && ctx.hasModeOption) {
    const isYolo = ctx.isYoloMode === true || ctx.modeLabel.toLowerCase() === "yolo";
    const modeChildren: TspNode[] = [];
    if (isYolo) {
      modeChildren.push({
        id: "dock.composer.bar.mode.icon",
        k: "icon",
        p: { name: "bolt", key: "icon", tone: "warning" },
      });
    }
    modeChildren.push({
      id: "dock.composer.bar.mode.name",
      k: "text",
      p: {
        text: ctx.modeLabel,
        key: "name",
        wrap: "none",
        ...(isYolo ? { tone: "warning" } : {}),
      },
    });
    barChildren.push({
      id: "dock.composer.bar.mode",
      k: "row",
      p: {
        align: "center",
        gap: "xs",
        key: "mode",
        role: "omp.composer.mode",
        ...(isYolo ? { tone: "warning" } : {}),
        title: isYolo
          ? t(locale, "composer.modeYoloTitle")
          : t(locale, "composer.modeTitle", { mode: ctx.modeLabel }),
        actions: { click: "open-mode" },
      },
      c: modeChildren,
    });
  }

  // Flexible extras status strip (Orchestrator pair + live token rate)
  const extraSegs: TspNode[] = [];
  if (ctx.isOrchestrator && ctx.orchestratorSummary) {
    extraSegs.push({
      id: "dock.composer.bar.extras.orch",
      k: "seg",
      p: {
        icon: "cpu",
        text: ctx.orchestratorSummary,
        priority: 20,
        title: t(locale, "composer.orchTitle"),
        actions: { click: "open-orchestrator" },
      },
    });
  }
  if (ctx.busy) {
    extraSegs.push({
      id: "dock.composer.bar.extras.delivery",
      k: "seg",
      p: {
        side: "right",
        text:
          queuedMode === "send-immediately"
            ? t(locale, "composer.delivery.steer")
            : t(locale, "composer.delivery.queue"),
        tone: queuedMode === "send-immediately" ? "accent" : "muted",
        priority: 15,
        title:
          queuedMode === "send-immediately"
            ? t(locale, "composer.delivery.steerTitle")
            : t(locale, "composer.delivery.queueTitle"),
        actions: { click: "toggle-queued-messages" },
      },
    });
  }
  const showRate = ctx.settings.showRate && ctx.busy && ctx.tokensPerSec > 0;
  if (showRate && !ctx.supportsRateKind) {
    extraSegs.push({
      id: "dock.composer.bar.extras.rate",
      k: "seg",
      p: {
        side: "right",
        text: t(locale, "composer.rate", { rate: ctx.tokensPerSec.toFixed(1) }),
        tone: "muted",
        priority: 10,
      },
    });
  }

  if (showRate && ctx.supportsRateKind) {
    barChildren.push({
      id: "dock.composer.bar.rate",
      k: "rate",
      p: {
        key: "rate",
        role: "omp.composer.rate",
        value: Number(ctx.tokensPerSec.toFixed(1)),
        unit: "tok/s",
        title: t(locale, "composer.rateTitle"),
      },
    });
  }

  barChildren.push({
    id: "dock.composer.bar.extras",
    k: "status",
    p: {
      grow: 1,
      key: "extras",
      role: "omp.composer.extras",
      composerPart: "extras",
      transparent: true,
    },
    ...(extraSegs.length > 0 ? { c: extraSegs } : {}),
  });

  // Direct `omp.composer.usage` readout pinned before Send/Stop (matches OMP native slot;
  // stays visible instead of being pruned by `<status>` responsive overflow)
  if (ctx.settings.showUsage && ctx.quota && ctx.quota.groups.length > 0) {
    const seg = formatQuotaSummarySeg(ctx.quota, ctx.modelLabel, ctx.now, locale);
    if (seg) {
      barChildren.push({
        id: "dock.composer.bar.usage",
        k: "text",
        p: {
          key: "usage",
          role: "omp.composer.usage",
          text: seg.text,
          wrap: "none",
          ...(seg.tone ? { tone: seg.tone } : {}),
          title: seg.tooltip,
          actions: { click: "open-usage" },
        },
      });
    }
  }

  // Rightmost Send kbd / Stop text action
  if (
    ctx.busy &&
    ctx.draftText.trim().length === 0 &&
    (ctx.attachedImages?.length ?? 0) === 0
  ) {
    barChildren.push({
      id: "dock.composer.bar.stop",
      k: "text",
      p: {
        text: t(locale, "common.stop"),
        key: "stop",
        role: "omp.composer.stop",
        title: t(locale, "composer.stopTitle"),
        tone: "error",
        actions: { click: "cancel-turn" },
      },
    });
  } else {
    const isBusySteer = ctx.busy && queuedMode === "send-immediately";
    const sendLabel = ctx.busy
      ? isBusySteer
        ? t(locale, "composer.delivery.steer")
        : t(locale, "composer.delivery.queue")
      : t(locale, "common.send");
    const sendTitle = ctx.busy
      ? isBusySteer
        ? t(locale, "composer.send.steerTitle")
        : t(locale, "composer.send.queueTitle")
      : t(locale, "composer.sendTitle");
    barChildren.push({
      id: "dock.composer.bar.send",
      k: "row",
      p: {
        align: "center",
        gap: "xs",
        key: "send",
        role: "omp.composer.send",
        ...(isBusySteer ? { tone: "accent" } : {}),
        title: sendTitle,
        actions: { click: "submit-draft" },
      },
      c: [
        {
          id: "dock.composer.bar.send.label",
          k: "text",
          p: {
            text: sendLabel,
            key: "label",
            wrap: "none",
            tone: isBusySteer ? "accent" : "muted",
          },
        },
        {
          id: "dock.composer.bar.send.key",
          k: "kbd",
          p: {
            keys: ["enter"],
            key: "key",
            ...(isBusySteer ? { tone: "accent" } : {}),
          },
        },
      ],
    });
  }

  composerChildren.push({
    id: "dock.composer.bar",
    k: "row",
    p: {
      align: "center",
      gap: "sm",
      key: "bar",
      role: "omp.composer.bar",
      composerPart: "bar",
      responsive: true,
      ...(Array.isArray(ctx.settings.hostChips) ? { hostChips: ctx.settings.hostChips } : {}),
    },
    c: barChildren,
  });

  dockChildren.push({
    id: "dock.composer",
    k: "col",
    p: {
      key: "composer",
      role: "omp.editor",
      composerPart: "composer",
      markdown: true,
      foldUnfocused: true,
      ...(ctx.hasPendingPermission || ctx.hasModalOverlay ? { folded: true } : {}),
    },
    c: composerChildren,
  });

  return {
    id: "dock",
    k: "col",
    c: dockChildren,
  };
}

export function normalizeEffortLevel(raw: string): string {
  const low = raw.toLowerCase();
  if (low.includes("none") || low === "off" || low === "0") return "off";
  if (low.includes("min")) return "minimal";
  if (low.includes("low")) return "low";
  if (low.includes("med")) return "medium";
  if (low.includes("xhigh") || low.includes("extra")) return "xhigh";
  if (low.includes("max")) return "max";
  if (low.includes("high")) return "high";
  return "medium";
}

function capitalize(s: string): string {
  if (!s) return s;
  return s[0]!.toUpperCase() + s.slice(1);
}

export function formatCompact(n: number): string {
  if (n >= 1_000_000) {
    const v = n / 1_000_000;
    return Number.isInteger(v) ? `${v}M` : `${v.toFixed(1)}M`;
  }
  if (n >= 1_000) {
    const v = n / 1_000;
    return v >= 100 ? `${Math.round(v)}k` : `${v.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(n);
}
