#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function computeNextVersion(current: string, input: string): string {
  const cur = current.trim().replace(/^v/, "");
  const curMatch = cur.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!curMatch) {
    throw new Error(`Invalid current version "${current}". Expected X.Y.Z`);
  }

  const major = Number(curMatch[1]);
  const minor = Number(curMatch[2]);
  const patch = Number(curMatch[3]);
  const prerelease = curMatch[4];

  const target = input.trim();
  if (!target) {
    throw new Error("Missing target version or bump kind (patch | minor | major | X.Y.Z).");
  }

  if (target === "major") {
    return `${major + 1}.0.0`;
  }
  if (target === "minor") {
    return `${major}.${minor + 1}.0`;
  }
  if (target === "patch") {
    return prerelease ? `${major}.${minor}.${patch}` : `${major}.${minor}.${patch + 1}`;
  }

  const explicit = target.replace(/^v/, "");
  if (!SEMVER_RE.test(explicit)) {
    throw new Error(
      `Invalid version or bump target "${input}". Expected patch | minor | major | X.Y.Z`,
    );
  }
  return explicit;
}

export function updatePluginTomlVersion(toml: string, nextVersion: string): string {
  if (!SEMVER_RE.test(nextVersion)) {
    throw new Error(`Invalid semver version "${nextVersion}".`);
  }
  const re = /^(version\s*=\s*")([^"]+)(")/m;
  if (!re.test(toml)) {
    throw new Error('Could not find `version = "..."` in plugin/plugin.toml');
  }
  return toml.replace(re, `$1${nextVersion}$3`);
}

export function bumpProjectVersion(
  rootDir: string,
  target: string,
): { previous: string; next: string } {
  const pkgPath = join(rootDir, "package.json");
  const tomlPath = join(rootDir, "plugin", "plugin.toml");

  const pkgRaw = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(pkgRaw) as { version?: unknown; [key: string]: unknown };
  if (typeof pkg.version !== "string" || !pkg.version.trim()) {
    throw new Error(`Invalid or missing version in ${pkgPath}`);
  }

  const previous = pkg.version.trim();
  const next = computeNextVersion(previous, target);

  pkg.version = next;
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  const tomlRaw = readFileSync(tomlPath, "utf8");
  const updatedToml = updatePluginTomlVersion(tomlRaw, next);
  writeFileSync(tomlPath, updatedToml, "utf8");

  return { previous, next };
}

function printUsage(stream: NodeJS.WritableStream): void {
  stream.write(
    [
      "Usage: bun run scripts/bump-version.ts <patch | minor | major | X.Y.Z>",
      "",
      "Updates version in both package.json and plugin/plugin.toml.",
      "",
    ].join("\n"),
  );
}

if (import.meta.main) {
  const arg = process.argv[2];
  if (!arg || arg === "-h" || arg === "--help") {
    printUsage(process.stderr);
    process.exit(1);
  }

  try {
    const rootDir = resolve(import.meta.dir, "..");
    const { previous, next } = bumpProjectVersion(rootDir, arg);
    process.stdout.write(
      [
        `Updated version: ${previous} -> ${next}`,
        "  - package.json",
        "  - plugin/plugin.toml",
        "",
        "Next steps:",
        `  git add package.json plugin/plugin.toml && git commit -m "chore(release): bump version to v${next}"`,
        "  git checkout main && git merge dev && git push origin main",
        "",
      ].join("\n"),
    );
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
