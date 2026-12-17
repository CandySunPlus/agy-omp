import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type AcpConfigOption,
  type AcpConfigSelectGroup,
  type AcpConfigSelectOption,
  type AcpPermissionOption,
  type AcpSessionMode,
  flattenConfigOptions,
} from "./types.ts";

export const DEFAULT_OMP_SETTINGS_PATH = join(homedir(), ".agy-omp-settings.json");

export const YOLO_MODE_ID = "yolo";
export const YOLO_MODE_LABEL = "YOLO";
export const YOLO_MODE_DESCRIPTION =
  "Auto-approve all tool permission requests without prompting";

/**
 * Reads `~/.agy-omp-settings.json` safely, returning `{}` when missing or malformed.
 */
export function readOmpSettings(filePath = DEFAULT_OMP_SETTINGS_PATH): Record<string, unknown> {
  try {
    if (!existsSync(filePath)) return {};
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

/**
 * Atomically merges `patch` into `~/.agy-omp-settings.json` while preserving all
 * unrelated fields (e.g. UI preferences written by `agy-omp` when `agy-acp-omp` updates `defaultMode`).
 */
export function updateOmpSettings(
  patch: Record<string, unknown>,
  filePath = DEFAULT_OMP_SETTINGS_PATH,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const current = readOmpSettings(filePath);
  const next: Record<string, unknown> = { ...current };

  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      next[key] = value;
    }
  }

  try {
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    renameSync(tmp, filePath);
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
 * Reads the persisted `defaultMode` from `~/.agy-omp-settings.json`, if present.
 */
export function readSavedMode(filePath = DEFAULT_OMP_SETTINGS_PATH): string | undefined {
  const raw = readOmpSettings(filePath).defaultMode;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Persists `defaultMode` atomically to `~/.agy-omp-settings.json`.
 */
export function saveDefaultMode(
  modeId: string,
  filePath = DEFAULT_OMP_SETTINGS_PATH,
): { ok: boolean; error?: string; settings: Record<string, unknown> } {
  const clean = modeId.trim();
  if (!clean) {
    return { ok: false, error: "Mode ID cannot be empty", settings: readOmpSettings(filePath) };
  }
  return updateOmpSettings({ defaultMode: clean }, filePath);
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
): string | null {
  const ids = collectAdvertisedModeEntries(configOptions, availableModes)
    .map((m) => m.id)
    .filter((id) => !isYoloModeId(id));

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
): Array<AcpConfigSelectOption | AcpConfigSelectGroup> {
  const copy = options ? [...options] : [];
  const flat = flattenConfigOptions(copy);
  if (flat.some((o) => isYoloModeId(o.value))) {
    return copy;
  }
  copy.push({
    value: YOLO_MODE_ID,
    name: YOLO_MODE_LABEL,
    description: YOLO_MODE_DESCRIPTION,
  });
  return copy;
}
