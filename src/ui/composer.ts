import { type AgyQuotaSnapshot, formatQuotaSummarySeg, formatResetCountdown, selectActiveQuotaGroup } from "../acp/agy-usage.ts";
import type { ShellJob } from "../acp/jobs.ts";
import { buildJobLines } from "./jobs.ts";
import type { SubagentView } from "../acp/subagents.ts";
import type { AcpPermissionOption, AcpPlanEntry, AcpUsageUpdate } from "../acp/types.ts";
import { type AttachedImage, formatImageMeta, type PastedTextChip } from "../editor/clipboard.ts";
import { type DetectedSecret, maskSecretPreview } from "../editor/secrets.ts";
import type { EditorDecor } from "../editor/state.ts";
import type { GitBranchSummary } from "../git/client.ts";
import { type Locale, localeFromSettings, t } from "../i18n/index.ts";
import type { TspNode, TspPropNode } from "../tsp/types.ts";
import type { DiffHunk } from "./diff-util.ts";
import { type FleetState, fleetStatus } from "./fleet.ts";
import { DEFAULT_HOST_CHIPS } from "./prefs.ts";
import type { UiSettings } from "./transcript.ts";
import { buildPills, buildTray } from "./tray.ts";

export const APPROVE_ARM_MS = 500;

export interface DockApprovalData {
  toolCallId: string;
  title: string;
  toolName?: string;
  notes?: string[];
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
  predictionHint?: string;
  attachedImages?: AttachedImage[];
  pastedTexts?: PastedTextChip[];
  busy: boolean;
  connecting: boolean;
  workingLabel: string;
  compacting?: boolean;
  supportsProgressKind?: boolean;
  turnStartedAt: number | null;
  queuedPrompts: string[];
  hasPendingPermission: boolean;
  hasPendingQuestion?: boolean;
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
  gitSummary?: GitBranchSummary | null;
  tokensPerSec: number;
  supportsRateKind?: boolean;
  supportsAnnotate?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  dockApproval?: DockApprovalData | null;
  secretPaste?: SecretPastePromptData | null;
  planEntries?: AcpPlanEntry[];
  jobs?: readonly ShellJob[];
  subagents?: readonly SubagentView[];
  fleet?: FleetState;
  side?: { focused?: { kind: "btw" | "tan"; id: number }; count: number };
  supportsTray?: boolean;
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

  const agents = ctx.subagents;
  const tray = ctx.supportsTray && agents?.length ? buildTray(agents, ctx, locale) : undefined;
  if (!ctx.supportsTray && agents?.length) dockChildren.push(buildPills(agents, locale));

  // Keep the status and todo in the same native activity row across turns.
  const activity: TspNode[] = [];
  if (ctx.busy && ctx.turnStartedAt !== null) {
    activity.push({
      id: "dock.hud",
      k: "col",
      p: {
        key: "hud",
        role: ctx.compacting ? "omp.hud.compaction" : "omp.hud.status",
        chatPart: "working",
        grow: 1,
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

  if (ctx.compacting && ctx.supportsProgressKind && activity.length) {
    activity[0]!.c!.push({
      id: "dock.hud.compacting", k: "row",
      p: { key: "compacting", role: "omp.hud.progress", align: "center", gap: "sm" },
      c: [{ id: "dock.hud.compacting.progress", k: "progress",
        p: { value: null, grow: 1, aria: t(locale, "common.compactingContext") } }],
    });
  }
  if (!activity.length && tray?.caption) activity.push(tray.caption);
  if (ctx.settings.showTodoHud !== false && ctx.planEntries?.length) {
    if (!activity.length) {
      activity.push({ id: "dock.todo.fill", k: "spacer", p: { grow: 1, key: "fill" } });
    }
    activity.push({
      id: "dock.todo.checklist",
      k: "checklist",
      p: {
        key: "todo",
        mode: "hud",
        role: "omp.hud.todo",
        phases: [{
          id: "plan",
          items: ctx.planEntries.map((entry, idx) => ({
            id: `p${idx}`,
            text: entry.content,
            status: entry.status === "completed" ? "done" : entry.status === "in_progress" ? "active" : "pending",
          })),
        }],
      },
    });
  }
  if (activity.length || tray) {
    dockChildren.push({
      id: "dock.activity",
      k: "row",
      p: { key: "activity", role: "omp.hud.activity", chatPart: "hud", align: "center", gap: "sm" },
      c: activity,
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
        chatPart: "queue",
      },
      c: queueItems,
    });
  }

  if (ctx.jobs?.length) {
    dockChildren.push(buildJobLines(ctx.jobs, ctx.now, ctx.busy && ctx.turnStartedAt !== null, locale));
  }
  if (tray) dockChildren.push(tray.node);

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

  const recipient = ctx.fleet?.sending ?? ctx.fleet?.to;
  const side = !ctx.fleet?.to && ctx.side?.focused;
  const sideTag = side ? `${side.kind} #${side.id}` : undefined;
  if (side || ctx.side?.count) {
    const id = "dock.composer.side";
    const children: TspNode[] = [{
      id: `${id}.label`, k: "text",
      p: {
        key: "label", grow: 1, truncate: "end", tone: side ? "accent" : "muted",
        ...(side && side.kind === "btw" ? { role: "omp.btw.composer" } : {}),
        text: sideTag ? t(locale, "side.target", { tag: sideTag }) : t(locale, "side.active", { count: ctx.side!.count }),
      },
    }];
    if (side) {
      const exit = buildActionButton({
        id: `${id}.exit`, key: "exit", label: t(locale, "side.exit"),
        act: `${side.kind}.exit=${side.id}`, keys: ["escape"], variant: "quiet",
        supportsButtonKind: ctx.supportsButtonKind,
      });
      if (exit.k === "button") Object.assign(exit.p!, { role: "omp.composer.exit", size: "sm" });
      children.push(exit);
    }
    composerChildren.push({
      id, k: "row", p: { key: "side", role: "omp.composer.focus", gap: "xs", align: "center" }, c: children,
    });
  }
  const addressed = recipient && agents?.find(agent => agent.id === recipient);
  const viewing = !recipient && ctx.fleet?.thread && agents?.find(agent => agent.id === ctx.fleet!.thread);
  if (viewing && agents) {
    const id = "dock.composer.focus";
    const path: SubagentView[] = [];
    for (let parent = viewing.parentId; parent;) {
      const ancestor = agents.find(a => a.id === parent);
      if (!ancestor || ancestor === viewing || path.includes(ancestor)) break;
      path.unshift(ancestor);
      parent = ancestor.parentId;
    }
    const link = (key: string, label: string, act: string, role: string): TspNode => {
      const button = buildActionButton({
        id: `${id}.${key}`, key, label, act, variant: "quiet", supportsButtonKind: ctx.supportsButtonKind,
        ...(key === "exit" ? { keys: ["escape"] } : {}),
      });
      if (button.k === "button") Object.assign(button.p!, { role, size: "sm" });
      return button;
    };
    const trail: TspNode[] = [
      { id: `${id}.eye`, k: "icon", p: { name: "eye" } },
      { id: `${id}.label`, k: "text", p: { text: t(locale, "hub.viewing"), tone: "muted" } },
    ];
    for (const parent of path) {
      trail.push(link(`crumb.${parent.id}`, parent.role, `fleet.thread=${parent.id}`, "omp.composer.crumb"),
        { id: `${id}.sep.${parent.id}`, k: "text", p: { text: "›", tone: "muted" } });
    }
    trail.push({
      id: `${id}.agent`, k: "text", p: {
        role: "omp.composer.agent", text: viewing.role, grow: 1, truncate: "end",
        title: t(locale, "hub.open"), actions: { click: `tray.open=${viewing.id}` },
      },
    }, link("exit", t(locale, "tray.main"), `agent.fold=${viewing.id}`, "omp.composer.exit"));
    composerChildren.push({ id, k: "row", p: { key: "focus", role: "omp.composer.focus", gap: "xs", align: "center", wrap: true }, c: trail });
  }
  if (addressed) {
    const sending = ctx.fleet?.sending === addressed.id;
    const title = t(locale, sending ? "tray.sending" : "tray.address", { name: addressed.role });
    const control = buildActionButton({
      id: "dock.composer.to.clear", key: "clear",
      label: t(locale, sending ? "common.stop" : "tray.main"),
      act: sending ? `tray.stop=${addressed.id}` : "agent.unaddress",
      keys: sending ? undefined : ["escape"],
      variant: sending ? "danger" : "quiet",
      title: sending ? title : t(locale, "tray.clear"),
      supportsButtonKind: ctx.supportsButtonKind,
    });
    if (control.k === "button") control.p!.size = "sm";
    const children: TspNode[] = [{
      id: "dock.composer.to.name", k: "text",
      p: { key: "name", role: "omp.composer.to.name", text: addressed.role, wrap: "none" },
    }];
    const doing = sending ? t(locale, "subagent.running") : addressed.result || addressed.activities.at(-1);
    if (doing) children.push({
      id: "dock.composer.to.doing", k: "text",
      p: { key: "doing", role: "omp.composer.to.doing", text: doing.slice(0, 240).replace(/\s+/g, " "), wrap: "none", truncate: "end" },
    });
    children.push(control);
    composerChildren.push({
      id: "dock.composer.to", k: "row",
      p: {
        key: "to", role: "omp.composer.to", ref: addressed.id, status: sending ? "running" : fleetStatus(addressed),
        align: "center", gap: "xs", title,
      },
      c: children,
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
        hovercard: buildImageHovercard(img, Boolean(ctx.supportsAnnotate), locale),
        actions: [
          {
            act: "preview-image",
            icon: ctx.supportsAnnotate ? "pen" : "eye",
            title: ctx.supportsAnnotate
              ? t(locale, "composer.previewAnnotateTitle")
              : t(locale, "composer.previewImageTitle"),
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
        hovercard: buildPasteHovercard(paste, countLabel, locale),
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

  const editorPlaceholder = sideTag
    ? t(locale, "side.placeholder", { tag: sideTag })
    : ctx.busy
      ? queuedMode === "send-immediately"
        ? t(locale, "composer.placeholder.busySteer")
        : t(locale, "composer.placeholder.busyQueue")
      : ctx.hasPendingQuestion
        ? t(locale, "composer.placeholder.pendingQuestion")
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
          placeholder: !ctx.draftText && ctx.ghost ? ctx.ghost : editorPlaceholder,
          sendable:
            !ctx.connecting &&
            !ctx.hasPendingPermission &&
            !ctx.hasModalOverlay &&
            !ctx.secretPaste,
          readonly: ctx.connecting,
          maxLines: 18,
        },
      },
      ...(ctx.predictionHint ? [{
        id: "dock.prediction.hint", k: "text",
        p: { key: "prediction", tone: "muted", text: `${ctx.predictionHint}  Alt+↑↓  Tab` },
      }] : []),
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
        title: t(locale, "composer.effortTitle", { level: capitalize(ctx.effortLevel) }),
        actions: { click: ctx.hasEffortOption ? "cycle-effort" : "open-effort" },
      },
    });
  } else {
    modelChildren.push({
      id: "dock.composer.bar.model.icon",
      k: "icon",
      p: { name: "cpu", key: "icon", role: "omp.composer.model.provider", title: ctx.modelLabel },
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
      hovercard: buildModelHovercard(ctx, locale),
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
        title: t(locale, "composer.effortChipTitle", { level: capitalize(ctx.effortLevel) }),
        hovercard: buildEffortHovercard(ctx.effortLevel, ctx.effortLevels, locale),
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
          ? t(locale, "composer.modeYoloTitle")
          : t(locale, "composer.modeTitle", { mode: ctx.modeLabel }),
        actions: { click: "open-mode" },
      },
      c: modeChildren,
    });
  }

  // Flexible extras status strip (Orchestrator pair + live token rate)
  const extraSegs: TspNode[] = [];
  if (tray) {
    extraSegs.push(
      {
        id: "dock.composer.bar.extras.agents", k: "seg",
        p: { icon: "users", text: t(locale, "tray.hub"), title: "/agents  Ctrl+S", actions: { click: "agents.open" } },
      },
      {
        id: "dock.composer.bar.extras.tape", k: "seg",
        p: { text: t(locale, "tray.tape"), title: "/hub", actions: { click: "fleet.tape" } },
      },
    );
  }
  if (ctx.isOrchestrator && ctx.orchestratorSummary) {
    extraSegs.push({
      id: "dock.composer.bar.extras.orch",
      k: "seg",
      p: {
        icon: "cpu",
        text: ctx.orchestratorSummary,
        priority: 20,
        title: t(locale, "composer.orchTitle"),
        hovercard: buildOrchestratorHovercard(ctx.orchestratorSummary, locale),
        actions: { click: "open-orchestrator" },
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

  const configuredHostChips = Array.isArray(ctx.settings.hostChips)
    ? ctx.settings.hostChips
    : DEFAULT_HOST_CHIPS;
  const showGitChip = configuredHostChips.includes("git");
  const hostChipsForTern = configuredHostChips.filter((chip) => chip !== "git");

  if (showGitChip && ctx.gitSummary) {
    extraSegs.push({
      id: "dock.composer.bar.extras.git",
      k: "seg",
      p: {
        side: "right",
        icon: "branch",
        spans: buildGitChipSpans(ctx.gitSummary),
        priority: 15,
        min: { w: "10ch" },
        title: formatGitChipTitle(ctx.gitSummary, locale),
        hovercard: buildGitHovercard(ctx.gitSummary, locale),
        actions: { click: "open-git" },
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
          composerPart: "usage",
          text: seg.text,
          wrap: "none",
          ...(seg.tone ? { tone: seg.tone } : {}),
          title: seg.tooltip,
          hovercard: buildQuotaHovercard(ctx.quota, ctx.modelLabel, ctx.now, locale),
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
    const isSteerDefault = queuedMode === "send-immediately";
    const isBusySteer = ctx.busy && isSteerDefault;
    const sendTitle = ctx.busy
      ? isSteerDefault
        ? t(locale, "composer.send.steerTitle")
        : t(locale, "composer.send.queueTitle")
      : isSteerDefault
        ? t(locale, "composer.send.idleSteerTitle")
        : t(locale, "composer.send.idleQueueTitle");
    barChildren.push({
      id: "dock.composer.bar.send",
      k: "kbd",
      p: {
        keys: ["enter"],
        key: "send",
        role: "omp.composer.send",
        ...(isBusySteer ? { tone: "accent" } : {}),
        title: sendTitle,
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
      hostChips: hostChipsForTern,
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
      c: [buildDockApprovalCard(ctx.dockApproval, ctx, locale)],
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
      c: [buildSecretPasteCard(ctx.secretPaste, ctx, locale)],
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

function buildDockApprovalCard(
  approval: DockApprovalData,
  ctx: ComposerContext,
  locale: Locale,
): TspNode {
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
      text: approval.title || t(locale, "approval.allowToolExecution"),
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

  if (approval.notes?.length) termChildren.push({
    id: "dock.approval.notes", k: "text",
    p: { key: "notes", role: "omp.approval.notes", text: approval.notes.map(note => `# ${note}`).join("\n"), wrap: "word" },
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
    ? t(locale, "approval.arming")
    : approval.drafting && !approval.navigated
      ? t(locale, "approval.steerDenyHint")
      : "";

  const actionBtns: TspNode[] = [
    buildActionButton({
      id: "dock.approval.deny",
      key: "deny",
      label: t(locale, "common.deny"),
      act: "perm-deny",
      keys: ["escape"],
      variant: denySelected ? "danger" : "default",
      ...(denySelected ? { tone: "error" } : {}),
      title: t(locale, "approval.denyCallTitle"),
      supportsButtonKind: ctx.supportsButtonKind,
    }),
  ];
  if (primaryAllow) {
    actionBtns.push(
      buildActionButton({
        id: "dock.approval.approve",
        key: "approve",
        label: primaryAllow.name || t(locale, "common.approve"),
        act: `perm-opt:${primaryAllow.optionId}`,
        keys: ["enter"],
        variant: approveSelected ? "primary" : "default",
        ...(approveSelected ? { tone: "accent" } : {}),
        title: approval.armed
          ? t(locale, "approval.optTitle", {
              name: primaryAllow.name || t(locale, "common.approve"),
              key: "enter",
            })
          : t(locale, "approval.armingTitle"),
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
        t(locale, "approval.actionsLabel"),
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

function buildSecretPasteCard(
  prompt: SecretPastePromptData,
  ctx: ComposerContext,
  locale: Locale,
): TspNode {
  const first = prompt.secrets[0];
  const titleText =
    prompt.secrets.length > 1
      ? t(locale, "secret.titleCount", { count: prompt.secrets.length })
      : t(locale, "secret.title");
  const maskedText = first ? maskSecretPreview(first) : "••••";
  const factsText = first
    ? t(locale, "secret.facts", { kind: first.kind, length: first.length })
    : t(locale, "secret.factsCount", { count: prompt.secrets.length });

  const options = [
    {
      id: "redact",
      icon: "lock",
      label: t(locale, "secret.redact.label"),
      detail: t(locale, "secret.redact.detail"),
    },
    {
      id: "plain",
      icon: "eye",
      label: t(locale, "secret.plain.label"),
      detail: t(locale, "secret.plain.detail"),
    },
    {
      id: "cancel",
      icon: "x",
      label: t(locale, "secret.cancel.label"),
      detail: t(locale, "secret.cancel.detail"),
    },
  ] as const;

  const actionButtons = [
    buildActionButton({
      id: "dock.dialog.secret.cancel",
      key: "cancel",
      label: t(locale, "common.cancel"),
      act: "secret-cancel",
      keys: ["escape"],
      variant: "quiet",
      title: t(locale, "secret.btn.cancelTitle"),
      supportsButtonKind: ctx.supportsButtonKind,
    }),
    buildActionButton({
      id: "dock.dialog.secret.plain",
      key: "plain",
      label: t(locale, "secret.btn.plain"),
      act: "secret-plain",
      variant: prompt.selected === "plain" ? "primary" : "default",
      ...(prompt.selected === "plain" ? { tone: "accent" } : {}),
      title: t(locale, "secret.btn.plainTitle"),
      supportsButtonKind: ctx.supportsButtonKind,
    }),
    buildActionButton({
      id: "dock.dialog.secret.redact",
      key: "redact",
      label: t(locale, "secret.redact.label"),
      act: "secret-redact",
      keys: ["enter"],
      variant: prompt.selected === "redact" ? "primary" : "default",
      ...(prompt.selected === "redact" ? { tone: "accent" } : {}),
      title: t(locale, "secret.btn.redactTitle"),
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
              spans: [{ t: t(locale, "secret.help"), s: "muted" }],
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
            t(locale, "secret.actionsLabel"),
            "toolbar",
          ),
        ],
      },
    ],
  };
}

function buildModelHovercard(ctx: ComposerContext, locale: Locale): TspPropNode {
  const children: TspPropNode[] = [
    { k: "text", p: { spans: [{ t: ctx.modelLabel, s: "strong" }] } },
  ];
  const metaParts: string[] = [];
  if (ctx.effortLevel) {
    metaParts.push(t(locale, "composer.hover.effortMeta", { level: capitalize(ctx.effortLevel) }));
  }
  if (ctx.modeLabel) {
    metaParts.push(t(locale, "composer.hover.modeMeta", { mode: ctx.modeLabel }));
  }
  if (metaParts.length > 0) {
    children.push({ k: "text", p: { spans: [{ t: metaParts.join(" · "), s: "muted" }] } });
  }
  if (ctx.isOrchestrator && ctx.orchestratorSummary) {
    children.push({
      k: "text",
      p: {
        spans: [
          {
            t: t(locale, "composer.hover.orchMeta", { summary: ctx.orchestratorSummary }),
            s: "accent",
          },
        ],
      },
    });
  }
  children.push({
    k: "text",
    p: { spans: [{ t: t(locale, "composer.hover.modelSwitch"), s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildEffortHovercard(
  effortLevel: string,
  effortLevels: readonly string[] | undefined,
  locale: Locale,
): TspPropNode {
  const children: TspPropNode[] = [
    {
      k: "text",
      p: {
        spans: [
          { t: t(locale, "composer.hover.effortHead", { level: capitalize(effortLevel) }), s: "strong" },
        ],
      },
    },
  ];
  if (effortLevels && effortLevels.length > 0) {
    children.push({
      k: "text",
      p: {
        spans: [
          {
            t: t(locale, "composer.hover.effortLevels", { levels: effortLevels.join(" · ") }),
            s: "muted",
          },
        ],
      },
    });
  }
  children.push({
    k: "text",
    p: { spans: [{ t: t(locale, "composer.hover.effortCycle"), s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildOrchestratorHovercard(summary: string, locale: Locale): TspPropNode {
  return {
    k: "col",
    p: { gap: "xs" },
    c: [
      { k: "text", p: { spans: [{ t: t(locale, "composer.hover.orchHead"), s: "strong" }] } },
      { k: "text", p: { spans: [{ t: summary, s: "accent" }] } },
      { k: "text", p: { spans: [{ t: t(locale, "composer.hover.orchClick"), s: "dim" }] } },
    ],
  };
}

function formatGitBranchLabel(summary: GitBranchSummary): string {
  if (summary.detached) {
    return summary.branch && summary.branch !== "HEAD" ? `@${summary.branch}` : "HEAD";
  }
  return summary.branch.length > 24 ? `${summary.branch.slice(0, 23)}…` : summary.branch;
}

function buildGitChipSpans(summary: GitBranchSummary): Array<{ t: string; s?: string }> {
  const label = formatGitBranchLabel(summary);
  const spans: Array<{ t: string; s?: string }> = [
    summary.detached
      ? { t: label, s: summary.branch !== "HEAD" ? "muted mono" : "muted" }
      : { t: label },
  ];
  if (summary.modified > 0) spans.push({ t: ` ●${summary.modified}`, s: "warning mono" });
  if (summary.staged > 0) spans.push({ t: ` +${summary.staged}`, s: "success mono" });
  if (summary.untracked > 0) spans.push({ t: ` ?${summary.untracked}`, s: "muted mono" });
  if (summary.unmerged > 0) spans.push({ t: ` !${summary.unmerged}`, s: "error mono" });
  if (summary.ahead > 0) spans.push({ t: ` ↑${summary.ahead}`, s: "muted mono" });
  if (summary.behind > 0) spans.push({ t: ` ↓${summary.behind}`, s: "muted mono" });
  return spans;
}

function formatGitStatusParts(summary: GitBranchSummary, locale: Locale): string[] {
  const parts: string[] = [];
  if (summary.modified > 0) parts.push(t(locale, "composer.gitModified", { count: summary.modified }));
  if (summary.staged > 0) parts.push(t(locale, "composer.gitStaged", { count: summary.staged }));
  if (summary.untracked > 0) parts.push(t(locale, "composer.gitUntracked", { count: summary.untracked }));
  if (summary.unmerged > 0) parts.push(t(locale, "composer.gitUnmerged", { count: summary.unmerged }));
  return parts;
}

function formatGitBranchHeading(summary: GitBranchSummary, locale: Locale): string {
  if (!summary.detached) return summary.branch;
  return summary.branch && summary.branch !== "HEAD"
    ? t(locale, "composer.gitDetached", { hash: summary.branch })
    : t(locale, "composer.gitDetachedNoHash");
}

function formatGitChipTitle(summary: GitBranchSummary, locale: Locale): string {
  const branch = formatGitBranchHeading(summary, locale);
  const statusParts = formatGitStatusParts(summary, locale);
  return statusParts.length > 0
    ? t(locale, "composer.gitTitleDirty", { branch, status: statusParts.join(", ") })
    : t(locale, "composer.gitTitle", { branch });
}

function buildGitHovercard(summary: GitBranchSummary, locale: Locale): TspPropNode {
  const children: TspPropNode[] = [
    { k: "text", p: { spans: [{ t: formatGitBranchHeading(summary, locale), s: "strong" }] } },
  ];
  if (summary.upstream || summary.ahead > 0 || summary.behind > 0) {
    const trackParts: string[] = [];
    if (summary.upstream) trackParts.push(summary.upstream);
    if (summary.ahead > 0) trackParts.push(`↑${summary.ahead}`);
    if (summary.behind > 0) trackParts.push(`↓${summary.behind}`);
    children.push({ k: "text", p: { spans: [{ t: trackParts.join(" · "), s: "muted" }] } });
  }
  const statusParts = formatGitStatusParts(summary, locale);
  children.push({
    k: "text",
    p: {
      spans: [
        {
          t: statusParts.length > 0 ? statusParts.join(" · ") : t(locale, "composer.gitClean"),
          s: "muted",
        },
      ],
    },
  });
  children.push({
    k: "text",
    p: { spans: [{ t: t(locale, "composer.hover.gitClick"), s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildQuotaHovercard(
  quota: AgyQuotaSnapshot,
  modelLabel: string,
  now: number,
  locale: Locale,
): TspPropNode {
  const group = selectActiveQuotaGroup(quota, modelLabel) ?? quota.groups[0];
  const children: TspPropNode[] = [
    {
      k: "text",
      p: { spans: [{ t: group?.name ?? t(locale, "composer.quotaFallbackName"), s: "strong" }] },
    },
  ];
  for (const b of group?.buckets ?? []) {
    const winLabel =
      b.window === "5h"
        ? t(locale, "usage.window.short.5h")
        : b.window === "weekly"
          ? t(locale, "usage.window.weekly")
          : b.name;
    const reset = formatResetCountdown(b.resetTime, now, locale);
    const rem = t(locale, "usage.leftPct", { pct: b.remainingPct });
    const resetPart = reset ? ` · ${t(locale, "usage.resetsInInline", { time: reset })}` : "";
    children.push({ k: "text", p: { spans: [{ t: `${winLabel}: ${rem}${resetPart}`, s: "muted" }] } });
  }
  children.push({
    k: "text",
    p: { spans: [{ t: t(locale, "composer.hover.quotaClick"), s: "dim" }] },
  });
  return { k: "col", p: { gap: "xs" }, c: children };
}

function buildPasteHovercard(paste: PastedTextChip, countLabel: string, locale: Locale): TspPropNode {
  const excerpt = paste.content.split("\n", 6).join("\n");
  return {
    k: "col",
    p: { gap: "xs", max: { w: "60ch" } },
    c: [
      {
        k: "text",
        p: {
          spans: [
            {
              t: `${t(locale, "composer.pasteChipTitle", { n: paste.n })} · ${countLabel}`,
              s: "strong",
            },
          ],
        },
      },
      { k: "text", p: { spans: [{ t: excerpt, s: "muted mono" }], wrap: "word", lines: 6 } },
      { k: "text", p: { spans: [{ t: t(locale, "composer.hover.pasteClick"), s: "dim" }] } },
    ],
  };
}

function buildImageHovercard(
  img: AttachedImage,
  supportsAnnotate: boolean,
  locale: Locale,
): TspPropNode {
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
              t: `${formatImageMeta(img)}${supportsAnnotate ? t(locale, "composer.hover.clickAnnotate") : ""}`,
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

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1).replace(/\.0$/, "")}s`;
  const rounded = Math.round(secs);
  return `${Math.floor(rounded / 60)}m${rounded % 60}s`;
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
