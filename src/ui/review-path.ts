import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

// Git revisions may refer to deleted paths. Walk only existing components and
// reject links, including dangling links, before giving a path to the host.
export function reviewPath(cwd: string, source: string): string | undefined {
  if (!source || /[\x00-\x1f\x7f]/.test(source)) return;
  try {
    const base = realpathSync(cwd);
    const target = resolve(base, source);
    const rel = relative(base, target);
    if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return;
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
