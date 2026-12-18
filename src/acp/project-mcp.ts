import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Locale, t } from "../i18n/index.ts";
import type { AgyCliSettings } from "./agy-settings.ts";
import type { ProjectMcpMode } from "./omp-settings.ts";
import type {
  AcpEnvVariable,
  AcpHttpHeader,
  AcpMcpCapabilities,
  AcpMcpServer,
} from "./types.ts";

export type McpScope = "project" | "global" | "plugin" | "client";
export type McpTransport = "stdio" | "http" | "sse" | "unknown";
export type McpServerStatus =
  | "active"
  | "disabled"
  | "disabled-by-setting"
  | "untrusted"
  | "unsupported"
  | "error";

export interface McpDiagnosticWarning {
  code:
    | "parse_error"
    | "missing_file"
    | "untrusted_project"
    | "missing_env"
    | "unsupported_sse"
    | "unsupported_http"
    | "invalid_entry"
    | "global_collision";
  message: string;
  sourcePath?: string;
  serverName?: string;
}

export interface McpServerRecord {
  id: string;
  name: string;
  scope: McpScope;
  transport: McpTransport;
  status: McpServerStatus;
  /** Redacted single-line summary (command+args or redacted URL) */
  summary: string;
  sourcePath: string;
  pluginName?: string;
  envKeys: string[];
  headerKeys: string[];
  /** Deep-cloned entry config with env/header values & URL secrets masked */
  redactedConfig: Record<string, unknown>;
  warnings: string[];
  mutable: boolean;
  explicit?: boolean;
  shadowsGlobal?: boolean;
  acpServer?: AcpMcpServer;
}

export interface McpInventorySnapshot {
  projectRoot: string;
  cwd: string;
  mode: ProjectMcpMode;
  projectTrusted: boolean;
  projectFingerprint: string | null;
  projectConfigFiles: string[];
  globalConfigFile: string;
  servers: McpServerRecord[];
  /** Ready-to-send ACP mcpServers (active project + non-overridden client servers ONLY; never global/plugin) */
  acpServers: AcpMcpServer[];
  warnings: McpDiagnosticWarning[];
}

export interface LoadMcpInventoryOptions {
  cwd: string;
  homeDir?: string;
  env?: Record<string, string | undefined>;
  mcpCapabilities?: AcpMcpCapabilities | null;
  mode?: ProjectMcpMode;
  disableAutoProjectMcp?: boolean;
  trustedProjects?: Record<string, string>;
  agySettings?: AgyCliSettings | Record<string, unknown>;
  extraConfigPaths?: string[];
  clientMcpServers?: unknown[];
  locale?: Locale;
}

export interface ToggleMcpOptions {
  serverName: string;
  scope?: "project" | "global";
  sourcePath?: string;
  disable: boolean;
  cwd: string;
  homeDir?: string;
  extraConfigPaths?: string[];
  locale?: Locale;
}

export interface ToggleMcpResult {
  ok: boolean;
  serverName: string;
  scope?: "project" | "global";
  disabled: boolean;
  configPath?: string;
  error?: string;
}

const REDACTED_SECRET = "••••••";
const SENSITIVE_QUERY_PARAM = /(token|key|secret|auth|password|passwd|sig|signature|apikey)/i;

/**
 * Strips UTF-8 BOM, JSONC comments (`//`, `/* ... *\/`), and trailing commas outside string literals.
 */
export function stripJsonCommentsAndTrailingCommas(input: string): string {
  const clean = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;

  // Pass 1: Strip comments while preserving string literals and newlines
  let noComments = "";
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    const next = i + 1 < clean.length ? clean[i + 1]! : "";

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        noComments += ch;
      } else if (ch === "\r" && next === "\n") {
        inLineComment = false;
        noComments += "\r\n";
        i++;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      } else if (ch === "\n") {
        noComments += ch;
      }
      continue;
    }

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }

    noComments += ch;
  }

  // Pass 2: Strip trailing commas before `}` or `]` outside strings
  let out = "";
  inString = false;
  escaped = false;

  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i]!;

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j]!)) {
        j++;
      }
      const nextToken = noComments[j];
      if (nextToken === "}" || nextToken === "]") {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

export function parseJsoncObject(
  raw: string,
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const stripped = stripJsonCommentsAndTrailingCommas(raw);
    if (stripped.trim().length === 0) {
      return { ok: true, data: {} };
    }
    const parsed = JSON.parse(stripped) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "Expected a JSON object at top level" };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function isReadableFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDir(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Walks up from `cwd` looking for the nearest `.git` directory or file (worktree support).
 * Falls back to `resolve(cwd)` when outside any git repository.
 */
export function findProjectRoot(cwd: string): string {
  const start = resolve(cwd);
  let cur = start;
  while (true) {
    if (existsSync(join(cur, ".git"))) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) {
      return start;
    }
    cur = parent;
  }
}

/**
 * Returns directories from `projectRoot` down to `cwd` in lowest-to-highest precedence order.
 */
export function getAncestorDirChain(projectRoot: string, cwd: string): string[] {
  const root = resolve(projectRoot);
  const target = resolve(cwd);
  const rel = relative(root, target);
  if (rel === "") return [root];
  if (rel.startsWith("..") || isAbsolute(rel)) return [target];

  const segments = rel.split(/[/\\]+/).filter(Boolean);
  const chain: string[] = [root];
  let cur = root;
  for (const seg of segments) {
    cur = join(cur, seg);
    chain.push(cur);
  }
  return chain;
}

export interface DiscoveredMcpFile {
  path: string;
  configDir: string;
  explicit: boolean;
}

export function discoverProjectMcpFiles(
  cwd: string,
  extraConfigPaths: string[] = [],
  disableAutoDiscovery = false,
): { projectRoot: string; files: DiscoveredMcpFile[]; repoFiles: string[] } {
  const resolvedCwd = resolve(cwd);
  const projectRoot = findProjectRoot(resolvedCwd);
  const files: DiscoveredMcpFile[] = [];
  const repoFiles: string[] = [];
  const seen = new Set<string>();

  if (!disableAutoDiscovery) {
    for (const dir of getAncestorDirChain(projectRoot, resolvedCwd)) {
      const candidates = [
        join(dir, ".agents", "mcp_config.json"),
        join(dir, ".agents", "mcp_config.local.json"),
      ];
      for (const candidate of candidates) {
        if (!seen.has(candidate) && isReadableFile(candidate)) {
          seen.add(candidate);
          files.push({ path: candidate, configDir: dirname(candidate), explicit: false });
          repoFiles.push(candidate);
        }
      }
    }
  }

  for (const extra of extraConfigPaths) {
    const trimmed = extra.trim();
    if (!trimmed) continue;
    const resolved = resolve(resolvedCwd, trimmed);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      files.push({ path: resolved, configDir: dirname(resolved), explicit: true });
    }
  }

  return { projectRoot, files, repoFiles };
}

/**
 * Computes a deterministic SHA-256 fingerprint over discovered repo `.agents/mcp_config*.json`
 * files and their raw contents, or `null` when none exist.
 */
export function computeProjectMcpFingerprint(repoFiles: readonly string[]): string | null {
  if (repoFiles.length === 0) return null;
  const hash = createHash("sha256");
  const sorted = [...repoFiles].sort();
  for (const filePath of sorted) {
    hash.update(filePath);
    hash.update("\0");
    try {
      hash.update(readFileSync(filePath));
    } catch {
      hash.update("<unreadable>");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Checks whether `projectRoot` is covered by `agy`'s `trustedWorkspaces` setting.
 */
export function isAgyTrustedWorkspace(
  projectRoot: string,
  agySettings?: AgyCliSettings | Record<string, unknown>,
): boolean {
  if (!agySettings) return false;
  const raw = (agySettings as Record<string, unknown>).trustedWorkspaces;
  const candidates: string[] = [];

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string" && item.trim()) {
        candidates.push(item.trim());
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [key, val] of Object.entries(raw)) {
      if (!key.trim()) continue;
      if (val === true) {
        candidates.push(key.trim());
      } else if (val && typeof val === "object" && !Array.isArray(val)) {
        const obj = val as Record<string, unknown>;
        if (obj.trusted !== false && obj.disabled !== true) {
          candidates.push(key.trim());
        }
      }
    }
  }

  const target = resolve(projectRoot);
  for (const candidate of candidates) {
    const trustedDir = resolve(candidate);
    const rel = relative(trustedDir, target);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
      return true;
    }
  }
  return false;
}

interface ExpandContext {
  env: Record<string, string | undefined>;
  workspaceRoot: string;
  configDir: string;
  missingEnvVars: Set<string>;
}

export function expandMcpVariables(value: string, ctx: ExpandContext): string {
  return value.replace(
    /\$\{(?:(env):)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g,
    (_full, envPrefix: string | undefined, name: string, fallback: string | undefined) => {
      if (!envPrefix) {
        if (name === "workspaceFolder" || name === "workspaceRoot") {
          return ctx.workspaceRoot;
        }
        if (name === "configDir") {
          return ctx.configDir;
        }
      }
      const resolved = ctx.env[name];
      if (resolved !== undefined) {
        return resolved;
      }
      if (fallback !== undefined) {
        return fallback;
      }
      ctx.missingEnvVars.add(name);
      return "";
    },
  );
}

/**
 * Redacts userinfo and sensitive query parameter values (or all query values) in an HTTP URL
 * so tokens/API keys never appear in logs, notices, or UI previews.
 */
export function redactUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      parsed.username = parsed.username ? REDACTED_SECRET : "";
      parsed.password = parsed.password ? REDACTED_SECRET : "";
    }
    if ([...parsed.searchParams.keys()].length > 0) {
      const nextParams = new URLSearchParams();
      for (const [k, v] of parsed.searchParams.entries()) {
        nextParams.append(k, SENSITIVE_QUERY_PARAM.test(k) || v.length > 0 ? "***" : "");
      }
      parsed.search = `?${nextParams.toString()}`;
    }
    return parsed.toString();
  } catch {
    return trimmed
      .replace(/\/\/[^/@]+@/g, `//${REDACTED_SECRET}@`)
      .replace(/\?.*$/, "?***");
  }
}

function normalizeKvEntries(
  raw: unknown,
  ctx?: ExpandContext,
): { pairs: Array<{ name: string; value: string }>; keys: string[] } {
  const pairs: Array<{ name: string; value: string }> = [];
  const keys: string[] = [];
  const seen = new Set<string>();

  const pushPair = (k: string, rawVal: string) => {
    const key = k.trim();
    if (!key) return;
    const expanded = ctx ? expandMcpVariables(rawVal, ctx) : rawVal;
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
      pairs.push({ name: key, value: expanded });
    } else {
      const idx = pairs.findIndex((p) => p.name === key);
      if (idx >= 0) pairs[idx] = { name: key, value: expanded };
    }
  };

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.name === "string" && rec.value !== undefined && rec.value !== null) {
        pushPair(rec.name, String(rec.value));
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined || v === null) continue;
      pushPair(k, String(v));
    }
  }

  return { pairs, keys };
}

export function buildRedactedConfig(entry: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(entry)) {
    if (k === "env" || k === "headers") {
      if (Array.isArray(v)) {
        out[k] = v.map((item) => {
          if (item && typeof item === "object" && !Array.isArray(item) && "name" in item) {
            return {
              name: String((item as Record<string, unknown>).name ?? ""),
              value: REDACTED_SECRET,
            };
          }
          return REDACTED_SECRET;
        });
      } else if (v && typeof v === "object") {
        const masked: Record<string, string> = {};
        for (const key of Object.keys(v as Record<string, unknown>)) {
          masked[key] = REDACTED_SECRET;
        }
        out[k] = masked;
      } else {
        out[k] = v;
      }
    } else if (k === "url" || k === "serverUrl" || k === "httpUrl") {
      out[k] = typeof v === "string" ? redactUrl(v) : v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

function resolveStdioCommand(cmd: string, configDir: string, homeDir: string): string {
  const trimmed = cmd.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(homeDir, trimmed.slice(2));
  }
  if (
    trimmed.startsWith("./") ||
    trimmed.startsWith("../") ||
    trimmed.startsWith(".\\") ||
    trimmed.startsWith("..\\")
  ) {
    return resolve(configDir, trimmed);
  }
  return trimmed;
}

function extractServerMap(
  obj: Record<string, unknown>,
  sourcePath: string,
  warnings: McpDiagnosticWarning[],
  locale: Locale,
): Record<string, unknown> {
  if ("mcpServers" in obj) {
    if (obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)) {
      return obj.mcpServers as Record<string, unknown>;
    }
    warnings.push({
      code: "parse_error",
      sourcePath,
      message: t(locale, "mcp.warn.invalidServersMap", { path: sourcePath }),
    });
    return {};
  }
  if ("servers" in obj) {
    if (obj.servers && typeof obj.servers === "object" && !Array.isArray(obj.servers)) {
      return obj.servers as Record<string, unknown>;
    }
    warnings.push({
      code: "parse_error",
      sourcePath,
      message: t(locale, "mcp.warn.invalidServersMap", { path: sourcePath }),
    });
    return {};
  }
  return {};
}

interface ParseEntryOptions {
  name: string;
  rawEntry: unknown;
  scope: McpScope;
  sourcePath: string;
  configDir: string;
  workspaceRoot: string;
  homeDir: string;
  env: Record<string, string | undefined>;
  mcpCapabilities: AcpMcpCapabilities;
  explicit?: boolean;
  pluginName?: string;
  forceDisabledReason?: string;
  locale: Locale;
}

function parseServerRecord(
  opts: ParseEntryOptions,
  diagnostics: McpDiagnosticWarning[],
): McpServerRecord {
  const id = `${opts.scope}:${opts.pluginName ? `${opts.pluginName}:` : ""}${opts.name}`;
  const mutable = opts.scope === "project" || opts.scope === "global";

  if (!opts.rawEntry || typeof opts.rawEntry !== "object" || Array.isArray(opts.rawEntry)) {
    const msg = t(opts.locale, "mcp.warn.invalidEntry", { name: opts.name });
    diagnostics.push({
      code: "invalid_entry",
      sourcePath: opts.sourcePath,
      serverName: opts.name,
      message: msg,
    });
    return {
      id,
      name: opts.name,
      scope: opts.scope,
      transport: "unknown",
      status: "error",
      summary: msg,
      sourcePath: opts.sourcePath,
      ...(opts.pluginName ? { pluginName: opts.pluginName } : {}),
      envKeys: [],
      headerKeys: [],
      redactedConfig: {},
      warnings: [msg],
      mutable,
      ...(opts.explicit ? { explicit: true } : {}),
    };
  }

  const entry = opts.rawEntry as Record<string, unknown>;
  const redactedConfig = buildRedactedConfig(entry);
  const rawType = typeof entry.type === "string" ? entry.type.trim().toLowerCase() : "";
  const rawUrl =
    typeof entry.url === "string"
      ? entry.url
      : typeof entry.serverUrl === "string"
        ? entry.serverUrl
        : typeof entry.httpUrl === "string"
          ? entry.httpUrl
          : "";
  const rawCommand = typeof entry.command === "string" ? entry.command : "";

  let transport: McpTransport = "unknown";
  if (rawType === "sse") {
    transport = "sse";
  } else if (
    rawType === "http" ||
    rawType === "streamable-http" ||
    rawType === "streamablehttp" ||
    (!rawType && rawUrl.trim().length > 0)
  ) {
    transport = "http";
  } else if (rawType === "stdio" || (!rawType && rawCommand.trim().length > 0) || rawCommand.trim().length > 0) {
    transport = "stdio";
  } else if (rawUrl.trim().length > 0) {
    transport = "http";
  }

  const entryDisabled = entry.disabled === true || entry.enabled === false;
  const missingEnvVars = new Set<string>();
  const ctx: ExpandContext = {
    env: opts.env,
    workspaceRoot: opts.workspaceRoot,
    configDir: opts.configDir,
    missingEnvVars,
  };

  const envNorm = normalizeKvEntries(entry.env, opts.scope === "project" ? ctx : undefined);
  const headerNorm = normalizeKvEntries(entry.headers, opts.scope === "project" ? ctx : undefined);
  const recordWarnings: string[] = [];

  let summary = "";
  let status: McpServerStatus = "active";
  let acpServer: AcpMcpServer | undefined;

  if (transport === "stdio") {
    const expandedCmd = opts.scope === "project" ? expandMcpVariables(rawCommand, ctx) : rawCommand.trim();
    const resolvedCmd = resolveStdioCommand(expandedCmd, opts.configDir, opts.homeDir);
    const rawArgsList = Array.isArray(entry.args) ? entry.args.map((a) => String(a)) : [];
    const argsList =
      opts.scope === "project" ? rawArgsList.map((a) => expandMcpVariables(a, ctx)) : rawArgsList;
    const summaryCmd = resolveStdioCommand(rawCommand, opts.configDir, opts.homeDir);
    summary = [summaryCmd, ...rawArgsList].filter(Boolean).join(" ") || "(no command)";

    if (opts.forceDisabledReason || entryDisabled) {
      status = "disabled";
      if (opts.forceDisabledReason) recordWarnings.push(opts.forceDisabledReason);
    } else if (!resolvedCmd) {
      status = "error";
      const msg = t(opts.locale, "mcp.warn.missingCommand", { name: opts.name });
      recordWarnings.push(msg);
      diagnostics.push({
        code: "invalid_entry",
        sourcePath: opts.sourcePath,
        serverName: opts.name,
        message: msg,
      });
    } else if (opts.scope === "project") {
      acpServer = {
        name: opts.name,
        command: resolvedCmd,
        args: argsList,
        env: envNorm.pairs as AcpEnvVariable[],
      };
    }
  } else if (transport === "http") {
    const expandedUrl = opts.scope === "project" ? expandMcpVariables(rawUrl, ctx).trim() : rawUrl.trim();
    summary = redactUrl(rawUrl) || "(no url)";

    if (opts.forceDisabledReason || entryDisabled) {
      status = "disabled";
      if (opts.forceDisabledReason) recordWarnings.push(opts.forceDisabledReason);
    } else if (!expandedUrl) {
      status = "error";
      const msg = t(opts.locale, "mcp.warn.missingUrl", { name: opts.name });
      recordWarnings.push(msg);
      diagnostics.push({
        code: "invalid_entry",
        sourcePath: opts.sourcePath,
        serverName: opts.name,
        message: msg,
      });
    } else if (opts.scope === "project" && opts.mcpCapabilities.http === false) {
      status = "unsupported";
      const msg = t(opts.locale, "mcp.warn.httpUnsupported", { name: opts.name });
      recordWarnings.push(msg);
      diagnostics.push({
        code: "unsupported_http",
        sourcePath: opts.sourcePath,
        serverName: opts.name,
        message: msg,
      });
    } else if (opts.scope === "project") {
      acpServer = {
        type: "http",
        name: opts.name,
        url: expandedUrl,
        headers: headerNorm.pairs as AcpHttpHeader[],
      };
    }
  } else if (transport === "sse") {
    summary = redactUrl(rawUrl) || "sse";
    if (opts.forceDisabledReason || entryDisabled) {
      status = "disabled";
      if (opts.forceDisabledReason) recordWarnings.push(opts.forceDisabledReason);
    } else {
      status = "unsupported";
      const msg = t(opts.locale, "mcp.warn.sseUnsupported", { name: opts.name });
      recordWarnings.push(msg);
      diagnostics.push({
        code: "unsupported_sse",
        sourcePath: opts.sourcePath,
        serverName: opts.name,
        message: msg,
      });
    }
  } else {
    summary = "(invalid config)";
    if (opts.forceDisabledReason || entryDisabled) {
      status = "disabled";
      if (opts.forceDisabledReason) recordWarnings.push(opts.forceDisabledReason);
    } else {
      status = "error";
      const msg = t(opts.locale, "mcp.warn.unknownTransport", { name: opts.name });
      recordWarnings.push(msg);
      diagnostics.push({
        code: "invalid_entry",
        sourcePath: opts.sourcePath,
        serverName: opts.name,
        message: msg,
      });
    }
  }

  if (opts.scope === "project" && !entryDisabled && !opts.forceDisabledReason && missingEnvVars.size > 0) {
    const names = [...missingEnvVars].sort().join(", ");
    const msg = t(opts.locale, "mcp.warn.missingEnv", { name: opts.name, vars: names });
    recordWarnings.push(msg);
    diagnostics.push({
      code: "missing_env",
      sourcePath: opts.sourcePath,
      serverName: opts.name,
      message: msg,
    });
  }

  return {
    id,
    name: opts.name,
    scope: opts.scope,
    transport,
    status,
    summary,
    sourcePath: opts.sourcePath,
    ...(opts.pluginName ? { pluginName: opts.pluginName } : {}),
    envKeys: envNorm.keys,
    headerKeys: headerNorm.keys,
    redactedConfig,
    warnings: recordWarnings,
    mutable,
    ...(opts.explicit ? { explicit: true } : {}),
    ...(acpServer ? { acpServer } : {}),
  };
}

function readPluginEnableOverrides(homeDir: string): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const configPath = join(homeDir, ".gemini", "config", "config.json");
  if (!isReadableFile(configPath)) return out;
  try {
    const parsed = parseJsoncObject(readFileSync(configPath, "utf8"));
    if (!parsed.ok) return out;
    const plugins = parsed.data.plugins;
    if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) return out;
    for (const [dirName, val] of Object.entries(plugins)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const enabled = (val as Record<string, unknown>).enabled;
        if (typeof enabled === "boolean") {
          out[dirName] = enabled;
        }
      }
    }
  } catch {
    // ignore
  }
  return out;
}

function findPluginManifestPath(pluginDir: string): string | null {
  const candidates = [
    join(pluginDir, "plugin.json"),
    join(pluginDir, ".antigravity-plugin", "plugin.json"),
    join(pluginDir, ".gemini-plugin", "plugin.json"),
  ];
  for (const c of candidates) {
    if (isReadableFile(c)) return c;
  }
  return null;
}

/**
 * Inspects global (`~/.gemini/config/mcp_config.json`) and plugin MCP servers for visibility only.
 * These are natively loaded by `agy acp` and are NEVER injected into ACP `mcpServers`.
 */
export function scanGlobalAndPluginMcpServers(opts: {
  projectRoot: string;
  cwd: string;
  homeDir: string;
  env: Record<string, string | undefined>;
  mcpCapabilities: AcpMcpCapabilities;
  locale: Locale;
}): {
  globalConfigFile: string;
  records: McpServerRecord[];
  warnings: McpDiagnosticWarning[];
} {
  const records: McpServerRecord[] = [];
  const warnings: McpDiagnosticWarning[] = [];
  const globalConfigFile = join(opts.homeDir, ".gemini", "config", "mcp_config.json");

  if (isReadableFile(globalConfigFile)) {
    try {
      const parsed = parseJsoncObject(readFileSync(globalConfigFile, "utf8"));
      if (!parsed.ok) {
        warnings.push({
          code: "parse_error",
          sourcePath: globalConfigFile,
          message: t(opts.locale, "mcp.warn.parseError", {
            path: globalConfigFile,
            error: parsed.error,
          }),
        });
      } else {
        const map = extractServerMap(parsed.data, globalConfigFile, warnings, opts.locale);
        for (const [name, rawEntry] of Object.entries(map)) {
          records.push(
            parseServerRecord(
              {
                name,
                rawEntry,
                scope: "global",
                sourcePath: globalConfigFile,
                configDir: dirname(globalConfigFile),
                workspaceRoot: opts.projectRoot,
                homeDir: opts.homeDir,
                env: opts.env,
                mcpCapabilities: opts.mcpCapabilities,
                locale: opts.locale,
              },
              warnings,
            ),
          );
        }
      }
    } catch (err) {
      warnings.push({
        code: "parse_error",
        sourcePath: globalConfigFile,
        message: t(opts.locale, "mcp.warn.parseError", {
          path: globalConfigFile,
          error: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  }

  const pluginOverrides = readPluginEnableOverrides(opts.homeDir);
  const pluginRoots: string[] = [];
  for (const dir of getAncestorDirChain(opts.projectRoot, opts.cwd)) {
    pluginRoots.push(join(dir, ".agents", "plugins"));
  }
  pluginRoots.push(join(opts.homeDir, ".gemini", "config", "plugins"));

  const seenPluginDirs = new Set<string>();
  for (const rootDir of pluginRoots) {
    if (!isDir(rootDir)) continue;
    let entries;
    try {
      entries = readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      if (ent.name.startsWith(".")) continue;
      const pluginDir = join(rootDir, ent.name);
      if (seenPluginDirs.has(pluginDir)) continue;
      seenPluginDirs.add(pluginDir);

      const manifestPath = findPluginManifestPath(pluginDir);
      if (!manifestPath) continue;

      let pluginName = ent.name;
      let manifestDisabled = false;
      try {
        const manifestParsed = parseJsoncObject(readFileSync(manifestPath, "utf8"));
        if (manifestParsed.ok) {
          if (typeof manifestParsed.data.name === "string" && manifestParsed.data.name.trim()) {
            pluginName = manifestParsed.data.name.trim();
          }
          if (manifestParsed.data.disabled === true) {
            manifestDisabled = true;
          }
        }
      } catch {
        // ignore invalid manifest metadata, use directory name
      }

      const override = pluginOverrides[ent.name];
      const pluginEnabled = override !== undefined ? override : !manifestDisabled;

      const mcpFile = isReadableFile(join(pluginDir, "mcp_config.json"))
        ? join(pluginDir, "mcp_config.json")
        : isReadableFile(join(pluginDir, "mcp.json"))
          ? join(pluginDir, "mcp.json")
          : null;
      if (!mcpFile) continue;

      try {
        const parsed = parseJsoncObject(readFileSync(mcpFile, "utf8"));
        if (!parsed.ok) {
          warnings.push({
            code: "parse_error",
            sourcePath: mcpFile,
            message: t(opts.locale, "mcp.warn.parseError", {
              path: mcpFile,
              error: parsed.error,
            }),
          });
          continue;
        }
        const map = extractServerMap(parsed.data, mcpFile, warnings, opts.locale);
        for (const [name, rawEntry] of Object.entries(map)) {
          records.push(
            parseServerRecord(
              {
                name,
                rawEntry,
                scope: "plugin",
                pluginName,
                sourcePath: mcpFile,
                configDir: pluginDir,
                workspaceRoot: opts.projectRoot,
                homeDir: opts.homeDir,
                env: opts.env,
                mcpCapabilities: opts.mcpCapabilities,
                ...(pluginEnabled
                  ? {}
                  : {
                      forceDisabledReason: t(opts.locale, "mcp.warn.pluginDisabled", {
                        plugin: pluginName,
                      }),
                    }),
                locale: opts.locale,
              },
              warnings,
            ),
          );
        }
      } catch (err) {
        warnings.push({
          code: "parse_error",
          sourcePath: mcpFile,
          message: t(opts.locale, "mcp.warn.parseError", {
            path: mcpFile,
            error: err instanceof Error ? err.message : String(err),
          }),
        });
      }
    }
  }

  return { globalConfigFile, records, warnings };
}

function normalizeIncomingClientServer(
  raw: unknown,
  locale: Locale,
): { record: McpServerRecord; acpServer?: AcpMcpServer } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if (!name) return null;

  const redactedConfig = buildRedactedConfig(obj);
  const envNorm = normalizeKvEntries(obj.env);
  const headerNorm = normalizeKvEntries(obj.headers);
  const rawType = typeof obj.type === "string" ? obj.type.trim().toLowerCase() : "";
  const hasUrl = typeof obj.url === "string" && obj.url.trim().length > 0;
  const hasCmd = typeof obj.command === "string" && obj.command.trim().length > 0;

  if (rawType === "http" || (!rawType && hasUrl)) {
    const url = String(obj.url ?? "").trim();
    const acpServer: AcpMcpServer = {
      type: "http",
      name,
      url,
      headers: headerNorm.pairs,
      ...(obj._meta && typeof obj._meta === "object" && !Array.isArray(obj._meta)
        ? { _meta: obj._meta as Record<string, unknown> }
        : {}),
    };
    return {
      acpServer,
      record: {
        id: `client:${name}`,
        name,
        scope: "client",
        transport: "http",
        status: "active",
        summary: redactUrl(url) || "(no url)",
        sourcePath: t(locale, "mcp.source.clientHost"),
        envKeys: [],
        headerKeys: headerNorm.keys,
        redactedConfig,
        warnings: [],
        mutable: false,
        acpServer,
      },
    };
  }

  if (hasCmd || rawType === "stdio") {
    const command = String(obj.command ?? "").trim();
    const args = Array.isArray(obj.args) ? obj.args.map((a) => String(a)) : [];
    const acpServer: AcpMcpServer = {
      name,
      command,
      args,
      env: envNorm.pairs,
      ...(obj._meta && typeof obj._meta === "object" && !Array.isArray(obj._meta)
        ? { _meta: obj._meta as Record<string, unknown> }
        : {}),
    };
    return {
      acpServer,
      record: {
        id: `client:${name}`,
        name,
        scope: "client",
        transport: "stdio",
        status: "active",
        summary: [command, ...args].filter(Boolean).join(" ") || "(no command)",
        sourcePath: t(locale, "mcp.source.clientHost"),
        envKeys: envNorm.keys,
        headerKeys: [],
        redactedConfig,
        warnings: [],
        mutable: false,
        acpServer,
      },
    };
  }

  return null;
}

/**
 * Normalizes incoming ACP `mcpServers` entries from a host/client into typed `AcpMcpServer[]`
 * prior to applying project-level overrides or exclusions.
 */
export function normalizeClientMcpServers(
  raw?: unknown[],
  locale: Locale = "en",
): AcpMcpServer[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: AcpMcpServer[] = [];
  for (const item of raw) {
    const normalized = normalizeIncomingClientServer(item, locale);
    if (normalized?.acpServer) {
      out.push(normalized.acpServer);
    }
  }
  return out;
}

/**
 * Merges effective project servers with incoming ACP host/client `mcpServers`.
 * Effective project configs override same-name host entries, and an explicit `disabled: true`
 * in an active/trusted project config excludes a same-name host entry.
 */
export function mergeClientAndProjectMcpServers(
  projectRecords: readonly McpServerRecord[],
  clientRecords: readonly McpServerRecord[],
  locale: Locale = "en",
): { acpServers: AcpMcpServer[]; clientRecords: McpServerRecord[] } {
  const effectiveProjectByName = new Map<string, McpServerRecord>();
  for (const rec of projectRecords) {
    if (rec.status === "active" || rec.status === "disabled") {
      effectiveProjectByName.set(rec.name, rec);
    }
  }

  const acpServers: AcpMcpServer[] = [];
  for (const rec of projectRecords) {
    if (rec.status === "active" && rec.acpServer) {
      acpServers.push(rec.acpServer);
    }
  }

  const updatedClients: McpServerRecord[] = [];
  for (const clientRec of clientRecords) {
    const override = effectiveProjectByName.get(clientRec.name);
    if (override) {
      const note =
        override.status === "disabled"
          ? t(locale, "mcp.warn.disabledByProject")
          : t(locale, "mcp.warn.overriddenByProject");
      updatedClients.push({
        ...clientRec,
        status: "disabled",
        acpServer: undefined,
        warnings: [...clientRec.warnings, note],
      });
      continue;
    }
    if (clientRec.status === "active" && clientRec.acpServer) {
      acpServers.push(clientRec.acpServer);
    }
    updatedClients.push(clientRec);
  }

  return { acpServers, clientRecords: updatedClients };
}

/**
 * Discovers project `.agents/mcp_config*.json`, global `~/.gemini/config/mcp_config.json`,
 * plugin `mcp_config.json`, and incoming ACP host servers into a unified inventory snapshot.
 */
export function loadMcpInventory(opts: LoadMcpInventoryOptions): McpInventorySnapshot {
  const locale = opts.locale ?? "en";
  const homeDir = opts.homeDir ?? homedir();
  const env = opts.env ?? process.env;
  const mcpCapabilities = opts.mcpCapabilities ?? {};
  const mode: ProjectMcpMode = opts.mode ?? "trusted";
  const disableAuto = Boolean(opts.disableAutoProjectMcp);

  const resolvedCwd = resolve(opts.cwd);
  const { projectRoot, files, repoFiles } = discoverProjectMcpFiles(
    resolvedCwd,
    opts.extraConfigPaths ?? [],
    disableAuto,
  );
  const projectFingerprint = computeProjectMcpFingerprint(repoFiles);

  const trustedByOmp = Boolean(
    projectFingerprint && opts.trustedProjects && opts.trustedProjects[projectRoot] === projectFingerprint,
  );
  const trustedByAgy = isAgyTrustedWorkspace(projectRoot, opts.agySettings);
  const projectTrusted =
    mode === "always" || (mode === "trusted" && (trustedByOmp || trustedByAgy));

  const warnings: McpDiagnosticWarning[] = [];
  const projectMap = new Map<string, McpServerRecord>();

  for (const file of files) {
    if (!isReadableFile(file.path)) {
      if (file.explicit) {
        warnings.push({
          code: "missing_file",
          sourcePath: file.path,
          message: t(locale, "mcp.warn.missingConfigFile", { path: file.path }),
        });
      }
      continue;
    }

    let rawContent = "";
    try {
      rawContent = readFileSync(file.path, "utf8");
    } catch (err) {
      warnings.push({
        code: "parse_error",
        sourcePath: file.path,
        message: t(locale, "mcp.warn.parseError", {
          path: file.path,
          error: err instanceof Error ? err.message : String(err),
        }),
      });
      continue;
    }

    const parsed = parseJsoncObject(rawContent);
    if (!parsed.ok) {
      warnings.push({
        code: "parse_error",
        sourcePath: file.path,
        message: t(locale, "mcp.warn.parseError", {
          path: file.path,
          error: parsed.error,
        }),
      });
      continue;
    }

    const serverMap = extractServerMap(parsed.data, file.path, warnings, locale);
    for (const [name, rawEntry] of Object.entries(serverMap)) {
      const rec = parseServerRecord(
        {
          name,
          rawEntry,
          scope: "project",
          sourcePath: file.path,
          configDir: file.configDir,
          workspaceRoot: projectRoot,
          homeDir,
          env,
          mcpCapabilities,
          explicit: file.explicit,
          locale,
        },
        warnings,
      );

      // Apply mode & trust gating to non-explicit project entries
      if (!file.explicit) {
        if (mode === "off") {
          if (rec.status === "active") {
            rec.status = "disabled-by-setting";
            rec.acpServer = undefined;
            rec.warnings.push(t(locale, "mcp.warn.disabledBySetting"));
          }
        } else if (mode === "trusted" && !projectTrusted) {
          if (rec.status === "active") {
            rec.status = "untrusted";
            rec.acpServer = undefined;
            rec.warnings.push(t(locale, "mcp.warn.untrustedServer"));
          }
        }
      }

      projectMap.set(name, rec);
    }
  }

  const projectRecords = [...projectMap.values()];
  if (
    mode === "trusted" &&
    !projectTrusted &&
    repoFiles.length > 0 &&
    projectRecords.some((r) => !r.explicit && r.status === "untrusted")
  ) {
    warnings.push({
      code: "untrusted_project",
      sourcePath: repoFiles[0],
      message: t(locale, "mcp.warn.untrustedProject", { root: projectRoot }),
    });
  }

  const globalAndPlugin = scanGlobalAndPluginMcpServers({
    projectRoot,
    cwd: resolvedCwd,
    homeDir,
    env,
    mcpCapabilities,
    locale,
  });
  warnings.push(...globalAndPlugin.warnings);

  const activeGlobalNames = new Set(
    globalAndPlugin.records
      .filter((r) => r.scope === "global" && r.status === "active")
      .map((r) => r.name),
  );
  for (const rec of projectRecords) {
    if (rec.status === "active" && activeGlobalNames.has(rec.name)) {
      rec.shadowsGlobal = true;
      const msg = t(locale, "mcp.warn.globalCollision", { name: rec.name });
      rec.warnings.push(msg);
      warnings.push({
        code: "global_collision",
        serverName: rec.name,
        sourcePath: rec.sourcePath,
        message: msg,
      });
    }
  }

  const incomingClientRecords: McpServerRecord[] = [];
  for (const raw of opts.clientMcpServers ?? []) {
    const normalized = normalizeIncomingClientServer(raw, locale);
    if (normalized) {
      incomingClientRecords.push(normalized.record);
    }
  }

  const merged = mergeClientAndProjectMcpServers(projectRecords, incomingClientRecords, locale);

  return {
    projectRoot,
    cwd: resolvedCwd,
    mode,
    projectTrusted,
    projectFingerprint,
    projectConfigFiles: files.map((f) => f.path),
    globalConfigFile: globalAndPlugin.globalConfigFile,
    servers: [...projectRecords, ...globalAndPlugin.records, ...merged.clientRecords],
    acpServers: merged.acpServers,
    warnings,
  };
}

/**
 * Atomically enables or disables a `project` or `global` MCP server in its source `mcp_config.json`
 * while preserving all unrelated JSON fields and restricting file permissions to `0600`.
 */
export function toggleMcpServerDisabled(opts: ToggleMcpOptions): ToggleMcpResult {
  const locale = opts.locale ?? "en";
  const homeDir = opts.homeDir ?? homedir();
  const inv = loadMcpInventory({
    cwd: opts.cwd,
    homeDir,
    extraConfigPaths: opts.extraConfigPaths,
    mode: "always",
    locale,
  });

  const candidates = inv.servers.filter(
    (s) =>
      s.name === opts.serverName &&
      (s.scope === "project" || s.scope === "global") &&
      (!opts.scope || s.scope === opts.scope) &&
      (!opts.sourcePath || s.sourcePath === opts.sourcePath),
  );
  const target =
    candidates.find((c) => c.scope === "project") ?? candidates[0];

  if (!target) {
    return {
      ok: false,
      serverName: opts.serverName,
      disabled: opts.disable,
      error: t(locale, "mcp.toggle.notFound", { name: opts.serverName }),
    };
  }

  let parsed: { ok: true; data: Record<string, unknown> } | { ok: false; error: string };
  try {
    parsed = parseJsoncObject(readFileSync(target.sourcePath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      serverName: opts.serverName,
      scope: target.scope as "project" | "global",
      disabled: opts.disable,
      configPath: target.sourcePath,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!parsed.ok) {
    return {
      ok: false,
      serverName: opts.serverName,
      scope: target.scope as "project" | "global",
      disabled: opts.disable,
      configPath: target.sourcePath,
      error: parsed.error,
    };
  }

  const root = { ...parsed.data };
  const mapKey =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? "mcpServers"
      : root.servers && typeof root.servers === "object" && !Array.isArray(root.servers)
        ? "servers"
        : "mcpServers";

  const mapObj = { ...((root[mapKey] as Record<string, unknown>) ?? {}) };
  const existingEntry = mapObj[opts.serverName];
  if (!existingEntry || typeof existingEntry !== "object" || Array.isArray(existingEntry)) {
    return {
      ok: false,
      serverName: opts.serverName,
      scope: target.scope as "project" | "global",
      disabled: opts.disable,
      configPath: target.sourcePath,
      error: t(locale, "mcp.toggle.notFound", { name: opts.serverName }),
    };
  }

  const nextEntry = { ...(existingEntry as Record<string, unknown>) };
  if (opts.disable) {
    nextEntry.disabled = true;
    if (nextEntry.enabled === true) {
      delete nextEntry.enabled;
    }
  } else {
    delete nextEntry.disabled;
    if (nextEntry.enabled === false) {
      delete nextEntry.enabled;
    }
  }
  mapObj[opts.serverName] = nextEntry;
  root[mapKey] = mapObj;

  try {
    const dir = dirname(target.sourcePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const tmp = `${target.sourcePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, `${JSON.stringify(root, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      // ignore on platforms without POSIX chmod
    }
    renameSync(tmp, target.sourcePath);
    return {
      ok: true,
      serverName: opts.serverName,
      scope: target.scope as "project" | "global",
      disabled: opts.disable,
      configPath: target.sourcePath,
    };
  } catch (err) {
    return {
      ok: false,
      serverName: opts.serverName,
      scope: target.scope as "project" | "global",
      disabled: opts.disable,
      configPath: target.sourcePath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatMcpStatusLabel(status: McpServerStatus, locale: Locale = "en"): string {
  switch (status) {
    case "active":
      return t(locale, "mcp.status.active");
    case "disabled":
      return t(locale, "mcp.status.disabled");
    case "disabled-by-setting":
      return t(locale, "mcp.status.disabledBySetting");
    case "untrusted":
      return t(locale, "mcp.status.untrusted");
    case "unsupported":
      return t(locale, "mcp.status.unsupported");
    case "error":
      return t(locale, "mcp.status.error");
  }
}

export function formatMcpScopeLabel(scope: McpScope, locale: Locale = "en"): string {
  switch (scope) {
    case "project":
      return t(locale, "mcp.scope.project");
    case "global":
      return t(locale, "mcp.scope.global");
    case "plugin":
      return t(locale, "mcp.scope.plugin");
    case "client":
      return t(locale, "mcp.scope.client");
  }
}

export function formatMcpSummaryChip(snapshot: McpInventorySnapshot, locale: Locale = "en"): string {
  const proj = snapshot.servers.filter((s) => s.scope === "project");
  const projActive = proj.filter((s) => s.status === "active").length;
  const globalActive = snapshot.servers.filter(
    (s) => s.scope === "global" && s.status === "active",
  ).length;
  const pluginActive = snapshot.servers.filter(
    (s) => s.scope === "plugin" && s.status === "active",
  ).length;
  return t(locale, "mcp.summaryChip", {
    projectActive: projActive,
    projectTotal: proj.length,
    globalActive,
    pluginActive,
  });
}

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * Formats a clean Markdown status report across Project, Global, Plugin, and Client MCP servers
 * without leaking any `env`, `headers`, or URL credential secrets.
 */
export function formatMcpListMarkdown(
  snapshot: McpInventorySnapshot,
  locale: Locale = "en",
): string {
  const lines: string[] = [
    t(locale, "mcp.md.heading"),
    `- ${t(locale, "mcp.md.projectRoot")}: \`${snapshot.projectRoot}\``,
    `- ${t(locale, "mcp.md.modeLine", {
      mode: snapshot.mode,
      trust: snapshot.projectTrusted
        ? t(locale, "mcp.md.trustedYes")
        : t(locale, "mcp.md.trustedNo"),
    })}`,
  ];

  if (snapshot.projectConfigFiles.length > 0) {
    lines.push(
      `- ${t(locale, "mcp.md.projectFiles")}: ${snapshot.projectConfigFiles.map((f) => `\`${f}\``).join(", ")}`,
    );
  }
  if (existsSync(snapshot.globalConfigFile)) {
    lines.push(`- ${t(locale, "mcp.md.globalFile")}: \`${snapshot.globalConfigFile}\``);
  }

  if (snapshot.servers.length === 0) {
    lines.push("", t(locale, "mcp.md.empty"));
  } else {
    const scopeOrder: McpScope[] = ["project", "global", "plugin", "client"];
    for (const scope of scopeOrder) {
      const group = snapshot.servers.filter((s) => s.scope === scope);
      if (group.length === 0) continue;

      lines.push("", `#### ${formatMcpScopeLabel(scope, locale)} (${group.length})`);
      lines.push(
        `| ${t(locale, "mcp.col.name")} | ${t(locale, "mcp.col.transport")} | ${t(locale, "mcp.col.status")} | ${t(locale, "mcp.col.target")} |`,
      );
      lines.push("| --- | --- | --- | --- |");
      for (const s of group) {
        const pluginTag = s.pluginName ? ` (${s.pluginName})` : "";
        const statusText = formatMcpStatusLabel(s.status, locale);
        const collision = s.shadowsGlobal ? ` · ${t(locale, "mcp.badge.collision")}` : "";
        lines.push(
          `| \`${escapeMdCell(s.name)}\`${escapeMdCell(pluginTag)} | \`${s.transport}\` | ${escapeMdCell(statusText + collision)} | \`${escapeMdCell(s.summary)}\` |`,
        );
      }
    }
  }

  if (snapshot.warnings.length > 0) {
    lines.push("", `#### ${t(locale, "mcp.md.warnings")}`);
    for (const w of snapshot.warnings) {
      lines.push(`- ${w.message}`);
    }
  }

  lines.push("", t(locale, "mcp.md.tip"));
  return lines.join("\n");
}
