import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, posix, relative, resolve } from "node:path";

const METADATA: Record<string, true> = {
  ".git": true, ".ds_store": true, ".appledouble": true, ".lsoverride": true,
  ".localized": true, ".spotlight-v100": true, ".trashes": true, ".fseventsd": true,
  ".temporaryitems": true, ".documentrevisions-v100": true, "icon\r": true,
  "thumbs.db": true, "ehthumbs.db": true, "desktop.ini": true, "$recycle.bin": true,
};

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "build",
  "target",
  ".venv",
  "__pycache__",
  ".cache",
  ".turbo",
  ".idea",
  ".vscode",
]);

export interface FileEntry {
  path: string;
  name: string;
  dir: string;
  directory?: boolean;
}

/** List one level only, including locations outside the workspace index. */
export async function listDirectory(cwd: string, prefix: string): Promise<FileEntry[]> {
  const dir = prefix.replaceAll("\\ ", " ");
  const base = dir.startsWith("~/") ? homedir() : cwd;
  const path = resolve(base, dir.startsWith("~/") ? dir.slice(2) : dir);
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  const files: FileEntry[] = [];
  const parent = posix.dirname(dir + ".");
  for (const entry of entries) {
    if (entry.name.startsWith("._") || METADATA[entry.name.toLowerCase()] === true) continue;
    const directory = entry.isSymbolicLink()
      ? await stat(join(path, entry.name)).then((target) => target.isDirectory(), () => null)
      : entry.isDirectory();
    if (directory === null) continue;
    const name = entry.name + (directory ? "/" : "");
    files.push({ name, path: dir + name, dir: parent === "." ? "" : parent, directory });
  }
  return files.sort((a, b) =>
    Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
  );
}

/**
 * Bounded, fast workspace file scanner for `@file` completion.
 * Caps depth and count so it never hangs on large directories (like $HOME).
 */
export async function scanWorkspaceFiles(
  root: string,
  maxFiles = 800,
  maxDepth = 5,
): Promise<FileEntry[]> {
  const results: FileEntry[] = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxFiles) break;
      if (ent.name.startsWith("._") || METADATA[ent.name.toLowerCase()] === true || IGNORED_DIRS.has(ent.name)) continue;

      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        // Avoid walking giant home/appdata folders when launched from C:\Users\<user>
        if (depth === 0 && (ent.name === "AppData" || ent.name === "OneDrive")) continue;
        await walk(full, depth + 1);
      } else if (ent.isFile()) {
        const rel = relative(root, full).replace(/\\/g, "/");
        const slash = rel.lastIndexOf("/");
        results.push({
          path: rel,
          name: slash === -1 ? rel : rel.slice(slash + 1),
          dir: slash === -1 ? "" : rel.slice(0, slash),
        });
      }
    }
  }

  await walk(root, 0);
  return results;
}

export interface MatchResult<T> {
  item: T;
  score: number;
  hits: Array<[number, number]>;
}

/**
 * Case-insensitive substring + fuzzy matcher returning UTF-16 hit ranges for Tern's `picker`.
 */
export function fuzzyMatch<T>(
  items: T[],
  query: string,
  getText: (item: T) => string,
  limit = 60,
): Array<MatchResult<T>> {
  const q = query.trim().toLowerCase();
  if (!q) {
    return items.slice(0, limit).map((item) => ({ item, score: 0, hits: [] }));
  }

  const scored: Array<MatchResult<T>> = [];

  for (const item of items) {
    const raw = getText(item);
    const low = raw.toLowerCase();

    // 1. Exact contiguous match (highest priority)
    const idx = low.indexOf(q);
    if (idx !== -1) {
      const boundaryBonus = idx === 0 || low[idx - 1] === "/" || low[idx - 1] === "-" ? 50 : 0;
      scored.push({
        item,
        score: 1000 + boundaryBonus - idx - raw.length * 0.1,
        hits: [[idx, idx + q.length]],
      });
      continue;
    }

    // 2. Fuzzy subsequence match
    let qi = 0;
    const hits: Array<[number, number]> = [];
    let score = 0;
    let prevHit = -2;
    for (let i = 0; i < low.length && qi < q.length; i++) {
      if (low[i] === q[qi]) {
        if (i === prevHit + 1 && hits.length > 0) {
          hits[hits.length - 1]![1] = i + 1;
          score += 12;
        } else {
          hits.push([i, i + 1]);
          score += i === 0 || low[i - 1] === "/" || low[i - 1] === "_" || low[i - 1] === "-" ? 10 : 3;
        }
        prevHit = i;
        qi++;
      }
    }

    if (qi === q.length) {
      scored.push({ item, score: score - raw.length * 0.1, hits });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
