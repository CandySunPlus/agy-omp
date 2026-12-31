import {
  type AgyOrchestratorConfig,
  formatOrchestratorSummary,
  getOrchestratorPresets,
  getOrchestratorWorkerCandidates,
  matchOrchestratorPreset,
  type QueuedMessageMode,
} from "../acp/agy-settings.ts";
import {
  type ProjectMcpMode,
  YOLO_MODE_ID,
  YOLO_MODE_LABEL,
} from "../acp/omp-settings.ts";
import {
  type AcpConfigOption,
  type AcpLegacyModelState,
  type AcpSessionModeState,
  flattenConfigOptions,
} from "../acp/types.ts";
import {
  type Locale,
  localeFromSettings,
  normalizeLanguagePreference,
  t,
} from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import type { UiSettings } from "./transcript.ts";

export const PREFS_NODE_ID = "layer.prefs";
export const PREFS_SEARCH_INPUT_ID = "layer.prefs.search";
export const PREFS_SEARCH_ROLE = "omp.prefs.search";

export type PrefsPageId = "models" | "session" | "omp" | "display" | "composer" | "shortcuts";

export interface PrefsEditingState {
  row: string;
  option?: string;
  draft?: string;
  cursor?: number;
}

export interface PrefsState {
  page: PrefsPageId;
  query: string;
  cursor: number;
  focus: string | null;
  editing?: PrefsEditingState;
}

export interface PrefsChoiceOption {
  value: string;
  label?: string;
  detail?: string;
}

export type PrefsControl =
  | { k: "switch"; on: boolean }
  | {
      k: "choice";
      value: string;
      options: PrefsChoiceOption[];
      style?: "auto" | "segmented" | "menu";
      mono?: boolean;
    }
  | {
      k: "number";
      value: number;
      min?: number;
      max?: number;
      step?: number;
      unit?: string;
      labels?: Record<string, string>;
    }
  | {
      k: "text";
      value: string;
      placeholder?: string;
      secret?: boolean;
      mono?: boolean;
    }
  | { k: "keys"; keys: string[][] }
  | {
      k: "multi";
      values: string[];
      options: PrefsChoiceOption[];
      ordered?: boolean;
    }
  | { k: "action"; act?: string; label?: string };

export interface PrefsRowDef {
  id: string;
  label: string;
  hint?: string;
  warning?: string;
  disabled?: string;
  changed?: boolean;
  defaultLabel?: string;
  control: PrefsControl;
}

export interface PrefsSectionDef {
  id: string;
  title: string;
  page: PrefsPageId;
  rows: PrefsRowDef[];
}

export interface PrefsPageMeta {
  id: PrefsPageId;
  label: string;
  group: string;
  icon: string;
  lead: string;
  changed?: number;
}

export interface PrefsBuildContext {
  settings: UiSettings;
  omp?: { state: "loading" | "unavailable" | "error" } | { state: "ready"; version: string; models: string[] };
  configOptions: AcpConfigOption[];
  legacyModels: AcpLegacyModelState | null;
  modes: AcpSessionModeState | null;
  modelId: string;
  modelLabel: string;
  modeId: string;
  effortValue: string | null;
  effortSteps: Array<{ id: string; label: string }>;
  orchestrator: AgyOrchestratorConfig;
  isOrchestrator: boolean;
  locale?: Locale;
}

export const PREFS_PAGE_ORDER: PrefsPageId[] = [
  "models",
  "session",
  "omp",
  "display",
  "composer",
  "shortcuts",
];

function getPrefsPageDefs(locale: Locale): Array<{
  id: PrefsPageId;
  label: string;
  group: string;
  icon: string;
  lead: string;
}> {
  return [
    {
      id: "models",
      label: t(locale, "prefs.page.models.label"),
      group: t(locale, "prefs.page.models.group"),
      icon: "cpu",
      lead: t(locale, "prefs.page.models.lead"),
    },
    {
      id: "session",
      label: t(locale, "prefs.page.session.label"),
      group: t(locale, "prefs.page.session.group"),
      icon: "sliders",
      lead: t(locale, "prefs.page.session.lead"),
    },
    {
      id: "omp",
      label: t(locale, "prefs.page.omp.label"),
      group: t(locale, "prefs.page.models.group"),
      icon: "cpu",
      lead: t(locale, "prefs.page.omp.lead"),
    },
    {
      id: "display",
      label: t(locale, "prefs.page.display.label"),
      group: t(locale, "prefs.page.display.group"),
      icon: "ink",
      lead: t(locale, "prefs.page.display.lead"),
    },
    {
      id: "composer",
      label: t(locale, "prefs.page.composer.label"),
      group: t(locale, "prefs.page.composer.group"),
      icon: "keyboard",
      lead: t(locale, "prefs.page.composer.lead"),
    },
    {
      id: "shortcuts",
      label: t(locale, "prefs.page.shortcuts.label"),
      group: t(locale, "prefs.page.shortcuts.group"),
      icon: "help",
      lead: t(locale, "prefs.page.shortcuts.lead"),
    },
  ];
}

export const DEFAULT_HOST_CHIPS: Array<"place" | "git" | "pull"> = ["place", "git", "pull"];
export const DEFAULT_ORCH_PLANNER = "Gemini 4 Neon (High)";
export const DEFAULT_ORCH_EXECUTOR = "Gemini 4 Hydrogen (High)";
export const DEFAULT_TOOL_PREVIEW_LINES = 10;

const PREDICTION_TIMEOUT = { min: 500, max: 60_000, step: 500, unit: "ms" };
const DEFAULT_PREDICTION_TIMEOUT = 5_000;

export function normalizePredictionTimeout(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(PREDICTION_TIMEOUT.min, Math.min(PREDICTION_TIMEOUT.max, Math.round(value)))
    : DEFAULT_PREDICTION_TIMEOUT;
}

function isModelConfig(opt: AcpConfigOption): boolean {
  return opt.category === "model" || (/model/i.test(opt.id) && opt.type === "select");
}

function isModeConfig(opt: AcpConfigOption): boolean {
  return opt.category === "mode" || (/^mode$/i.test(opt.id) && opt.type === "select");
}

function isEffortConfig(opt: AcpConfigOption): boolean {
  return opt.category === "thought_level" || (/(effort|thought|reason)/i.test(opt.id) && opt.type === "select");
}

function buildModelChoices(ctx: PrefsBuildContext): PrefsChoiceOption[] {
  const modelOpt = ctx.configOptions.find(isModelConfig);
  if (modelOpt && modelOpt.type === "select") {
    const flat = flattenConfigOptions(modelOpt.options);
    if (flat.length > 0) {
      return flat.map((o) => ({
        value: o.value,
        label: o.name,
        ...(o.description ? { detail: o.description } : {}),
      }));
    }
  }
  if (ctx.legacyModels && ctx.legacyModels.availableModels.length > 0) {
    return ctx.legacyModels.availableModels.map((m) => ({
      value: m.modelId,
      label: m.name,
      ...(m.description ? { detail: m.description } : {}),
    }));
  }
  const fallbackVal = ctx.modelId || ctx.modelLabel || "default";
  return [{ value: fallbackVal, label: ctx.modelLabel || fallbackVal }];
}

const COMPACT_MODE_DETAIL_KEYS: Record<string, Parameters<typeof t>[1]> = {
  default: "prefs.modeDetail.default",
  "accept-edits": "prefs.modeDetail.acceptEdits",
  auto: "prefs.modeDetail.auto",
  plan: "prefs.modeDetail.plan",
  [YOLO_MODE_ID]: "prefs.modeDetail.yolo",
};

function formatPrefsModeDetail(
  modeId: string,
  rawDescription: string | null | undefined,
  locale: Locale,
): string | undefined {
  const key = COMPACT_MODE_DETAIL_KEYS[modeId.trim().toLowerCase()];
  if (key) return t(locale, key);
  if (!rawDescription) return undefined;
  const single = rawDescription.replace(/\s+/g, " ").trim();
  if (!single) return undefined;
  return single.length <= 26 ? single : `${single.slice(0, 25).trimEnd()}…`;
}

function buildModeChoices(ctx: PrefsBuildContext, locale: Locale): PrefsChoiceOption[] {
  const choices: PrefsChoiceOption[] = [];
  const modeOpt = ctx.configOptions.find(isModeConfig);
  if (modeOpt && modeOpt.type === "select") {
    const flat = flattenConfigOptions(modeOpt.options);
    for (const o of flat) {
      const detail = formatPrefsModeDetail(o.value, o.description, locale);
      choices.push({
        value: o.value,
        label: o.name,
        ...(detail ? { detail } : {}),
      });
    }
  }
  if (choices.length === 0 && ctx.modes && ctx.modes.availableModes.length > 0) {
    for (const m of ctx.modes.availableModes) {
      const detail = formatPrefsModeDetail(m.id, m.description, locale);
      choices.push({
        value: m.id,
        label: m.name,
        ...(detail ? { detail } : {}),
      });
    }
  }
  if (choices.length === 0) {
    const detail = formatPrefsModeDetail("default", undefined, locale);
    choices.push({
      value: "default",
      label: t(locale, "common.default"),
      ...(detail ? { detail } : {}),
    });
  }
  if (!choices.some((c) => c.value.toLowerCase() === YOLO_MODE_ID)) {
    const detail = formatPrefsModeDetail(YOLO_MODE_ID, undefined, locale);
    choices.push({
      value: YOLO_MODE_ID,
      label: YOLO_MODE_LABEL,
      ...(detail ? { detail } : {}),
    });
  }
  return choices;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

function changedMeta(
  isChanged: boolean,
  defaultLabel: string,
): { changed: true; defaultLabel: string } | Record<string, never> {
  return isChanged ? { changed: true, defaultLabel } : {};
}

function ompSections({ settings, omp }: PrefsBuildContext, locale: Locale): PrefsSectionDef[] {
  const model = settings.ompPredictionModel;
  const timeout = settings.ompPredictionTimeoutMs ?? DEFAULT_PREDICTION_TIMEOUT;
  const status = omp?.state === "ready"
    ? t(locale, "prefs.omp.version", { version: omp.version, count: omp.models.length })
    : t(locale, `prefs.omp.${omp?.state ?? "unchecked"}`);
  const blocked = omp?.state !== "ready" ? status
    : !omp.models.length ? t(locale, "prefs.omp.empty")
    : undefined;
  const stale = model && omp?.state === "ready" && !omp.models.includes(model);
  const off = t(locale, "common.off");
  return [
    {
      id: "omp-predictions",
      title: t(locale, "prefs.omp.predictions"),
      page: "omp",
      rows: [
        {
          id: "omp:refresh",
          label: t(locale, "prefs.omp.runtime"),
          hint: status,
          ...(omp?.state === "loading" ? { disabled: status } : {}),
          control: { k: "action", act: "omp-refresh", label: t(locale, "prefs.omp.refresh") },
        },
        {
          id: "omp:model",
          label: t(locale, "prefs.omp.model"),
          hint: model || t(locale, "prefs.omp.required"),
          ...(stale ? { warning: t(locale, "prefs.omp.stale") } : {}),
          ...(omp && blocked && (!model || omp.state === "loading") ? { disabled: blocked } : {}),
          control: { k: "action", act: "omp-model", label: t(locale, "prefs.omp.choose") },
        },
        {
          id: "ui:ompPrediction",
          label: t(locale, "prefs.omp.predict"),
          hint: t(locale, "prefs.omp.privacy"),
          ...(!settings.ompPrediction && (blocked || !model || stale)
            ? { disabled: blocked ?? t(locale, stale ? "prefs.omp.stale" : "prefs.omp.required") }
            : {}),
          ...changedMeta(!!settings.ompPrediction, off),
          control: { k: "switch", on: !!settings.ompPrediction },
        },
        {
          id: "ui:ompAlternatives",
          label: t(locale, "prefs.omp.alternatives"),
          hint: t(locale, "prefs.omp.alternativesHint"),
          ...changedMeta(!!settings.ompAlternatives, off),
          control: { k: "switch", on: !!settings.ompAlternatives },
        },
        {
          id: "ui:ompPredictionTimeoutMs",
          label: t(locale, "prefs.omp.timeout"),
          ...changedMeta(timeout !== DEFAULT_PREDICTION_TIMEOUT, `${DEFAULT_PREDICTION_TIMEOUT} ms`),
          control: { k: "number", value: timeout, ...PREDICTION_TIMEOUT },
        },
      ],
    },
    {
      id: "omp-tools",
      title: t(locale, "prefs.omp.tools"),
      page: "omp",
      rows: [
        {
          id: "ui:ompFind",
          label: t(locale, "prefs.omp.find"),
          hint: t(locale, "prefs.omp.findHint"),
          ...(!settings.ompFind && omp?.state === "unavailable" ? { disabled: status } : {}),
          ...changedMeta(!!settings.ompFind, off),
          control: { k: "switch", on: !!settings.ompFind },
        },
        {
          id: "ui:ompTools",
          label: t(locale, "prefs.omp.local"),
          hint: t(locale, "prefs.omp.localHint"),
          ...changedMeta(!!settings.ompTools, off),
          control: { k: "switch", on: !!settings.ompTools },
        },
        {
          id: "ui:ompWrite",
          label: t(locale, "prefs.omp.write"),
          hint: t(locale, "prefs.omp.writeHint"),
          ...changedMeta(!!settings.ompWrite, off),
          control: { k: "switch", on: !!settings.ompWrite },
        },
        {
          id: "ui:ompEdit",
          label: t(locale, "prefs.omp.edit"),
          hint: t(locale, "prefs.omp.editHint"),
          ...changedMeta(!!settings.ompEdit, off),
          control: { k: "switch", on: !!settings.ompEdit },
        },
        {
          id: "ui:ompTodo",
          label: t(locale, "prefs.omp.todo"),
          hint: t(locale, "prefs.omp.todoHint"),
          ...changedMeta(!!settings.ompTodo, off),
          control: { k: "switch", on: !!settings.ompTodo },
        },
        {
          id: "ui:ompBash",
          label: t(locale, "prefs.omp.bash"),
          hint: t(locale, "prefs.omp.bashHint"),
          ...(!settings.ompBash && process.platform === "win32"
            ? { disabled: t(locale, "prefs.omp.bashUnsupported") }
            : {}),
          ...changedMeta(!!settings.ompBash, off),
          control: { k: "switch", on: !!settings.ompBash },
        },
      ],
    },
  ];
}

export function buildPrefsSections(ctx: PrefsBuildContext): PrefsSectionDef[] {
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const sections: PrefsSectionDef[] = [];

  // 1. Models & Orchestrator
  const modelChoices = buildModelChoices(ctx);
  const currentModelVal =
    modelChoices.find((c) => c.value === ctx.modelId)?.value ??
    modelChoices[0]?.value ??
    ctx.modelId;

  const effortOptions: PrefsChoiceOption[] =
    ctx.effortSteps.length > 0
      ? ctx.effortSteps.map((s) => ({ value: s.id, label: s.label }))
      : [{ value: "none", label: t(locale, "common.na") }];
  const currentEffortVal =
    ctx.effortSteps.length > 0
      ? (ctx.effortValue ?? ctx.effortSteps[0]!.id)
      : "none";

  const syncAgyOn = ctx.settings.syncAgySettings !== false;

  const workerCandidates = getOrchestratorWorkerCandidates(ctx.legacyModels?.availableModels, locale);
  const makeRoleOptions = (currentVal: string): PrefsChoiceOption[] => {
    const opts: PrefsChoiceOption[] = workerCandidates.map((c) => ({
      value: c.name,
      label: c.name,
      detail: c.group,
    }));
    if (currentVal && !opts.some((o) => o.value === currentVal)) {
      opts.unshift({ value: currentVal, label: currentVal });
    }
    return opts;
  };

  const matchedPreset = matchOrchestratorPreset(ctx.modelId || ctx.modelLabel, ctx.orchestrator);
  const presetOptions: PrefsChoiceOption[] = [
    ...getOrchestratorPresets(locale).map((p) => ({
      value: p.id,
      label: p.label,
      detail: p.detail,
    })),
    {
      value: "custom",
      label: t(locale, "common.custom"),
      detail: formatOrchestratorSummary(ctx.orchestrator),
    },
  ];

  sections.push({
    id: "active-model",
    title: t(locale, "prefs.section.activeModel"),
    page: "models",
    rows: [
      {
        id: "model",
        label: t(locale, "prefs.row.model.label"),
        hint: t(locale, "prefs.row.model.hint"),
        control: {
          k: "choice",
          value: currentModelVal,
          options: modelChoices,
          style: "menu",
          mono: true,
        },
      },
      {
        id: "effort",
        label: t(locale, "prefs.row.effort.label"),
        hint: t(locale, "prefs.row.effort.hint"),
        ...(ctx.effortSteps.length === 0
          ? { disabled: t(locale, "prefs.row.effort.disabled") }
          : {}),
        control: {
          k: "choice",
          value: currentEffortVal,
          options: effortOptions,
          style: "auto",
        },
      },
      {
        id: "ui:syncAgySettings",
        label: t(locale, "prefs.row.syncAgy.label"),
        hint: t(locale, "prefs.row.syncAgy.hint"),
        ...changedMeta(!syncAgyOn, t(locale, "common.on")),
        control: {
          k: "switch",
          on: syncAgyOn,
        },
      },
    ],
  });

  sections.push({
    id: "orchestrator",
    title: t(locale, "prefs.section.orchestrator"),
    page: "models",
    rows: [
      {
        id: "orch:planner",
        label: t(locale, "prefs.row.orchPlanner.label"),
        hint: t(locale, "prefs.row.orchPlanner.hint"),
        ...changedMeta(ctx.orchestrator.planner !== DEFAULT_ORCH_PLANNER, DEFAULT_ORCH_PLANNER),
        control: {
          k: "choice",
          value: ctx.orchestrator.planner,
          options: makeRoleOptions(ctx.orchestrator.planner),
          style: "menu",
          mono: true,
        },
      },
      {
        id: "orch:executor",
        label: t(locale, "prefs.row.orchExecutor.label"),
        hint: t(locale, "prefs.row.orchExecutor.hint"),
        ...changedMeta(ctx.orchestrator.executor !== DEFAULT_ORCH_EXECUTOR, DEFAULT_ORCH_EXECUTOR),
        control: {
          k: "choice",
          value: ctx.orchestrator.executor,
          options: makeRoleOptions(ctx.orchestrator.executor),
          style: "menu",
          mono: true,
        },
      },
      {
        id: "orch:preset",
        label: t(locale, "prefs.row.orchPreset.label"),
        hint: t(locale, "prefs.row.orchPreset.hint"),
        control: {
          k: "choice",
          value: matchedPreset?.id ?? "custom",
          options: presetOptions,
          style: "menu",
        },
      },
      {
        id: "orch:reload",
        label: t(locale, "prefs.row.orchReload.label"),
        hint: t(locale, "prefs.row.orchReload.hint"),
        control: {
          k: "action",
          act: "orch-reload",
          label: t(locale, "prefs.row.orchReload.btn"),
        },
      },
    ],
  });

  // 2. Session & ACP
  const modeChoices = buildModeChoices(ctx, locale);
  const currentModeVal =
    modeChoices.find((m) => m.value === ctx.modeId)?.value ?? modeChoices[0]!.value;
  const permStyle = ctx.settings.permissionStyle ?? "inline";
  const sandboxMode = ctx.settings.sandboxMode ?? "inherit";
  const queuedMode: QueuedMessageMode =
    ctx.settings.queuedMessages === "send-immediately" ? "send-immediately" : "queue";
  const projectMcpMode: ProjectMcpMode = ctx.settings.projectMcpMode ?? "trusted";

  sections.push({
    id: "execution",
    title: t(locale, "prefs.section.execution"),
    page: "session",
    rows: [
      {
        id: "ui:permissionStyle",
        label: t(locale, "prefs.row.permStyle.label"),
        hint: t(locale, "prefs.row.permStyle.hint"),
        ...changedMeta(permStyle !== "inline", t(locale, "prefs.row.permStyle.inline")),
        control: {
          k: "choice",
          value: permStyle,
          options: [
            {
              value: "dock",
              label: t(locale, "prefs.row.permStyle.dock"),
              detail: t(locale, "prefs.row.permStyle.dockDetail"),
            },
            {
              value: "inline",
              label: t(locale, "prefs.row.permStyle.inline"),
              detail: t(locale, "prefs.row.permStyle.inlineDetail"),
            },
            {
              value: "modal",
              label: t(locale, "prefs.row.permStyle.modal"),
              detail: t(locale, "prefs.row.permStyle.modalDetail"),
            },
          ],
          style: "segmented",
        },
      },
      {
        id: "mode",
        label: t(locale, "prefs.row.mode.label"),
        hint: t(locale, "prefs.row.mode.hint"),
        ...(modeChoices.length <= 1 && !ctx.configOptions.some(isModeConfig) && !(ctx.modes?.availableModes.length)
          ? { disabled: t(locale, "prefs.row.mode.disabled") }
          : {}),
        control: {
          k: "choice",
          value: currentModeVal,
          options: modeChoices,
          style: "menu",
        },
      },
      {
        id: "ui:sandboxMode",
        label: t(locale, "prefs.row.sandbox.label"),
        hint: t(locale, "prefs.row.sandbox.hint"),
        ...changedMeta(sandboxMode !== "inherit", t(locale, "prefs.row.sandbox.inherit")),
        control: {
          k: "choice",
          value: sandboxMode,
          options: [
            { value: "inherit", label: t(locale, "prefs.row.sandbox.inherit") },
            { value: "on", label: t(locale, "common.on") },
            { value: "off", label: t(locale, "common.off") },
          ],
          style: "segmented",
        },
      },
      {
        id: "ui:queuedMessages",
        label: t(locale, "prefs.row.queuedMessages.label"),
        hint: t(locale, "prefs.row.queuedMessages.hint"),
        ...changedMeta(queuedMode !== "queue", t(locale, "prefs.row.queuedMessages.queue")),
        control: {
          k: "choice",
          value: queuedMode,
          options: [
            {
              value: "queue",
              label: t(locale, "prefs.row.queuedMessages.queue"),
              detail: t(locale, "prefs.row.queuedMessages.queueDetail"),
            },
            {
              value: "send-immediately",
              label: t(locale, "prefs.row.queuedMessages.steer"),
              detail: t(locale, "prefs.row.queuedMessages.steerDetail"),
            },
          ],
          style: "segmented",
        },
      },
      {
        id: "ui:projectMcpMode",
        label: t(locale, "prefs.row.projectMcpMode.label"),
        hint: t(locale, "prefs.row.projectMcpMode.hint"),
        ...changedMeta(
          projectMcpMode !== "trusted",
          t(locale, "prefs.row.projectMcpMode.trusted"),
        ),
        control: {
          k: "choice",
          value: projectMcpMode,
          options: [
            {
              value: "trusted",
              label: t(locale, "prefs.row.projectMcpMode.trusted"),
              detail: t(locale, "prefs.row.projectMcpMode.trustedDetail"),
            },
            {
              value: "always",
              label: t(locale, "prefs.row.projectMcpMode.always"),
              detail: t(locale, "prefs.row.projectMcpMode.alwaysDetail"),
            },
            {
              value: "off",
              label: t(locale, "prefs.row.projectMcpMode.off"),
              detail: t(locale, "prefs.row.projectMcpMode.offDetail"),
            },
          ],
          style: "segmented",
        },
      },
    ],
  });

  const extraAcpOpts = ctx.configOptions.filter(
    (o) => !isModelConfig(o) && !isModeConfig(o) && !isEffortConfig(o),
  );
  if (extraAcpOpts.length > 0) {
    sections.push({
      id: "acp-extra",
      title: t(locale, "prefs.section.acpExtra"),
      page: "session",
      rows: extraAcpOpts.map((opt) => {
        if (opt.type === "boolean") {
          return {
            id: `acp:${opt.id}`,
            label: opt.name,
            ...(opt.description ? { hint: opt.description } : {}),
            control: {
              k: "switch",
              on: Boolean(opt.currentValue),
            },
          };
        }
        const flat = flattenConfigOptions(opt.options);
        const options: PrefsChoiceOption[] =
          flat.length > 0
            ? flat.map((o) => ({
                value: o.value,
                label: o.name,
                ...(o.description ? { detail: o.description } : {}),
              }))
            : [{ value: String(opt.currentValue), label: String(opt.currentValue) }];
        return {
          id: `acp:${opt.id}`,
          label: opt.name,
          ...(opt.description ? { hint: opt.description } : {}),
          control: {
            k: "choice",
            value: String(opt.currentValue),
            options,
            style: "menu",
          },
        };
      }),
    });
  }

  sections.push(...ompSections(ctx, locale));

  // 3. Display & Chat
  const langPref = normalizeLanguagePreference(ctx.settings.language);
  const showTodoHud = ctx.settings.showTodoHud !== false;
  const useToasts = ctx.settings.useToasts !== false;
  const startupSplash = ctx.settings.startupSplash !== false;
  const splashStyle = ctx.settings.splashStyle ?? "tide";
  const previewLines = Math.max(3, Math.min(30, ctx.settings.toolPreviewLines || DEFAULT_TOOL_PREVIEW_LINES));

  sections.push({
    id: "language",
    title: t(locale, "prefs.section.language"),
    page: "display",
    rows: [
      {
        id: "ui:language",
        label: t(locale, "prefs.row.language.label"),
        hint: t(locale, "prefs.row.language.hint"),
        ...changedMeta(langPref !== "auto", t(locale, "common.auto")),
        control: {
          k: "choice",
          value: langPref,
          options: [
            { value: "auto", label: t(locale, "common.auto") },
            { value: "en", label: "English" },
            { value: "zh", label: "中文" },
          ],
          style: "segmented",
        },
      },
    ],
  });

  sections.push({
    id: "transcript",
    title: t(locale, "prefs.section.transcript"),
    page: "display",
    rows: [
      {
        id: "ui:diffMode",
        label: t(locale, "prefs.row.diffMode.label"),
        hint: t(locale, "prefs.row.diffMode.hint"),
        ...changedMeta(ctx.settings.diffMode !== "auto", t(locale, "common.auto")),
        control: {
          k: "choice",
          value: ctx.settings.diffMode,
          options: [
            { value: "auto", label: t(locale, "common.auto") },
            { value: "unified", label: t(locale, "prefs.row.diffMode.unified") },
            { value: "split", label: t(locale, "prefs.row.diffMode.split") },
          ],
          style: "segmented",
        },
      },
      {
        id: "ui:gitViewMode",
        label: t(locale, "prefs.row.gitViewMode.label"),
        hint: t(locale, "prefs.row.gitViewMode.hint"),
        ...changedMeta((ctx.settings.gitViewMode ?? "split") !== "split", t(locale, "git.tab.split")),
        control: {
          k: "choice",
          value: ctx.settings.gitViewMode ?? "split",
          options: [
            { value: "file", label: t(locale, "git.tab.file") },
            { value: "split", label: t(locale, "git.tab.split") },
            { value: "inline", label: t(locale, "git.tab.inline") },
            { value: "hunks", label: t(locale, "git.tab.hunks") },
          ],
          style: "segmented",
        },
      },
      {
        id: "ui:foldThinking",
        label: t(locale, "prefs.row.foldThinking.label"),
        hint: t(locale, "prefs.row.foldThinking.hint"),
        ...changedMeta(ctx.settings.foldThinking !== false, t(locale, "common.off")),
        control: {
          k: "switch",
          on: ctx.settings.foldThinking,
        },
      },
      {
        id: "ui:toolPreviewLines",
        label: t(locale, "prefs.row.toolPreviewLines.label"),
        hint: t(locale, "prefs.row.toolPreviewLines.hint"),
        ...changedMeta(
          previewLines !== DEFAULT_TOOL_PREVIEW_LINES,
          t(locale, "prefs.row.toolPreviewLines.defaultLabel", {
            count: DEFAULT_TOOL_PREVIEW_LINES,
          }),
        ),
        control: {
          k: "number",
          value: previewLines,
          min: 3,
          max: 30,
          step: 1,
          unit: t(locale, "prefs.row.toolPreviewLines.unit"),
        },
      },
      {
        id: "ui:showTodoHud",
        label: t(locale, "prefs.row.showTodoHud.label"),
        hint: t(locale, "prefs.row.showTodoHud.hint"),
        ...changedMeta(!showTodoHud, t(locale, "common.on")),
        control: {
          k: "switch",
          on: showTodoHud,
        },
      },
      {
        id: "ui:useToasts",
        label: t(locale, "prefs.row.useToasts.label"),
        hint: t(locale, "prefs.row.useToasts.hint"),
        ...changedMeta(!useToasts, t(locale, "common.on")),
        control: {
          k: "switch",
          on: useToasts,
        },
      },
      {
        id: "ui:startupSplash",
        label: t(locale, "prefs.row.startupSplash.label"),
        hint: t(locale, "prefs.row.startupSplash.hint"),
        ...changedMeta(!startupSplash, t(locale, "common.on")),
        control: {
          k: "switch",
          on: startupSplash,
        },
      },
      {
        id: "ui:splashStyle",
        label: t(locale, "prefs.row.splashStyle.label"),
        hint: t(locale, "prefs.row.splashStyle.hint"),
        ...changedMeta(splashStyle !== "tide", t(locale, "prefs.row.splashStyle.tide")),
        control: {
          k: "choice",
          value: splashStyle,
          options: [
            { value: "tide", label: t(locale, "prefs.row.splashStyle.tide") },
            { value: "orbit", label: t(locale, "prefs.row.splashStyle.orbit") },
            { value: "gate", label: t(locale, "prefs.row.splashStyle.gate") },
            { value: "terrain", label: t(locale, "prefs.row.splashStyle.terrain") },
          ],
          style: "menu",
        },
      },
    ],
  });

  sections.push({
    id: "metrics",
    title: t(locale, "prefs.section.metrics"),
    page: "display",
    rows: [
      {
        id: "ui:showUsage",
        label: t(locale, "prefs.row.showUsage.label"),
        hint: t(locale, "prefs.row.showUsage.hint"),
        ...changedMeta(!ctx.settings.showUsage, t(locale, "common.on")),
        control: {
          k: "switch",
          on: ctx.settings.showUsage,
        },
      },
      {
        id: "ui:showRate",
        label: t(locale, "prefs.row.showRate.label"),
        hint: t(locale, "prefs.row.showRate.hint"),
        ...changedMeta(!ctx.settings.showRate, t(locale, "common.on")),
        control: {
          k: "switch",
          on: ctx.settings.showRate,
        },
      },
    ],
  });

  // 4. Composer & Input
  const acStyle = ctx.settings.autocompleteStyle ?? "bar";
  const attStyle = ctx.settings.attachmentStyle ?? "tile";
  const hostChips = ctx.settings.hostChips ?? DEFAULT_HOST_CHIPS;

  sections.push({
    id: "composer-bar",
    title: t(locale, "prefs.section.composerBar"),
    page: "composer",
    rows: [
      {
        id: "ui:autocompleteStyle",
        label: t(locale, "prefs.row.autocompleteStyle.label"),
        hint: t(locale, "prefs.row.autocompleteStyle.hint"),
        ...changedMeta(acStyle !== "bar", t(locale, "prefs.row.autocompleteStyle.bar")),
        control: {
          k: "choice",
          value: acStyle,
          options: [
            {
              value: "bar",
              label: t(locale, "prefs.row.autocompleteStyle.bar"),
              detail: t(locale, "prefs.row.autocompleteStyle.barDetail"),
            },
            {
              value: "list",
              label: t(locale, "prefs.row.autocompleteStyle.list"),
              detail: t(locale, "prefs.row.autocompleteStyle.listDetail"),
            },
          ],
          style: "segmented",
        },
      },
      {
        id: "ui:attachmentStyle",
        label: t(locale, "prefs.row.attachmentStyle.label"),
        hint: t(locale, "prefs.row.attachmentStyle.hint"),
        ...changedMeta(attStyle !== "tile", t(locale, "prefs.row.attachmentStyle.tile")),
        control: {
          k: "choice",
          value: attStyle,
          options: [
            { value: "tile", label: t(locale, "prefs.row.attachmentStyle.tile") },
            { value: "chip", label: t(locale, "prefs.row.attachmentStyle.chip") },
            { value: "pill", label: t(locale, "prefs.row.attachmentStyle.pill") },
          ],
          style: "segmented",
        },
      },
      {
        id: "ui:hostChips",
        label: t(locale, "prefs.row.hostChips.label"),
        hint: t(locale, "prefs.row.hostChips.hint"),
        ...changedMeta(!sameStringArray(hostChips, DEFAULT_HOST_CHIPS), t(locale, "common.all")),
        control: {
          k: "multi",
          values: [...hostChips],
          options: [
            { value: "place", label: t(locale, "prefs.row.hostChips.place") },
            { value: "git", label: t(locale, "prefs.row.hostChips.git") },
            { value: "pull", label: t(locale, "prefs.row.hostChips.pull") },
          ],
        },
      },
      {
        id: "ui:compactThinkingLevel",
        label: t(locale, "prefs.row.compactThinkingLevel.label"),
        hint: t(locale, "prefs.row.compactThinkingLevel.hint"),
        ...changedMeta(Boolean(ctx.settings.compactThinkingLevel), t(locale, "common.off")),
        control: {
          k: "switch",
          on: Boolean(ctx.settings.compactThinkingLevel),
        },
      },
      {
        id: "ui:secretPasteGuard",
        label: t(locale, "prefs.row.secretPasteGuard.label"),
        hint: t(locale, "prefs.row.secretPasteGuard.hint"),
        ...changedMeta(ctx.settings.secretPasteGuard === false, t(locale, "common.on")),
        control: {
          k: "switch",
          on: ctx.settings.secretPasteGuard !== false,
        },
      },
    ],
  });

  // 5. Shortcuts
  sections.push({
    id: "keys-nav",
    title: t(locale, "prefs.section.keysNav"),
    page: "shortcuts",
    rows: [
      {
        id: "key:model",
        label: t(locale, "prefs.key.model"),
        control: { k: "keys", keys: [["alt", "p"], ["ctrl", "m"]] },
      },
      {
        id: "key:orch",
        label: t(locale, "prefs.key.orch"),
        control: { k: "keys", keys: [["alt", "o"]] },
      },
      {
        id: "key:skills",
        label: t(locale, "prefs.key.skills"),
        control: { k: "keys", keys: [["alt", "s"], ["ctrl", "k"]] },
      },
      {
        id: "key:mode",
        label: t(locale, "prefs.key.mode"),
        control: { k: "keys", keys: [["alt", "m"]] },
      },
      {
        id: "key:effort",
        label: t(locale, "prefs.key.effort"),
        control: { k: "keys", keys: [["shift", "tab"], ["alt", "t"]] },
      },
      {
        id: "key:context",
        label: t(locale, "prefs.key.context"),
        control: { k: "keys", keys: [["alt", "i"]] },
      },
    ],
  });

  sections.push({
    id: "keys-edit",
    title: t(locale, "prefs.section.keysEdit"),
    page: "shortcuts",
    rows: [
      {
        id: "key:alt-submit",
        label: t(locale, "prefs.key.altSubmit"),
        control: { k: "keys", keys: [["alt", "enter"], ["ctrl", "enter"]] },
      },
      {
        id: "key:queue",
        label: t(locale, "prefs.key.queue"),
        control: { k: "keys", keys: [["ctrl", "q"]] },
      },
      {
        id: "key:dequeue",
        label: t(locale, "prefs.key.dequeue"),
        control: { k: "keys", keys: [["alt", "up"], ["shift", "up"]] },
      },
      {
        id: "key:tools",
        label: t(locale, "prefs.key.tools"),
        control: { k: "keys", keys: [["ctrl", "o"]] },
      },
      {
        id: "key:todo",
        label: t(locale, "prefs.key.todo"),
        control: { k: "keys", keys: [["ctrl", "t"]] },
      },
      {
        id: "key:paste",
        label: t(locale, "prefs.key.paste"),
        control: { k: "keys", keys: [["ctrl", "v"]] },
      },
      {
        id: "key:clear",
        label: t(locale, "prefs.key.clear"),
        control: { k: "keys", keys: [["esc"], ["esc"]] },
      },
    ],
  });

  return sections;
}

export function buildPrefsPages(ctx: PrefsBuildContext): PrefsPageMeta[] {
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const allSections = buildPrefsSections(ctx);
  const changedByPage = new Map<PrefsPageId, number>();

  for (const sec of allSections) {
    let count = changedByPage.get(sec.page) ?? 0;
    for (const row of sec.rows) {
      if (row.control.k === "action" || row.control.k === "keys") continue;
      if (row.changed) count += 1;
    }
    changedByPage.set(sec.page, count);
  }

  return getPrefsPageDefs(locale).map((p) => {
    const changed = changedByPage.get(p.id) ?? 0;
    return {
      ...p,
      ...(changed > 0 ? { changed } : {}),
    };
  });
}

export function getVisiblePrefsSections(
  state: PrefsState,
  ctx: PrefsBuildContext,
): Array<{ id: string; title: string; page?: PrefsPageId; rows: PrefsRowDef[] }> {
  const allSections = buildPrefsSections(ctx);
  const q = state.query.trim().toLowerCase();

  if (!q) {
    return allSections
      .filter((s) => s.page === state.page && s.rows.length > 0)
      .map((s) => ({
        id: s.id,
        title: s.title,
        rows: s.rows,
      }));
  }

  const tokens = q.split(/\s+/).filter(Boolean);
  const out: Array<{ id: string; title: string; page: PrefsPageId; rows: PrefsRowDef[] }> = [];

  for (const sec of allSections) {
    const secMatches = tokens.every((t) => sec.title.toLowerCase().includes(t));
    const rows = secMatches
      ? sec.rows
      : sec.rows.filter((r) => {
          const hay = `${r.label} ${r.hint ?? ""} ${r.id} ${sec.title}`.toLowerCase();
          return tokens.every((t) => hay.includes(t));
        });
    if (rows.length > 0) {
      out.push({
        id: sec.id,
        title: sec.title,
        page: sec.page,
        rows,
      });
    }
  }

  return out;
}

export function getVisiblePrefsRows(state: PrefsState, ctx: PrefsBuildContext): PrefsRowDef[] {
  return getVisiblePrefsSections(state, ctx).flatMap((s) => s.rows);
}

export function buildPrefsNode(state: PrefsState, ctx: PrefsBuildContext): TspNode {
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const pagesMeta = buildPrefsPages(ctx);
  const activeMeta = pagesMeta.find((p) => p.id === state.page) ?? pagesMeta[0]!;
  const sections = getVisiblePrefsSections(state, ctx);
  const searching = state.query.length > 0;
  const cursor = Math.max(0, Math.min(state.query.length, state.cursor));
  const searchChildren: TspNode[] = state.editing
    ? []
    : [
        {
          id: PREFS_SEARCH_INPUT_ID,
          k: "input",
          p: {
            role: PREFS_SEARCH_ROLE,
            text: state.query,
            cursor,
            placeholder: t(locale, "prefs.search.placeholder"),
          },
        },
      ];

  return {
    id: PREFS_NODE_ID,
    k: "prefs",
    p: {
      title: t(locale, "prefs.title"),
      ...(!searching ? { lead: activeMeta.lead } : {}),
      pages: pagesMeta.map((p) => ({
        id: p.id,
        label: p.label,
        group: p.group,
        icon: p.icon,
        ...(p.changed ? { changed: p.changed } : {}),
      })),
      page: state.page,
      sections,
      ...(searching ? { query: state.query } : {}),
      ...(state.focus ? { focus: state.focus } : {}),
      ...(state.editing ? { editing: state.editing } : {}),
    },
    ...(searchChildren.length > 0 ? { c: searchChildren } : {}),
  };
}
