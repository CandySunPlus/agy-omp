import { type AgyQuotaSnapshot, formatQuotaSummarySeg, formatResetCountdown, selectActiveQuotaGroup } from "../acp/agy-usage.ts";
import type { AcpPermissionOption, AcpPlanEntry, AcpUsageUpdate } from "../acp/types.ts";
import { type AttachedImage, formatImageMeta, type PastedTextChip } from "../editor/clipboard.ts";
import { type DetectedSecret, maskSecretPreview } from "../editor/secrets.ts";
import type { EditorDecor } from "../editor/state.ts";
import type { TspNode, TspPropNode } from "../tsp/types.ts";
import type { DiffHunk } from "./diff-util.ts";
import type { UiSettings } from "./transcript.ts";

export const APPROVE_ARM_MS = 500;

export interface DockApprovalData {
  toolCallId: string;
  title: string;
  toolName?: string;
  detailCode?: { text: string; lang: string };
  detailDiff?: { hunks: DiffHunk[]; lang?: string };
  options: AcpPermissionOption[];
  selectedOptionId: string;
  drafting: boolean;
  navigated: boolean;
  armed: boolean;
}

export interface SecretPastePromptData {
  secrets: DetectedSecret[];
  selected: "redact" | "plain" | "cancel";
}

export interface ActionButtonOptions {
  id: string;
  key: string;
  label: string;
  act: string;
  keys?: string[];
  icon?: string;
  variant?: "default" | "primary" | "quiet" | "danger";
  tone?: string;
  title?: string;
  supportsButtonKind?: boolean;
}

/**
 * Builds either a native TSP `button` node or the fallback `row` (`role: "omp.btn"`) button.
 */
export function buildActionButton(opts: ActionButtonOptions): TspNode {
  if (opts.supportsButtonKind) {
    return {
      id: opts.id,
      k: "button",
      p: {
        key: opts.key,
        text: opts.label,
        ...(opts.icon ? { icon: opts.icon } : {}),
        ...(opts.keys && opts.keys.length > 0 ? { keys: opts.keys } : {}),
        variant:
          opts.variant ??
          (opts.tone === "accent"
            ? "primary"
            : opts.tone === "error" || opts.tone === "danger"
              ? "danger"
              : "default"),
        ...(opts.title ? { title: opts.title } : {}),
        actions: { click: opts.act },
      },
    };
  }

  const rowChildren: TspNode[] = [
    {
      id: `${opts.id}.label`,
      k: "text",
      p: { text: opts.label, key: "label" },
    },
  ];
  if (opts.keys && opts.keys.length > 0) {
    rowChildren.push({
      id: `${opts.id}.keys`,
      k: "kbd",
      p: { keys: opts.keys, key: "keys" },
    });
  }
  return {
    id: opts.id,
    k: "row",
    p: {
      align: "center",
      gap: "xs",
      key: opts.key,
      role: "omp.btn",
      ...(opts.tone ? { tone: opts.tone } : {}),
      ...(opts.title ? { title: opts.title } : {}),
      actions: { click: opts.act },
    },
    c: rowChildren,
  };
}

/**
 * Wraps action buttons inside a native `buttons` strip when supported, otherwise returns them flat.
 */
export function wrapButtonsGroup(
  id: string,
  key: string,
  buttons: TspNode[],
  supportsButtonsKind?: boolean,
  label?: string,
  variant: "joined" | "split" | "toolbar" = "toolbar",
): TspNode[] {
  if (supportsButtonsKind && buttons.length > 0) {
    return [
      {
        id,
        k: "buttons",
        p: {
          key,
          variant,
          size: "sm",
          ...(label ? { label } : {}),
        },
        c: buttons,
      },
    ];
  }
  return buttons;
}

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
  effortLevels?: string[];
  hasModeOption: boolean;
  hasEffortOption: boolean;
  isOrchestrator?: boolean;
  orchestratorSummary?: string | null;
  usage: AcpUsageUpdate | null;
  quota?: AgyQuotaSnapshot | null;
  tokensPerSec: number;
  supportsRateKind?: boolean;
  supportsAnnotate?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  dockApproval?: DockApprovalData | null;
  secretPaste?: SecretPastePromptData | null;
  planEntries?: AcpPlanEntry[];
  settings: UiSettings;
  now: number;
}

export const DRAFT_EDITOR_ID = "dock.composer.line.input";

/**
 * Builds the `dock` region matching Tern's built-in `tern acp` (`omp.editor` / `omp.composer.*`)
 * structure: `dock.hud` (`omp.working`), `dock.queue`, and `dock.composer` (`omp.editor`) with
 * top-edge context meter, attachments chips row, `dock.composer.line.input`, and `dock.composer.bar`.
 */
export function buildDockRegion(ctx: ComposerContext): TspNode {
  const dockChildren: TspNode[] = [];

  // 1. Active working status row (`dock.hud` -> `omp.working`)
  if (ctx.busy && ctx.turnStartedAt !== null) {
    dockChildren.push({
      id: "dock.hud",
      k: "col",
      p: {
        key: "hud",
        role: "omp.hud.status",
        chatPart: "working",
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
                spans: [{ t: ctx.workingLabel || "Working", s: "muted" }],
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
                title: "Stop  esc",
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
                  p: { text: "Stop", key: "t" },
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
            text: `${count} queued`,
            key: "n",
            role: "omp.queue.count",
            title: `${count} messages queued`,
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
            title: "Edit",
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
              p: { text: "Edit", key: "t" },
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
          title: "Queued",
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
        chatPart: "queue",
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
        title: `Context ${pct}% used\n${formatCompact(used)} of ${formatCompact(size)} tokens`,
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
        hovercard: buildImageHovercard(img, Boolean(ctx.supportsAnnotate)),
        actions: [
          {
            act: "preview-image",
            icon: ctx.supportsAnnotate ? "pen" : "eye",
            title: ctx.supportsAnnotate ? "Preview & annotate" : "Preview image",
          },
        ],
      },
    });
  }
  for (const paste of ctx.pastedTexts ?? []) {
    const preview = paste.content
      .split("\n", 4)
      .map((line) => line.slice(0, 14))
      .join("\n");
    const countLabel =
      paste.lineCount > 1 ? `+${paste.lineCount} lines` : `${paste.charCount} chars`;
    chipNodes.push({
      id: `dock.composer.chips.paste:${paste.n}`,
      k: "card",
      p: {
        key: `paste:${paste.n}`,
        role: "omp.composer.chip",
        kind: "paste",
        expansion: paste.content,
        tone: "accent",
        head: [{ t: `Paste #${paste.n}`, s: "strong" }],
        title: "Click to preview & edit · right-click to remove",
        hovercard: buildPasteHovercard(paste, countLabel),
        actions: {
          click: `preview-paste=${paste.n}`,
          menu: [{ id: `remove-paste=${paste.n}`, label: "Remove", icon: "x", danger: true }],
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
          placeholder: "Ask Antigravity — / commands · @ files · Ctrl+V image",
          sendable:
            !ctx.connecting &&
            !ctx.hasPendingPermission &&
            !ctx.hasModalOverlay &&
            !ctx.secretPaste,
          readonly: ctx.connecting,
          maxLines: 18,
        },
      },
    ],
  });

  // Composer bottom bar
  const barChildren: TspNode[] = [];

  // Model selector chip (plus optional compact effort ring when compactThinkingLevel is enabled)
  const rawLevels = ctx.effortLevels
    ?.map((lvl) => normalizeEffortLevel(lvl))
    .filter((lvl) => lvl.length > 0);
  const effortLevels = rawLevels && rawLevels.length > 0 ? [...new Set(rawLevels)] : undefined;
  const compactEffort = Boolean(ctx.settings.compactThinkingLevel);

  const modelChildren: TspNode[] = [];
  if (ctx.effortLevel && compactEffort) {
    modelChildren.push({
      id: "dock.composer.bar.model.effort",
      k: "effort",
      p: {
        level: normalizeEffortLevel(ctx.effortLevel),
        ...(effortLevels ? { levels: effortLevels } : {}),
        key: "effort",
        role: "omp.composer.model.effort",
        title: `Thinking: ${capitalize(ctx.effortLevel)} · click to cycle  ⇧⇥`,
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
      title: `Model: ${ctx.modelLabel} · click to switch`,
      hovercard: buildModelHovercard(ctx),
      actions: { click: "open-model" },
    },
    c: modelChildren,
  });

  // Standalone thinking effort chip (`omp.composer.effort`) when not compacted into model chip
  if (ctx.effortLevel && !compactEffort) {
    const normEffort = normalizeEffortLevel(ctx.effortLevel);
    const effortChildren: TspNode[] = [
      {
        id: "dock.composer.bar.effort.glyph",
        k: "effort",
        p: {
          key: "glyph",
          level: normEffort,
          ...(effortLevels ? { levels: effortLevels } : {}),
        },
      },
    ];
    if (normEffort !== "persistent") {
      effortChildren.push({
        id: "dock.composer.bar.effort.level",
        k: "text",
        p: { key: "level", text: normEffort, wrap: "none" },
      });
    }
    barChildren.push({
      id: "dock.composer.bar.effort",
      k: "row",
      p: {
        align: "center",
        gap: "xs",
        key: "effort",
        role: "omp.composer.effort",
        title: `Thinking effort: ${capitalize(ctx.effortLevel)} · click to cycle  ⇧⇥`,
        hovercard: buildEffortHovercard(ctx.effortLevel, ctx.effortLevels),
        actions: { click: ctx.hasEffortOption ? "cycle-effort" : "open-effort" },
      },
      c: effortChildren,
    });
  }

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
          ? "Mode: YOLO (auto-approving all permissions) · click to switch"
          : `Mode: ${ctx.modeLabel} · click to switch`,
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
        title: "Orchestrator Planner → Worker (/orch, Alt+O)",
        hovercard: buildOrchestratorHovercard(ctx.orchestratorSummary),
        actions: { click: "open-orchestrator" },
      },
    });
  }
  if (ctx.settings.showUsage && ctx.quota && ctx.quota.groups.length > 0) {
    const seg = formatQuotaSummarySeg(ctx.quota, ctx.modelLabel, ctx.now);
    if (seg) {
      extraSegs.push({
        id: "dock.composer.bar.extras.quota",
        k: "seg",
        p: {
          icon: "gauge",
          role: "omp.composer.usage",
          text: seg.text,
          ...(seg.tone ? { tone: seg.tone } : {}),
          priority: 18,
          title: seg.tooltip,
          hovercard: buildQuotaHovercard(ctx.quota, ctx.modelLabel, ctx.now),
          actions: { click: "open-usage" },
        },
      });
    }
  }
  const showRate = ctx.settings.showRate && ctx.busy && ctx.tokensPerSec > 0;
  if (showRate && !ctx.supportsRateKind) {
    extraSegs.push({
      id: "dock.composer.bar.extras.rate",
      k: "seg",
      p: {
        side: "right",
        text: `${ctx.tokensPerSec.toFixed(1)} tok/s`,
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
        title: "Generation rate",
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
        text: "Stop",
        key: "stop",
        role: "omp.composer.stop",
        title: "Stop  esc",
        tone: "error",
        actions: { click: "cancel-turn" },
      },
    });
  } else {
    barChildren.push({
      id: "dock.composer.bar.send",
      k: "kbd",
      p: {
        keys: ["enter"],
        key: "send",
        role: "omp.composer.send",
        title: "Send  ⏎",
        actions: { click: "submit-draft" },
      },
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

  if (ctx.dockApproval) {
    dockChildren.push({
      id: "dock.approval",
      k: "col",
      p: {
        key: "approval",
        role: "omp.dock.dialog",
        motionKey: "dialog",
      },
      c: [buildDockApprovalCard(ctx.dockApproval, ctx)],
    });
  } else if (ctx.secretPaste) {
    dockChildren.push({
      id: "dock.dialog",
      k: "col",
      p: {
        key: "dialog",
        role: "omp.dock.dialog",
        motionKey: "dialog",
      },
      c: [buildSecretPasteCard(ctx.secretPaste, ctx)],
    });
  }

  dockChildren.push({
    id: "dock.composer",
    k: "col",
    p: {
      key: "composer",
      role: "omp.editor",
      composerPart: "composer",
      markdown: true,
      foldUnfocused: true,
      ...(ctx.hasPendingPermission || ctx.hasModalOverlay || ctx.secretPaste
        ? { folded: true }
        : {}),
    },
    c: composerChildren,
  });

  return {
    id: "dock",
    k: "col",
    p: { transition: "layout" },
    c: dockChildren,
  };
}

function buildDockApprovalCard(approval: DockApprovalData, ctx: ComposerContext): TspNode {
  const termChildren: TspNode[] = [];
  const barChildren: TspNode[] = [];
  if (approval.toolName) {
    const cleanTool = approval.toolName.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
    barChildren.push({
      id: "dock.approval.icon",
      k: "icon",
      p: {
        key: "icon",
        role: "omp.approval.icon",
        name: `tool.${cleanTool}`,
      },
    });
  }
  barChildren.push({
    id: "dock.approval.title",
    k: "text",
    p: {
      key: "title",
      role: "omp.approval.title",
      grow: 1,
      truncate: "end",
      text: approval.title || "Allow tool execution?",
    },
  });
  termChildren.push({
    id: "dock.approval.bar",
    k: "row",
    p: {
      key: "bar",
      role: "omp.approval.bar",
      align: "center",
      gap: "sm",
    },
    c: barChildren,
  });

  if (approval.detailDiff && approval.detailDiff.hunks.length > 0) {
    termChildren.push({
      id: "dock.approval.diff",
      k: "diff",
      p: {
        key: "diff",
        hunks: approval.detailDiff.hunks,
        ...(approval.detailDiff.lang ? { lang: approval.detailDiff.lang } : {}),
      },
    });
  } else if (approval.detailCode && approval.detailCode.text) {
    if (approval.detailCode.lang === "bash") {
      termChildren.push({
        id: "dock.approval.cmd",
        k: "row",
        p: {
          key: "cmd",
          role: "omp.approval.cmd",
          align: "start",
          gap: "sm",
        },
        c: [
          {
            id: "dock.approval.ps1",
            k: "text",
            p: { key: "ps1", role: "omp.approval.ps1", text: "$" },
          },
          {
            id: "dock.approval.code",
            k: "code",
            p: {
              key: "code",
              role: "omp.approval.shell",
              text: approval.detailCode.text,
              lang: "bash",
              grow: 1,
            },
          },
        ],
      });
    } else {
      termChildren.push({
        id: "dock.approval.code",
        k: "code",
        p: {
          key: "code",
          role: "omp.approval.code",
          text: approval.detailCode.text,
          lang: approval.detailCode.lang,
        },
      });
    }
  }

  const cardChildren: TspNode[] = [
    {
      id: "dock.approval.term",
      k: "col",
      p: { key: "term", role: "omp.approval.term" },
      c: termChildren,
    },
  ];

  const allowOpts = approval.options.filter(
    (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
  );
  const primaryAllow = allowOpts.find((o) => o.kind === "allow_once") ?? allowOpts[0];
  const extraAllows = allowOpts.filter((o) => o !== primaryAllow);

  if (extraAllows.length > 0) {
    const selectedItemId = extraAllows.some((o) => o.optionId === approval.selectedOptionId)
      ? `dock.approval.choices.${approval.selectedOptionId}`
      : null;
    cardChildren.push({
      id: "dock.approval.choices",
      k: "list",
      p: {
        key: "choices",
        role: "omp.approval.choices",
        selected: selectedItemId,
      },
      c: extraAllows.map((opt) => ({
        id: `dock.approval.choices.${opt.optionId}`,
        k: "item",
        p: {
          key: opt.optionId,
          role: "omp.approval.choice",
          label: opt.name,
        },
      })),
    });
  }

  const denySelected =
    approval.selectedOptionId === "deny" || (approval.drafting && !approval.navigated);
  const approveSelected =
    Boolean(primaryAllow) &&
    approval.selectedOptionId === primaryAllow?.optionId &&
    !(approval.drafting && !approval.navigated);

  const hintText = !approval.armed
    ? "Arming…"
    : approval.drafting && !approval.navigated
      ? "Enter denies and sends your message"
      : "";

  const actionBtns: TspNode[] = [
    buildActionButton({
      id: "dock.approval.deny",
      key: "deny",
      label: "Deny",
      act: "perm-deny",
      keys: ["escape"],
      variant: denySelected ? "danger" : "default",
      ...(denySelected ? { tone: "error" } : {}),
      title: "Deny this call  escape",
      supportsButtonKind: ctx.supportsButtonKind,
    }),
  ];
  if (primaryAllow) {
    actionBtns.push(
      buildActionButton({
        id: "dock.approval.approve",
        key: "approve",
        label: primaryAllow.name || "Approve",
        act: `perm-opt:${primaryAllow.optionId}`,
        keys: ["enter"],
        variant: approveSelected ? "primary" : "default",
        ...(approveSelected ? { tone: "accent" } : {}),
        title: approval.armed
          ? `${primaryAllow.name || "Approve"}  enter`
          : "Arming… (preventing accidental Enter)",
        supportsButtonKind: ctx.supportsButtonKind,
      }),
    );
  }

  cardChildren.push({
    id: "dock.approval.actions",
    k: "row",
    p: {
      key: "actions",
      role: "omp.actions",
      align: "center",
      gap: "sm",
    },
    c: [
      {
        id: "dock.approval.hint",
        k: "text",
        p: {
          key: "hint",
          role: "omp.approval.hint",
          truncate: "end",
          text: hintText,
        },
      },
      { id: "dock.approval.actions.fill", k: "spacer", p: { grow: 1, key: "fill" } },
      ...wrapButtonsGroup(
        "dock.approval.buttons",
        "buttons",
        actionBtns,
        ctx.supportsButtonsKind,
        "Approval actions",
        "joined",
      ),
    ],
  });

  return {
    id: "dock.approval.card",
    k: "col",
    p: {
      key: "card",
      role: "omp.approval",
      gap: "md",
    },
    c: cardChildren,
  };
}

function buildSecretPasteCard(prompt: SecretPastePromptData, ctx: ComposerContext): TspNode {
  const first = prompt.secrets[0];
  const countSuffix = prompt.secrets.length > 1 ? ` (${prompt.secrets.length} found)` : "";
  const titleText = `Secret detected${countSuffix}`;
  const maskedText = first ? maskSecretPreview(first) : "••••";
  const factsText = first
    ? `${first.kind} · ${first.length} chars`
    : `${prompt.secrets.length} secrets`;

  const options = [
    {
      id: "redact",
      icon: "lock",
      label: "Paste redacted",
      detail: "Replace detected secrets with [REDACTED] placeholders",
    },
    {
      id: "plain",
      icon: "eye",
      label: "Paste as plain text",
      detail: "Insert original clipboard text that the model can read",
    },
    {
      id: "cancel",
      icon: "x",
      label: "Cancel paste",
      detail: "Discard this paste without modifying your draft",
    },
  ] as const;

  const actionButtons = [
    buildActionButton({
      id: "dock.dialog.secret.cancel",
      key: "cancel",
      label: "Cancel",
      act: "secret-cancel",
      keys: ["escape"],
      variant: "quiet",
      title: "Cancel paste  escape",
      supportsButtonKind: ctx.supportsButtonKind,
    }),
    buildActionButton({
      id: "dock.dialog.secret.plain",
      key: "plain",
      label: "Paste plain",
      act: "secret-plain",
      variant: prompt.selected === "plain" ? "primary" : "default",
      ...(prompt.selected === "plain" ? { tone: "accent" } : {}),
      title: "Paste original text",
      supportsButtonKind: ctx.supportsButtonKind,
    }),
    buildActionButton({
      id: "dock.dialog.secret.redact",
      key: "redact",
      label: "Paste redacted",
      act: "secret-redact",
      keys: ["enter"],
      variant: prompt.selected === "redact" ? "primary" : "default",
      ...(prompt.selected === "redact" ? { tone: "accent" } : {}),
      title: "Paste redacted text  enter",
      supportsButtonKind: ctx.supportsButtonKind,
    }),
  ];

  return {
    id: "dock.dialog.secret",
    k: "col",
    p: {
      key: "secret",
      role: "omp.overlay.hook-select",
      gap: "sm",
    },
    c: [
      {
        id: "dock.dialog.secret.head",
        k: "col",
        p: { key: "head", role: "omp.hook-select.head", gap: "xs" },
        c: [
          {
            id: "dock.dialog.secret.line",
            k: "row",
            p: { key: "line", role: "omp.secret-paste.line", align: "center", gap: "md" },
            c: [
              {
                id: "dock.dialog.secret.title",
                k: "text",
                p: { key: "title", role: "omp.hook-select.title", spans: [{ t: titleText }] },
              },
              {
                id: "dock.dialog.secret.value",
                k: "row",
                p: { key: "value", role: "omp.secret-paste.value", align: "center" },
                c: [
                  {
                    id: "dock.dialog.secret.censor",
                    k: "text",
                    p: {
                      key: "censor",
                      role: "omp.secret-paste.censor",
                      spans: [{ t: maskedText, s: "mono" }],
                    },
                  },
                ],
              },
              {
                id: "dock.dialog.secret.facts",
                k: "text",
                p: {
                  key: "facts",
                  role: "omp.secret-paste.facts",
                  spans: [{ t: factsText, s: "muted" }],
                },
              },
            ],
          },
        ],
      },
      {
        id: "dock.dialog.secret.options",
        k: "list",
        p: {
          key: "list",
          role: "omp.hook-select.options",
          selected: `dock.dialog.secret.options.${prompt.selected}`,
        },
        c: options.map((opt) => ({
          id: `dock.dialog.secret.options.${opt.id}`,
          k: "item",
          p: {
            key: opt.id,
            icon: opt.icon,
            label: opt.label,
            detail: [{ t: opt.detail, s: "muted" }],
          },
        })),
      },
      {
        id: "dock.dialog.secret.actions",
        k: "row",
        p: { key: "actions", role: "omp.actions", align: "center", gap: "sm" },
        c: [
          {
            id: "dock.dialog.secret.help",
            k: "text",
            p: {
              key: "help",
              spans: [{ t: "↑↓ choose · enter confirm · esc discard", s: "muted" }],
              truncate: "end",
              lines: 1,
            },
          },
          { id: "dock.dialog.secret.fill", k: "spacer", p: { grow: 1, key: "fill" } },
          ...wrapButtonsGroup(
            "dock.dialog.secret.buttons",
            "buttons",
            actionButtons,
            ctx.supportsButtonsKind,
            "Secret paste actions",
            "toolbar",
          ),
        ],
      },
    ],
  };
}

function buildModelHovercard(ctx: ComposerContext): TspPropNode {
  const children: TspPropNode[] = [
    { k: "text", p: { spans: [{ t: ctx.modelLabel, s: "strong" }] } },
  ];
  const metaParts: string[] = [];
  if (ctx.effortLevel) metaParts.push(`Effort: ${capitalize(ctx.effortLevel)}`);
  if (ctx.modeLabel) metaParts.push(`Mode: ${ctx.modeLabel}`);
  if (metaParts.length > 0) {
    children.push({ k: "text", p: { spans: [{ t: metaParts.join(" · "), s: "muted" }] } });
  }
  if (ctx.isOrchestrator && ctx.orchestratorSummary) {
    children.push({
      k: "text",
      p: { spans: [{ t: `Orchestrator: ${ctx.orchestratorSummary}`, s: "accent" }] },
    });
  }
  children.push({
    k: "text",
    p: { spans: [{ t: "Click to switch model · Alt+P", s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildEffortHovercard(
  effortLevel: string,
  effortLevels?: readonly string[],
): TspPropNode {
  const children: TspPropNode[] = [
    {
      k: "text",
      p: { spans: [{ t: `Thinking effort: ${capitalize(effortLevel)}`, s: "strong" }] },
    },
  ];
  if (effortLevels && effortLevels.length > 0) {
    children.push({
      k: "text",
      p: { spans: [{ t: `Levels: ${effortLevels.join(" · ")}`, s: "muted" }] },
    });
  }
  children.push({
    k: "text",
    p: { spans: [{ t: "Click to cycle · ⇧Tab", s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildOrchestratorHovercard(summary: string): TspPropNode {
  return {
    k: "col",
    p: { gap: "xs" },
    c: [
      { k: "text", p: { spans: [{ t: "Orchestrator Pair", s: "strong" }] } },
      { k: "text", p: { spans: [{ t: summary, s: "accent" }] } },
      { k: "text", p: { spans: [{ t: "Click to configure · /orch · Alt+O", s: "dim" }] } },
    ],
  };
}

function buildQuotaHovercard(
  quota: AgyQuotaSnapshot,
  modelLabel: string,
  now: number,
): TspPropNode {
  const group = selectActiveQuotaGroup(quota, modelLabel) ?? quota.groups[0];
  const children: TspPropNode[] = [
    { k: "text", p: { spans: [{ t: group?.name ?? "Antigravity Quota", s: "strong" }] } },
  ];
  for (const b of group?.buckets ?? []) {
    const winLabel = b.window === "5h" ? "5h" : b.window === "weekly" ? "Weekly" : b.name;
    const reset = formatResetCountdown(b.resetTime, now);
    const line = `${winLabel}: ${b.remainingPct}% left${reset ? ` · resets in ${reset}` : ""}`;
    children.push({ k: "text", p: { spans: [{ t: line, s: "muted" }] } });
  }
  children.push({
    k: "text",
    p: { spans: [{ t: "Click to inspect · Alt+U", s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildPasteHovercard(paste: PastedTextChip, countLabel: string): TspPropNode {
  const excerpt = paste.content.split("\n", 6).join("\n");
  return {
    k: "col",
    p: { gap: "xs", max: { w: "60ch" } },
    c: [
      { k: "text", p: { spans: [{ t: `Paste #${paste.n} · ${countLabel}`, s: "strong" }] } },
      { k: "text", p: { spans: [{ t: excerpt, s: "muted mono" }], wrap: "word", lines: 6 } },
      { k: "text", p: { spans: [{ t: "Click to preview & edit", s: "dim" }] } },
    ],
  };
}

function buildImageHovercard(img: AttachedImage, supportsAnnotate: boolean): TspPropNode {
  return {
    k: "col",
    p: { gap: "xs" },
    c: [
      {
        k: "image",
        p: {
          blob: img.blobId,
          alt: img.name,
          ...(img.width ? { w: img.width } : {}),
          ...(img.height ? { h: img.height } : {}),
          max: { w: "40ch", h: "12lines" },
        },
      },
      { k: "text", p: { spans: [{ t: img.name, s: "strong" }] } },
      {
        k: "text",
        p: {
          spans: [
            {
              t: `${formatImageMeta(img)}${supportsAnnotate ? " · Click pen to annotate" : ""}`,
              s: "muted",
            },
          ],
        },
      },
    ],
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
