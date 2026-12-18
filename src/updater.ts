import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type LanguagePreference, normalizeLanguagePreference } from "./i18n/index.ts";
import { AGY_OMP_VERSION } from "./version.ts";

export const DEFAULT_UPDATE_REPO = "CandySunPlus/agy-omp";

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  raw: string;
}

export interface InstallContext {
  mode: "release" | "source";
  installDir: string;
  binDir: string;
  repo: string;
  noPlugin: boolean;
  ternPluginDir: string;
  sourceRoot?: string;
}

export type UpdateStatus = "update_available" | "up_to_date" | "ahead" | "target_pinned";

export interface UpdateCheckResult {
  repo: string;
  currentVersion: string;
  targetVersion: string;
  targetTag: string;
  status: UpdateStatus;
  releaseUrl: string;
  publishedAt: string | null;
  prerelease: boolean;
  source: "github-api" | "github-redirect" | "explicit-tag";
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface CheckUpdateOptions {
  currentVersion?: string;
  repo?: string;
  targetVersion?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export type UpdateStage = "checking" | "downloading" | "verifying" | "installing";

export interface SpawnResultLike {
  exitCode: number | null;
  stdout?: Buffer | Uint8Array | string | null;
  stderr?: Buffer | Uint8Array | string | null;
}

export type SpawnSyncLike = (
  cmd: string[],
  opts?: { cwd?: string; env?: Record<string, string | undefined>; stdout?: "pipe"; stderr?: "pipe" },
) => SpawnResultLike;

export interface PerformUpdateOptions {
  currentVersion?: string;
  repo?: string;
  targetVersion?: string;
  checkOnly?: boolean;
  force?: boolean;
  noPlugin?: boolean;
  pluginOnly?: boolean;
  binDir?: string;
  installDir?: string;
  ternPluginDir?: string;
  archivePath?: string;
  installerPath?: string;
  argv1?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  homeDir?: string;
  fetchImpl?: FetchLike;
  spawnImpl?: SpawnSyncLike;
  timeoutMs?: number;
  onStage?: (stage: UpdateStage) => void;
}

export interface PerformUpdateResult {
  action: "checked" | "up_to_date" | "source_checkout" | "updated";
  check?: UpdateCheckResult;
  previousVersion: string;
  installedVersion?: string;
  installedTag?: string;
  installDir: string;
  binDir: string;
  sourceRoot?: string;
  installerOutput?: string;
}

export interface UpdateCliOptions {
  checkOnly: boolean;
  targetVersion?: string;
  force: boolean;
  noPlugin: boolean;
  pluginOnly: boolean;
  binDir?: string;
  installDir?: string;
  ternPluginDir?: string;
  repo?: string;
  archivePath?: string;
  installerPath?: string;
  language?: LanguagePreference;
  json: boolean;
  showHelp: boolean;
}

interface InstallMetaFile {
  installDir?: unknown;
  binDir?: unknown;
  repo?: unknown;
  noPlugin?: unknown;
  ternPluginDir?: unknown;
}

const SEMVER_PARSE_RE =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA256_LINE_RE = /^([0-9a-fA-F]{64})\s+(.+)$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = raw.trim().replace(/^v/, "");
  const match = clean.match(SEMVER_PARSE_RE);
  if (!match) return null;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }

  const preRaw = match[4];
  let prerelease: string[] = [];
  if (preRaw !== undefined) {
    prerelease = preRaw.split(".");
    if (prerelease.some((id) => id.length === 0)) {
      return null;
    }
  }

  return {
    major,
    minor,
    patch,
    prerelease,
    raw: clean,
  };
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;

  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;

  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const maxLen = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < maxLen; i++) {
    const ai = aPre[i];
    const bi = bPre[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;

    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const av = Number(ai);
      const bv = Number(bi);
      if (av !== bv) return av < bv ? -1 : 1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else {
      return ai < bi ? -1 : 1;
    }
  }

  return 0;
}

export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(SHA256_LINE_RE);
    if (!match) continue;
    const hash = match[1]!.toLowerCase();
    const fileName = match[2]!.trim().replace(/^\*/, "").replace(/^\.\//, "");
    if (fileName) {
      sums.set(fileName, hash);
    }
  }
  return sums;
}

export function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function verifyFileSha256(
  filePath: string,
  fileName: string,
  sums: Map<string, string>,
): void {
  const expected = sums.get(fileName);
  if (!expected) {
    throw new Error(`Checksum entry for ${fileName} was not found in SHA256SUMS.txt.`);
  }
  const actual = sha256File(filePath).toLowerCase();
  if (actual !== expected) {
    throw new Error(
      `SHA-256 mismatch for ${fileName}: expected ${expected}, got ${actual}.`,
    );
  }
}

function readInstallMeta(installDir: string): InstallMetaFile | null {
  const metaPath = join(installDir, "install-meta.json");
  if (!existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(metaPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as InstallMetaFile;
    }
  } catch {
    // Ignore malformed metadata files
  }
  return null;
}

function defaultInstallPaths(
  platform: NodeJS.Platform,
  env: Record<string, string | undefined>,
  homeDir: string,
): { installDir: string; binDir: string } {
  if (platform === "win32") {
    const localData =
      env.LOCALAPPDATA?.trim() ||
      (env.USERPROFILE?.trim()
        ? join(env.USERPROFILE.trim(), "AppData", "Local")
        : join(homeDir, "AppData", "Local"));
    const installDir = join(localData, "agy-omp");
    return {
      installDir,
      binDir: join(installDir, "bin"),
    };
  }

  const dataHome = env.XDG_DATA_HOME?.trim() || join(homeDir, ".local", "share");
  return {
    installDir: join(dataHome, "agy-omp"),
    binDir: join(homeDir, ".local", "bin"),
  };
}

export function detectInstallContext(opts?: {
  argv1?: string;
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  homeDir?: string;
}): InstallContext {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const homeDir = opts?.homeDir ?? homedir();
  const argv1 = opts?.argv1 ?? process.argv[1];

  const defaults = defaultInstallPaths(platform, env, homeDir);
  let mode: "release" | "source" = "release";
  let installDir = defaults.installDir;
  let binDir = defaults.binDir;
  let repo = DEFAULT_UPDATE_REPO;
  let noPlugin = false;
  let ternPluginDir = "";
  let sourceRoot: string | undefined;

  if (argv1 && argv1.trim()) {
    const resolvedArgv = resolve(argv1);
    const entryDir = dirname(resolvedArgv);
    const parentDir = dirname(entryDir);

    if (existsSync(join(parentDir, "manifest.json"))) {
      mode = "release";
      installDir = parentDir;
    } else if (existsSync(join(parentDir, "package.json")) && existsSync(join(parentDir, ".git"))) {
      mode = "source";
      sourceRoot = parentDir;
    } else if (existsSync(join(entryDir, "package.json")) && existsSync(join(entryDir, ".git"))) {
      mode = "source";
      sourceRoot = entryDir;
    }
  }

  if (env.AGY_OMP_INSTALL_DIR?.trim()) {
    installDir = resolve(env.AGY_OMP_INSTALL_DIR.trim());
  }

  const meta = readInstallMeta(installDir);
  if (meta) {
    if (typeof meta.installDir === "string" && meta.installDir.trim()) {
      installDir = meta.installDir.trim();
    }
    if (typeof meta.binDir === "string" && meta.binDir.trim()) {
      binDir = meta.binDir.trim();
    }
    if (typeof meta.repo === "string" && meta.repo.trim()) {
      repo = meta.repo.trim();
    }
    if (typeof meta.noPlugin === "boolean") {
      noPlugin = meta.noPlugin;
    }
    if (typeof meta.ternPluginDir === "string") {
      ternPluginDir = meta.ternPluginDir.trim();
    }
  }

  if (env.AGY_OMP_REPO?.trim()) {
    repo = env.AGY_OMP_REPO.trim();
  }
  if (env.AGY_OMP_BIN_DIR?.trim()) {
    binDir = resolve(env.AGY_OMP_BIN_DIR.trim());
  }
  if (env.AGY_OMP_INSTALL_DIR?.trim()) {
    installDir = resolve(env.AGY_OMP_INSTALL_DIR.trim());
  }
  if (env.AGY_OMP_TERN_PLUGIN_DIR?.trim()) {
    ternPluginDir = resolve(env.AGY_OMP_TERN_PLUGIN_DIR.trim());
  }
  if (env.AGY_OMP_NO_PLUGIN === "1" || env.AGY_OMP_NO_PLUGIN === "true") {
    noPlugin = true;
  } else if (env.AGY_OMP_NO_PLUGIN === "0" || env.AGY_OMP_NO_PLUGIN === "false") {
    noPlugin = false;
  }

  return {
    mode,
    installDir,
    binDir,
    repo,
    noPlugin,
    ternPluginDir,
    ...(sourceRoot ? { sourceRoot } : {}),
  };
}

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface GithubReleasePayload {
  tag_name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  prerelease?: unknown;
}

export async function checkForUpdate(opts?: CheckUpdateOptions): Promise<UpdateCheckResult> {
  const currentVersion = (opts?.currentVersion ?? AGY_OMP_VERSION).trim().replace(/^v/, "");
  if (!parseSemver(currentVersion)) {
    throw new Error(`Invalid current version "${currentVersion}".`);
  }

  const repo = (opts?.repo ?? DEFAULT_UPDATE_REPO).trim() || DEFAULT_UPDATE_REPO;
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts?.timeoutMs ?? 15_000;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": `agy-omp/${currentVersion}`,
  };

  const rawTarget = opts?.targetVersion?.trim();
  if (rawTarget && rawTarget.toLowerCase() !== "latest") {
    const parsedTarget = parseSemver(rawTarget);
    if (!parsedTarget) {
      throw new Error(`Invalid target version "${rawTarget}". Expected X.Y.Z or vX.Y.Z.`);
    }
    const targetVersion = parsedTarget.raw;
    const targetTag = `v${targetVersion}`;
    const fallbackUrl = `https://github.com/${repo}/releases/tag/${targetTag}`;

    let releaseUrl = fallbackUrl;
    let publishedAt: string | null = null;
    let prerelease = parsedTarget.prerelease.length > 0;
    let source: UpdateCheckResult["source"] = "explicit-tag";

    try {
      const resp = await fetchWithTimeout(
        fetchImpl,
        `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(targetTag)}`,
        { headers },
        timeoutMs,
      );
      if (resp.status === 404) {
        throw new Error(`Release ${targetTag} was not found in ${repo}.`);
      }
      if (resp.ok) {
        const data = (await resp.json()) as GithubReleasePayload;
        if (typeof data.html_url === "string" && data.html_url.trim()) {
          releaseUrl = data.html_url.trim();
        }
        if (typeof data.published_at === "string" && data.published_at.trim()) {
          publishedAt = data.published_at.trim();
        }
        if (typeof data.prerelease === "boolean") {
          prerelease = data.prerelease;
        }
        source = "github-api";
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("was not found in")) {
        throw err;
      }
      // Fall back to explicit tag URL on transient network or rate-limit errors
    }

    const cmp = compareSemver(currentVersion, targetVersion);
    const status: UpdateStatus =
      cmp === 0 ? "up_to_date" : cmp === -1 ? "update_available" : "target_pinned";

    return {
      repo,
      currentVersion,
      targetVersion,
      targetTag,
      status,
      releaseUrl,
      publishedAt,
      prerelease,
      source,
    };
  }

  let latestTag = "";
  let releaseUrl = "";
  let publishedAt: string | null = null;
  let prerelease = false;
  let source: UpdateCheckResult["source"] = "github-api";
  let sawApiNotFound = false;

  try {
    const resp = await fetchWithTimeout(
      fetchImpl,
      `https://api.github.com/repos/${repo}/releases/latest`,
      { headers },
      timeoutMs,
    );
    if (resp.status === 404) {
      sawApiNotFound = true;
    } else if (resp.ok) {
      const data = (await resp.json()) as GithubReleasePayload;
      if (typeof data.tag_name === "string" && data.tag_name.trim()) {
        latestTag = data.tag_name.trim();
        releaseUrl =
          typeof data.html_url === "string" && data.html_url.trim()
            ? data.html_url.trim()
            : `https://github.com/${repo}/releases/tag/${latestTag}`;
        publishedAt =
          typeof data.published_at === "string" && data.published_at.trim()
            ? data.published_at.trim()
            : null;
        prerelease = typeof data.prerelease === "boolean" ? data.prerelease : false;
      }
    }
  } catch {
    // Fall back to HTML redirect check below
  }

  if (sawApiNotFound) {
    throw new Error(`No published GitHub releases found for ${repo}.`);
  }

  if (!latestTag) {
    const redirectResp = await fetchWithTimeout(
      fetchImpl,
      `https://github.com/${repo}/releases/latest`,
      {
        redirect: "manual",
        headers: { "User-Agent": `agy-omp/${currentVersion}` },
      },
      timeoutMs,
    );

    const location = redirectResp.headers.get("location") ?? redirectResp.url ?? "";
    const tagMatch = location.match(/\/releases\/tag\/([^/?#]+)/);
    if (tagMatch?.[1]) {
      latestTag = decodeURIComponent(tagMatch[1]);
      releaseUrl = `https://github.com/${repo}/releases/tag/${latestTag}`;
      source = "github-redirect";
    }
  }

  if (!latestTag) {
    throw new Error(`Could not resolve latest release for ${repo}.`);
  }

  const parsedLatest = parseSemver(latestTag);
  if (!parsedLatest) {
    throw new Error(`Latest release tag "${latestTag}" is not valid semver.`);
  }
  const targetVersion = parsedLatest.raw;
  const targetTag = latestTag.startsWith("v") ? latestTag : `v${targetVersion}`;
  if (!prerelease && parsedLatest.prerelease.length > 0) {
    prerelease = true;
  }

  const cmp = compareSemver(currentVersion, targetVersion);
  const status: UpdateStatus =
    cmp === -1 ? "update_available" : cmp === 0 ? "up_to_date" : "ahead";

  return {
    repo,
    currentVersion,
    targetVersion,
    targetTag,
    status,
    releaseUrl: releaseUrl || `https://github.com/${repo}/releases/tag/${targetTag}`,
    publishedAt,
    prerelease,
    source,
  };
}

function outputToString(val: Buffer | Uint8Array | string | null | undefined): string {
  if (!val) return "";
  if (typeof val === "string") return val;
  return Buffer.from(val).toString("utf8");
}

function readInstalledManifest(installDir: string): { version?: string; tag?: string } | null {
  const manifestPath = join(installDir, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      version?: unknown;
      tag?: unknown;
    };
    return {
      ...(typeof parsed.version === "string" ? { version: parsed.version.trim() } : {}),
      ...(typeof parsed.tag === "string" ? { tag: parsed.tag.trim() } : {}),
    };
  } catch {
    return null;
  }
}

async function downloadBinaryFile(
  fetchImpl: FetchLike,
  url: string,
  destPath: string,
  timeoutMs: number,
): Promise<void> {
  const resp = await fetchWithTimeout(
    fetchImpl,
    url,
    { headers: { "User-Agent": `agy-omp/${AGY_OMP_VERSION}` } },
    timeoutMs,
  );
  if (!resp.ok) {
    throw new Error(`Failed to download ${url} (HTTP ${resp.status}).`);
  }
  const buf = new Uint8Array(await resp.arrayBuffer());
  writeFileSync(destPath, buf);
}

export async function performUpdate(opts: PerformUpdateOptions = {}): Promise<PerformUpdateResult> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const context = detectInstallContext({
    argv1: opts.argv1,
    platform,
    env,
    homeDir: opts.homeDir,
  });

  const requestedInstallDir = opts.installDir ? resolve(opts.installDir) : context.installDir;
  const explicitMeta =
    requestedInstallDir !== context.installDir ? readInstallMeta(requestedInstallDir) : null;

  const installDir = requestedInstallDir;
  const binDir = opts.binDir
    ? resolve(opts.binDir)
    : typeof explicitMeta?.binDir === "string" && explicitMeta.binDir.trim()
      ? explicitMeta.binDir.trim()
      : context.binDir;
  const repo =
    opts.repo?.trim() ||
    (typeof explicitMeta?.repo === "string" && explicitMeta.repo.trim()
      ? explicitMeta.repo.trim()
      : context.repo);
  const ternPluginDir =
    opts.ternPluginDir !== undefined
      ? opts.ternPluginDir
        ? resolve(opts.ternPluginDir)
        : ""
      : typeof explicitMeta?.ternPluginDir === "string" && explicitMeta.ternPluginDir.trim()
        ? explicitMeta.ternPluginDir.trim()
        : context.ternPluginDir;
  const noPlugin =
    opts.noPlugin !== undefined
      ? opts.noPlugin
      : typeof explicitMeta?.noPlugin === "boolean"
        ? explicitMeta.noPlugin
        : context.noPlugin;
  const pluginOnly = Boolean(opts.pluginOnly);

  if (noPlugin && pluginOnly) {
    throw new Error("Cannot combine --no-plugin and --plugin-only.");
  }

  const previousVersion = (opts.currentVersion ?? AGY_OMP_VERSION).trim().replace(/^v/, "");
  const force = Boolean(opts.force);
  const checkOnly = Boolean(opts.checkOnly);
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const spawnImpl: SpawnSyncLike =
    opts.spawnImpl ??
    ((cmd, spawnOpts) =>
      Bun.spawnSync(cmd, {
        cwd: spawnOpts?.cwd,
        env: spawnOpts?.env,
        stdout: "pipe",
        stderr: "pipe",
      }));

  let check: UpdateCheckResult | undefined;
  let tmpWorkDir: string | null = null;

  try {
    let archiveFile = "";
    let installerFile = "";
    const installerName = platform === "win32" ? "install.ps1" : "install.sh";

    if (!opts.archivePath) {
      opts.onStage?.("checking");
      check = await checkForUpdate({
        currentVersion: previousVersion,
        repo,
        targetVersion: opts.targetVersion,
        fetchImpl,
        timeoutMs: opts.timeoutMs,
      });

      if (checkOnly) {
        return {
          action: "checked",
          check,
          previousVersion,
          installDir,
          binDir,
          ...(context.sourceRoot ? { sourceRoot: context.sourceRoot } : {}),
        };
      }

      if (context.mode === "source" && !force) {
        return {
          action: "source_checkout",
          check,
          previousVersion,
          installDir,
          binDir,
          ...(context.sourceRoot ? { sourceRoot: context.sourceRoot } : {}),
        };
      }

      if (
        !force &&
        !pluginOnly &&
        (check.status === "up_to_date" || (check.status === "ahead" && !opts.targetVersion))
      ) {
        return {
          action: "up_to_date",
          check,
          previousVersion,
          installDir,
          binDir,
        };
      }

      tmpWorkDir = mkdtempSync(join(tmpdir(), "agy-omp-update-"));
      const archiveName =
        platform === "win32" ? `agy-omp-${check.targetTag}.zip` : `agy-omp-${check.targetTag}.tar.gz`;
      const baseUrl = `https://github.com/${repo}/releases/download/${check.targetTag}`;
      const downloadTimeoutMs = Math.max(opts.timeoutMs ?? 60_000, 15_000);

      opts.onStage?.("downloading");
      const sumsPath = join(tmpWorkDir, "SHA256SUMS.txt");
      archiveFile = join(tmpWorkDir, archiveName);
      installerFile = join(tmpWorkDir, installerName);

      await downloadBinaryFile(fetchImpl, `${baseUrl}/SHA256SUMS.txt`, sumsPath, downloadTimeoutMs);
      await downloadBinaryFile(fetchImpl, `${baseUrl}/${archiveName}`, archiveFile, downloadTimeoutMs);
      await downloadBinaryFile(fetchImpl, `${baseUrl}/${installerName}`, installerFile, downloadTimeoutMs);

      opts.onStage?.("verifying");
      const sums = parseSha256Sums(readFileSync(sumsPath, "utf8"));
      verifyFileSha256(archiveFile, archiveName, sums);
      verifyFileSha256(installerFile, installerName, sums);
    } else {
      if (context.mode === "source" && !force) {
        return {
          action: "source_checkout",
          previousVersion,
          installDir,
          binDir,
          ...(context.sourceRoot ? { sourceRoot: context.sourceRoot } : {}),
        };
      }

      archiveFile = resolve(opts.archivePath);
      if (!existsSync(archiveFile)) {
        throw new Error(`Archive not found: ${archiveFile}`);
      }

      if (opts.installerPath) {
        installerFile = resolve(opts.installerPath);
        if (!existsSync(installerFile)) {
          throw new Error(`Installer script not found: ${installerFile}`);
        }
      } else {
        const siblingInstaller = join(dirname(archiveFile), installerName);
        const repoInstaller = context.sourceRoot ? join(context.sourceRoot, installerName) : "";
        if (existsSync(siblingInstaller)) {
          installerFile = siblingInstaller;
        } else if (repoInstaller && existsSync(repoInstaller)) {
          installerFile = repoInstaller;
        } else {
          throw new Error(
            `Could not locate ${installerName} next to ${archiveFile}. Pass --installer <path>.`,
          );
        }
      }
    }

    opts.onStage?.("installing");
    let cmd: string[];
    if (platform === "win32") {
      const psBin = Bun.which("pwsh") ?? Bun.which("powershell") ?? "powershell";
      cmd = [
        psBin,
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        installerFile,
        "-Archive",
        archiveFile,
        "-BinDir",
        binDir,
        "-InstallDir",
        installDir,
        "-Repo",
        repo,
        ...(noPlugin ? ["-NoPlugin"] : []),
        ...(pluginOnly ? ["-PluginOnly"] : []),
        ...(ternPluginDir ? ["-TernPluginDir", ternPluginDir] : []),
      ];
    } else {
      cmd = [
        "bash",
        installerFile,
        "--archive",
        archiveFile,
        "--bin-dir",
        binDir,
        "--install-dir",
        installDir,
        "--repo",
        repo,
        ...(noPlugin ? ["--no-plugin"] : []),
        ...(pluginOnly ? ["--plugin-only"] : []),
        ...(ternPluginDir ? ["--tern-plugin-dir", ternPluginDir] : []),
      ];
    }

    const spawnRes = spawnImpl(cmd, {
      env: {
        ...env,
        AGY_OMP_BUN_BIN: process.execPath,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdoutText = outputToString(spawnRes.stdout).trim();
    const stderrText = outputToString(spawnRes.stderr).trim();
    const installerOutput = [stdoutText, stderrText].filter(Boolean).join("\n");

    if (spawnRes.exitCode !== 0) {
      throw new Error(
        `Update installer failed (exit ${spawnRes.exitCode ?? "unknown"}): ${stderrText || stdoutText || cmd.join(" ")}`,
      );
    }

    const manifest = readInstalledManifest(installDir);
    const installedVersion = manifest?.version ?? check?.targetVersion ?? previousVersion;
    const installedTag = manifest?.tag ?? check?.targetTag ?? `v${installedVersion}`;

    return {
      action: "updated",
      ...(check ? { check } : {}),
      previousVersion,
      installedVersion,
      installedTag,
      installDir,
      binDir,
      ...(installerOutput ? { installerOutput } : {}),
    };
  } finally {
    if (tmpWorkDir) {
      rmSync(tmpWorkDir, { recursive: true, force: true });
    }
  }
}

export function parseUpdateArgs(argv: string[]): UpdateCliOptions {
  const opts: UpdateCliOptions = {
    checkOnly: false,
    force: false,
    noPlugin: false,
    pluginOnly: false,
    json: false,
    showHelp: false,
  };

  const requireValue = (flag: string, idx: number): string => {
    if (idx + 1 >= argv.length) {
      throw new Error(`Missing value for ${flag}`);
    }
    return argv[idx + 1]!;
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      opts.showHelp = true;
    } else if (a === "check" || a === "-c" || a === "--check") {
      opts.checkOnly = true;
    } else if (a === "-v" || a === "--version") {
      opts.targetVersion = requireValue(a, i);
      i++;
    } else if (a === "-f" || a === "--force") {
      opts.force = true;
    } else if (a === "--no-plugin") {
      opts.noPlugin = true;
    } else if (a === "--plugin-only") {
      opts.pluginOnly = true;
    } else if (a === "--bin-dir") {
      opts.binDir = requireValue(a, i);
      i++;
    } else if (a === "--install-dir") {
      opts.installDir = requireValue(a, i);
      i++;
    } else if (a === "--tern-plugin-dir") {
      opts.ternPluginDir = requireValue(a, i);
      i++;
    } else if (a === "--repo") {
      opts.repo = requireValue(a, i);
      i++;
    } else if (a === "--archive") {
      opts.archivePath = requireValue(a, i);
      i++;
    } else if (a === "--installer") {
      opts.installerPath = requireValue(a, i);
      i++;
    } else if (a === "--lang") {
      opts.language = normalizeLanguagePreference(requireValue(a, i));
      i++;
    } else if (a === "--json") {
      opts.json = true;
    } else {
      throw new Error(`Unknown update option: ${a}`);
    }
  }

  return opts;
}
