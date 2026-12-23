#!/usr/bin/env bun
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { SEMVER_RE } from "./bump-version.ts";

export interface ReleaseAssetInfo {
  name: string;
  path: string;
  size: number;
  sha256: string;
}

export interface BuildReleaseOptions {
  rootDir: string;
  outDir: string;
  versionOverride?: string;
  skipVersionCheck?: boolean;
}

export interface BuildReleaseResult {
  version: string;
  tag: string;
  commit: string;
  outDir: string;
  assets: ReleaseAssetInfo[];
  checksumsFile: string;
}

export function parsePluginTomlVersion(toml: string): string | null {
  const match = toml.match(/^\s*version\s*=\s*"([^"]+)"/m);
  return match ? match[1]!.trim() : null;
}

export function assertVersionsSynced(
  pkgVersion: string,
  pluginVersion: string | null,
  expectedVersion?: string,
): string {
  const pkg = pkgVersion.trim();
  if (!SEMVER_RE.test(pkg)) {
    throw new Error(`Invalid package.json version "${pkgVersion}". Expected X.Y.Z`);
  }
  if (!pluginVersion || !pluginVersion.trim()) {
    throw new Error('Missing `version` field in plugin/plugin.toml.');
  }
  const plugin = pluginVersion.trim();
  if (pkg !== plugin) {
    throw new Error(
      `Version mismatch: package.json (${pkg}) !== plugin/plugin.toml (${plugin}).`,
    );
  }
  if (expectedVersion !== undefined) {
    const expected = expectedVersion.trim().replace(/^v/, "");
    if (!SEMVER_RE.test(expected)) {
      throw new Error(`Invalid expected version "${expectedVersion}". Expected X.Y.Z`);
    }
    if (expected !== pkg) {
      throw new Error(
        `Version mismatch: requested ${expected} but repository version is ${pkg}.`,
      );
    }
  }
  return pkg;
}

export function formatSha256Sums(entries: Array<{ hash: string; file: string }>): string {
  return `${entries.map((entry) => `${entry.hash}  ${entry.file}`).join("\n")}\n`;
}

function sha256File(filePath: string): string {
  const data = readFileSync(filePath);
  return createHash("sha256").update(data).digest("hex");
}

function ensureBunShebang(code: string): string {
  const normalized = code.replace(/\r\n/g, "\n");
  if (normalized.startsWith("#!/usr/bin/env bun\n")) {
    return normalized;
  }
  const withoutShebang = normalized.startsWith("#!")
    ? normalized.slice(normalized.indexOf("\n") + 1)
    : normalized;
  return `#!/usr/bin/env bun\n${withoutShebang}`;
}

function resolveGitCommit(rootDir: string): string {
  const proc = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
    cwd: rootDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode === 0) {
    const sha = proc.stdout.toString().trim();
    if (sha) return sha;
  }
  return "unknown";
}

function runCommandOrThrow(cmd: string[], cwd: string, label: string): string {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const stdout = proc.stdout.toString().trim();
    const stderr = proc.stderr.toString().trim();
    throw new Error(
      `${label} failed (exit ${proc.exitCode}): ${stderr || stdout || cmd.join(" ")}`,
    );
  }
  return proc.stdout.toString();
}

async function bundleEntrypoint(entrypoint: string, outPath: string): Promise<void> {
  const result = await Bun.build({
    entrypoints: [entrypoint],
    target: "bun",
    minify: true,
    sourcemap: "none",
  });
  if (!result.success || result.outputs.length === 0) {
    const logs = result.logs.map((log) => log.message).join("\n");
    throw new Error(`Failed to bundle ${entrypoint}${logs ? `:\n${logs}` : ""}`);
  }
  const rawCode = await result.outputs[0]!.text();
  writeFileSync(outPath, ensureBunShebang(rawCode), "utf8");
  chmodSync(outPath, 0o755);
}

function createZipArchive(stageParent: string, archiveRootName: string, zipPath: string): void {
  const zipBin = Bun.which("zip");
  if (zipBin) {
    runCommandOrThrow([zipBin, "-rq", zipPath, archiveRootName], stageParent, "zip archive");
    return;
  }

  const pythonBin = Bun.which("python3") ?? Bun.which("python");
  if (pythonBin) {
    const pyScript = [
      "import os, stat, sys, zipfile",
      "stage_parent, root_name, out_zip = sys.argv[1], sys.argv[2], sys.argv[3]",
      "root_dir = os.path.join(stage_parent, root_name)",
      "with zipfile.ZipFile(out_zip, 'w', compression=zipfile.ZIP_DEFLATED) as zf:",
      "    for dirpath, dirnames, filenames in os.walk(root_dir):",
      "        dirnames.sort()",
      "        filenames.sort()",
      "        for fn in filenames:",
      "            full = os.path.join(dirpath, fn)",
      "            rel = os.path.relpath(full, stage_parent).replace(os.sep, '/')",
      "            st = os.stat(full)",
      "            zi = zipfile.ZipInfo(rel)",
      "            zi.external_attr = ((stat.S_IFREG | stat.S_IMODE(st.st_mode)) & 0xFFFF) << 16",
      "            with open(full, 'rb') as fh:",
      "                zf.writestr(zi, fh.read(), compress_type=zipfile.ZIP_DEFLATED)",
    ].join("\n");
    runCommandOrThrow(
      [pythonBin, "-c", pyScript, stageParent, archiveRootName, zipPath],
      stageParent,
      "python zipfile archive",
    );
    return;
  }

  if (process.platform === "win32") {
    const psBin = Bun.which("pwsh") ?? Bun.which("powershell");
    if (psBin) {
      const sourceDir = join(stageParent, archiveRootName);
      runCommandOrThrow(
        [
          psBin,
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Compress-Archive -Path '${sourceDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
        ],
        stageParent,
        "PowerShell Compress-Archive",
      );
      return;
    }
  }

  throw new Error("Could not find `zip`, `python3`, or PowerShell to create .zip archive.");
}

export async function buildRelease(options: BuildReleaseOptions): Promise<BuildReleaseResult> {
  const rootDir = resolve(options.rootDir);
  const outDir = resolve(options.outDir);

  const requiredFiles = [
    "package.json",
    "src/index.ts",
    "src/acp-proxy.ts",
    "plugin/plugin.toml",
    "plugin/host.luau",
    "plugin/window.luau",
    "plugin/widget.css",
    "install.sh",
    "install.ps1",
    "LICENSE",
    "README.md",
  ];

  for (const relPath of requiredFiles) {
    const absPath = join(rootDir, relPath);
    if (!existsSync(absPath)) {
      throw new Error(`Required release file is missing: ${absPath}`);
    }
  }

  const pkg = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8")) as {
    version?: string;
  };
  const pluginToml = readFileSync(join(rootDir, "plugin/plugin.toml"), "utf8");
  const pluginVersion = parsePluginTomlVersion(pluginToml);

  let version: string;
  if (options.skipVersionCheck) {
    const candidate = (options.versionOverride ?? pkg.version ?? "").trim().replace(/^v/, "");
    if (!SEMVER_RE.test(candidate)) {
      throw new Error(`Invalid version "${candidate}". Expected X.Y.Z`);
    }
    version = candidate;
  } else {
    version = assertVersionsSynced(pkg.version ?? "", pluginVersion, options.versionOverride);
  }

  const tag = `v${version}`;
  const archiveRootName = `agy-omp-${tag}`;
  const commit = resolveGitCommit(rootDir);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const stageParent = join(outDir, "stage");
  const stageRoot = join(stageParent, archiveRootName);
  const stageBin = join(stageRoot, "bin");
  const stagePlugin = join(stageRoot, "plugin");

  try {
    mkdirSync(stageBin, { recursive: true });
    mkdirSync(stagePlugin, { recursive: true });

    const agyOmpOut = join(stageBin, "agy-omp.js");
    const agyAcpOmpOut = join(stageBin, "agy-acp-omp.js");

    await bundleEntrypoint(join(rootDir, "src/index.ts"), agyOmpOut);
    await bundleEntrypoint(join(rootDir, "src/acp-proxy.ts"), agyAcpOmpOut);

    // Smoke test both bundled entrypoints against current Bun runtime
    const ompVersionStdout = runCommandOrThrow(
      [process.execPath, agyOmpOut, "--version"],
      stageRoot,
      "smoke test agy-omp --version",
    ).trim();
    const expectedOmpVersion = `agy-omp ${pkg.version?.trim() || version}`;
    if (!options.skipVersionCheck && ompVersionStdout !== expectedOmpVersion) {
      throw new Error(
        `Unexpected agy-omp --version output: "${ompVersionStdout}" (expected "${expectedOmpVersion}")`,
      );
    }

    const ompHelpStdout = runCommandOrThrow(
      [process.execPath, agyOmpOut, "--help"],
      stageRoot,
      "smoke test agy-omp --help",
    );
    if (!ompHelpStdout.includes("agy-omp")) {
      throw new Error("agy-omp --help output did not include expected header.");
    }

    const proxyVersionStdout = runCommandOrThrow(
      [process.execPath, agyAcpOmpOut, "--version"],
      stageRoot,
      "smoke test agy-acp-omp --version",
    ).trim();
    const expectedProxyVersion = `agy-acp-omp ${pkg.version?.trim() || version}`;
    if (!options.skipVersionCheck && proxyVersionStdout !== expectedProxyVersion) {
      throw new Error(
        `Unexpected agy-acp-omp --version output: "${proxyVersionStdout}" (expected "${expectedProxyVersion}")`,
      );
    }

    for (const file of ["plugin.toml", "host.luau", "window.luau", "widget.css"]) {
      copyFileSync(join(rootDir, "plugin", file), join(stagePlugin, file));
    }
    copyFileSync(join(rootDir, "LICENSE"), join(stageRoot, "LICENSE"));
    copyFileSync(join(rootDir, "README.md"), join(stageRoot, "README.md"));

    const manifest = {
      name: "agy-omp",
      version,
      tag,
      commit,
      builtAt: new Date().toISOString(),
      runtime: "bun",
      bins: ["bin/agy-omp.js", "bin/agy-acp-omp.js"],
      plugin: ["plugin/plugin.toml", "plugin/host.luau", "plugin/window.luau", "plugin/widget.css"],
    };
    writeFileSync(join(stageRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

    const tarName = `${archiveRootName}.tar.gz`;
    const tarPath = join(outDir, tarName);
    runCommandOrThrow(
      ["tar", "-czf", tarPath, "-C", stageParent, archiveRootName],
      rootDir,
      "tar.gz archive",
    );

    const zipName = `${archiveRootName}.zip`;
    const zipPath = join(outDir, zipName);
    createZipArchive(stageParent, archiveRootName, zipPath);

    const installShOut = join(outDir, "install.sh");
    const installPs1Out = join(outDir, "install.ps1");
    copyFileSync(join(rootDir, "install.sh"), installShOut);
    chmodSync(installShOut, 0o755);
    copyFileSync(join(rootDir, "install.ps1"), installPs1Out);

    const assetNames = [tarName, zipName, "install.sh", "install.ps1"];
    const assets: ReleaseAssetInfo[] = assetNames.map((name) => {
      const path = join(outDir, name);
      return {
        name,
        path,
        size: statSync(path).size,
        sha256: sha256File(path),
      };
    });

    const checksumsFile = join(outDir, "SHA256SUMS.txt");
    writeFileSync(
      checksumsFile,
      formatSha256Sums(assets.map((asset) => ({ hash: asset.sha256, file: asset.name }))),
      "utf8",
    );

    return {
      version,
      tag,
      commit,
      outDir,
      assets,
      checksumsFile,
    };
  } finally {
    rmSync(stageParent, { recursive: true, force: true });
  }
}

function parseCliArgs(argv: string[]): {
  outDir: string;
  versionOverride?: string;
  skipVersionCheck: boolean;
  showHelp: boolean;
} {
  let outDir = "dist/release";
  let versionOverride: string | undefined;
  let skipVersionCheck = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      showHelp = true;
    } else if (arg === "--out-dir" && i + 1 < argv.length) {
      outDir = argv[++i]!;
    } else if (arg === "--version" && i + 1 < argv.length) {
      versionOverride = argv[++i]!;
    } else if (arg === "--skip-version-check") {
      skipVersionCheck = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { outDir, versionOverride, skipVersionCheck, showHelp };
}

function printHelp(): void {
  process.stdout.write(
    [
      "Usage: bun run scripts/build-release.ts [options]",
      "",
      "Options:",
      "  --out-dir <dir>         Output directory (default: dist/release)",
      "  --version <ver>         Assert release matches version (e.g. 0.1.0 or v0.1.0)",
      "  --skip-version-check    Skip version sync check across package.json/plugin.toml",
      "  -h, --help              Show this help",
      "",
    ].join("\n"),
  );
}

if (import.meta.main) {
  try {
    const cli = parseCliArgs(process.argv.slice(2));
    if (cli.showHelp) {
      printHelp();
      process.exit(0);
    }

    const rootDir = resolve(import.meta.dir, "..");
    const result = await buildRelease({
      rootDir,
      outDir: resolve(rootDir, cli.outDir),
      versionOverride: cli.versionOverride,
      skipVersionCheck: cli.skipVersionCheck,
    });

    process.stdout.write(`Built release ${result.tag} (commit ${result.commit}) in ${result.outDir}:\n`);
    for (const asset of result.assets) {
      const kb = (asset.size / 1024).toFixed(1);
      process.stdout.write(`  - ${asset.name} (${kb} KB)  sha256:${asset.sha256.slice(0, 12)}...\n`);
    }
    process.stdout.write(`  - SHA256SUMS.txt\n`);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}
