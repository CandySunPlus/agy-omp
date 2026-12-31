import { isOrchestratorModelId } from "../acp/agy-settings.ts";
import type { AgyQuotaSnapshot } from "../acp/agy-usage.ts";
import { buildContextOverlay, buildUsageOverlay, type Activity, type SessionUsage } from "./usage-dashboard.ts";
import type { McpInventorySnapshot } from "../acp/project-mcp.ts";
import type { SubagentView } from "../acp/subagents.ts";
import { type AgentHubState, buildAgentHub } from "./agent-hub.ts";
import type { FleetState } from "./fleet.ts";
import { buildTape } from "./tape.ts";
import type { AcpAvailableCommand, AcpPermissionOption, AcpUsageUpdate } from "../acp/types.ts";
import { type AttachedImage, formatImageMeta, type PastedTextChip } from "../editor/clipboard.ts";
import { fuzzyMatch } from "../editor/files.ts";
import type { CompletionTrigger } from "../editor/state.ts";
import { buildAskOverlay } from "./ask.ts";
import type { AskState } from "./ask-state.ts";
import { type Locale, localeFromSettings, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import {
  buildActionButton,
  DRAFT_EDITOR_ID,
  normalizeEffortLevel,
  wrapButtonsGroup,
} from "./composer.ts";
import type { DiffHunk } from "./diff-util.ts";
import { buildGitAppOverlay, type GitAppState } from "./git-app.ts";
import { buildJobsSheet, type JobsState } from "./jobs.ts";
import { buildLogViewerOverlay, type LogViewerState } from "./log-viewer.ts";
import { buildMcpViewerOverlay, type McpViewerState } from "./mcp-viewer.ts";
import { buildMcpAddWizard } from "./mcp-add-wizard.ts";
import { buildPlanReviewOverlay, type PlanReviewState } from "./plan-review.ts";
import { buildPrefsNode, type PrefsBuildContext, type PrefsState } from "./prefs.ts";
import { buildSessionInfoOverlay, type SessionInfoData } from "./session-info.ts";
import type { SessionBrowser } from "./session-browser.ts";
import type { LogEntry } from "../diagnostics/logger.ts";

export { buildActionButton } from "./composer.ts";

export interface FileTreeNode {
  id: string;
  label: string;
  icon?: string;
  open?: boolean;
  children?: FileTreeNode[];
}

export interface PickerScope {
  id: string;
  label: string;
  group?: string;
  icon?: string;
  dot?: string;
  count?: number;
  mark?: { text: string; seed?: string; icon?: string };
  disabled?: boolean | string;
}

export interface PickerTab {
  id: string;
  label: string;
  count?: number;
}

export interface PickerColumn {
  id: string;
  format: string;
  head?: string;
  priority?: number;
  min?: number;
}

export interface PickerConfirm {
  text: string;
  act?: string;
  label?: string;
}

export interface ContextPanelData {
  session?: SessionUsage;
  sessionId: string | null;
  cwd: string;
  agentVersion?: string;
  appVersion?: string;
  modelLabel: string;
  effortLabel: string | null;
  modeLabel: string;
  isOrchestrator: boolean;
  orchestratorSummary: string;
  usage: AcpUsageUpdate | null;
  turnCount: number;
  skillCount: number;
  toolCount: number;
  touchedFiles?: string[];
  supportsRuleKind?: boolean;
  supportsProgressKind?: boolean;
  supportsTreeKind?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
}

export interface UsagePanelData {
  snapshot: AgyQuotaSnapshot | null;
  loading: boolean;
  activeModelLabel: string;
  sessionUsage: AcpUsageUpdate | null;
  turnCount: number;
  tab?: "overview" | "details";
  toolsExpanded?: boolean;
  columns?: number;
  activity?: Activity;
  session?: SessionUsage;
  supportsTabsKind?: boolean;
  supportsChartKind?: boolean;
  supportsTableKind?: boolean;
  supportsRateKind?: boolean;
  supportsElapsedKind?: boolean;
  supportsRuleKind?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  now: number;
}

export interface PickerItemData {
  id: string;
  label: string;
  detail?: string;
  title?: string;
  group?: string;
  icon?: string;
  mark?: { text: string; seed?: string; icon?: string };
  badges?: Array<{ text: string; tone?: string; title?: string }>;
  chips?: Array<{ text: string; on?: boolean; auto?: boolean; dot?: string }>;
  dot?: string;
  disabled?: true | string;
  scopeId?: string;
  scopeIds?: string[];
  mono?: boolean;
  facts?: Record<string, unknown>;
  hits?: Array<[number, number]>;
  instant?: boolean;
  value?: string;
  tone?: string;
  hint?: string[];
  insertText?: string;
  keepOpen?: boolean;
}

export interface EffortLevelBar {
  steps: Array<{ id: string; label: string }>;
  value: string;
}

const EFFORT_ORDER: Readonly<Record<string, number>> = {
  auto: 0,
  off: 1,
  none: 1,
  minimal: 2,
  min: 2,
  low: 3,
  medium: 4,
  med: 4,
  high: 5,
  xhigh: 6,
  extra: 6,
  max: 7,
  persistent: 8,
};

function effortRank(rawId: string, rawLabel?: string): number {
  for (const cand of [rawId, rawLabel]) {
    if (!cand) continue;
    const low = cand.trim().toLowerCase();
    if (!low) continue;
    const exact = EFFORT_ORDER[low];
    if (exact !== undefined) return exact;
    if (low.includes("auto")) return 0;
    if (low.includes("none") || low === "0") return 1;
    if (low.includes("min")) return 2;
    if (low.includes("low")) return 3;
    if (low.includes("med")) return 4;
    if (low.includes("xhigh") || low.includes("extra")) return 6;
    if (low.includes("max")) return 7;
    if (low.includes("high")) return 5;
    if (low.includes("persist")) return 8;
  }
  return 50;
}

/**
 * Deduplicates and stably sorts effort slider steps low-to-high (`off`/`minimal` -> `max`)
 * and resolves `rawValue` to a valid step ID for Tern's `picker.level` ladder.
 */
export function buildNormalizedEffortBar(
  rawSteps: ReadonlyArray<{ id: string; label: string }>,
  rawValue: string | null | undefined,
): EffortLevelBar | undefined {
  const seen = new Set<string>();
  const deduped: Array<{ step: { id: string; label: string }; rank: number; idx: number }> = [];

  for (const s of rawSteps) {
    const id = s.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = s.label.trim() || id;
    deduped.push({
      step: { id, label },
      rank: effortRank(id, label),
      idx: deduped.length,
    });
  }

  if (deduped.length === 0) return undefined;

  deduped.sort((a, b) => a.rank - b.rank || a.idx - b.idx);
  const steps = deduped.map((e) => e.step);

  const want = (rawValue ?? "").trim();
  const wantLow = want.toLowerCase();
  const wantRank = want ? effortRank(want) : 50;
  const wantNorm = want ? normalizeEffortLevel(want) : "";

  const matched =
    steps.find((s) => s.id === want) ??
    steps.find((s) => s.id.toLowerCase() === wantLow || s.label.toLowerCase() === wantLow) ??
    (wantRank < 50
      ? steps.find((s) => effortRank(s.id, s.label) === wantRank)
      : undefined) ??
    (want ? steps.find((s) => normalizeEffortLevel(s.id) === wantNorm) : undefined) ??
    steps[0]!;

  return {
    steps,
    value: matched.id,
  };
}

export type ModalPickerKind =
  | "blocks"
  | "links"
  | "model"
  | "omp-model"
  | "mode"
  | "effort"
  | "language"
  | "sessions"
  | "config"
  | "config-option"
  | "skills"
  | "orchestrator-menu"
  | "orchestrator-planner"
  | "orchestrator-executor"
  | "orchestrator-preset";

export interface ModalPickerState {
  kind: ModalPickerKind;
  title: string;
  subtitle?: string;
  noun: string;
  query: string;
  selectedId: string | null;
  currentId: string | null;
  loading: boolean;
  error: string | null;
  items: PickerItemData[];
  level?: EffortLevelBar;
  allFolders?: boolean;
  browser?: SessionBrowser;
  returnPrefs?: PrefsState;
  configId?: string;
  scopes?: PickerScope[];
  scope?: string;
  scopeStyle?: "column" | "rail";
  tabs?: PickerTab[];
  tab?: string;
  columns?: PickerColumn[];
  previewMode?: "side" | "aside" | "below" | "none";
  previewChildren?: TspNode[];
  confirm?: PickerConfirm;
  customActions?: Array<Record<string, unknown>>;
}

export interface CompletionPopupState {
  trigger: CompletionTrigger;
  items: PickerItemData[];
  selectedId: string | null;
  /** When true, items are already ranked/filtered with hit spans & groups */
  preFiltered?: boolean;
  /** Custom picker noun ("commands", "skills", "flags", "files") */
  noun?: string;
  /** Footer status line inside `omp.select` (e.g. count & key hints) */
  statusText?: string;
  /** Scope pills for OMP scope-bar autocomplete */
  scopes?: PickerScope[];
  scope?: string;
}

export interface PermissionOverlayData {
  notes?: string[];
  toolCallId: string;
  title: string;
  detailCode?: { text: string; lang: string };
  detailDiff?: { hunks: DiffHunk[]; lang?: string };
  options: AcpPermissionOption[];
}

export interface PastePreviewData {
  paste: PastedTextChip;
  supportsDocKind: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
}

export interface ImagePreviewData {
  image: AttachedImage;
  supportsAnnotate: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
}

export type ActiveOverlay =
  | { type: "none" }
  | { type: "picker"; state: ModalPickerState }
  | { type: "prefs"; state: PrefsState }
  | { type: "context"; data: ContextPanelData }
  | { type: "usage"; data: UsagePanelData }
  | { type: "ask"; state: AskState }
  | { type: "paste-preview"; data: PastePreviewData }
  | { type: "image-preview"; data: ImagePreviewData }
  | { type: "session-info"; data: SessionInfoData }
  | { type: "plan-review"; state: PlanReviewState }
  | { type: "agents"; state: AgentHubState }
  | { type: "tape" }
  | { type: "jobs"; state: JobsState }
  | { type: "log-viewer"; state: LogViewerState; entries: readonly LogEntry[] }
  | { type: "mcp-viewer"; state: McpViewerState; snapshot: McpInventorySnapshot }
  | { type: "git-app"; state: GitAppState }
  | { type: "help" };

export interface LayerContext {
  supportsAside?: boolean;
  supportsEl?: boolean;
  supportsStyles?: boolean;
  supportsTableKind?: boolean;
  supportsCodeKind?: boolean;
  supportsImageKind?: boolean;
  supportsIconKind?: boolean;
  supportsKvKind?: boolean;
  sendBlob?: (mime: string, data: Uint8Array) => string;
  columns?: number;
  rows?: number;
  overlay: ActiveOverlay;
  subagents?: readonly SubagentView[];
  fleet?: FleetState;
  now?: number;
  completion: CompletionPopupState | null;
  permission: PermissionOverlayData | null;
  acpCommands?: AcpAvailableCommand[];
  prefsContext?: PrefsBuildContext;
  autocompleteStyle?: "bar" | "list";
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  supportsDocKind?: boolean;
  supportsMenuKind?: boolean;
  supportsTabsKind?: boolean;
  supportsMediaKind?: boolean;
  locale?: Locale;
}

export const COMPLETE_LIST_ID = "layer.complete.select.list";
export const COMPLETE_ITEM_PREFIX = `${COMPLETE_LIST_ID}.`;

export function computeGhostText(comp: CompletionPopupState | null): string | undefined {
  if (!comp || comp.items.length === 0) return undefined;
  const chosen =
    comp.items.find((it) => it.id === comp.selectedId) ?? comp.items[0];
  if (!chosen) return undefined;

  const query = comp.trigger.query;
  if (!query) return undefined;

  // Native mentions show their suffix in the picker bar, not in the draft.
  if (comp.trigger.kind === "file") return undefined;

  if (chosen.keepOpen && chosen.insertText) {
    const raw =
      comp.trigger.kind === "slash" ? chosen.insertText.replace(/^\//, "") : chosen.insertText;
    if (raw.toLowerCase().startsWith(query.toLowerCase())) {
      return raw.slice(query.length);
    }
    return undefined;
  }

  const candidate =
    comp.trigger.kind === "slash" ? chosen.label.replace(/^\//, "") : chosen.label;
  if (candidate.toLowerCase().startsWith(query.toLowerCase())) {
    return `${candidate.slice(query.length)} `;
  }
  return undefined;
}

/**
 * Computes OMP-style faint inline argument ghost hint when a slash command is
 * already entered followed by trailing space (e.g. `/ck:cook ` -> `[--interactive | ...] <task>`).
 */
export function computeInlineArgHint(
  draftText: string,
  cursor: number,
  getInputHint: (cmd: string) => string | undefined,
): string | undefined {
  if (cursor !== draftText.length) return undefined;
  const m = /^\/([A-Za-z0-9_:-]+)\s+$/.exec(draftText);
  if (!m?.[1]) return undefined;
  return getInputHint(m[1]);
}

export function buildLayerRegion(ctx: LayerContext): TspNode {
  const children: TspNode[] = [];
  const acStyle = ctx.autocompleteStyle ?? "list";
  const locale =
    ctx.locale ??
    (ctx.prefsContext
      ? localeFromSettings(ctx.prefsContext.settings, ctx.prefsContext.locale)
      : "en");

  if (ctx.permission) {
    children.push(
      buildPermissionOverlay(
        ctx.permission,
        locale,
        ctx.supportsButtonKind,
        ctx.supportsButtonsKind,
      ),
    );
  } else if (ctx.overlay.type === "prefs" && ctx.prefsContext) {
    const prefs = buildPrefsNode(ctx.overlay.state, { ...ctx.prefsContext, locale });
    // Only a direct child of layer participates in Tern's docked settings sheet.
    children.push(ctx.supportsAside === false ? {
      id: "layer.settings", k: "overlay", p: { role: "omp.app.screen", size: "full", modal: true }, c: [prefs],
    } : prefs);
  } else if (ctx.overlay.type === "context") {
    children.push(buildContextOverlay(ctx.overlay.data, locale, buildFileTreeNodes));
  } else if (ctx.overlay.type === "usage") {
    children.push(buildUsageOverlay({ ...ctx.overlay.data, columns: ctx.columns }, locale));
  } else if (ctx.overlay.type === "ask") {
    children.push(buildAskOverlay(ctx.overlay.state, locale, ctx.supportsButtonKind, ctx));
  } else if (ctx.overlay.type === "paste-preview") {
    children.push(buildPastePreviewOverlay(ctx.overlay.data, locale));
  } else if (ctx.overlay.type === "image-preview") {
    children.push(buildImagePreviewOverlay(ctx.overlay.data, locale));
  } else if (ctx.overlay.type === "session-info") {
    children.push(buildSessionInfoOverlay({ ...ctx.overlay.data, locale }));
  } else if (ctx.overlay.type === "plan-review") {
    children.push(
      buildPlanReviewOverlay(ctx.overlay.state, {
        supportsDocKind: ctx.supportsDocKind,
        supportsMenuKind: ctx.supportsMenuKind,
        supportsButtonKind: ctx.supportsButtonKind,
        supportsButtonsKind: ctx.supportsButtonsKind,
        locale,
      }),
    );
  } else if (ctx.overlay.type === "agents") {
    children.push(buildAgentHub(ctx.overlay.state, ctx.subagents ?? [], locale, ctx.now ?? Date.now(), ctx.fleet));
  } else if (ctx.overlay.type === "tape") {
    children.push(buildTape(ctx.subagents ?? [], locale, ctx.now ?? Date.now()));
  } else if (ctx.overlay.type === "jobs") {
    children.push(buildJobsSheet(ctx.overlay.state, locale, ctx.now ?? Date.now(), ctx.supportsTabsKind, ctx.supportsButtonKind));
  } else if (ctx.overlay.type === "log-viewer") {
    children.push(buildLogViewerOverlay(ctx.overlay.state, ctx.overlay.entries, locale));
  } else if (ctx.overlay.type === "mcp-viewer") {
    const { state, snapshot } = ctx.overlay;
    children.push(state.wizard
      ? buildMcpAddWizard(state.wizard, snapshot, locale, ctx.supportsButtonKind, ctx)
      : buildMcpViewerOverlay(state, snapshot, locale));
  } else if (ctx.overlay.type === "git-app") {
    children.push(
      buildGitAppOverlay(ctx.overlay.state, {
        columns: ctx.columns, rows: ctx.rows,
        supportsMediaKind: ctx.supportsMediaKind,
        supportsTabsKind: ctx.supportsTabsKind,
        supportsButtonKind: ctx.supportsButtonKind,
        supportsButtonsKind: ctx.supportsButtonsKind,
        locale,
      }),
    );
  } else if (ctx.overlay.type === "picker") {
    const graph = ctx.supportsEl && ctx.supportsStyles
      ? ctx.overlay.state.browser?.graphOverlay(ctx.supportsButtonKind) : undefined;
    children.push(graph ?? buildModalPicker(ctx.overlay.state, locale));
  } else if (ctx.overlay.type === "help") {
    children.push(
      buildHelpOverlay(
        ctx.acpCommands ?? [],
        locale,
        ctx.supportsButtonKind,
        ctx.supportsButtonsKind,
      ),
    );
  } else if (
    ctx.completion &&
    (ctx.completion.items.length > 0 ||
      (acStyle === "bar" && (ctx.completion.scopes?.length ?? 0) > 0))
  ) {
    children.push(buildCompletionOverlay(ctx.completion, acStyle, locale));
  }

  return {
    id: "layer",
    k: "col",
    c: children,
  };
}

function buildPermissionOverlay(
  perm: PermissionOverlayData,
  locale: Locale,
  supportsButtonKind?: boolean,
  supportsButtonsKind?: boolean,
): TspNode {
  const bodyChildren: TspNode[] = [
    {
      id: "layer.permission.body.question",
      k: "md",
      p: {
        text: perm.title || t(locale, "approval.allowToolExecution"),
        key: "question",
        role: "omp.ask.question",
      },
    },
  ];

  perm.notes?.forEach((text, i) => bodyChildren.push({
    id: `layer.permission.body.note${i}`, k: "text",
    p: { key: `note${i}`, role: "omp.approval.segment", spans: [{ t: text, s: "mono muted" }], wrap: "word" },
  }));
  if (perm.detailDiff && perm.detailDiff.hunks.length > 0) {
    bodyChildren.push({
      id: "layer.permission.body.detail",
      k: "diff",
      p: {
        key: "detail",
        hunks: perm.detailDiff.hunks,
        ...(perm.detailDiff.lang ? { lang: perm.detailDiff.lang } : {}),
      },
    });
  } else if (perm.detailCode && perm.detailCode.text) {
    bodyChildren.push({
      id: "layer.permission.body.detail",
      k: "code",
      p: {
        text: perm.detailCode.text,
        key: "detail",
        lang: perm.detailCode.lang,
      },
    });
  }

  const allowOpts = perm.options.filter(
    (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
  );
  const primaryAllow =
    allowOpts.find((o) => o.kind === "allow_once") ?? allowOpts[0];
  const secondaryAllows = allowOpts.filter((o) => o !== primaryAllow);

  const actionButtons: TspNode[] = [
    buildActionButton({
      id: "layer.permission.foot.deny",
      key: "deny",
      label: t(locale, "common.deny"),
      act: "perm-deny",
      keys: ["escape"],
      variant: "default",
      title: t(locale, "approval.denyTitle"),
      supportsButtonKind,
    }),
  ];

  // Secondary allow buttons sit left of primary, keyed 2, 3, ...
  secondaryAllows.forEach((opt, idx) => {
    const numKey = String(idx + 2);
    actionButtons.push(
      buildActionButton({
        id: `layer.permission.foot.${idx + 1}`,
        key: String(idx + 1),
        label: opt.name,
        act: `perm-opt:${opt.optionId}`,
        keys: [numKey],
        variant: "default",
        title: t(locale, "approval.optTitle", { name: opt.name, key: numKey }),
        supportsButtonKind,
      }),
    );
  });

  if (primaryAllow) {
    actionButtons.push(
      buildActionButton({
        id: "layer.permission.foot.0",
        key: "0",
        label: primaryAllow.name,
        act: `perm-opt:${primaryAllow.optionId}`,
        keys: ["enter"],
        variant: "primary",
        tone: "accent",
        title: t(locale, "approval.optTitle", { name: primaryAllow.name, key: "enter" }),
        supportsButtonKind,
      }),
    );
  }

  const footChildren: TspNode[] = [
    {
      id: "layer.permission.foot.fill",
      k: "spacer",
      p: { grow: 1, key: "fill" },
    },
    ...wrapButtonsGroup(
      "layer.permission.foot.buttons",
      "buttons",
      actionButtons,
      supportsButtonsKind,
      t(locale, "approval.choicesLabel"),
      "toolbar",
    ),
  ];

  return {
    id: "layer.permission",
    k: "overlay",
    p: {
      anchor: "bottom",
      size: "md",
      modal: true,
      key: "permission",
      role: "omp.overlay.permission",
      foot: "layer.permission.foot",
    },
    c: [
      {
        id: "layer.permission.body",
        k: "col",
        p: { gap: "md", key: "body" },
        c: bodyChildren,
      },
      {
        id: "layer.permission.foot",
        k: "row",
        p: { align: "center", gap: "sm", key: "foot", role: "omp.actions" },
        c: footChildren,
      },
    ],
  };
}

function buildMarkedLabelSpans(
  label: string,
  hits: Array<[number, number]>,
  stripOffset: number,
): string | Array<{ t: string; s?: string }> {
  if (!hits || hits.length === 0) return label;
  const ranges: Array<[number, number]> = [];
  for (const [rawStart, rawEnd] of hits) {
    const s = Math.max(0, Math.min(label.length, rawStart - stripOffset));
    const e = Math.max(s, Math.min(label.length, rawEnd - stripOffset));
    if (e > s) {
      const prev = ranges[ranges.length - 1];
      if (prev && s <= prev[1]) {
        prev[1] = Math.max(prev[1], e);
      } else {
        ranges.push([s, e]);
      }
    }
  }
  if (ranges.length === 0) return label;

  const spans: Array<{ t: string; s?: string }> = [];
  let cursor = 0;
  for (const [s, e] of ranges) {
    if (s > cursor) {
      spans.push({ t: label.slice(cursor, s) });
    }
    spans.push({ t: label.slice(s, e), s: "mark" });
    cursor = e;
  }
  if (cursor < label.length) {
    spans.push({ t: label.slice(cursor) });
  }
  return spans;
}

function buildCompletionOverlay(
  comp: CompletionPopupState,
  style: "bar" | "list" = "list",
  locale: Locale = "en",
): TspNode {
  const matched = comp.preFiltered
    ? comp.items.map((item) => ({ item, hits: item.hits ?? [] }))
    : fuzzyMatch(comp.items, comp.trigger.query, (it) => it.label, 40).map((m) => ({
        item: m.item,
        hits: m.hits,
      }));

  const isSlash = comp.trigger.kind === "slash";
  const file = comp.trigger.kind === "file";
  const mention = file && comp.trigger.queryStart > comp.trigger.triggerStart;
  const defaultIcon =
    comp.trigger.kind === "file"
      ? "file"
      : comp.trigger.kind === "flag"
        ? "sliders"
        : "sparkle";

  const emptyText =
    comp.trigger.kind === "file"
      ? t(locale, "overlay.complete.emptyFiles")
      : comp.trigger.kind === "flag"
        ? t(locale, "overlay.complete.emptyFlags")
        : t(locale, "overlay.complete.emptyCommands");

  if (style === "bar" && (!file || mention)) {
    const hitsById: Record<string, Array<[number, number]>> = {};
    const items = matched.map((m) => {
      if (!mention && m.hits.length > 0) {
        hitsById[m.item.id] = m.hits;
      }
      const isRecommendedFlag = comp.trigger.kind === "flag" && m.item.value === "recommended";
      const badges = isRecommendedFlag
        ? [{ text: t(locale, "common.recommended"), tone: "accent" }]
        : m.item.badges;
      return {
        id: m.item.id,
        label: m.item.label,
        ...(m.item.detail ? { detail: m.item.detail } : {}),
        icon: m.item.icon ?? defaultIcon,
        ...(m.item.tone ? { tone: m.item.tone } : {}),
        ...(comp.trigger.kind !== "slash" || m.item.mono ? { mono: true } : {}),
        ...(badges && badges.length > 0 ? { badges } : {}),
        ...(!isRecommendedFlag && m.item.value
          ? { facts: mention ? { right: m.item.value } : { value: m.item.value } }
          : {}),
      };
    });

    const order: Array<string | { group: string; label: string; count: number }> = [];
    const byGroup = new Map<string, typeof matched>();
    let hasGroups = false;
    for (const m of matched) {
      const g = m.item.group ?? "";
      if (g) hasGroups = true;
      const arr = byGroup.get(g) ?? [];
      arr.push(m);
      byGroup.set(g, arr);
    }
    if (hasGroups) {
      for (const [groupName, list] of byGroup) {
        if (groupName) {
          order.push({ group: groupName, label: groupName, count: list.length });
        }
        for (const m of list) order.push(m.item.id);
      }
    } else {
      for (const m of matched) order.push(m.item.id);
    }

    const selectableIds = matched.map((m) => m.item.id);
    const selected =
      comp.selectedId && selectableIds.includes(comp.selectedId)
        ? comp.selectedId
        : selectableIds[0];

    if (mention) {
      const selectedItem = comp.items.find((item) => item.id === selected);
      const insert = selectedItem?.insertText?.slice(1).trimEnd();
      const query = comp.trigger.query;
      const completion = insert?.toLowerCase().startsWith(query.toLowerCase())
        ? insert.slice(query.length) : undefined;
      return {
        id: "layer.complete",
        k: "picker",
        p: {
          key: "complete", role: "omp.mention-picker", modal: false, size: "md", density: "snug",
          layout: "rows", search: "bar", flow: "up", preview: "none",
          anchor: { caret: DRAFT_EDITOR_ID },
          query, ...(completion ? { completion } : {}),
          placeholder: comp.scopes?.find((scope) => scope.id === comp.scope)?.label ?? t(locale, "overlay.complete.fileScopeAll"),
          scopes: comp.scopes, scope: comp.scope,
          columns: [
            { id: "meta", format: "dim", priority: 1, min: 4 },
            { id: "right", format: "text", priority: 2, min: 6 },
          ],
          items, order, selected: selected ?? null, empty: emptyText,
        },
      };
    }

    const noun =
      comp.noun ??
      (comp.trigger.kind === "file"
        ? t(locale, "overlay.complete.nounFiles")
        : comp.trigger.kind === "flag"
          ? t(locale, "overlay.complete.nounFlags")
          : t(locale, "overlay.complete.nounCommands"));

    const placeholder =
      comp.trigger.kind === "file"
        ? t(locale, "overlay.complete.placeholderFiles")
        : comp.trigger.kind === "flag"
          ? t(locale, "overlay.complete.placeholderFlags")
          : t(locale, "overlay.complete.placeholderCommands");

    return {
      id: "layer.complete",
      k: "picker",
      p: {
        key: "complete",
        modal: false,
        size: "md",
        density: "snug",
        search: "bar",
        anchor: {
          caret: DRAFT_EDITOR_ID,
          query: {
            from: comp.trigger.queryStart,
            to: comp.trigger.queryEnd,
          },
        },
        query: comp.trigger.query,
        noun,
        placeholder,
        ...(comp.scopes && comp.scopes.length > 0 ? { scopes: comp.scopes } : {}),
        ...(comp.scope ? { scope: comp.scope } : {}),
        items,
        order,
        hits: hitsById,
        columns: [{ id: "value", format: "dim" }],
        empty: emptyText,
        total: items.length,
        actions: [],
        ...(selected ? { selected } : {}),
      },
    };
  }

  let hasExplicitHits = false;
  const listItems: TspNode[] = matched.map((m, idx) => {
    const hadLeadingSlash = isSlash && m.item.label.startsWith("/");
    const label = hadLeadingSlash ? m.item.label.slice(1) : m.item.label;
    const stripOffset = hadLeadingSlash && comp.trigger.kind === "slash" ? 1 : 0;
    const labelSpans = buildMarkedLabelSpans(label, m.hits, stripOffset);
    if (Array.isArray(labelSpans)) hasExplicitHits = true;

    const icon = m.item.icon ?? defaultIcon;
    const detailText =
      m.item.detail ||
      (m.item.group && m.item.group !== "Session" && m.item.group !== t(locale, "group.session")
        ? m.item.group
        : undefined);
    return {
      id: `${COMPLETE_ITEM_PREFIX}${m.item.id}`,
      k: "item",
      p: {
        label: labelSpans,
        key: idx,
        icon,
        ...(m.item.tone ? { tone: m.item.tone } : {}),
        ...(detailText ? { detail: [{ t: detailText, ...(file ? { s: "muted" } : {}) }] } : {}),
        ...(m.item.value ? { value: [{ t: m.item.value, s: "muted" }] } : {}),
        ...(m.item.hint && m.item.hint.length > 0 ? { hint: m.item.hint } : {}),
      },
    };
  });

  const selectedId =
    comp.selectedId && matched.some((m) => m.item.id === comp.selectedId)
      ? `${COMPLETE_ITEM_PREFIX}${comp.selectedId}`
      : listItems[0]?.id;

  const rawQuery = comp.trigger.query;
  const listFilter =
    isSlash && rawQuery.toLowerCase().startsWith("skill:")
      ? rawQuery.slice(6).trim()
      : rawQuery;

  const selectChildren: TspNode[] = [
    {
      id: COMPLETE_LIST_ID,
      k: "list",
      p: {
        key: "list",
        max: { lines: 10 },
        ...(!comp.preFiltered && !hasExplicitHits && listFilter ? { filter: listFilter } : {}),
        empty: emptyText,
        ...(selectedId ? { selected: selectedId } : {}),
      },
      c: listItems,
    },
  ];

  if (comp.statusText) {
    selectChildren.push({
      id: "layer.complete.select.status",
      k: "text",
      p: {
        key: "status",
        spans: [{ t: comp.statusText, s: "muted" }],
        wrap: "none",
      },
    });
  }

  return {
    id: "layer.complete",
    k: "overlay",
    p: {
      anchor: { caret: DRAFT_EDITOR_ID },
      key: "complete",
      role: "omp.autocomplete",
    },
    c: [
      {
        id: "layer.complete.select",
        k: "col",
        p: {
          key: "select",
          role: comp.trigger.kind === "file" ? "omp.mention-picker" : "omp.select",
        },
        c: selectChildren,
      },
    ],
  };
}

export function pickerNodeId(kind: ModalPickerKind): string {
  switch (kind) {
    case "model":
      return "layer.models";
    case "mode":
      return "layer.modes";
    case "sessions":
      return "layer.sessions";
    case "config":
      return "layer.config";
    case "config-option":
      return "layer.config-option";
    case "skills":
      return "layer.skills";
    case "effort":
      return "layer.effort";
    default:
      return `layer.${kind}`;
  }
}

export function filterPickerItems(state: ModalPickerState): PickerItemData[] {
  const scope = state.scope;
  if (!scope || scope === "all") return state.items;
  return state.items.filter((it) => {
    if (it.scopeIds && it.scopeIds.includes(scope)) return true;
    return it.scopeId === scope;
  });
}

export function matchPickerItems(state: ModalPickerState, items = filterPickerItems(state)) {
  return fuzzyMatch(items, state.query, (it) => `${it.label} ${it.detail ?? ""}`, 120);
}

function buildModalPicker(state: ModalPickerState, locale: Locale): TspNode {
  const view = state.browser?.view();
  const scopedItems = filterPickerItems(state);
  const matched: { item: PickerItemData; hits: [number, number][] }[] = view
    ? view.rows.map(item => ({ item, hits: item.hits ?? [] }))
    : matchPickerItems(state, scopedItems);

  const hitsById: Record<string, Array<[number, number]>> = {};
  const items = matched.map((m) => {
    if (m.hits.length > 0) {
      hitsById[m.item.id] = m.hits;
    }
    return {
      id: m.item.id,
      label: m.item.label,
      ...(m.item.detail ? { detail: m.item.detail } : {}),
      ...(m.item.title ? { title: m.item.title } : {}),
      ...(m.item.icon ? { icon: m.item.icon } : {}),
      ...(m.item.mark ? { mark: m.item.mark } : {}),
      ...(m.item.dot ? { dot: m.item.dot } : {}),
      ...(m.item.badges && m.item.badges.length > 0 ? { badges: m.item.badges } : {}),
      ...(m.item.chips && m.item.chips.length > 0 ? { chips: m.item.chips } : {}),
      ...(m.item.disabled !== undefined ? { disabled: m.item.disabled } : {}),
      ...(m.item.facts ? { facts: m.item.facts } : {}),
      ...(m.item.mono ? { mono: true } : {}),
      ...(state.browser?.inGraph && "depth" in m.item ? { depth: m.item.depth } : {}),
    };
  });

  const order: Array<string | { group: string; label: string; count: number }> = [];
  const byGroup = new Map<string, typeof matched>();
  let hasGroups = false;
  for (const m of matched) {
    if (view?.window || state.browser?.inGraph) break;
    const g = m.item.group ?? "";
    if (g) hasGroups = true;
    const arr = byGroup.get(g) ?? [];
    arr.push(m);
    byGroup.set(g, arr);
  }
  if (hasGroups) {
    for (const [groupName, list] of byGroup) {
      if (groupName) {
        order.push({ group: groupName, label: groupName, count: list.length });
      }
      for (const m of list) order.push(m.item.id);
    }
  } else {
    for (const m of matched) order.push(m.item.id);
  }

  const selectableIds = matched.map((m) => m.item.id);
  const selected = view ? state.selectedId :
    state.selectedId && selectableIds.includes(state.selectedId)
      ? state.selectedId
      : (selectableIds[0] ?? null);

  const id = pickerNodeId(state.kind);
  const key = id.slice("layer.".length);

  const isComposerAnchored =
    state.kind === "model" ||
    state.kind === "effort" ||
    state.kind === "language" ||
    state.kind === "config-option" ||
    state.kind.startsWith("orchestrator-");

  const isSessions = state.kind === "sessions";
  const isConfig = state.kind === "config";
  const isMode = state.kind === "mode";
  const isSkills = state.kind === "skills";

  const icon =
    state.kind === "model" || state.kind === "omp-model" || state.kind.startsWith("orchestrator-")
      ? "cpu"
      : isSessions
        ? "history"
        : isConfig
          ? "gear"
          : state.kind === "effort"
            ? "brain"
            : state.kind === "language"
              ? "globe"
              : isSkills
                ? "layers"
                : isMode
                  ? "list"
                  : "sliders";

  const columns: PickerColumn[] = state.columns
    ? state.columns
    : isSessions
      ? [{ id: "when", format: "time" }]
      : isConfig
        ? [{ id: "value", format: "dim" }]
        : [];

  const actions: Array<Record<string, unknown>> = state.customActions
    ? state.customActions
    : isComposerAnchored
      ? []
      : isSessions
        ? [
            { id: "use", keys: ["enter"], label: t(locale, "picker.action.resume"), primary: true },
            {
              id: "scope",
              keys: ["tab"],
              label: state.allFolders
                ? t(locale, "picker.action.thisFolder")
                : t(locale, "picker.action.allFolders"),
            },
            { end: true, id: "close", keys: ["esc"], label: t(locale, "common.close") },
          ]
        : [
            {
              id: "use",
              keys: ["enter"],
              label: isMode
                ? t(locale, "picker.action.switch")
                : isConfig
                  ? t(locale, "picker.action.change")
                  : isSkills
                    ? t(locale, "picker.action.insert")
                    : t(locale, "picker.action.select"),
              primary: true,
            },
            { end: true, id: "close", keys: ["esc"], label: t(locale, "common.close") },
          ];

  const empty = isSessions
    ? state.allFolders
      ? t(locale, "picker.emptySessionsAll")
      : t(locale, "picker.emptySessionsFolder")
    : t(locale, "picker.empty", { noun: state.noun });

  const hasPreview = Boolean(state.previewMode && state.previewMode !== "none");

  const selectedItem = selected ? scopedItems.find((it) => it.id === selected) : undefined;
  const isSelectedOrchestrator =
    state.kind === "model" &&
    Boolean(
      (selected && isOrchestratorModelId(selected)) ||
        (selectedItem && isOrchestratorModelId(selectedItem.label)),
    );
  const normalizedLevel =
    state.kind === "model" && state.level && !isSelectedOrchestrator
      ? buildNormalizedEffortBar(state.level.steps, state.level.value)
      : undefined;

  const props: Record<string, unknown> = {
    key,
    icon,
    noun: state.noun,
    placeholder: view ? t(locale, "picker.sessions.search") : t(locale, "picker.searchPlaceholder", { noun: state.noun }),
    layout: state.browser?.inGraph ? "tree" : isSessions ? "cards" : "rows",
    ...(view?.window ? { window: view.window } : {}),
    ...(view ? { role: "omp.picker.sessions" } : state.kind === "links" ? { role: "omp.overlay.linkBrowser" } : {}),
    state: state.loading ? "loading" : state.error ? "error" : "ready",
    ...(state.error ? { message: state.error } : {}),
    items,
    order,
    hits: hitsById,
    columns,
    query: state.query,
    current: state.currentId ? [state.currentId] : [],
    empty,
    total: view?.total ?? scopedItems.length,
    actions: view?.actions ?? actions,
    size: isComposerAnchored ? "md" : "lg",
    ...(isComposerAnchored
      ? { anchor: "composer", search: "list", density: "snug" }
      : { title: state.title }),
    ...(view?.subtitle || state.subtitle ? { subtitle: view?.subtitle ?? state.subtitle } : {}),
    ...(state.scopes && state.scopes.length > 0 ? { scopes: state.scopes } : {}),
    ...(state.scope ? { scope: state.scope } : {}),
    ...(state.scopeStyle ? { scopeStyle: state.scopeStyle } : {}),
    ...(state.tabs && state.tabs.length > 0 ? { tabs: state.tabs } : {}),
    ...(state.tab ? { tab: state.tab } : {}),
    ...(hasPreview ? { preview: state.previewMode } : {}),
    ...(state.confirm ? { confirm: state.confirm } : {}),
    ...(normalizedLevel
      ? {
          level: {
            label: t(locale, "picker.level.effort"),
            icon: "brain",
            keys: ["left", "right"],
            steps: normalizedLevel.steps,
            value: normalizedLevel.value,
          },
        }
      : {}),
    ...(selected ? { selected } : {}),
  };

  return {
    id,
    k: "picker",
    p: props,
    ...(hasPreview && state.previewChildren && state.previewChildren.length > 0
      ? { c: state.previewChildren }
      : {}),
  };
}

/**
 * Builds a deterministic hierarchical directory tree for TSP `tree` nodes.
 */
export function buildFileTreeNodes(paths: readonly string[]): FileTreeNode[] {
  interface MutableDir {
    dirs: Map<string, MutableDir>;
    files: string[];
  }
  const root: MutableDir = { dirs: new Map(), files: [] };
  const cleanPaths = [
    ...new Set(
      paths
        .map((p) => p.replace(/\\/g, "/").replace(/^\.\//, "").trim())
        .filter((p) => p.length > 0),
    ),
  ].sort();

  for (const rel of cleanPaths) {
    const parts = rel.split("/").filter((seg) => seg.length > 0);
    if (parts.length === 0) continue;
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const dirName = parts[i]!;
      let child = cur.dirs.get(dirName);
      if (!child) {
        child = { dirs: new Map(), files: [] };
        cur.dirs.set(dirName, child);
      }
      cur = child;
    }
    const fileName = parts[parts.length - 1]!;
    if (!cur.files.includes(fileName)) {
      cur.files.push(fileName);
    }
  }

  const toNodes = (dir: MutableDir, prefix: string): FileTreeNode[] => {
    const nodes: FileTreeNode[] = [];
    for (const [name, sub] of [...dir.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const nextPrefix = prefix ? `${prefix}/${name}` : name;
      nodes.push({
        id: `dir:${nextPrefix}`,
        label: name,
        icon: "folder",
        open: true,
        children: toNodes(sub, nextPrefix),
      });
    }
    for (const file of [...dir.files].sort((a, b) => a.localeCompare(b))) {
      const fullPath = prefix ? `${prefix}/${file}` : file;
      nodes.push({
        id: `file:${fullPath}`,
        label: file,
        icon: "file",
      });
    }
    return nodes;
  };

  return toNodes(root, "");
}

function buildPastePreviewOverlay(data: PastePreviewData, locale: Locale): TspNode {
  const { paste, supportsDocKind } = data;
  const countLabel =
    paste.lineCount > 1
      ? t(locale, "composer.pasteLines", { count: paste.lineCount })
      : t(locale, "composer.pasteChars", { count: paste.charCount });
  const trimmed = paste.content.trim();
  let isJson = false;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      JSON.parse(trimmed);
      isJson = true;
    } catch {
      // Fall back to plain code view when invalid JSON
    }
  }

  const bodyNode: TspNode = supportsDocKind
    ? {
        id: "layer.chipPreview.body",
        k: "doc",
        p: {
          key: "body",
          max: { w: "80ch" },
          text: paste.content,
          edit: true,
          title: t(locale, "overlay.pastePreview.editHint"),
        },
      }
    : {
        id: "layer.chipPreview.body",
        k: "code",
        p: {
          key: "body",
          max: { w: "80ch" },
          text: paste.content,
          ...(isJson ? { lang: "json" } : {}),
        },
      };

  const footButtons = [
    buildActionButton({
      id: "layer.chipPreview.foot.remove",
      key: "remove",
      label: t(locale, "common.remove"),
      act: `remove-paste=${paste.n}`,
      variant: "danger",
      tone: "error",
      title: t(locale, "composer.pasteRemoveTitle"),
      supportsButtonKind: data.supportsButtonKind,
    }),
    buildActionButton({
      id: "layer.chipPreview.foot.close",
      key: "close",
      label: t(locale, "common.close"),
      act: "close-overlay",
      keys: ["escape"],
      variant: "primary",
      tone: "accent",
      title: t(locale, "context.btn.closeTitle"),
      supportsButtonKind: data.supportsButtonKind,
    }),
  ];

  const footNode: TspNode = {
    id: "layer.chipPreview.foot",
    k: "row",
    p: { align: "center", gap: "sm", key: "foot", role: "omp.actions" },
    c: [
      { id: "layer.chipPreview.foot.fill", k: "spacer", p: { grow: 1, key: "fill" } },
      ...wrapButtonsGroup(
        "layer.chipPreview.foot.buttons",
        "buttons",
        footButtons,
        data.supportsButtonsKind,
        t(locale, "overlay.pastePreview.actionsLabel"),
        "toolbar",
      ),
    ],
  };

  return {
    id: "layer.chipPreview",
    k: "overlay",
    p: {
      key: "preview",
      role: "omp.composer.chipPreview",
      anchor: { node: `dock.composer.chips.paste:${paste.n}`, side: "above" },
      size: "md",
      modal: true,
      lightDismiss: true,
      head: t(locale, "composer.pasteChipTitle", { n: paste.n }),
      meta: countLabel,
      actions: { outside: "close-overlay" },
      foot: "layer.chipPreview.foot",
    },
    c: [bodyNode, footNode],
  };
}

function buildImagePreviewOverlay(data: ImagePreviewData, locale: Locale): TspNode {
  const { image, supportsAnnotate } = data;
  const footButtons = [
    buildActionButton({
      id: "layer.chipPreview.foot.remove",
      key: "remove",
      label: t(locale, "common.remove"),
      act: `remove-image=${image.id}`,
      variant: "danger",
      tone: "error",
      title: t(locale, "overlay.imagePreview.removeTitle"),
      supportsButtonKind: data.supportsButtonKind,
    }),
    buildActionButton({
      id: "layer.chipPreview.foot.close",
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

  const footChildren: TspNode[] = [];
  if (supportsAnnotate) {
    footChildren.push({
      id: "layer.chipPreview.foot.hint",
      k: "text",
      p: {
        key: "hint",
        spans: [{ t: t(locale, "overlay.imagePreview.clickToAnnotate"), s: "muted" }],
        wrap: "none",
      },
    });
  }
  footChildren.push({
    id: "layer.chipPreview.foot.fill",
    k: "spacer",
    p: { grow: 1, key: "fill" },
  });
  footChildren.push(
    ...wrapButtonsGroup(
      "layer.chipPreview.foot.buttons",
      "buttons",
      footButtons,
      data.supportsButtonsKind,
      t(locale, "overlay.imagePreview.actionsLabel"),
      "toolbar",
    ),
  );

  return {
    id: "layer.chipPreview",
    k: "overlay",
    p: {
      key: "preview",
      role: "omp.composer.chipPreview",
      anchor: { node: `dock.composer.chips.img:${image.id}`, side: "above" },
      size: "md",
      modal: true,
      lightDismiss: true,
      head: image.name,
      meta: formatImageMeta(image),
      actions: { outside: "close-overlay" },
      foot: "layer.chipPreview.foot",
    },
    c: [
      {
        id: "layer.chipPreview.body",
        k: "image",
        p: {
          key: "body",
          blob: image.blobId,
          alt: image.name,
          ...(image.width ? { w: image.width } : {}),
          ...(image.height ? { h: image.height } : {}),
          max: { w: "80ch", h: "24lines" },
          ...(supportsAnnotate
            ? {
                actions: { click: "annotate" },
                title: t(locale, "overlay.imagePreview.clickToAnnotate"),
              }
            : {}),
        },
      },
      {
        id: "layer.chipPreview.foot",
        k: "row",
        p: { align: "center", gap: "sm", key: "foot", role: "omp.actions" },
        c: footChildren,
      },
    ],
  };
}

function buildHelpOverlay(
  acpCommands: AcpAvailableCommand[],
  locale: Locale,
  supportsButtonKind?: boolean,
  supportsButtonsKind?: boolean,
): TspNode {
  const editingRows = [
    hotkeyRow("0", [{ s: "key", t: "enter" }], t(locale, "help.edit.send")),
    hotkeyRow(
      "1",
      [{ s: "key", t: "alt+enter" }, { s: "dim", t: " " }, { s: "key", t: "ctrl+enter" }],
      t(locale, "help.edit.altSubmit"),
    ),
    hotkeyRow("2", [{ s: "key", t: "ctrl+q" }], t(locale, "help.edit.queue")),
    hotkeyRow(
      "3",
      [{ s: "key", t: "shift+enter" }, { s: "dim", t: " " }, { s: "key", t: "ctrl+j" }],
      t(locale, "help.edit.newline"),
    ),
    hotkeyRow(
      "4",
      [{ s: "key", t: "up" }, { s: "dim", t: " " }, { s: "key", t: "down" }],
      t(locale, "help.edit.linesHistory"),
    ),
    hotkeyRow("5", [{ s: "key", t: "tab" }], t(locale, "help.edit.accept")),
    hotkeyRow(
      "6",
      [
        { s: "key", t: "alt+left" },
        { s: "dim", t: " " },
        { s: "key", t: "alt+right" },
        { s: "dim", t: " " },
        { s: "key", t: "alt+b" },
        { s: "dim", t: " " },
        { s: "key", t: "alt+f" },
      ],
      t(locale, "help.edit.wordMove"),
    ),
    hotkeyRow(
      "7",
      [{ s: "key", t: "ctrl+a" }, { s: "dim", t: " " }, { s: "key", t: "ctrl+e" }],
      t(locale, "help.edit.lineEdges"),
    ),
    hotkeyRow(
      "8",
      [{ s: "key", t: "ctrl+w" }, { s: "dim", t: " " }, { s: "key", t: "alt+backspace" }],
      t(locale, "help.edit.delWordBack"),
    ),
    hotkeyRow("9", [{ s: "key", t: "ctrl+u" }], t(locale, "help.edit.delLineStart")),
    hotkeyRow("10", [{ s: "key", t: "alt+d" }], t(locale, "help.edit.delWordFwd")),
    hotkeyRow("11", [{ s: "key", t: "ctrl+k" }], t(locale, "help.edit.delLineEnd")),
    hotkeyRow("12", [{ s: "key", t: "ctrl+y" }], t(locale, "help.edit.yank")),
    hotkeyRow(
      "13",
      [{ s: "key", t: "ctrl+z" }, { s: "dim", t: " " }, { s: "key", t: "shift+ctrl+z" }],
      t(locale, "help.edit.undoRedo"),
    ),
    hotkeyRow(
      "14",
      [{ s: "key", t: "ctrl+v" }, { s: "dim", t: " " }, { s: "key", t: "alt+v" }],
      t(locale, "help.edit.paste"),
    ),
    hotkeyRow(
      "15",
      [{ s: "key", t: "ctrl+shift+v" }, { s: "dim", t: " " }, { s: "key", t: "alt+shift+v" }],
      t(locale, "help.edit.pasteRaw"),
    ),
    hotkeyRow(
      "16",
      [{ s: "key", t: "backspace" }],
      t(locale, "help.edit.removeImage"),
    ),
  ];

  const controlRows = [
    hotkeyRow("0", [{ s: "key", t: "escape" }], t(locale, "help.ctrl.escClose")),
    hotkeyRow("1", [{ s: "key", t: "escape" }], t(locale, "help.ctrl.escClear")),
    hotkeyRow("2", [{ s: "key", t: "alt+m" }], t(locale, "help.ctrl.mode")),
    hotkeyRow(
      "3",
      [{ s: "key", t: "alt+p" }, { s: "dim", t: " " }, { s: "key", t: "ctrl+m" }],
      t(locale, "help.ctrl.model"),
    ),
    hotkeyRow(
      "4",
      [{ s: "key", t: "shift+tab" }, { s: "dim", t: " " }, { s: "key", t: "alt+t" }],
      t(locale, "help.ctrl.effort"),
    ),
    hotkeyRow("5", [{ s: "key", t: "alt+o" }], t(locale, "help.ctrl.orch")),
    hotkeyRow(
      "6",
      [{ s: "key", t: "alt+s" }, { s: "dim", t: " " }, { s: "key", t: "ctrl+k" }],
      t(locale, "help.ctrl.skills"),
    ),
    hotkeyRow("agents", [{ s: "key", t: "ctrl+s" }], t(locale, "cmd.agents.detail")),
    hotkeyRow("7", [{ s: "key", t: "ctrl+o" }], t(locale, "help.ctrl.tools")),
    hotkeyRow("8", [{ s: "key", t: "ctrl+t" }], t(locale, "help.ctrl.todo")),
    hotkeyRow(
      "9",
      [{ s: "key", t: "alt+up" }, { s: "dim", t: " " }, { s: "key", t: "shift+up" }],
      t(locale, "help.ctrl.editQueued"),
    ),
    hotkeyRow("10", [{ s: "key", t: "alt+i" }], t(locale, "help.ctrl.context")),
    hotkeyRow("11", [{ s: "key", t: "alt+u" }], t(locale, "help.ctrl.usage")),
    hotkeyRow("12", [{ s: "key", t: "?" }], t(locale, "help.ctrl.help")),
    hotkeyRow("13", [{ s: "key", t: "ctrl+c" }], t(locale, "help.ctrl.ctrlC")),
    hotkeyRow("14", [{ s: "key", t: "ctrl+d" }], t(locale, "help.ctrl.ctrlD")),
    hotkeyRow(
      "15",
      [{ s: "key", t: "pgup" }, { s: "dim", t: " " }, { s: "key", t: "pgdn" }],
      t(locale, "help.ctrl.scroll"),
    ),
  ];

  const sessionCmdRows = [
    cmdRow("0", "/model", t(locale, "help.cmd.model")),
    cmdRow("1", "/orchestrator", t(locale, "help.cmd.orchestrator")),
    cmdRow("2", "/skills", t(locale, "help.cmd.skills")),
    cmdRow("3", "/mode", t(locale, "help.cmd.mode")),
    cmdRow("4", "/effort", t(locale, "help.cmd.effort")),
    cmdRow("5", "/usage", t(locale, "help.cmd.usage")),
    cmdRow("6", "/context", t(locale, "help.cmd.context")),
    cmdRow("7", "/session", t(locale, "help.cmd.session")),
    cmdRow("8", "/plan-review", t(locale, "help.cmd.planReview")),
    cmdRow("agents", "/agents", t(locale, "cmd.agents.detail")),
    cmdRow("hub", "/hub", t(locale, "cmd.hub.detail")),
    cmdRow("btw", "/btw", t(locale, "cmd.btw.detail")),
    cmdRow("tan", "/tan", t(locale, "cmd.tan.detail")),
    cmdRow("jobs", "/jobs", t(locale, "cmd.jobs.detail")),
    cmdRow("review", "/review", t(locale, "cmd.review.detail")),
    cmdRow("add", "/mcp add", t(locale, "flag.mcp.add")),
    cmdRow("9", "/logs", t(locale, "help.cmd.logs")),
    cmdRow("10", "/git", t(locale, "help.cmd.git")),
    cmdRow("11", "/config", t(locale, "help.cmd.config")),
    cmdRow("12", "/lang", t(locale, "help.cmd.lang")),
    cmdRow("13", "/sessions", t(locale, "help.cmd.sessions")),
    cmdRow("14", "/new", t(locale, "help.cmd.new")),
    cmdRow("15", "/fork", t(locale, "help.cmd.fork")),
    cmdRow("16", "/copy", t(locale, "help.cmd.copy")),
    cmdRow("17", "/clear", t(locale, "help.cmd.clear")),
    cmdRow("18", "/update", t(locale, "help.cmd.update")),
    cmdRow("19", "/help", t(locale, "help.cmd.help")),
    cmdRow("20", "/quit", t(locale, "help.cmd.quit")),
  ];

  const keyCol = t(locale, "help.col.key");
  const cmdCol = t(locale, "help.col.command");
  const actionCol = t(locale, "help.col.action");

  const groups: TspNode[] = [
    hotkeyGroup("keys-Editing", t(locale, "help.group.editing"), keyCol, actionCol, editingRows),
    hotkeyGroup("keys-Control", t(locale, "help.group.control"), keyCol, actionCol, controlRows),
    hotkeyGroup("cmd-Session", t(locale, "help.group.session"), cmdCol, actionCol, sessionCmdRows),
  ];

  const seenAcp = new Set<string>();
  const agyCmdRows: Array<{ id: string; cells: Record<string, unknown> }> = [];
  for (const c of acpCommands) {
    const clean = c.name.replace(/^\//, "").trim();
    const low = clean.toLowerCase();
    if (!clean || seenAcp.has(low)) continue;
    if (low.startsWith("ck-") && acpCommands.some((x) => x.name.replace(/^\//, "").toLowerCase() === `ck:${low.slice(3)}`)) {
      continue;
    }
    seenAcp.add(low);
    agyCmdRows.push(
      cmdRow(
        String(agyCmdRows.length),
        `/${clean}`,
        c.description.replace(/\s+/g, " ").trim().slice(0, 96),
      ),
    );
    if (agyCmdRows.length >= 20) break;
  }

  if (agyCmdRows.length > 0) {
    groups.push(
      hotkeyGroup("cmd-Antigravity", t(locale, "help.group.antigravity"), cmdCol, actionCol, agyCmdRows),
    );
  }

  groups.push({
    id: "layer.help.body.actions",
    k: "row",
    p: {
      align: "center",
      gap: "sm",
      key: "actions",
      role: "omp.actions",
    },
    c: [
      {
        id: "layer.help.body.actions.fill",
        k: "spacer",
        p: { grow: 1, key: "fill" },
      },
      ...wrapButtonsGroup(
        "layer.help.body.actions.buttons",
        "buttons",
        [
          buildActionButton({
            id: "layer.help.body.actions.close",
            key: "close",
            label: t(locale, "common.close"),
            act: "close-overlay",
            keys: ["escape"],
            variant: "default",
            title: t(locale, "picker.action.closeTitle"),
            supportsButtonKind,
          }),
        ],
        supportsButtonsKind,
        t(locale, "help.actionsLabel"),
        "toolbar",
      ),
    ],
  });

  return {
    id: "layer.help",
    k: "overlay",
    p: {
      anchor: "center",
      head: t(locale, "help.head"),
      size: "lg",
      modal: true,
      lightDismiss: true,
      key: "help",
      role: "omp.overlay.hotkeys",
    },
    c: [
      {
        id: "layer.help.body",
        k: "col",
        p: { gap: "lg", key: "body" },
        c: groups,
      },
    ],
  };
}

function hotkeyGroup(
  key: string,
  head: string,
  colHead: string,
  actionHead: string,
  rows: Array<{ id: string; cells: Record<string, unknown> }>,
): TspNode {
  const secId = `layer.help.body.${key}`;
  return {
    id: secId,
    k: "section",
    p: {
      head,
      key,
      role: "omp.hotkeys.group",
    },
    c: [
      {
        id: `${secId}.table`,
        k: "table",
        p: {
          key: "table",
          role: "omp.hotkeys.table",
          cols: [
            { head: colHead, id: "keys" },
            { grow: 1, head: actionHead, id: "action" },
          ],
          rows,
        },
      },
    ],
  };
}

function hotkeyRow(
  id: string,
  keys: Array<{ s?: string; t: string }>,
  action: string,
): { id: string; cells: Record<string, unknown> } {
  return {
    id,
    cells: {
      keys,
      action: [{ t: action }],
    },
  };
}

function cmdRow(
  id: string,
  cmd: string,
  action: string,
): { id: string; cells: Record<string, unknown> } {
  return {
    id,
    cells: {
      keys: [{ s: "", t: cmd }],
      action: [{ t: action }],
    },
  };
}
