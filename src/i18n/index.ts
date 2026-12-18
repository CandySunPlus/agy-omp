import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { en } from "./en.ts";
import { zh } from "./zh.ts";

export type Locale = "en" | "zh";
export type LanguagePreference = "auto" | Locale;
export type MessageKey = keyof typeof en;
export type MessageParams = Record<string, string | number>;

export { en, zh };

const CATALOGS: Record<Locale, Record<MessageKey, string>> = {
  en,
  zh,
};

/**
 * Normalizes a BCP-47 or POSIX locale tag (e.g. `zh_CN.UTF-8`, `zh-Hans`, `en-US`)
 * into a supported UI locale, or returns `null` if unrecognized.
 */
export function normalizeLocale(raw?: string | null): Locale | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (!clean || clean === "auto") return null;
  if (clean.startsWith("zh")) return "zh";
  if (clean.startsWith("en") || clean === "c" || clean === "posix" || clean.startsWith("c.")) {
    return "en";
  }
  return null;
}

/**
 * Normalizes a persisted or CLI language preference into `"auto" | "en" | "zh"`.
 */
export function normalizeLanguagePreference(raw?: unknown): LanguagePreference {
  if (typeof raw !== "string") return "auto";
  const clean = raw.trim().toLowerCase();
  if (clean === "auto") return "auto";
  if (clean === "en" || clean === "english" || clean === "英文") return "en";
  if (clean === "zh" || clean === "zh-cn" || clean === "chinese" || clean === "中文") return "zh";
  return normalizeLocale(clean) ?? "auto";
}

/**
 * Parses a colon-separated `LANGUAGE` preference list (GNU gettext format, e.g.
 * `zh_CN:zh:en_US:en`) and returns the first supported locale, or `null`.
 */
export function parseLanguageList(raw?: string | null): Locale | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  for (const entry of raw.split(":")) {
    const normalized = normalizeLocale(entry);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * Detects the best matching locale from environment variables (`AGY_OMP_LANG`, `LC_ALL`,
 * `LANGUAGE`, `LC_MESSAGES`, `LANG`) and `Intl.DateTimeFormat`, falling back to `"en"`.
 */
export function detectSystemLocale(
  env: Record<string, string | undefined> = process.env,
  intlLocale?: string,
): Locale {
  for (const candidate of [
    normalizeLocale(env.AGY_OMP_LANG),
    normalizeLocale(env.LC_ALL),
    parseLanguageList(env.LANGUAGE),
    normalizeLocale(env.LC_MESSAGES),
    normalizeLocale(env.LANG),
  ]) {
    if (candidate) return candidate;
  }

  let resolvedIntl = intlLocale;
  if (!resolvedIntl) {
    try {
      resolvedIntl = Intl.DateTimeFormat().resolvedOptions().locale;
    } catch {
      resolvedIntl = undefined;
    }
  }
  return normalizeLocale(resolvedIntl) ?? "en";
}

/**
 * Resolves the state file path written by the Tern host/window plugin whenever Tern UI's
 * active locale is detected or switched (`${XDG_STATE_HOME:-~/.local/state}/agy-omp/tern-locale.json`).
 */
export function resolveTernLocaleStatePath(
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const xdg = env.XDG_STATE_HOME?.trim();
  const baseDir = xdg && xdg.length > 0 ? xdg : join(home, ".local", "state");
  return join(baseDir, "agy-omp", "tern-locale.json");
}

/**
 * Reads the persisted Tern UI host locale from `tern-locale.json`, returning `null` if absent,
 * unreadable, or not a recognized supported locale.
 */
export function readTernHostLocale(
  filePath?: string,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): Locale | null {
  const target = filePath ?? resolveTernLocaleStatePath(env, home);
  try {
    const raw = readFileSync(target, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rawLocale = (parsed as { locale?: unknown }).locale;
    return typeof rawLocale === "string" ? normalizeLocale(rawLocale) : null;
  } catch {
    return null;
  }
}

/**
 * Validates and trims a raw host locale tag (2-35 safe identifier chars that normalize
 * to a supported locale), returning `null` if invalid or unsupported.
 */
export function sanitizeHostLocaleTag(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (
    trimmed.length < 2 ||
    trimmed.length > 35 ||
    !/^[A-Za-z0-9_.-]+$/.test(trimmed) ||
    normalizeLocale(trimmed) === null
  ) {
    return null;
  }
  return trimmed;
}

/**
 * Atomically persists a validated Tern UI host locale tag to `tern-locale.json` so
 * subsequent CLI launches and the ACP proxy reuse the same synced UI locale.
 */
export function writeTernHostLocale(
  rawLocale: string,
  filePath?: string,
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): boolean {
  const trimmed = sanitizeHostLocaleTag(rawLocale);
  if (!trimmed) {
    return false;
  }

  const target = filePath ?? resolveTernLocaleStatePath(env, home);
  try {
    const existingRaw = readFileSync(target, "utf8");
    const parsed = JSON.parse(existingRaw) as unknown;
    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as { locale?: unknown }).locale === "string" &&
      (parsed as { locale: string }).locale.trim() === trimmed
    ) {
      return true;
    }
  } catch {
    // Missing, unreadable, or invalid JSON — fall through to rewrite.
  }

  try {
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify({ locale: trimmed, updatedAt: Date.now() }), "utf8");
    renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the effective UI locale from user preference, optional explicit `AGY_OMP_LANG`
 * override, optional Tern host locale (`hello.locale` / `readTernHostLocale()` /
 * `AGY_OMP_HOST_LOCALE`), and system locale.
 */
export function resolveLocale(
  pref?: LanguagePreference | string | null,
  opts?: {
    hostLocale?: string | null;
    env?: Record<string, string | undefined>;
    intlLocale?: string;
  },
): Locale {
  if (typeof pref === "string") {
    const trimmed = pref.trim().toLowerCase();
    if (trimmed && trimmed !== "auto") {
      const explicit = normalizeLocale(trimmed) ?? normalizeLanguagePreference(trimmed);
      if (explicit === "en" || explicit === "zh") return explicit;
    }
  }

  const env = opts?.env ?? process.env;
  const envOverride = normalizeLocale(env.AGY_OMP_LANG);
  if (envOverride) return envOverride;

  const host = normalizeLocale(opts?.hostLocale) ?? normalizeLocale(env.AGY_OMP_HOST_LOCALE);
  if (host) return host;

  return detectSystemLocale(env, opts?.intlLocale);
}

/**
 * Resolves a deterministic locale for pure UI builder calls when an explicit `locale`
 * is absent: honors `settings.language` (`"en" | "zh"`), otherwise defaults to `"en"`.
 */
export function localeFromSettings(
  settings?: { language?: LanguagePreference } | null,
  explicitLocale?: Locale,
): Locale {
  if (explicitLocale) return explicitLocale;
  if (settings?.language === "en" || settings?.language === "zh") {
    return settings.language;
  }
  return "en";
}

export function getIntlLocaleTag(locale: Locale): string {
  return locale === "zh" ? "zh-CN" : "en-US";
}

/**
 * Translates a message key in `locale` (falling back to English) and interpolates `{param}` values.
 */
export function t(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const template = CATALOGS[locale]?.[key] ?? en[key];
  if (!params) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

export function createTranslator(
  locale: Locale,
): (key: MessageKey, params?: MessageParams) => string {
  return (key, params) => t(locale, key, params);
}
