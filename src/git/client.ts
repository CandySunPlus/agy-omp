import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { buildDiffHunks } from "../ui/diff-util.ts";
import { mediaFormat } from "../ui/media.ts";
import { canonicalPath, reviewPath } from "../ui/review-path.ts";
import { guessLangFromPath } from "../ui/transcript.ts";

export type GitFileKind =
  | "modified"
  | "added"
  | "deleted"
  | "renamed"
  | "copied"
  | "untracked"
  | "unmerged";

export type GitArea = "staged" | "unstaged" | "head";

export interface GitChangedFile {
  path: string;
  origPath?: string;
  area: GitArea;
  kind: GitFileKind;
  additions: number;
  deletions: number;
  binary?: boolean;
}

export interface GitHeadCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  authorEmail?: string;
  authorDate?: string;
  body?: string;
  parents?: string[];
  relativeTime: string;
  files: GitChangedFile[];
}

export interface GitSnapshot {
  isRepo: boolean;
  root: string;
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  detached: boolean;
  staged: GitChangedFile[];
  unstaged: GitChangedFile[];
  headCommit: GitHeadCommit | null;
  error?: string;
}

export interface GitBranchSummary {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  detached: boolean;
  staged: number;
  modified: number;
  untracked: number;
  unmerged: number;
}

export interface GitParsedHunk {
  index: number;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: string[];
  rawPatchLines: string[];
}

export interface GitFileDiff {
  media?: { before?: GitMediaSide; after?: GitMediaSide };
  previewBlocked?: boolean;
  path: string;
  area: GitArea;
  lang: string;
  isBinary: boolean;
  additions: number;
  deletions: number;
  unifiedText: string;
  hunks: GitParsedHunk[];
  fileContent?: string;
  patchHeaderLines: string[];
}

interface GitMediaSide {
  path: string;
  rev?: string;
  bytes?: number;
}

export interface GitCommandResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
}

const MAX_READ_BYTES = 200_000;

export function runGitCli(
  args: string[],
  cwd: string,
  stdinText?: string,
): GitCommandResult {
  try {
    const proc = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      ...(stdinText !== undefined ? { stdin: new TextEncoder().encode(stdinText) } : {}),
      env: {
        ...process.env,
        LC_ALL: "C",
        GIT_PAGER: "cat",
      },
    });
    return {
      ok: proc.exitCode === 0,
      exitCode: proc.exitCode,
      stdout: proc.stdout ? Buffer.from(proc.stdout).toString("utf8") : "",
      stderr: proc.stderr ? Buffer.from(proc.stderr).toString("utf8") : "",
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
}

async function runGitCliAsync(
  args: string[],
  cwd: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<GitCommandResult> {
  if (opts?.signal?.aborted) {
    return { ok: false, exitCode: 1, stdout: "", stderr: "Aborted" };
  }
  const timeoutMs = opts?.timeoutMs ?? 5_000;
  let proc: ReturnType<typeof Bun.spawn> | null = null;
  let killed = false;
  const abort = () => {
    killed = true;
    try {
      proc?.kill();
    } catch {
      // ignore kill errors
    }
  };
  const timer = setTimeout(abort, timeoutMs);
  (timer as { unref?: () => void }).unref?.();
  opts?.signal?.addEventListener("abort", abort, { once: true });

  try {
    proc = Bun.spawn(["git", "--no-optional-locks", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        LC_ALL: "C",
        GIT_PAGER: "cat",
      },
    });
    const stdoutPromise =
      proc.stdout && typeof proc.stdout !== "number"
        ? new Response(proc.stdout).text()
        : Promise.resolve("");
    const stderrPromise =
      proc.stderr && typeof proc.stderr !== "number"
        ? new Response(proc.stderr).text()
        : Promise.resolve("");
    const [stdout, stderr, exitCode] = await Promise.all([
      stdoutPromise,
      stderrPromise,
      proc.exited,
    ]);
    if (killed || opts?.signal?.aborted) {
      return { ok: false, exitCode: exitCode || 1, stdout: "", stderr: "Aborted" };
    }
    return {
      ok: exitCode === 0,
      exitCode,
      stdout,
      stderr,
    };
  } catch (err) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", abort);
  }
}

export interface ParsedPorcelainStatus {
  branch: string;
  upstream?: string;
  ahead: number;
  behind: number;
  detached: boolean;
  staged: GitChangedFile[];
  unstaged: GitChangedFile[];
}

function mapStatusChar(ch: string): GitFileKind {
  switch (ch) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "U":
      return "unmerged";
    default:
      return "modified";
  }
}

/**
 * Parses `git status --porcelain=v1 -z -b` stdout into branch tracking state
 * and staged / unstaged / untracked change lists.
 */
export function parsePorcelainZStatus(stdout: string): ParsedPorcelainStatus {
  const tokens = stdout.split("\0");
  let branch = "HEAD";
  let upstream: string | undefined;
  let ahead = 0;
  let behind = 0;
  let detached = false;
  const staged: GitChangedFile[] = [];
  const unstaged: GitChangedFile[] = [];

  let i = 0;
  if (tokens[0]?.startsWith("## ")) {
    const header = tokens[0].slice(3).trim();
    if (header.startsWith("HEAD (no branch)")) {
      branch = "HEAD";
      detached = true;
    } else if (header.startsWith("No commits yet on ")) {
      branch = header.slice("No commits yet on ".length).trim() || "main";
    } else if (header.startsWith("Initial commit on ")) {
      branch = header.slice("Initial commit on ".length).trim() || "main";
    } else {
      const bracketMatch = /^(.*?)\s+\[([^\]]+)\]$/.exec(header);
      const refPart = bracketMatch?.[1] ?? header;
      const trackInfo = bracketMatch?.[2] ?? "";
      const dotsIdx = refPart.indexOf("...");
      if (dotsIdx >= 0) {
        branch = refPart.slice(0, dotsIdx);
        upstream = refPart.slice(dotsIdx + 3);
      } else {
        branch = refPart;
      }
      if (trackInfo) {
        const aheadM = /ahead\s+(\d+)/.exec(trackInfo);
        const behindM = /behind\s+(\d+)/.exec(trackInfo);
        if (aheadM?.[1]) ahead = Number.parseInt(aheadM[1], 10);
        if (behindM?.[1]) behind = Number.parseInt(behindM[1], 10);
      }
    }
    i = 1;
  }

  while (i < tokens.length) {
    const entry = tokens[i];
    i++;
    if (!entry || entry.length < 4) continue;
    const x = entry[0]!;
    const y = entry[1]!;
    const path = entry.slice(3);
    let origPath: string | undefined;

    if (x === "R" || x === "C" || y === "R" || y === "C") {
      origPath = tokens[i] || undefined;
      i++;
    }

    if (x === "?" && y === "?") {
      unstaged.push({
        path,
        area: "unstaged",
        kind: "untracked",
        additions: 0,
        deletions: 0,
      });
      continue;
    }

    if (x === "!" && y === "!") {
      continue;
    }

    const isUnmerged =
      x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
    if (isUnmerged) {
      unstaged.push({
        path,
        ...(origPath ? { origPath } : {}),
        area: "unstaged",
        kind: "unmerged",
        additions: 0,
        deletions: 0,
      });
      continue;
    }

    if (x !== " ") {
      staged.push({
        path,
        ...(origPath && (x === "R" || x === "C") ? { origPath } : {}),
        area: "staged",
        kind: mapStatusChar(x),
        additions: 0,
        deletions: 0,
      });
    }

    if (y !== " ") {
      unstaged.push({
        path,
        ...(origPath && (y === "R" || y === "C") ? { origPath } : {}),
        area: "unstaged",
        kind: mapStatusChar(y),
        additions: 0,
        deletions: 0,
      });
    }
  }

  return {
    branch,
    ...(upstream ? { upstream } : {}),
    ahead,
    behind,
    detached,
    staged,
    unstaged,
  };
}

/**
 * Condenses a parsed porcelain status into branch metadata and working-tree counters.
 */
export function summarizeGitStatus(
  parsed: ParsedPorcelainStatus,
  detachedShortHash?: string,
): GitBranchSummary {
  let modified = 0;
  let untracked = 0;
  let unmerged = 0;
  for (const file of parsed.unstaged) {
    if (file.kind === "untracked") {
      untracked++;
    } else if (file.kind === "unmerged") {
      unmerged++;
    } else {
      modified++;
    }
  }
  const branch = parsed.detached && detachedShortHash ? detachedShortHash : parsed.branch;
  return {
    branch,
    ...(parsed.upstream ? { upstream: parsed.upstream } : {}),
    ahead: parsed.ahead,
    behind: parsed.behind,
    detached: parsed.detached,
    staged: parsed.staged.length,
    modified,
    untracked,
    unmerged,
  };
}

/**
 * Condenses a full `GitSnapshot` into a `GitBranchSummary`, or `null` outside a repo.
 */
export function summarizeGitSnapshot(
  snapshot: GitSnapshot,
  fallbackDetachedHash?: string,
): GitBranchSummary | null {
  if (!snapshot.isRepo) return null;
  const detachedShortHash = snapshot.detached
    ? (snapshot.headCommit?.shortHash ?? fallbackDetachedHash)
    : undefined;
  return summarizeGitStatus(snapshot, detachedShortHash);
}

/**
 * Compares two `GitBranchSummary` values field-by-field to skip redundant re-renders.
 */
export function gitBranchSummariesEqual(
  a: GitBranchSummary | null,
  b: GitBranchSummary | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.branch === b.branch &&
    a.upstream === b.upstream &&
    a.ahead === b.ahead &&
    a.behind === b.behind &&
    a.detached === b.detached &&
    a.staged === b.staged &&
    a.modified === b.modified &&
    a.untracked === b.untracked &&
    a.unmerged === b.unmerged
  );
}

/**
 * Checks whether `cwd` is inside a Git working tree (or has `GIT_DIR`/`GIT_WORK_TREE` set)
 * without spawning `git`, avoiding unnecessary process forks and Windows directory locks.
 */
export function hasGitRepoMarker(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.GIT_DIR?.trim() || env.GIT_WORK_TREE?.trim()) {
    return true;
  }
  let cur = resolve(cwd);
  while (true) {
    if (existsSync(join(cur, ".git"))) return true;
    const parent = dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

/**
 * Asynchronously fetches a lightweight Git branch summary using `--no-optional-locks`.
 */
export async function fetchGitBranchSummary(
  cwd: string,
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<GitBranchSummary | null> {
  if (!hasGitRepoMarker(cwd)) return null;
  const statusRes = await runGitCliAsync(
    ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=normal"],
    cwd,
    opts,
  );
  if (!statusRes.ok) return null;
  const parsed = parsePorcelainZStatus(statusRes.stdout);
  let detachedShortHash: string | undefined;
  if (parsed.detached) {
    const revRes = await runGitCliAsync(["rev-parse", "--short", "HEAD"], cwd, opts);
    if (revRes.ok) {
      const trimmed = revRes.stdout.trim();
      if (trimmed) detachedShortHash = trimmed;
    }
  }
  return summarizeGitStatus(parsed, detachedShortHash);
}

/**
 * Parses `git diff --numstat -z` output (including NUL-separated rename records).
 */
export function parseNumstatZ(
  stdout: string,
): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const result = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  const tokens = stdout.split("\0");
  let i = 0;

  while (i < tokens.length) {
    const rec = tokens[i];
    i++;
    if (!rec) continue;
    const firstTab = rec.indexOf("\t");
    if (firstTab < 0) continue;
    const secondTab = rec.indexOf("\t", firstTab + 1);
    if (secondTab < 0) continue;

    const addStr = rec.slice(0, firstTab);
    const delStr = rec.slice(firstTab + 1, secondTab);
    let path = rec.slice(secondTab + 1);

    // For renamed/copied entries, `-z` leaves path empty and emits `<orig>\0<new>\0` next.
    if (path === "") {
      const _orig = tokens[i] ?? "";
      const renamedNew = tokens[i + 1] ?? "";
      i += 2;
      path = renamedNew || _orig;
    }

    if (!path) continue;
    const binary = addStr === "-" || delStr === "-";
    const additions = binary ? 0 : Math.max(0, Number.parseInt(addStr, 10) || 0);
    const deletions = binary ? 0 : Math.max(0, Number.parseInt(delStr, 10) || 0);
    result.set(path, { additions, deletions, binary });
  }

  return result;
}

/**
 * Parses a git unified patch into header lines, structured hunks for Tern's `diff`
 * node, raw patch lines for single-hunk `git apply`, and + / - line counts.
 */
export function parseUnifiedPatch(patch: string): {
  patchHeaderLines: string[];
  hunks: GitParsedHunk[];
  additions: number;
  deletions: number;
  isBinary: boolean;
} {
  if (!patch.trim()) {
    return {
      patchHeaderLines: [],
      hunks: [],
      additions: 0,
      deletions: 0,
      isBinary: false,
    };
  }

  const lines = patch.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const patchHeaderLines: string[] = [];
  const hunks: GitParsedHunk[] = [];
  let additions = 0;
  let deletions = 0;
  let isBinary = false;
  let current: GitParsedHunk | null = null;

  for (const line of lines) {
    const hunkMatch = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/.exec(line);
    if (hunkMatch) {
      current = {
        index: hunks.length,
        header: line,
        oldStart: Number.parseInt(hunkMatch[1]!, 10),
        oldCount: hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1,
        newStart: Number.parseInt(hunkMatch[3]!, 10),
        newCount: hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1,
        lines: [],
        rawPatchLines: [],
      };
      hunks.push(current);
      continue;
    }

    if (!current) {
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        isBinary = true;
      }
      patchHeaderLines.push(line);
      continue;
    }

    current.rawPatchLines.push(line);
    if (line.startsWith("\\ No newline at end of file")) {
      continue;
    }
    if (line.startsWith("+")) {
      additions++;
      current.lines.push(line);
    } else if (line.startsWith("-")) {
      deletions++;
      current.lines.push(line);
    } else {
      current.lines.push(line.startsWith(" ") ? line : ` ${line}`);
    }
  }

  return { patchHeaderLines, hunks, additions, deletions, isBinary };
}

/**
 * Extracts a standalone unified patch containing only `hunkIndex` for `git apply --cached`.
 */
export function buildSingleHunkPatch(diff: GitFileDiff, hunkIndex: number): string {
  const hunk = diff.hunks[hunkIndex];
  if (!hunk) return "";

  const headerLines = [...diff.patchHeaderLines];
  const hasFrom = headerLines.some((l) => l.startsWith("--- "));
  const hasTo = headerLines.some((l) => l.startsWith("+++ "));
  if (!hasFrom || !hasTo) {
    headerLines.push(`--- a/${diff.path}`, `+++ b/${diff.path}`);
  }

  return `${[...headerLines, hunk.header, ...hunk.rawPatchLines].join("\n")}\n`;
}

function loadHeadCommit(repoRoot: string): GitHeadCommit | null {
  const logRes = runGitCli(
    ["log", "-1", "--format=%H%x00%h%x00%s%x00%an%x00%cr%x00%ae%x00%aI%x00%P%x00%b"],
    repoRoot,
  );
  if (!logRes.ok || !logRes.stdout.trim()) return null;
  const [hash, shortHash, subject, author, relativeTime, authorEmail, authorDate, parents, body] = logRes.stdout
    .trimEnd()
    .split("\0");
  if (!hash || !shortHash) return null;

  const numRes = runGitCli(["show", "--root", "--format=", "--numstat", "-z", hash], repoRoot);
  const statusRes = runGitCli(["show", "--root", "--format=", "--name-status", "-z", hash], repoRoot);
  const stats = numRes.ok ? parseNumstatZ(numRes.stdout) : new Map();

  const files: GitChangedFile[] = [];
  if (statusRes.ok && statusRes.stdout) {
    const tokens = statusRes.stdout.split("\0");
    let i = 0;
    while (i < tokens.length) {
      const code = tokens[i];
      i++;
      if (!code) continue;
      const statusChar = code[0] ?? "M";
      if (statusChar === "R" || statusChar === "C") {
        const origPath = tokens[i] ?? "";
        const newPath = tokens[i + 1] ?? "";
        i += 2;
        if (!newPath) continue;
        const st = stats.get(newPath);
        files.push({
          path: newPath,
          ...(origPath ? { origPath } : {}),
          area: "head",
          kind: mapStatusChar(statusChar),
          additions: st?.additions ?? 0,
          deletions: st?.deletions ?? 0,
          ...(st?.binary ? { binary: true } : {}),
        });
      } else {
        const filePath = tokens[i] ?? "";
        i++;
        if (!filePath) continue;
        const st = stats.get(filePath);
        files.push({
          path: filePath,
          area: "head",
          kind: mapStatusChar(statusChar),
          additions: st?.additions ?? 0,
          deletions: st?.deletions ?? 0,
          ...(st?.binary ? { binary: true } : {}),
        });
      }
    }
  }

  return {
    hash,
    shortHash,
    subject: subject ?? "(no subject)",
    author: author ?? "",
    authorEmail,
    authorDate,
    parents: parents ? parents.split(" ") : [],
    body: body?.trim(),
    relativeTime: relativeTime ?? "",
    files,
  };
}

/**
 * Queries repository status, staged/unstaged numstats, or HEAD commit on a clean tree.
 */
export function getGitSnapshot(cwd: string): GitSnapshot {
  const topRes = runGitCli(["rev-parse", "--show-toplevel"], cwd);
  if (!topRes.ok || !topRes.stdout.trim()) {
    return {
      isRepo: false,
      root: cwd,
      branch: "",
      ahead: 0,
      behind: 0,
      detached: false,
      staged: [],
      unstaged: [],
      headCommit: null,
      error: topRes.stderr.trim() || "Not a git repository",
    };
  }

  const root = topRes.stdout.trim();
  const statusRes = runGitCli(
    ["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"],
    root,
  );
  if (!statusRes.ok) {
    return {
      isRepo: false,
      root,
      branch: "",
      ahead: 0,
      behind: 0,
      detached: false,
      staged: [],
      unstaged: [],
      headCommit: null,
      error: statusRes.stderr.trim() || "Unable to read git status",
    };
  }

  const parsed = parsePorcelainZStatus(statusRes.stdout);

  const stagedNumRes = runGitCli(["diff", "--cached", "--numstat", "-z", "-M"], root);
  if (stagedNumRes.ok) {
    const map = parseNumstatZ(stagedNumRes.stdout);
    for (const f of parsed.staged) {
      const st = map.get(f.path);
      if (st) {
        f.additions = st.additions;
        f.deletions = st.deletions;
        if (st.binary) f.binary = true;
      }
    }
  }

  const unstagedNumRes = runGitCli(["diff", "--numstat", "-z", "-M"], root);
  if (unstagedNumRes.ok) {
    const map = parseNumstatZ(unstagedNumRes.stdout);
    for (const f of parsed.unstaged) {
      const st = map.get(f.path);
      if (st) {
        f.additions = st.additions;
        f.deletions = st.deletions;
        if (st.binary) f.binary = true;
      }
    }
  }

  // Fill rough line counts for untracked text files (within a safe size limit)
  const safeRoot = (() => { try { return canonicalPath(root); } catch { return root; } })();
  for (const f of parsed.unstaged) {
    if (f.kind !== "untracked" || mediaFormat(f.path)) continue;
    const abs = reviewPath(cwd, resolve(safeRoot, f.path));
    if (!abs) continue;
    try {
      const st = statSync(abs);
      if (st.isFile() && st.size <= MAX_READ_BYTES) {
        const buf = readFileSync(abs);
        if (buf.includes(0)) {
          f.binary = true;
        } else {
          const text = buf.toString("utf8");
          if (text.length > 0) {
            const lines = text.replace(/\r\n/g, "\n").split("\n");
            if (lines[lines.length - 1] === "") lines.pop();
            f.additions = lines.length;
          }
        }
      }
    } catch {
      // Ignore transient/unreadable untracked files
    }
  }

  const headCommit =
    parsed.staged.length === 0 && parsed.unstaged.length === 0
      ? loadHeadCommit(root)
      : null;

  return {
    isRepo: true,
    root,
    branch: parsed.branch,
    ...(parsed.upstream ? { upstream: parsed.upstream } : {}),
    ahead: parsed.ahead,
    behind: parsed.behind,
    detached: parsed.detached,
    staged: parsed.staged,
    unstaged: parsed.unstaged,
    headCommit,
  };
}

function readWorktreeOrObjectText(
  repoRoot: string,
  file: GitChangedFile,
): string | undefined {
  try {
    if (file.area === "staged" && file.kind !== "deleted") {
      const res = runGitCli(["show", `:${file.path}`], repoRoot);
      return res.ok ? res.stdout.slice(0, MAX_READ_BYTES) : undefined;
    }
    if (file.area === "head" && file.kind !== "deleted") {
      const res = runGitCli(["show", `HEAD:${file.path}`], repoRoot);
      return res.ok ? res.stdout.slice(0, MAX_READ_BYTES) : undefined;
    }
    if (file.kind === "deleted") {
      const rev = file.area === "head" ? "HEAD~" : file.area === "staged" ? "HEAD" : ":";
      const spec = rev === ":" ? `:${file.path}` : `${rev}:${file.path}`;
      const res = runGitCli(["show", spec], repoRoot);
      return res.ok ? res.stdout.slice(0, MAX_READ_BYTES) : undefined;
    }
    const abs = resolve(repoRoot, file.path);
    if (!existsSync(abs)) return undefined;
    const st = statSync(abs);
    if (!st.isFile() || st.size > MAX_READ_BYTES) return undefined;
    const buf = readFileSync(abs);
    if (buf.includes(0)) return undefined;
    return buf.toString("utf8");
  } catch {
    return undefined;
  }
}

function mediaSide(root: string, path: string, rev?: string): GitMediaSide {
  const absolute = resolve(root, path);
  if (!rev) {
    const stat = statSync(absolute, { throwIfNoEntry: false });
    return { path: absolute, bytes: stat?.size };
  }
  const size = runGitCli(["cat-file", "-s", `${rev}:${path}`], root);
  return { path: absolute, rev, bytes: size.ok ? Number(size.stdout.trim()) : undefined };
}

/**
 * Loads the structured diff (hunks, raw patch, stats, and optional full file text)
 * for a single staged, unstaged, untracked, or HEAD-commit file.
 */
export function getGitFileDiff(
  repoRoot: string,
  file: GitChangedFile,
  opts?: { cwd?: string; ignoreWhitespace?: boolean; includeFileContent?: boolean },
): GitFileDiff {
  const lang = guessLangFromPath(file.path) ?? "text";
  const cwd = opts?.cwd ?? repoRoot;
  const oldPath = file.origPath ?? file.path;
  const empty = {
    path: file.path, area: file.area, lang, isBinary: Boolean(file.binary),
    additions: file.additions, deletions: file.deletions, unifiedText: "", hunks: [], patchHeaderLines: [],
  };
  const safeRoot = (() => { try { return canonicalPath(repoRoot); } catch { return repoRoot; } })();
  if (!reviewPath(cwd, resolve(safeRoot, file.path)) ||
      (file.origPath && !reviewPath(cwd, resolve(safeRoot, oldPath)))) {
    return { ...empty, previewBlocked: true };
  }
  let media: GitFileDiff["media"];
  if (mediaFormat(file.path) || mediaFormat(oldPath) || file.binary) {
    if (/[%\\:?#]/.test(file.path) || /[%\\:?#]/.test(oldPath)) return { ...empty, previewBlocked: true };
    const before = file.kind === "added" || file.kind === "untracked" ? undefined
      : mediaSide(repoRoot, oldPath, file.area === "head" ? "HEAD^" : file.area === "staged" ? "HEAD" : ":0");
    const after = file.kind === "deleted" ? undefined
      : mediaSide(repoRoot, file.path, file.area === "head" ? "HEAD" : file.area === "staged" ? ":0" : undefined);
    media = { before, after };
    if (file.binary || file.kind === "untracked" || !/\.(?:svg|obj|ply|wrl|vrml|x3dv|stl|gltf|usda?)$/i.test(file.path)) {
      return { ...empty, isBinary: true, media };
    }
  }

  if (file.area === "unstaged" && file.kind === "untracked") {
    const abs = resolve(repoRoot, file.path);
    let text = "";
    let isBinary = Boolean(file.binary);
    try {
      const stat = statSync(abs, { throwIfNoEntry: false });
      if (stat?.isFile()) {
        if (stat.size > MAX_READ_BYTES) return { ...empty, previewBlocked: true };
        const buf = readFileSync(abs);
        if (buf.includes(0)) {
          isBinary = true;
        } else {
          text = buf.slice(0, MAX_READ_BYTES).toString("utf8");
        }
      }
    } catch {
      // ignore read failure
    }
    if (isBinary) {
      return {
        path: file.path,
        area: file.area,
        lang,
        isBinary: true,
        additions: 0,
        deletions: 0,
        unifiedText: `Binary untracked file: ${file.path}`,
        hunks: [],
        patchHeaderLines: [],
      };
    }

    const built = buildDiffHunks(null, text);
    const parsedHunks: GitParsedHunk[] = built.hunks.map((h, index) => {
      const oldCount = h.lines.filter((l) => !l.startsWith("+")).length;
      const newCount = h.lines.filter((l) => !l.startsWith("-")).length;
      return {
        index,
        header: `@@ -${h.oldStart},${oldCount} +${h.newStart},${newCount} @@`,
        oldStart: h.oldStart,
        oldCount,
        newStart: h.newStart,
        newCount,
        lines: h.lines,
        rawPatchLines: h.lines,
      };
    });
    const patchHeaderLines = [
      `diff --git a/${file.path} b/${file.path}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${file.path}`,
    ];
    const unifiedText =
      parsedHunks.length > 0
        ? [
            ...patchHeaderLines,
            ...parsedHunks.flatMap((h) => [h.header, ...h.rawPatchLines]),
          ].join("\n")
        : "";
    return {
      path: file.path,
      area: file.area,
      lang,
      isBinary: false,
      additions: built.added,
      deletions: built.removed,
      unifiedText,
      hunks: parsedHunks,
      ...(opts?.includeFileContent ? { fileContent: text } : {}),
      patchHeaderLines,
    };
  }

  const wsArgs = opts?.ignoreWhitespace ? ["-w"] : [];
  const pathArgs = (file.origPath ? [file.origPath, file.path] : [file.path]).map(path => `:(literal)${path}`);
  let patchRes: GitCommandResult;
  if (file.area === "staged") {
    patchRes = runGitCli(
      ["diff", "--cached", "--no-ext-diff", "--no-color", "-M", ...wsArgs, "--", ...pathArgs],
      repoRoot,
    );
  } else if (file.area === "head") {
    patchRes = runGitCli(
      ["show", "--root", "--format=", "--no-ext-diff", "--no-color", "-M", ...wsArgs, "HEAD", "--", ...pathArgs],
      repoRoot,
    );
  } else {
    patchRes = runGitCli(
      ["diff", "--no-ext-diff", "--no-color", "-M", ...wsArgs, "--", ...pathArgs],
      repoRoot,
    );
  }

  const unifiedText = patchRes.ok ? patchRes.stdout : "";
  const parsed = parseUnifiedPatch(unifiedText);
  const fileContent =
    opts?.includeFileContent && !parsed.isBinary
      ? readWorktreeOrObjectText(repoRoot, file)
      : undefined;

  return {
    path: file.path,
    area: file.area,
    lang,
    ...(media ? { media } : {}),
    isBinary: parsed.isBinary || Boolean(file.binary),
    additions: parsed.additions || file.additions,
    deletions: parsed.deletions || file.deletions,
    unifiedText,
    hunks: parsed.hunks,
    ...(fileContent !== undefined ? { fileContent } : {}),
    patchHeaderLines: parsed.patchHeaderLines,
  };
}

export function stageFile(repoRoot: string, file: GitChangedFile): GitCommandResult {
  const paths = file.origPath ? [file.origPath, file.path] : [file.path];
  return runGitCli(["add", "-A", "--", ...paths], repoRoot);
}

function hasHeadCommit(repoRoot: string): boolean {
  return runGitCli(["rev-parse", "--verify", "--quiet", "HEAD"], repoRoot).ok;
}

export function unstageFile(repoRoot: string, file: GitChangedFile): GitCommandResult {
  const paths = file.origPath ? [file.origPath, file.path] : [file.path];
  if (!hasHeadCommit(repoRoot)) {
    return runGitCli(["rm", "--cached", "-q", "-f", "--", ...paths], repoRoot);
  }
  return runGitCli(["reset", "-q", "HEAD", "--", ...paths], repoRoot);
}

export function stageAll(repoRoot: string): GitCommandResult {
  return runGitCli(["add", "-A"], repoRoot);
}

export function unstageAll(repoRoot: string): GitCommandResult {
  if (!hasHeadCommit(repoRoot)) {
    return runGitCli(["rm", "--cached", "-q", "-r", "-f", "--", "."], repoRoot);
  }
  return runGitCli(["reset", "-q", "HEAD"], repoRoot);
}

export function discardFile(repoRoot: string, file: GitChangedFile): GitCommandResult {
  if (file.area !== "unstaged") {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "Only unstaged files can be discarded directly",
    };
  }
  if (file.kind === "untracked") {
    const abs = resolve(repoRoot, file.path);
    const rel = relative(repoRoot, abs);
    if (!rel || isAbsolute(rel) || rel.startsWith("..")) {
      return { ok: false, exitCode: 1, stdout: "", stderr: "Refusing path outside repo root" };
    }
    try {
      unlinkSync(abs);
      return { ok: true, exitCode: 0, stdout: "", stderr: "" };
    } catch (err) {
      return {
        ok: false,
        exitCode: 1,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
      };
    }
  }
  return runGitCli(["checkout", "--", file.path], repoRoot);
}

export function stageHunk(
  repoRoot: string,
  diff: GitFileDiff,
  hunkIndex: number,
): GitCommandResult {
  const patch = buildSingleHunkPatch(diff, hunkIndex);
  if (!patch) {
    return { ok: false, exitCode: 1, stdout: "", stderr: "Hunk not found" };
  }
  return runGitCli(["apply", "--cached", "--whitespace=nowarn", "-"], repoRoot, patch);
}

export function unstageHunk(
  repoRoot: string,
  diff: GitFileDiff,
  hunkIndex: number,
): GitCommandResult {
  const patch = buildSingleHunkPatch(diff, hunkIndex);
  if (!patch) {
    return { ok: false, exitCode: 1, stdout: "", stderr: "Hunk not found" };
  }
  return runGitCli(["apply", "--cached", "-R", "--whitespace=nowarn", "-"], repoRoot, patch);
}

export function commitChanges(
  repoRoot: string,
  summary: string,
  description = "",
  amend = false,
): GitCommandResult {
  const cleanSummary = summary.trim();
  const cleanDesc = description.trim();
  if (!cleanSummary && !amend) {
    return {
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "Commit summary cannot be empty",
    };
  }
  const message = cleanDesc ? `${cleanSummary}\n\n${cleanDesc}` : cleanSummary;
  const args = ["commit"];
  if (amend) args.push("--amend");
  if (message) {
    args.push("-m", message);
  } else if (amend) {
    args.push("--no-edit");
  }
  return runGitCli(args, repoRoot);
}
