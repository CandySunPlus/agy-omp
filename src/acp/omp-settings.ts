import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  type LanguagePreference,
  type Locale,
  normalizeLanguagePreference,
  t,
} from "../i18n/index.ts";
import {
  type AcpConfigOption,
  type AcpConfigSelectGroup,
  type AcpConfigSelectOption,
  type AcpPermissionOption,
  type AcpSessionMode,
  flattenConfigOptions,
} from "./types.ts";

export const LEGACY_OMP_SETTINGS_PATH = join(homedir(), ".agy-omp-settings.json");

export function resolveOmpSettingsPath(
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const baseDir = xdg && xdg.length > 0 ? xdg : join(home, ".config");
  return join(baseDir, "agy-omp", "settings.json");
}

export const DEFAULT_OMP_SETTINGS_PATH = resolveOmpSettingsPath();

export const YOLO_MODE_ID = "yolo";
export const YOLO_MODE_LABEL = "YOLO";
export const YOLO_MODE_DESCRIPTION =
  "Auto-approve all tool permission requests without prompting";

export function getYoloModeDescription(locale: Locale = "en"): string {
  return t(locale, "yolo.description");
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(filePath)) return null;
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reads `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json` safely,
 * falling back to legacy `~/.agy-omp-settings.json` before migration.
 */
export function readOmpSettings(
  filePath?: string,
  legacyFilePath?: string,
): Record<string, unknown> {
  const target = filePath ?? resolveOmpSettingsPath();
  if (existsSync(target)) {
    return readJsonObject(target) ?? {};
  }

  const fallback = filePath ? legacyFilePath : (legacyFilePath ?? LEGACY_OMP_SETTINGS_PATH);
  if (fallback && fallback !== target && existsSync(fallback)) {
    return readJsonObject(fallback) ?? {};
  }

  return {};
}

/**
 * Atomically merges `patch` into `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`
 * while preserving all unrelated fields (and migrating legacy `~/.agy-omp-settings.json` on first write).
 */
export function updateOmpSettings(
  patch: Record<string, unknown>,
  filePath?: string,
  legacyFilePath?: string,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const target = filePath ?? resolveOmpSettingsPath();
  const current = readOmpSettings(filePath, legacyFilePath);
  const next: Record<string, unknown> = { ...current };

  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      next[key] = value;
    }
  }

  try {
    const dir = dirname(target);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(tmp, target);
    return { ok: true, settings: next };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      settings: next,
    };
  }
}

/**
 * Reads the persisted `defaultMode` from `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`
 * (or legacy `~/.agy-omp-settings.json`), if present.
 */
export function readSavedMode(filePath?: string, legacyFilePath?: string): string | undefined {
  const raw = readOmpSettings(filePath, legacyFilePath).defaultMode;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Persists `defaultMode` atomically to `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`.
 */
export function saveDefaultMode(
  modeId: string,
  filePath?: string,
  legacyFilePath?: string,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const clean = modeId.trim();
  if (!clean) {
    return {
      ok: false,
      error: "Mode ID cannot be empty",
      settings: readOmpSettings(filePath, legacyFilePath),
    };
  }
  return updateOmpSettings({ defaultMode: clean }, filePath, legacyFilePath);
}

/**
 * Reads the persisted `language` preference (`"auto" | "en" | "zh"`) from
 * `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`, if present.
 */
export function readSavedLanguage(
  filePath?: string,
  legacyFilePath?: string,
): LanguagePreference | undefined {
  const raw = readOmpSettings(filePath, legacyFilePath).language;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return normalizeLanguagePreference(trimmed);
}

/**
 * Persists `language` preference atomically to `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`.
 */
export function saveLanguagePreference(
  language: LanguagePreference,
  filePath?: string,
  legacyFilePath?: string,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const normalized = normalizeLanguagePreference(language);
  return updateOmpSettings({ language: normalized }, filePath, legacyFilePath);
}

export type ProjectMcpMode = "trusted" | "always" | "off";

export function normalizeProjectMcpMode(raw: unknown): ProjectMcpMode {
  if (typeof raw !== "string") return "trusted";
  const clean = raw.trim().toLowerCase();
  if (clean === "always" || clean === "off" || clean === "trusted") {
    return clean;
  }
  return "trusted";
}

/**
 * Reads persisted `projectMcpMode` (`"trusted" | "always" | "off"`), defaulting to `"trusted"`.
 */
export function readProjectMcpMode(filePath?: string, legacyFilePath?: string): ProjectMcpMode {
  const raw = readOmpSettings(filePath, legacyFilePath).projectMcpMode;
  return normalizeProjectMcpMode(raw);
}

/**
 * Atomically persists `projectMcpMode` to `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`.
 */
export function saveProjectMcpMode(
  mode: ProjectMcpMode,
  filePath?: string,
  legacyFilePath?: string,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  return updateOmpSettings({ projectMcpMode: normalizeProjectMcpMode(mode) }, filePath, legacyFilePath);
}

/**
 * Reads persisted `trustedMcpProjects` mapping normalized `projectRoot` -> SHA-256 fingerprint.
 */
export function readTrustedMcpProjects(
  filePath?: string,
  legacyFilePath?: string,
): Record<string, string> {
  const raw = readOmpSettings(filePath, legacyFilePath).trustedMcpProjects;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === "string" && k.trim() && typeof v === "string" && v.trim()) {
      out[resolve(k)] = v.trim();
    }
  }
  return out;
}

/**
 * Approves a project's `.agents/mcp_config*.json` SHA-256 fingerprint in settings.
 */
export function trustMcpProject(
  projectRoot: string,
  fingerprint: string,
  filePath?: string,
  legacyFilePath?: string,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const root = resolve(projectRoot);
  const current = readTrustedMcpProjects(filePath, legacyFilePath);
  const next = { ...current, [root]: fingerprint.trim() };
  return updateOmpSettings({ trustedMcpProjects: next }, filePath, legacyFilePath);
}

/**
 * Revokes a project's approved MCP trust fingerprint from settings.
 */
export function untrustMcpProject(
  projectRoot: string,
  filePath?: string,
  legacyFilePath?: string,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const root = resolve(projectRoot);
  const current = readTrustedMcpProjects(filePath, legacyFilePath);
  if (!(root in current)) {
    return { ok: true, settings: readOmpSettings(filePath, legacyFilePath) };
  }
  const next = { ...current };
  delete next[root];
  return updateOmpSettings({ trustedMcpProjects: next }, filePath, legacyFilePath);
}

export function isYoloModeId(modeId?: string | null): boolean {
  return modeId?.trim().toLowerCase() === YOLO_MODE_ID;
}

export function isModeConfigOption(opt: AcpConfigOption): boolean {
  return opt.category === "mode" || (/^mode$/i.test(opt.id) && opt.type === "select");
}

export function isModelConfigOption(opt: AcpConfigOption): boolean {
  return opt.category === "model" || (/model/i.test(opt.id) && opt.type === "select");
}

function collectAdvertisedModeEntries(
  configOptions: AcpConfigOption[],
  availableModes?: AcpSessionMode[] | null,
): Array<{ id: string; name: string }> {
  const modeOpt = configOptions.find(isModeConfigOption);
  if (modeOpt && modeOpt.type === "select") {
    const flat = flattenConfigOptions(modeOpt.options);
    if (flat.length > 0) {
      return flat.map((o) => ({ id: o.value, name: o.name }));
    }
  }
  if (availableModes && availableModes.length > 0) {
    return availableModes.map((m) => ({ id: m.id, name: m.name }));
  }
  return [];
}

/**
 * Picks the most permissive native ACP execution mode to pair with virtual YOLO mode
 * (`auto` > `accept-edits` > `default` > any non-`plan` mode).
 */
export function resolveYoloBackingMode(
  configOptions: AcpConfigOption[],
  availableModes?: AcpSessionMode[] | null,
  sandbox?: boolean,
): string | null {
  // Native auto implicitly enables the terminal sandbox, even without --sandbox.
  const ids = collectAdvertisedModeEntries(configOptions, availableModes)
    .map((m) => m.id)
    .filter((id) => !isYoloModeId(id) && (sandbox !== false || id.toLowerCase() !== "auto"));

  if (ids.length === 0) return null;

  return (
    ids.find((id) => id.toLowerCase() === "auto") ??
    ids.find((id) => id.toLowerCase() === "accept-edits") ??
    ids.find((id) => id.toLowerCase() === "default") ??
    ids.find((id) => id.toLowerCase() !== "plan") ??
    null
  );
}

/**
 * Resolves a mode ID or display label (case-insensitive) into its canonical ACP mode ID or `"yolo"`.
 */
export function resolveCanonicalModeId(
  input: string,
  configOptions: AcpConfigOption[],
  availableModes?: AcpSessionMode[] | null,
): string {
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (isYoloModeId(trimmed)) return YOLO_MODE_ID;

  const low = trimmed.toLowerCase();
  const entries = collectAdvertisedModeEntries(configOptions, availableModes);
  const match = entries.find(
    (m) => m.id.toLowerCase() === low || m.name.toLowerCase() === low,
  );
  return match ? match.id : trimmed;
}

/**
 * Selects the best approval option when YOLO mode auto-approves a permission prompt.
 * Prefers `allow_once` so disabling YOLO later does not leave permanent allowlist entries.
 */
export function pickAutoApproveOption(
  options: AcpPermissionOption[],
): AcpPermissionOption | undefined {
  const allowOpts = options.filter(
    (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
  );
  if (allowOpts.length === 0) return undefined;
  return (
    allowOpts.find((o) => o.kind === "allow_once") ??
    allowOpts.find((o) => o.kind === "allow_always") ??
    allowOpts[0]
  );
}

/**
 * Returns a fresh copy of `options` with the virtual YOLO mode appended if absent.
 */
export function ensureYoloInSelectOptions(
  options?: Array<AcpConfigSelectOption | AcpConfigSelectGroup>,
  locale: Locale = "en",
): Array<AcpConfigSelectOption | AcpConfigSelectGroup> {
  const copy = options ? [...options] : [];
  const flat = flattenConfigOptions(copy);
  if (flat.some((o) => isYoloModeId(o.value))) {
    return copy;
  }
  copy.push({
    value: YOLO_MODE_ID,
    name: YOLO_MODE_LABEL,
    description: getYoloModeDescription(locale),
  });
  return copy;
}
