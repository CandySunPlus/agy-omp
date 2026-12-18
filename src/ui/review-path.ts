import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

/** Resolve symlinks and Windows 8.3 short aliases so Git and cwd paths compare on one root. */
export function canonicalPath(path: string): string {
  const real = realpathSync.native ?? realpathSync;
  return real(path);
}

// Git revisions may refer to deleted paths. Walk only existing components and
// reject links, including dangling links, before giving a path to the host.
export function reviewPath(cwd: string, source: string): string | undefined {
  if (!source || /[\x00-\x1f\x7f]/.test(source)) return;
  try {
    const base = canonicalPath(cwd);
    let rel: string;
    if (isAbsolute(source)) {
      const normalized = resolve(source);
      const fromCwd = relative(resolve(cwd), normalized);
      rel = !fromCwd || isAbsolute(fromCwd) || fromCwd === ".." || fromCwd.startsWith(`..${sep}`)
        ? relative(base, normalized)
        : fromCwd;
    } else {
      rel = relative(base, resolve(base, source));
    }
    if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return;
    const target = resolve(base, rel);
    let parent = base;
    for (const part of rel.split(sep)) {
      if (part.toLowerCase() === ".git") return;
      parent = resolve(parent, part);
      const stat = lstatSync(parent, { throwIfNoEntry: false });
      if (!stat) break;
      if (stat.isSymbolicLink() || (parent === target ? !stat.isFile() : !stat.isDirectory())) return;
    }
    return target;
  } catch {
    return;
  }
}
