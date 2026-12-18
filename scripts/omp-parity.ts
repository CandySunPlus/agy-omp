#!/usr/bin/env bun
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, relative, resolve } from "node:path";

export type UpstreamKey = "omp" | "ternSdk";

export interface UpstreamConfig {
  repo: string;
  branch: string;
  baselineSha: string | null;
  sparsePaths: string[];
  watchPaths: string[];
  scanPaths: string[];
}

export interface DynamicRolePattern {
  pattern: string;
  source?: string;
  note?: string;
}

export interface IgnoredEntry {
  name: string;
  reason: string;
}

export interface SkippedCommitEntry {
  upstream: UpstreamKey;
  sha: string;
  subject: string;
  reason: string;
  triagedAt: string;
}

export interface ModuleMapEntry {
  area: string;
  local: string[];
  omp?: string[];
  ternSdk?: string[];
}

export interface DeviationEntry {
  id: string;
  scope: string[];
  reason: string;
}

export interface LocalConfig {
  scanPaths: string[];
  ternLuauPath: string;
  ternLuauSha256: string | null;
  dynamicRolePatterns: DynamicRolePattern[];
}

export interface ParityConfig {
  schemaVersion: number;
  updatedAt: string;
  upstreams: Record<UpstreamKey, UpstreamConfig>;
  local: LocalConfig;
  moduleMap: ModuleMapEntry[];
  deviations: DeviationEntry[];
  ignoredRoles: IgnoredEntry[];
  ignoredKinds: IgnoredEntry[];
  skippedCommits: SkippedCommitEntry[];
}

export interface TspAssetBag {
  roles: string[];
  dynamicRoleTemplates: string[];
  kinds: string[];
  chatParts: string[];
  composerParts: string[];
  features: string[];
}

export interface TspAssetInventory extends TspAssetBag {
  fileCount: number;
  missingPaths: string[];
  locations: Record<string, string[]>;
}

export interface TernLuauInventory {
  uiBuilders: string[];
  blockDefFields: string[];
  blockDefFeatures: string[];
  uiEventFields: string[];
}

export interface LuauSectionDiff {
  added: string[];
  removed: string[];
}

export interface TernLuauDiff {
  available: boolean;
  uiBuilders: LuauSectionDiff;
  blockDefFields: LuauSectionDiff;
  blockDefFeatures: LuauSectionDiff;
  uiEventFields: LuauSectionDiff;
}

export interface CommitSummary {
  sha: string;
  shortSha: string;
  date: string;
  author: string;
  subject: string;
  files?: string[];
  skipped?: SkippedCommitEntry;
}

export type UpstreamSyncStatus =
  | "uninitialized"
  | "up-to-date"
  | "behind"
  | "baseline-not-found"
  | "offline";

export interface UpstreamCheckResult {
  key: UpstreamKey;
  repoDir: string;
  managed: boolean;
  available: boolean;
  error?: string;
  branch: string;
  baselineSha: string | null;
  headSha: string | null;
  status: UpstreamSyncStatus;
  missingWatchPaths: string[];
  commits: CommitSummary[];
  untriagedCommits: CommitSummary[];
  alreadySkippedCommits: CommitSummary[];
  totalMatchingCommits: number;
  truncated: boolean;
  inventory: TspAssetInventory | null;
  ternLuauInventory: TernLuauInventory | null;
}

export interface AssetDiffResult {
  upstreamOnlyRoles: string[];
  ignoredUpstreamRoles: IgnoredEntry[];
  localOnlyRoles: string[];
  upstreamOnlyKinds: string[];
  ignoredUpstreamKinds: IgnoredEntry[];
  localOnlyKinds: string[];
  upstreamOnlyChatParts: string[];
  upstreamOnlyComposerParts: string[];
  upstreamOnlyFeatures: string[];
}

export type ParityStatus = "UP_TO_DATE" | "DRIFT_DETECTED" | "UNINITIALIZED" | "PARTIAL_OFFLINE";

export interface ParityReport {
  generatedAt: string;
  configPath: string;
  status: ParityStatus;
  local: {
    inventory: TspAssetInventory;
    ternLuauPath: string;
    ternLuauExists: boolean;
    ternLuauSha256: string | null;
    baselineTernLuauSha256: string | null;
    ternLuauChanged: boolean;
    ternLuauInventory: TernLuauInventory | null;
  };
  upstreams: Record<UpstreamKey, UpstreamCheckResult>;
  diffs: {
    omp: AssetDiffResult | null;
    ternSdkKindsAndFeatures: {
      upstreamOnlyKinds: string[];
      ignoredUpstreamKinds: IgnoredEntry[];
      upstreamOnlyFeatures: string[];
    } | null;
    ternLuau: TernLuauDiff;
  };
  deviations: DeviationEntry[];
}

const DEFAULT_CONFIG_REL = join("docs", "omp-parity.json");
const SCAN_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", "testing"]);
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const WIRE_SCHEMA_FILE_RE = /(?:^|[\\/])(tsp|nodes?|kinds?|surface|protocol|wire)\.[cm]?[jt]sx?$/i;
const EXPORTED_TSP_KIND_RE = /\bexport\s+(?:type|interface)\s+Tsp[A-Za-z0-9_]*\b/;

/**
 * Resolves the default local upstream git cache directory outside the repo.
 */
export function resolveDefaultCacheDir(
  env: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const xdgCache = env.XDG_CACHE_HOME?.trim();
  const base = xdgCache && xdgCache.length > 0 ? xdgCache : join(home, ".cache");
  return join(base, "agy-omp", "parity-upstreams");
}

/**
 * Reads and validates the parity baseline JSON configuration.
 */
export function readParityConfig(configPath: string): ParityConfig {
  const raw = readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw) as ParityConfig;
  if (!parsed || typeof parsed !== "object" || !parsed.upstreams?.omp || !parsed.upstreams?.ternSdk) {
    throw new Error(`Invalid parity config at ${configPath}`);
  }
  return parsed;
}

/**
 * Atomically writes the parity baseline JSON configuration with stable formatting.
 */
export function writeParityConfig(configPath: string, config: ParityConfig): void {
  const dir = dirname(configPath);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  const tmp = `${configPath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  renameSync(tmp, configPath);
}

/**
 * Computes lowercase hex SHA-256 of a file, or null if missing.
 */
export function computeFileSha256(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  const buf = readFileSync(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

function addSorted(set: Set<string>): string[] {
  return [...set].sort((a, b) => a.localeCompare(b));
}

function extractQuotedLowerTokens(text: string, target: Set<string>): void {
  const re = /["']([a-z][a-z0-9_-]*)["']/g;
  for (const m of text.matchAll(re)) {
    if (m[1]) target.add(m[1]);
  }
}

/**
 * Extracts TSP roles, dynamic role templates, node kinds, chat/composer parts,
 * and client features from a single TS/TSX/JS/CSS source string.
 */
export function extractTspAssetsFromSource(source: string, filePath = ""): TspAssetBag {
  const roles = new Set<string>();
  const dynamicRoleTemplates = new Set<string>();
  const kinds = new Set<string>();
  const chatParts = new Set<string>();
  const composerParts = new Set<string>();
  const features = new Set<string>();

  // 1. Static `omp.*` role strings (skipping telemetry files, JS Symbols, OTel metrics, and status keys)
  if (!/telemetry/i.test(filePath)) {
    for (const m of source.matchAll(/["'](omp\.[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)["']/g)) {
      if (!m[1]) continue;
      const prefix = source.slice(Math.max(0, (m.index ?? 0) - 48), m.index ?? 0);
      if (
        /(?:\bSymbol|\bcreateCounter|\bcreateHistogram|\bcreateGauge|\bcreateUpDownCounter)\s*\(\s*$/.test(
          prefix,
        ) ||
        /STATUS_KEY\s*=\s*$/.test(prefix)
      ) {
        continue;
      }
      roles.add(m[1]);
    }
  }

  // 2. Template literal dynamic `omp.*${...}` roles
  for (const m of source.matchAll(/`(omp\.[a-zA-Z0-9_.-]*)\$\{/g)) {
    if (m[1]) dynamicRoleTemplates.add(m[1]);
  }

  // 3. TSP node `k` extraction (avoiding PrefsControl `{ k: "switch" }` and KV `{ k: "Model" }`)
  // Pattern A1: `id` on previous line followed directly by `k: "..."` on the next line
  for (const m of source.matchAll(
    /^\s*id(?:\s*:[^\n]+)?,\s*\r?\n\s*k\s*:\s*["']([a-z][a-z0-9_-]*)["']/gm,
  )) {
    if (m[1]) kinds.add(m[1]);
  }
  // Pattern A2: same-line `id` followed by `k: "..."`
  for (const m of source.matchAll(
    /\bid(?:\s*:\s*(?:[^,\n{}]|\$\{(?:[^{}\n]|\{[^{}\n]*\})*\})+)?,\s*k\s*:\s*["']([a-z][a-z0-9_-]*)["']/g,
  )) {
    if (m[1]) kinds.add(m[1]);
  }
  // Pattern A3: `k: "..."` immediately followed by TspNode sibling keys (`id`, `p`, `c`)
  for (const m of source.matchAll(
    /\bk\s*:\s*["']([a-z][a-z0-9_-]*)["']\s*,\s*(?:\r?\n\s*)?(?:id|p|c)\s*:/g,
  )) {
    if (m[1]) kinds.add(m[1]);
  }

  // Pattern B: `hasKind("...")`
  for (const m of source.matchAll(/\bhasKind\(\s*["']([a-z][a-z0-9_-]*)["']\s*\)/g)) {
    if (m[1]) kinds.add(m[1]);
  }

  // Pattern C: `TEXT_KINDS` / `TSP_KINDS` / `NODE_KINDS` arrays/sets
  for (const m of source.matchAll(
    /(?:TEXT|TSP|NODE)_KINDS\s*=\s*(?:new\s+Set\s*\(\s*)?\[([^\]]+)\]/g,
  )) {
    if (m[1]) extractQuotedLowerTokens(m[1], kinds);
  }

  // Pattern D: wire schema / SDK files (prefer authoritative `TSP_KINDS` / `KINDS` exports when present)
  const vocabMatches = [
    ...source.matchAll(/\bexport\s+const\s+(?:TSP_KINDS|KINDS)\s*=\s*\[([\s\S]*?)\]\s*(?:as\s+const)?\s*;/g),
  ];
  if (vocabMatches.length > 0) {
    for (const m of vocabMatches) {
      if (m[1]) extractQuotedLowerTokens(m[1], kinds);
    }
  } else if (WIRE_SCHEMA_FILE_RE.test(filePath) || EXPORTED_TSP_KIND_RE.test(source)) {
    for (const m of source.matchAll(/\bexport\s+type\s+\w*Kind\w*\s*=([^;]+);/g)) {
      if (m[1]) extractQuotedLowerTokens(m[1], kinds);
    }
    for (const m of source.matchAll(
      /(?:\breadonly\s+)?\bk\s*:\s*["']([a-z][a-z0-9_-]*)["']\s*(?:;|,(?!\s*v\s*:))/g,
    )) {
      if (m[1]) kinds.add(m[1]);
    }
  }

  // 4. `chatPart` / `composerPart` (object literals and JSX props)
  for (const m of source.matchAll(/\bchatPart\s*[:=]\s*["']([a-z0-9_-]+)["']/g)) {
    if (m[1]) chatParts.add(m[1]);
  }
  for (const m of source.matchAll(/\bcomposerPart\s*[:=]\s*["']([a-z0-9_-]+)["']/g)) {
    if (m[1]) composerParts.add(m[1]);
  }

  // 5. TSP features: hello lists, client.hasFeature and OMP's shell.host?.feature.
  for (const m of source.matchAll(/\bfeatures\s*:\s*\[([^\]]+)\]/g)) {
    if (m[1]) extractQuotedLowerTokens(m[1], features);
  }
  for (const m of source.matchAll(/\b(?:hasFeature|host\??\.feature)\(\s*["']([a-z][a-z0-9_-]*)["']\s*\)/g)) {
    if (m[1]) features.add(m[1]);
  }

  return {
    roles: addSorted(roles),
    dynamicRoleTemplates: addSorted(dynamicRoleTemplates),
    kinds: addSorted(kinds),
    chatParts: addSorted(chatParts),
    composerParts: addSorted(composerParts),
    features: addSorted(features),
  };
}

function toPosixRel(rootDir: string, absPath: string): string {
  return relative(rootDir, absPath).split("\\").join(posix.sep);
}

function shouldScanFile(fileName: string): boolean {
  if (TEST_FILE_RE.test(fileName)) return false;
  const dot = fileName.lastIndexOf(".");
  if (dot === -1) return false;
  return SCAN_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

function collectFilesRecursive(absPath: string, out: string[]): void {
  const st = statSync(absPath);
  if (st.isFile()) {
    if (shouldScanFile(absPath)) out.push(absPath);
    return;
  }
  if (!st.isDirectory()) return;

  const entries = readdirSync(absPath, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const child = join(absPath, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(child, out);
    } else if (entry.isFile() && shouldScanFile(entry.name)) {
      out.push(child);
    }
  }
}

function recordLocation(
  locations: Record<string, string[]>,
  key: string,
  relFile: string,
): void {
  const list = locations[key] ?? [];
  if (list.length < 5 && !list.includes(relFile)) {
    list.push(relFile);
    locations[key] = list;
  }
}

/**
 * Recursively scans configured relative paths under `rootDir` for TSP UI assets.
 */
export function scanDirectoryAssets(rootDir: string, relPaths: string[]): TspAssetInventory {
  const missingPaths: string[] = [];
  const filesSet = new Set<string>();

  for (const rel of relPaths) {
    const abs = join(rootDir, rel);
    if (!existsSync(abs)) {
      missingPaths.push(rel);
      continue;
    }
    const found: string[] = [];
    collectFilesRecursive(abs, found);
    for (const f of found) filesSet.add(f);
  }

  const roles = new Set<string>();
  const dynamicRoleTemplates = new Set<string>();
  const kinds = new Set<string>();
  const chatParts = new Set<string>();
  const composerParts = new Set<string>();
  const features = new Set<string>();
  const locations: Record<string, string[]> = {};

  const sortedFiles = [...filesSet].sort((a, b) => a.localeCompare(b));
  for (const absFile of sortedFiles) {
    const relFile = toPosixRel(rootDir, absFile);
    const source = readFileSync(absFile, "utf8");
    const bag = extractTspAssetsFromSource(source, relFile);

    for (const r of bag.roles) {
      roles.add(r);
      recordLocation(locations, `role:${r}`, relFile);
    }
    for (const t of bag.dynamicRoleTemplates) {
      dynamicRoleTemplates.add(t);
      recordLocation(locations, `template:${t}`, relFile);
    }
    for (const k of bag.kinds) {
      kinds.add(k);
      recordLocation(locations, `kind:${k}`, relFile);
    }
    for (const c of bag.chatParts) {
      chatParts.add(c);
      recordLocation(locations, `chatPart:${c}`, relFile);
    }
    for (const c of bag.composerParts) {
      composerParts.add(c);
      recordLocation(locations, `composerPart:${c}`, relFile);
    }
    for (const f of bag.features) {
      features.add(f);
      recordLocation(locations, `feature:${f}`, relFile);
    }
  }

  return {
    roles: addSorted(roles),
    dynamicRoleTemplates: addSorted(dynamicRoleTemplates),
    kinds: addSorted(kinds),
    chatParts: addSorted(chatParts),
    composerParts: addSorted(composerParts),
    features: addSorted(features),
    fileCount: sortedFiles.length,
    missingPaths,
    locations,
  };
}

/**
 * Extracts the slice from the `{` at `openBraceIdx` to its matching `}`.
 */
function extractBalancedBraceBlock(source: string, openBraceIdx: number): string | null {
  if (source[openBraceIdx] !== "{") return null;
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  for (let i = openBraceIdx; i < source.length; i++) {
    const ch = source[i]!;
    if (inQuote) {
      if (ch === "\\" && i + 1 < source.length) {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === "-" && source[i + 1] === "-") {
      const nl = source.indexOf("\n", i + 2);
      if (nl === -1) break;
      i = nl;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(openBraceIdx + 1, i);
      }
    }
  }
  return null;
}

/**
 * Collects top-level `field: ...` names from inside a Luau table type body.
 */
function extractTopLevelLuauFields(body: string): string[] {
  const fields = new Set<string>();
  let braceDepth = 0;
  let parenDepth = 0;
  let inQuote: '"' | "'" | null = null;
  let expectingField = true;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (inQuote) {
      if (ch === "\\" && i + 1 < body.length) {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      expectingField = false;
      continue;
    }
    if (ch === "-" && body[i + 1] === "-") {
      const nl = body.indexOf("\n", i + 2);
      if (nl === -1) break;
      i = nl;
      if (braceDepth === 0 && parenDepth === 0) expectingField = true;
      continue;
    }
    if (ch === "\n" || ch === "," || ch === ";") {
      if (braceDepth === 0 && parenDepth === 0) expectingField = true;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      continue;
    }
    if (expectingField && braceDepth === 0 && parenDepth === 0) {
      const rest = body.slice(i);
      const m = /^([a-z_][a-z0-9_]*)\s*:/.exec(rest);
      expectingField = false;
      if (m?.[1]) {
        fields.add(m[1]);
        i += m[0].length - 1;
        continue;
      }
    }
    if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
  }
  return addSorted(fields);
}

/**
 * Parses `tern.d.luau` for `tern.ui.*` builders, `BlockDef` fields/features, and `UiEvent` fields.
 */
export function extractTernLuauInventory(source: string): TernLuauInventory {
  const uiMatch = /\bui\s*:\s*(?:UiMounts\s*&\s*)?\{/.exec(source);
  const uiBody = uiMatch
    ? extractBalancedBraceBlock(source, uiMatch.index + uiMatch[0].length - 1)
    : null;
  const uiBuilders = uiBody ? extractTopLevelLuauFields(uiBody) : [];

  const blockDefMatch = /\bexport\s+type\s+BlockDef(?:<[^>]*>)?\s*=\s*\{/.exec(source);
  const blockDefBody = blockDefMatch
    ? extractBalancedBraceBlock(source, blockDefMatch.index + blockDefMatch[0].length - 1)
    : null;
  const blockDefFields = blockDefBody ? extractTopLevelLuauFields(blockDefBody) : [];

  const blockDefFeaturesSet = new Set<string>();
  if (blockDefBody) {
    const featMatch = /\bfeatures\s*:\s*\{([^}]+)\}/.exec(blockDefBody);
    if (featMatch?.[1]) {
      extractQuotedLowerTokens(featMatch[1], blockDefFeaturesSet);
    }
  }

  const uiEventMatch = /\bexport\s+type\s+UiEvent\s*=\s*\{/.exec(source);
  const uiEventBody = uiEventMatch
    ? extractBalancedBraceBlock(source, uiEventMatch.index + uiEventMatch[0].length - 1)
    : null;
  const uiEventFields = uiEventBody ? extractTopLevelLuauFields(uiEventBody) : [];

  return {
    uiBuilders,
    blockDefFields,
    blockDefFeatures: addSorted(blockDefFeaturesSet),
    uiEventFields,
  };
}

function diffStringSets(localArr: string[], upstreamArr: string[]): LuauSectionDiff {
  const localSet = new Set(localArr);
  const upstreamSet = new Set(upstreamArr);
  return {
    added: upstreamArr.filter((x) => !localSet.has(x)),
    removed: localArr.filter((x) => !upstreamSet.has(x)),
  };
}

/**
 * Diffs local `tern.d.luau` API inventory against upstream `tern-sdk/plugins/tern.d.luau`.
 */
export function diffTernLuau(
  localInv: TernLuauInventory | null,
  upstreamInv: TernLuauInventory | null,
): TernLuauDiff {
  if (!localInv || !upstreamInv) {
    const empty = (): LuauSectionDiff => ({ added: [], removed: [] });
    return {
      available: false,
      uiBuilders: empty(),
      blockDefFields: empty(),
      blockDefFeatures: empty(),
      uiEventFields: empty(),
    };
  }
  return {
    available: true,
    uiBuilders: diffStringSets(localInv.uiBuilders, upstreamInv.uiBuilders),
    blockDefFields: diffStringSets(localInv.blockDefFields, upstreamInv.blockDefFields),
    blockDefFeatures: diffStringSets(localInv.blockDefFeatures, upstreamInv.blockDefFeatures),
    uiEventFields: diffStringSets(localInv.uiEventFields, upstreamInv.uiEventFields),
  };
}

/**
 * Computes TSP role, kind, part, and feature differences between local and upstream inventories.
 */
export function computeAssetDiff(
  local: TspAssetInventory,
  upstream: TspAssetInventory,
  opts: {
    dynamicRolePatterns?: DynamicRolePattern[];
    ignoredRoles?: IgnoredEntry[];
    ignoredKinds?: IgnoredEntry[];
  } = {},
): AssetDiffResult {
  const compiledPatterns: RegExp[] = [];
  for (const entry of opts.dynamicRolePatterns ?? []) {
    try {
      compiledPatterns.push(new RegExp(entry.pattern));
    } catch {
      // Ignore malformed pattern rather than aborting check
    }
  }

  const ignoredRolesMap = new Map((opts.ignoredRoles ?? []).map((e) => [e.name, e]));
  const ignoredKindsMap = new Map((opts.ignoredKinds ?? []).map((e) => [e.name, e]));

  const localRoles = new Set(local.roles);
  const upstreamRoles = new Set(upstream.roles);
  const upstreamOnlyRoles: string[] = [];
  const ignoredUpstreamRoles: IgnoredEntry[] = [];

  for (const role of upstream.roles) {
    if (localRoles.has(role)) continue;
    if (compiledPatterns.some((re) => re.test(role))) continue;
    const ignored = ignoredRolesMap.get(role);
    if (ignored) {
      ignoredUpstreamRoles.push(ignored);
      continue;
    }
    upstreamOnlyRoles.push(role);
  }
  const localOnlyRoles = local.roles.filter((r) => !upstreamRoles.has(r));

  const localKinds = new Set(local.kinds);
  const upstreamKinds = new Set(upstream.kinds);
  const upstreamOnlyKinds: string[] = [];
  const ignoredUpstreamKinds: IgnoredEntry[] = [];

  for (const kind of upstream.kinds) {
    if (localKinds.has(kind)) continue;
    const ignored = ignoredKindsMap.get(kind);
    if (ignored) {
      ignoredUpstreamKinds.push(ignored);
      continue;
    }
    upstreamOnlyKinds.push(kind);
  }
  const localOnlyKinds = local.kinds.filter((k) => !upstreamKinds.has(k));

  const localChat = new Set(local.chatParts);
  const localComposer = new Set(local.composerParts);
  const localFeatures = new Set(local.features);

  return {
    upstreamOnlyRoles,
    ignoredUpstreamRoles,
    localOnlyRoles,
    upstreamOnlyKinds,
    ignoredUpstreamKinds,
    localOnlyKinds,
    upstreamOnlyChatParts: upstream.chatParts.filter((c) => !localChat.has(c)),
    upstreamOnlyComposerParts: upstream.composerParts.filter((c) => !localComposer.has(c)),
    upstreamOnlyFeatures: upstream.features.filter((f) => !localFeatures.has(f)),
  };
}

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Executes a git command synchronously without mutating external checkouts.
 */
export function runGit(args: string[], cwd?: string): GitResult {
  const res = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    ok: res.exitCode === 0,
    stdout: Buffer.from(res.stdout).toString("utf8").trim(),
    stderr: Buffer.from(res.stderr).toString("utf8").trim(),
    exitCode: res.exitCode,
  };
}

function configureSparseCheckout(repoDir: string, sparsePaths: string[]): GitResult {
  if (sparsePaths.length === 0) return { ok: true, stdout: "", stderr: "", exitCode: 0 };
  const initRes = runGit(["sparse-checkout", "init", "--cone"], repoDir);
  if (!initRes.ok) return initRes;
  return runGit(["sparse-checkout", "set", ...sparsePaths], repoDir);
}

/**
 * Resolves either a read-only user checkout (`overrideDir`) or a managed sparse cache.
 */
export function ensureUpstreamRepo(
  key: UpstreamKey,
  cfg: UpstreamConfig,
  opts: { overrideDir?: string; cacheDir: string; noFetch: boolean },
): { repoDir: string; managed: boolean; available: boolean; headSha: string | null; error?: string } {
  if (opts.overrideDir) {
    const absDir = resolve(opts.overrideDir);
    if (!existsSync(absDir)) {
      return {
        repoDir: absDir,
        managed: false,
        available: false,
        headSha: null,
        error: `Override directory does not exist: ${absDir}`,
      };
    }
    const rev = runGit(["rev-parse", "HEAD"], absDir);
    if (!rev.ok) {
      return {
        repoDir: absDir,
        managed: false,
        available: false,
        headSha: null,
        error: rev.stderr || `Not a git repository: ${absDir}`,
      };
    }
    return { repoDir: absDir, managed: false, available: true, headSha: rev.stdout };
  }

  const repoDir = join(opts.cacheDir, key);
  if (opts.noFetch) {
    if (!existsSync(repoDir)) {
      return {
        repoDir,
        managed: true,
        available: false,
        headSha: null,
        error: "Not cached locally (rerun without --no-fetch or pass --omp-dir / --tern-sdk-dir)",
      };
    }
    const rev = runGit(["rev-parse", "HEAD"], repoDir);
    if (!rev.ok) {
      return {
        repoDir,
        managed: true,
        available: false,
        headSha: null,
        error: rev.stderr || "Cached git repo is unreadable",
      };
    }
    return { repoDir, managed: true, available: true, headSha: rev.stdout };
  }

  if (!existsSync(join(repoDir, ".git"))) {
    mkdirSync(dirname(repoDir), { recursive: true });
    let cloneRes = runGit([
      "clone",
      "--filter=blob:none",
      "--no-checkout",
      "--single-branch",
      "--branch",
      cfg.branch,
      cfg.repo,
      repoDir,
    ]);
    if (!cloneRes.ok) {
      cloneRes = runGit([
        "clone",
        "--no-checkout",
        "--single-branch",
        "--branch",
        cfg.branch,
        cfg.repo,
        repoDir,
      ]);
    }
    if (!cloneRes.ok) {
      return {
        repoDir,
        managed: true,
        available: false,
        headSha: null,
        error: cloneRes.stderr || `Failed to clone ${cfg.repo}`,
      };
    }
    const sparseRes = configureSparseCheckout(repoDir, cfg.sparsePaths);
    if (!sparseRes.ok) {
      return {
        repoDir,
        managed: true,
        available: false,
        headSha: null,
        error: sparseRes.stderr || "Failed to initialize sparse checkout",
      };
    }
    const coRes = runGit(["checkout", cfg.branch], repoDir);
    if (!coRes.ok) {
      return {
        repoDir,
        managed: true,
        available: false,
        headSha: null,
        error: coRes.stderr || `Failed to checkout ${cfg.branch}`,
      };
    }
  } else {
    const fetchRes = runGit(["fetch", "origin", cfg.branch], repoDir);
    if (!fetchRes.ok) {
      const rev = runGit(["rev-parse", "HEAD"], repoDir);
      return {
        repoDir,
        managed: true,
        available: rev.ok,
        headSha: rev.ok ? rev.stdout : null,
        error: `Fetch failed (${fetchRes.stderr || "network error"}); using cached HEAD`,
      };
    }
    if (cfg.sparsePaths.length > 0) {
      configureSparseCheckout(repoDir, cfg.sparsePaths);
    }
    const resetRes = runGit(["reset", "--hard", `origin/${cfg.branch}`], repoDir);
    if (!resetRes.ok) {
      return {
        repoDir,
        managed: true,
        available: false,
        headSha: null,
        error: resetRes.stderr || `Failed to reset to origin/${cfg.branch}`,
      };
    }
  }

  const headRes = runGit(["rev-parse", "HEAD"], repoDir);
  if (!headRes.ok) {
    return {
      repoDir,
      managed: true,
      available: false,
      headSha: null,
      error: headRes.stderr || "Failed to resolve HEAD",
    };
  }
  return { repoDir, managed: true, available: true, headSha: headRes.stdout };
}

function findSkippedEntry(
  upstream: UpstreamKey,
  sha: string,
  skipped: SkippedCommitEntry[],
): SkippedCommitEntry | undefined {
  return skipped.find((entry) => {
    if (entry.upstream !== upstream) return false;
    const s = entry.sha.trim().toLowerCase();
    const target = sha.toLowerCase();
    if (s === target) return true;
    return s.length >= 7 && (target.startsWith(s) || s.startsWith(target));
  });
}

function parseGitLogLines(stdout: string): CommitSummary[] {
  if (!stdout) return [];
  const commits: CommitSummary[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [sha = "", shortSha = "", date = "", author = "", ...subjectParts] = line.split("\x1f");
    if (!sha) continue;
    commits.push({
      sha,
      shortSha: shortSha || sha.slice(0, 7),
      date,
      author,
      subject: subjectParts.join(" "),
    });
  }
  return commits;
}

/**
 * Collects commits touching `cfg.watchPaths` between `cfg.baselineSha` and `HEAD`.
 */
export function collectUpstreamCommits(
  key: UpstreamKey,
  repoDir: string,
  headSha: string,
  cfg: UpstreamConfig,
  skipped: SkippedCommitEntry[],
  opts: { maxCommits: number; includeFiles: boolean },
): {
  status: UpstreamSyncStatus;
  missingWatchPaths: string[];
  commits: CommitSummary[];
  untriagedCommits: CommitSummary[];
  alreadySkippedCommits: CommitSummary[];
  totalMatchingCommits: number;
  truncated: boolean;
} {
  const existingWatchPaths: string[] = [];
  const missingWatchPaths: string[] = [];
  for (const wp of cfg.watchPaths) {
    const check = runGit(["cat-file", "-e", `HEAD:${wp}`], repoDir);
    if (check.ok) existingWatchPaths.push(wp);
    else missingWatchPaths.push(wp);
  }

  let status: UpstreamSyncStatus = "behind";
  let rangeExpr = "HEAD";
  if (!cfg.baselineSha) {
    status = "uninitialized";
    rangeExpr = "HEAD";
  } else {
    const validBase = runGit(["cat-file", "-e", `${cfg.baselineSha}^{commit}`], repoDir);
    if (!validBase.ok) {
      status = "baseline-not-found";
      rangeExpr = "HEAD";
    } else if (cfg.baselineSha === headSha) {
      return {
        status: "up-to-date",
        missingWatchPaths,
        commits: [],
        untriagedCommits: [],
        alreadySkippedCommits: [],
        totalMatchingCommits: 0,
        truncated: false,
      };
    } else {
      status = "behind";
      rangeExpr = `${cfg.baselineSha}..HEAD`;
    }
  }

  const pathArgs = existingWatchPaths.length > 0 ? ["--", ...existingWatchPaths] : [];
  const countRes = runGit(["rev-list", "--count", "--no-merges", rangeExpr, ...pathArgs], repoDir);
  const totalMatchingCommits = countRes.ok ? Number.parseInt(countRes.stdout, 10) || 0 : 0;

  const logRes = runGit(
    [
      "log",
      "--no-merges",
      "-n",
      String(opts.maxCommits),
      "--format=%H%x1f%h%x1f%cs%x1f%an%x1f%s",
      rangeExpr,
      ...pathArgs,
    ],
    repoDir,
  );
  const commits = logRes.ok ? parseGitLogLines(logRes.stdout) : [];

  if (opts.includeFiles) {
    for (const commit of commits) {
      const filesRes = runGit(
        ["diff-tree", "--no-commit-id", "--name-only", "-r", commit.sha, ...pathArgs],
        repoDir,
      );
      if (filesRes.ok && filesRes.stdout) {
        commit.files = filesRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 10);
      }
    }
  }

  const untriagedCommits: CommitSummary[] = [];
  const alreadySkippedCommits: CommitSummary[] = [];
  for (const commit of commits) {
    const sk = findSkippedEntry(key, commit.sha, skipped);
    if (sk) {
      commit.skipped = sk;
      alreadySkippedCommits.push(commit);
    } else {
      untriagedCommits.push(commit);
    }
  }

  return {
    status,
    missingWatchPaths,
    commits,
    untriagedCommits,
    alreadySkippedCommits,
    totalMatchingCommits: Math.max(totalMatchingCommits, commits.length),
    truncated: totalMatchingCommits > commits.length,
  };
}

function hasAssetDiff(diff: AssetDiffResult | null): boolean {
  if (!diff) return false;
  return (
    diff.upstreamOnlyRoles.length > 0 ||
    diff.upstreamOnlyKinds.length > 0 ||
    diff.upstreamOnlyChatParts.length > 0 ||
    diff.upstreamOnlyComposerParts.length > 0 ||
    diff.upstreamOnlyFeatures.length > 0
  );
}

function hasLuauDiff(diff: TernLuauDiff): boolean {
  if (!diff.available) return false;
  return (
    diff.uiBuilders.added.length > 0 ||
    diff.uiBuilders.removed.length > 0 ||
    diff.blockDefFields.added.length > 0 ||
    diff.blockDefFields.removed.length > 0 ||
    diff.blockDefFeatures.added.length > 0 ||
    diff.blockDefFeatures.removed.length > 0 ||
    diff.uiEventFields.added.length > 0 ||
    diff.uiEventFields.removed.length > 0
  );
}

/**
 * Runs a complete parity audit between the local workspace, cached/local upstreams, and `tern.d.luau`.
 */
export function runParityCheck(opts: {
  rootDir: string;
  configPath: string;
  ompDir?: string;
  ternSdkDir?: string;
  cacheDir: string;
  noFetch: boolean;
  maxCommits: number;
  includeFiles: boolean;
}): ParityReport {
  const cfg = readParityConfig(opts.configPath);
  const localInv = scanDirectoryAssets(opts.rootDir, cfg.local.scanPaths);

  const ternLuauAbs = resolve(opts.rootDir, cfg.local.ternLuauPath);
  const ternLuauExists = existsSync(ternLuauAbs);
  const ternLuauSha256 = computeFileSha256(ternLuauAbs);
  const ternLuauChanged =
    cfg.local.ternLuauSha256 !== null &&
    ternLuauSha256 !== null &&
    cfg.local.ternLuauSha256 !== ternLuauSha256;
  const localLuauInv = ternLuauExists
    ? extractTernLuauInventory(readFileSync(ternLuauAbs, "utf8"))
    : null;

  const inspectUpstream = (key: UpstreamKey, overrideDir?: string): UpstreamCheckResult => {
    const uCfg = cfg.upstreams[key];
    const repoState = ensureUpstreamRepo(key, uCfg, {
      overrideDir,
      cacheDir: opts.cacheDir,
      noFetch: opts.noFetch,
    });

    if (!repoState.available || !repoState.headSha) {
      return {
        key,
        repoDir: repoState.repoDir,
        managed: repoState.managed,
        available: false,
        error: repoState.error,
        branch: uCfg.branch,
        baselineSha: uCfg.baselineSha,
        headSha: null,
        status: "offline",
        missingWatchPaths: [],
        commits: [],
        untriagedCommits: [],
        alreadySkippedCommits: [],
        totalMatchingCommits: 0,
        truncated: false,
        inventory: null,
        ternLuauInventory: null,
      };
    }

    const commitInfo = collectUpstreamCommits(
      key,
      repoState.repoDir,
      repoState.headSha,
      uCfg,
      cfg.skippedCommits,
      { maxCommits: opts.maxCommits, includeFiles: opts.includeFiles },
    );
    const inv = scanDirectoryAssets(repoState.repoDir, uCfg.scanPaths);

    let upstreamLuauInv: TernLuauInventory | null = null;
    if (key === "ternSdk") {
      const sdkLuauPath = join(repoState.repoDir, "plugins", "tern.d.luau");
      if (existsSync(sdkLuauPath)) {
        upstreamLuauInv = extractTernLuauInventory(readFileSync(sdkLuauPath, "utf8"));
      }
    }

    return {
      key,
      repoDir: repoState.repoDir,
      managed: repoState.managed,
      available: true,
      ...(repoState.error ? { error: repoState.error } : {}),
      branch: uCfg.branch,
      baselineSha: uCfg.baselineSha,
      headSha: repoState.headSha,
      status: commitInfo.status,
      missingWatchPaths: commitInfo.missingWatchPaths,
      commits: commitInfo.commits,
      untriagedCommits: commitInfo.untriagedCommits,
      alreadySkippedCommits: commitInfo.alreadySkippedCommits,
      totalMatchingCommits: commitInfo.totalMatchingCommits,
      truncated: commitInfo.truncated,
      inventory: inv,
      ternLuauInventory: upstreamLuauInv,
    };
  };

  const ompRes = inspectUpstream("omp", opts.ompDir);
  const ternSdkRes = inspectUpstream("ternSdk", opts.ternSdkDir);

  const ompDiff = ompRes.inventory
    ? computeAssetDiff(localInv, ompRes.inventory, {
        dynamicRolePatterns: cfg.local.dynamicRolePatterns,
        ignoredRoles: cfg.ignoredRoles,
        ignoredKinds: cfg.ignoredKinds,
      })
    : null;

  const sdkDiffRaw = ternSdkRes.inventory
    ? computeAssetDiff(localInv, ternSdkRes.inventory, {
        dynamicRolePatterns: cfg.local.dynamicRolePatterns,
        ignoredRoles: cfg.ignoredRoles,
        ignoredKinds: cfg.ignoredKinds,
      })
    : null;

  const ternSdkKindsAndFeatures = sdkDiffRaw
    ? {
        upstreamOnlyKinds: sdkDiffRaw.upstreamOnlyKinds,
        ignoredUpstreamKinds: sdkDiffRaw.ignoredUpstreamKinds,
        upstreamOnlyFeatures: sdkDiffRaw.upstreamOnlyFeatures,
      }
    : null;

  const ternLuauDiff = diffTernLuau(localLuauInv, ternSdkRes.ternLuauInventory);

  const anyDrift =
    ompRes.untriagedCommits.length > 0 ||
    ternSdkRes.untriagedCommits.length > 0 ||
    ompRes.missingWatchPaths.length > 0 ||
    ternSdkRes.missingWatchPaths.length > 0 ||
    (ompRes.inventory?.missingPaths.length ?? 0) > 0 ||
    (ternSdkRes.inventory?.missingPaths.length ?? 0) > 0 ||
    hasAssetDiff(ompDiff) ||
    (ternSdkKindsAndFeatures
      ? ternSdkKindsAndFeatures.upstreamOnlyKinds.length > 0 ||
        ternSdkKindsAndFeatures.upstreamOnlyFeatures.length > 0
      : false) ||
    hasLuauDiff(ternLuauDiff) ||
    ternLuauChanged;

  const bothOffline = !ompRes.available && !ternSdkRes.available;
  const anyOffline = !ompRes.available || !ternSdkRes.available;
  const anyUninitialized =
    (ompRes.available && ompRes.status === "uninitialized") ||
    (ternSdkRes.available && ternSdkRes.status === "uninitialized") ||
    (ternLuauExists && cfg.local.ternLuauSha256 === null);

  let status: ParityStatus = "UP_TO_DATE";
  if (anyDrift) {
    status = bothOffline || (anyOffline && anyUninitialized) ? "PARTIAL_OFFLINE" : "DRIFT_DETECTED";
  } else if (anyOffline) {
    status = "PARTIAL_OFFLINE";
  } else if (anyUninitialized) {
    status = "UNINITIALIZED";
  }

  return {
    generatedAt: new Date().toISOString(),
    configPath: opts.configPath,
    status,
    local: {
      inventory: localInv,
      ternLuauPath: cfg.local.ternLuauPath,
      ternLuauExists,
      ternLuauSha256,
      baselineTernLuauSha256: cfg.local.ternLuauSha256,
      ternLuauChanged,
      ternLuauInventory: localLuauInv,
    },
    upstreams: {
      omp: ompRes,
      ternSdk: ternSdkRes,
    },
    diffs: {
      omp: ompDiff,
      ternSdkKindsAndFeatures,
      ternLuau: ternLuauDiff,
    },
    deviations: cfg.deviations,
  };
}

function fmtShort(sha: string | null): string {
  return sha ? sha.slice(0, 7) : "unset";
}

function formatUpstreamMarkdown(res: UpstreamCheckResult): string[] {
  const lines: string[] = [];
  lines.push(`### ${res.key} (${res.branch})`);
  lines.push(
    `- Repo: \`${res.repoDir}\` (${res.managed ? "managed cache" : "user checkout, read-only"})`,
  );
  lines.push(
    `- Baseline: \`${fmtShort(res.baselineSha)}\` -> HEAD: \`${fmtShort(res.headSha)}\` | Status: \`${res.status}\``,
  );
  if (res.error) lines.push(`- Note: ${res.error}`);
  if (res.missingWatchPaths.length > 0) {
    lines.push(`- Missing watchPaths: ${res.missingWatchPaths.map((p) => `\`${p}\``).join(", ")}`);
  }
  if (res.inventory && res.inventory.missingPaths.length > 0) {
    lines.push(
      `- Missing scanPaths: ${res.inventory.missingPaths.map((p) => `\`${p}\``).join(", ")}`,
    );
  }
  if (res.untriagedCommits.length > 0) {
    lines.push(
      `- Untriaged watched commits (${res.untriagedCommits.length}${res.truncated ? ` of ${res.totalMatchingCommits}` : ""}):`,
    );
    for (const c of res.untriagedCommits) {
      const filesSuffix = c.files && c.files.length > 0 ? ` [${c.files.join(", ")}]` : "";
      lines.push(`  - \`${c.shortSha}\` (${c.date}) ${c.subject}${filesSuffix}`);
    }
  } else if (res.available) {
    lines.push("- Untriaged watched commits: 0");
  }
  if (res.alreadySkippedCommits.length > 0) {
    lines.push(`- Previously triaged/skipped commits in range: ${res.alreadySkippedCommits.length}`);
  }
  return lines;
}

/**
 * Formats a compact Markdown parity report for human and agent consumption.
 */
export function formatMarkdownReport(report: ParityReport): string {
  const lines: string[] = [];
  lines.push(`# OMP / Tern TSP Parity Report — ${report.status}`);
  lines.push("");
  lines.push(`- Generated: ${report.generatedAt}`);
  lines.push(`- Config: \`${report.configPath}\``);
  lines.push(
    `- Local inventory (${report.local.inventory.fileCount} files): ${report.local.inventory.roles.length} roles, ${report.local.inventory.kinds.length} kinds, ${report.local.inventory.chatParts.length} chatParts, ${report.local.inventory.composerParts.length} composerParts, ${report.local.inventory.features.length} features`,
  );
  lines.push(
    `- Local \`${report.local.ternLuauPath}\`: ${
      report.local.ternLuauExists
        ? `present (sha256 \`${report.local.ternLuauSha256?.slice(0, 12)}\`, baseline \`${report.local.baselineTernLuauSha256?.slice(0, 12) ?? "unset"}\`${report.local.ternLuauChanged ? ", CHANGED" : ""})`
        : "missing"
    }`,
  );
  lines.push("");

  lines.push("## Upstreams");
  lines.push("");
  lines.push(...formatUpstreamMarkdown(report.upstreams.omp));
  lines.push("");
  lines.push(...formatUpstreamMarkdown(report.upstreams.ternSdk));
  lines.push("");

  lines.push("## Static Asset Diff");
  lines.push("");
  const ompDiff = report.diffs.omp;
  if (ompDiff) {
    const locFor = (prefix: string, name: string): string => {
      const locs = report.upstreams.omp.inventory?.locations[`${prefix}:${name}`];
      return locs && locs.length > 0 ? ` (${locs.join(", ")})` : "";
    };
    lines.push(
      `- **omp-only \`omp.*\` roles (${ompDiff.upstreamOnlyRoles.length})**: ${
        ompDiff.upstreamOnlyRoles.length > 0
          ? ompDiff.upstreamOnlyRoles.map((r) => `\`${r}\`${locFor("role", r)}`).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **omp-only TSP kinds (${ompDiff.upstreamOnlyKinds.length})**: ${
        ompDiff.upstreamOnlyKinds.length > 0
          ? ompDiff.upstreamOnlyKinds.map((k) => `\`${k}\`${locFor("kind", k)}`).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **omp-only chatParts (${ompDiff.upstreamOnlyChatParts.length})**: ${
        ompDiff.upstreamOnlyChatParts.length > 0
          ? ompDiff.upstreamOnlyChatParts.map((p) => `\`${p}\``).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **omp-only composerParts (${ompDiff.upstreamOnlyComposerParts.length})**: ${
        ompDiff.upstreamOnlyComposerParts.length > 0
          ? ompDiff.upstreamOnlyComposerParts.map((p) => `\`${p}\``).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **omp-only features (${ompDiff.upstreamOnlyFeatures.length})**: ${
        ompDiff.upstreamOnlyFeatures.length > 0
          ? ompDiff.upstreamOnlyFeatures.map((f) => `\`${f}\``).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **local-only \`omp.*\` roles (${ompDiff.localOnlyRoles.length})**: ${
        ompDiff.localOnlyRoles.length > 0
          ? ompDiff.localOnlyRoles.map((r) => `\`${r}\``).join(", ")
          : "none"
      }`,
    );
  } else {
    lines.push("- `omp` static asset diff unavailable (upstream offline).");
  }

  const sdkDiff = report.diffs.ternSdkKindsAndFeatures;
  if (sdkDiff) {
    lines.push(
      `- **tern-sdk-only TSP kinds (${sdkDiff.upstreamOnlyKinds.length})**: ${
        sdkDiff.upstreamOnlyKinds.length > 0
          ? sdkDiff.upstreamOnlyKinds.map((k) => `\`${k}\``).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **tern-sdk-only features (${sdkDiff.upstreamOnlyFeatures.length})**: ${
        sdkDiff.upstreamOnlyFeatures.length > 0
          ? sdkDiff.upstreamOnlyFeatures.map((f) => `\`${f}\``).join(", ")
          : "none"
      }`,
    );
  } else {
    lines.push("- `ternSdk` static asset diff unavailable (upstream offline).");
  }

  lines.push("");
  lines.push("## `tern.d.luau` API Diff");
  lines.push("");
  const luau = report.diffs.ternLuau;
  if (luau.available) {
    const fmtSection = (label: string, s: LuauSectionDiff): string =>
      `- **${label}**: +[${s.added.join(", ") || "none"}] / -[${s.removed.join(", ") || "none"}]`;
    lines.push(fmtSection("tern.ui builders", luau.uiBuilders));
    lines.push(fmtSection("BlockDef fields", luau.blockDefFields));
    lines.push(fmtSection("BlockDef features", luau.blockDefFeatures));
    lines.push(fmtSection("UiEvent fields", luau.uiEventFields));
  } else {
    lines.push("- `tern.d.luau` diff unavailable (local or `tern-sdk/plugins/tern.d.luau` missing).");
  }

  lines.push("");
  return lines.join("\n");
}

function parseColonTuple(raw: string, partsCount: 2 | 3): string[] | null {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < partsCount - 1; i++) {
    const idx = raw.indexOf(":", start);
    if (idx === -1) return null;
    parts.push(raw.slice(start, idx).trim());
    start = idx + 1;
  }
  parts.push(raw.slice(start).trim());
  if (parts.some((p) => p.length === 0)) return null;
  return parts;
}

function resolveUpstreamHeadSha(
  key: UpstreamKey,
  cfg: ParityConfig,
  opts: { overrideDir?: string; cacheDir: string },
): string {
  const targetDir = opts.overrideDir ? resolve(opts.overrideDir) : join(opts.cacheDir, key);
  if (!existsSync(targetDir)) {
    throw new Error(`Cannot resolve head SHA for ${key}: ${targetDir} does not exist`);
  }
  const rev = runGit(["rev-parse", "HEAD"], targetDir);
  if (!rev.ok || !rev.stdout) {
    throw new Error(`Cannot resolve HEAD in ${targetDir}: ${rev.stderr}`);
  }
  return rev.stdout;
}

function resolveCommitSubject(repoDir: string | null, sha: string): string {
  if (!repoDir || !existsSync(repoDir)) return "";
  const res = runGit(["log", "-1", "--format=%s", sha], repoDir);
  return res.ok ? res.stdout : "";
}

export interface UpdateBaselineOptions {
  rootDir: string;
  configPath: string;
  cacheDir: string;
  ompDir?: string;
  ternSdkDir?: string;
  ompSha?: string;
  ternSdkSha?: string;
  fromCache?: boolean;
  refreshTernLuau?: boolean;
  skips?: string[];
  ignoreRoles?: string[];
  ignoreKinds?: string[];
}

/**
 * Updates `docs/omp-parity.json` baselines, triaged skip records, and ignored sets atomically.
 */
export function runParityUpdate(opts: UpdateBaselineOptions): {
  config: ParityConfig;
  changes: string[];
} {
  const cfg = readParityConfig(opts.configPath);
  const changes: string[] = [];
  const nowIso = new Date().toISOString();

  const applyUpstreamSha = (key: UpstreamKey, explicitSha?: string) => {
    const overrideDir = key === "omp" ? opts.ompDir : opts.ternSdkDir;
    const rawSha = explicitSha ?? (opts.fromCache ? "head" : undefined);
    if (!rawSha) return;
    const resolvedSha =
      rawSha.toLowerCase() === "head"
        ? resolveUpstreamHeadSha(key, cfg, { overrideDir, cacheDir: opts.cacheDir })
        : rawSha;
    if (cfg.upstreams[key].baselineSha !== resolvedSha) {
      cfg.upstreams[key].baselineSha = resolvedSha;
      changes.push(`${key}.baselineSha -> ${resolvedSha.slice(0, 12)}`);
    }
  };

  applyUpstreamSha("omp", opts.ompSha);
  applyUpstreamSha("ternSdk", opts.ternSdkSha);

  if (opts.refreshTernLuau) {
    const luauPath = resolve(opts.rootDir, cfg.local.ternLuauPath);
    const sha256 = computeFileSha256(luauPath);
    if (!sha256) {
      throw new Error(`Cannot refresh tern.d.luau hash: file missing at ${luauPath}`);
    }
    if (cfg.local.ternLuauSha256 !== sha256) {
      cfg.local.ternLuauSha256 = sha256;
      changes.push(`local.ternLuauSha256 -> ${sha256.slice(0, 12)}`);
    }
  }

  for (const rawSkip of opts.skips ?? []) {
    const parts = parseColonTuple(rawSkip, 3);
    if (!parts) {
      throw new Error(`Invalid --skip format "${rawSkip}". Expected <omp|ternSdk>:<sha>:<reason>.`);
    }
    const [upstreamRaw, sha, reason] = parts as [string, string, string];
    if (upstreamRaw !== "omp" && upstreamRaw !== "ternSdk") {
      throw new Error(`Invalid upstream "${upstreamRaw}" in --skip. Expected "omp" or "ternSdk".`);
    }
    const repoDir =
      upstreamRaw === "omp"
        ? opts.ompDir
          ? resolve(opts.ompDir)
          : join(opts.cacheDir, "omp")
        : opts.ternSdkDir
          ? resolve(opts.ternSdkDir)
          : join(opts.cacheDir, "ternSdk");
    const subject = resolveCommitSubject(repoDir, sha);
    const existingIdx = cfg.skippedCommits.findIndex(
      (s) => s.upstream === upstreamRaw && s.sha === sha,
    );
    const entry: SkippedCommitEntry = {
      upstream: upstreamRaw,
      sha,
      subject,
      reason,
      triagedAt: nowIso,
    };
    if (existingIdx >= 0) {
      cfg.skippedCommits[existingIdx] = entry;
    } else {
      cfg.skippedCommits.push(entry);
    }
    changes.push(`skippedCommits += ${upstreamRaw}:${sha.slice(0, 7)}`);
  }

  const upsertIgnored = (list: IgnoredEntry[], label: string, rawValues: string[]) => {
    for (const raw of rawValues) {
      const parts = parseColonTuple(raw, 2);
      if (!parts) {
        throw new Error(`Invalid ${label} format "${raw}". Expected <name>:<reason>.`);
      }
      const [name, reason] = parts as [string, string];
      const idx = list.findIndex((item) => item.name === name);
      if (idx >= 0) list[idx] = { name, reason };
      else list.push({ name, reason });
      changes.push(`${label} += ${name}`);
    }
  };

  upsertIgnored(cfg.ignoredRoles, "ignoredRoles", opts.ignoreRoles ?? []);
  upsertIgnored(cfg.ignoredKinds, "ignoredKinds", opts.ignoreKinds ?? []);

  cfg.updatedAt = nowIso;
  writeParityConfig(opts.configPath, cfg);
  return { config: cfg, changes };
}

function printHelp(): void {
  process.stdout.write(
    [
      "omp-parity — Deterministic OMP / Tern TSP UI drift checker",
      "",
      "Usage:",
      "  bun run scripts/omp-parity.ts check [options]",
      "  bun run scripts/omp-parity.ts update [options]",
      "  bun run scripts/omp-parity.ts inventory [--json] [--config <path>] [--root <path>]",
      "",
      "Check options:",
      "  --omp-dir <path>         Read-only local oh-my-pi checkout (skips cache clone/fetch)",
      "  --tern-sdk-dir <path>    Read-only local tern-sdk checkout (skips cache clone/fetch)",
      "  --cache-dir <path>       Upstream sparse cache directory",
      "  --no-fetch               Do not fetch remotes; inspect existing cache or override dirs",
      "  --max-commits <n>        Max commits per upstream (default: 40)",
      "  --files                  Include changed watched file paths per commit",
      "  --json                   Emit machine-readable JSON report",
      "  --out <path>             Write report to a file in addition to stdout",
      "  --exit-code              Exit with code 2 when DRIFT_DETECTED or UNINITIALIZED",
      "  --root <path>            Local workspace root directory (default: repo root)",
      "  --config <path>          Parity config path (default: docs/omp-parity.json)",
      "",
      "Update options:",
      "  --omp-sha <sha|head>     Set upstreams.omp.baselineSha ('head' reads cache/override HEAD)",
      "  --tern-sdk-sha <sha|head> Set upstreams.ternSdk.baselineSha",
      "  --from-cache             Set both upstream baselineShas from cache/override HEAD",
      "  --refresh-tern-luau      Recompute local.ternLuauSha256 from tern.d.luau",
      "  --skip <omp|ternSdk>:<sha>:<reason>  Record triaged skipped commit (repeatable)",
      "  --ignore-role <role>:<reason>        Record ignored upstream role (repeatable)",
      "  --ignore-kind <kind>:<reason>        Record ignored upstream kind (repeatable)",
      "  --omp-dir <path>         Local oh-my-pi checkout for resolving 'head'",
      "  --tern-sdk-dir <path>    Local tern-sdk checkout for resolving 'head'",
      "  --cache-dir <path>       Upstream sparse cache directory",
      "  --root <path>            Local workspace root directory (default: repo root)",
      "  --config <path>          Parity config path (default: docs/omp-parity.json)",
      "",
    ].join("\n"),
  );
}

interface ParsedCli {
  command: "check" | "update" | "inventory" | "help";
  rootDir: string;
  configPath: string;
  cacheDir: string;
  ompDir?: string;
  ternSdkDir?: string;
  noFetch: boolean;
  maxCommits: number;
  includeFiles: boolean;
  json: boolean;
  outPath?: string;
  exitCode: boolean;
  ompSha?: string;
  ternSdkSha?: string;
  fromCache: boolean;
  refreshTernLuau: boolean;
  skips: string[];
  ignoreRoles: string[];
  ignoreKinds: string[];
}

function parseCliArgs(argv: string[], defaultRootDir: string): ParsedCli {
  let command: ParsedCli["command"] = "check";
  let idx = 0;
  const first = argv[0];
  if (first === "check" || first === "update" || first === "inventory") {
    command = first;
    idx = 1;
  } else if (first === "-h" || first === "--help" || first === "help") {
    command = "help";
    idx = 1;
  }

  let rootDir = defaultRootDir;
  let rawConfig: string | undefined;

  const parsed: ParsedCli = {
    command,
    rootDir,
    configPath: resolve(rootDir, DEFAULT_CONFIG_REL),
    cacheDir: resolveDefaultCacheDir(),
    noFetch: false,
    maxCommits: 40,
    includeFiles: false,
    json: false,
    exitCode: false,
    fromCache: false,
    refreshTernLuau: false,
    skips: [],
    ignoreRoles: [],
    ignoreKinds: [],
  };

  const requireVal = (flag: string): string => {
    const val = argv[++idx];
    if (!val) throw new Error(`Missing value for ${flag}`);
    return val;
  };

  for (; idx < argv.length; idx++) {
    const arg = argv[idx]!;
    if (arg === "-h" || arg === "--help") {
      parsed.command = "help";
    } else if (arg === "--root") {
      rootDir = resolve(requireVal(arg));
    } else if (arg === "--config") {
      rawConfig = requireVal(arg);
    } else if (arg === "--cache-dir") {
      parsed.cacheDir = resolve(requireVal(arg));
    } else if (arg === "--omp-dir") {
      parsed.ompDir = requireVal(arg);
    } else if (arg === "--tern-sdk-dir") {
      parsed.ternSdkDir = requireVal(arg);
    } else if (arg === "--no-fetch") {
      parsed.noFetch = true;
    } else if (arg === "--max-commits") {
      const n = Number.parseInt(requireVal(arg), 10);
      if (!Number.isFinite(n) || n < 1) throw new Error(`Invalid --max-commits value`);
      parsed.maxCommits = n;
    } else if (arg === "--files") {
      parsed.includeFiles = true;
    } else if (arg === "--json") {
      parsed.json = true;
    } else if (arg === "--out") {
      parsed.outPath = resolve(requireVal(arg));
    } else if (arg === "--exit-code") {
      parsed.exitCode = true;
    } else if (arg === "--omp-sha") {
      parsed.ompSha = requireVal(arg);
    } else if (arg === "--tern-sdk-sha") {
      parsed.ternSdkSha = requireVal(arg);
    } else if (arg === "--from-cache") {
      parsed.fromCache = true;
    } else if (arg === "--refresh-tern-luau") {
      parsed.refreshTernLuau = true;
    } else if (arg === "--skip") {
      parsed.skips.push(requireVal(arg));
    } else if (arg === "--ignore-role") {
      parsed.ignoreRoles.push(requireVal(arg));
    } else if (arg === "--ignore-kind") {
      parsed.ignoreKinds.push(requireVal(arg));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  parsed.rootDir = rootDir;
  parsed.configPath = rawConfig ? resolve(rootDir, rawConfig) : resolve(rootDir, DEFAULT_CONFIG_REL);
  return parsed;
}

function main(): number {
  const defaultRootDir = resolve(import.meta.dir, "..");
  let cli: ParsedCli;
  try {
    cli = parseCliArgs(process.argv.slice(2), defaultRootDir);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  if (cli.command === "help") {
    printHelp();
    return 0;
  }

  if (cli.command === "inventory") {
    const cfg = readParityConfig(cli.configPath);
    const inv = scanDirectoryAssets(cli.rootDir, cfg.local.scanPaths);
    const luauPath = resolve(cli.rootDir, cfg.local.ternLuauPath);
    const luauSha = computeFileSha256(luauPath);
    const luauInv = existsSync(luauPath)
      ? extractTernLuauInventory(readFileSync(luauPath, "utf8"))
      : null;
    if (cli.json) {
      process.stdout.write(
        `${JSON.stringify(
          { inventory: inv, ternLuauSha256: luauSha, ternLuau: luauInv },
          null,
          2,
        )}\n`,
      );
    } else {
      const out = [
        `Local TSP Inventory (${inv.fileCount} files):`,
        `- Roles (${inv.roles.length}): ${inv.roles.join(", ")}`,
        `- Dynamic role templates (${inv.dynamicRoleTemplates.length}): ${inv.dynamicRoleTemplates.join(", ") || "none"}`,
        `- TSP kinds (${inv.kinds.length}): ${inv.kinds.join(", ")}`,
        `- chatParts (${inv.chatParts.length}): ${inv.chatParts.join(", ")}`,
        `- composerParts (${inv.composerParts.length}): ${inv.composerParts.join(", ")}`,
        `- features (${inv.features.length}): ${inv.features.join(", ")}`,
        `- tern.d.luau: ${
          luauInv
            ? `${luauSha?.slice(0, 12)} | builders=${luauInv.uiBuilders.length}, blockDefFields=${luauInv.blockDefFields.length}, blockDefFeatures=${luauInv.blockDefFeatures.join(",")}, uiEventFields=${luauInv.uiEventFields.length}`
            : "missing"
        }`,
      ].join("\n");
      process.stdout.write(`${out}\n`);
    }
    return 0;
  }

  if (cli.command === "update") {
    try {
      const { changes } = runParityUpdate({
        rootDir: cli.rootDir,
        configPath: cli.configPath,
        cacheDir: cli.cacheDir,
        ompDir: cli.ompDir,
        ternSdkDir: cli.ternSdkDir,
        ompSha: cli.ompSha,
        ternSdkSha: cli.ternSdkSha,
        fromCache: cli.fromCache,
        refreshTernLuau: cli.refreshTernLuau,
        skips: cli.skips,
        ignoreRoles: cli.ignoreRoles,
        ignoreKinds: cli.ignoreKinds,
      });
      process.stdout.write(
        changes.length > 0
          ? `Updated ${cli.configPath}:\n${changes.map((c) => `- ${c}`).join("\n")}\n`
          : `No changes written to ${cli.configPath}.\n`,
      );
      return 0;
    } catch (err) {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  const report = runParityCheck({
    rootDir: cli.rootDir,
    configPath: cli.configPath,
    ompDir: cli.ompDir,
    ternSdkDir: cli.ternSdkDir,
    cacheDir: cli.cacheDir,
    noFetch: cli.noFetch,
    maxCommits: cli.maxCommits,
    includeFiles: cli.includeFiles,
  });

  const text = cli.json
    ? `${JSON.stringify(report, null, 2)}\n`
    : `${formatMarkdownReport(report)}\n`;

  if (cli.outPath) {
    mkdirSync(dirname(cli.outPath), { recursive: true });
    writeFileSync(cli.outPath, text, "utf8");
  }
  process.stdout.write(text);

  if (cli.exitCode && (report.status === "DRIFT_DETECTED" || report.status === "UNINITIALIZED")) {
    return 2;
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = main();
}
