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
 * Detects the best matching locale from environment variables (`AGY_OMP_LANG`, `LC_ALL`,
 * `LC_MESSAGES`, `LANG`) and `Intl.DateTimeFormat`, falling back to `"en"`.
 */
export function detectSystemLocale(
  env: Record<string, string | undefined> = process.env,
  intlLocale?: string,
): Locale {
  for (const candidate of [env.AGY_OMP_LANG, env.LC_ALL, env.LC_MESSAGES, env.LANG]) {
    const normalized = normalizeLocale(candidate);
    if (normalized) return normalized;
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
 * Resolves the effective UI locale from user preference, optional explicit `AGY_OMP_LANG`
 * override, optional Tern host locale (`hello.locale`), and system locale.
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

  const host = normalizeLocale(opts?.hostLocale);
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
