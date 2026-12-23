import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  assertVersionsSynced,
  buildRelease,
  formatSha256Sums,
  parsePluginTomlVersion,
} from "../scripts/build-release.ts";
import {
  bumpProjectVersion,
  computeNextVersion,
  updatePluginTomlVersion,
} from "../scripts/bump-version.ts";
import { AGY_OMP_VERSION } from "../src/version.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const tempRoots: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

afterAll(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("version parity & bump helpers", () => {
  test("package.json, plugin/plugin.toml, and src/version.ts share the same version", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
      version: string;
    };
    const pluginVersion = parsePluginTomlVersion(
      readFileSync(join(REPO_ROOT, "plugin", "plugin.toml"), "utf8"),
    );

    expect(pkg.version).toBe(AGY_OMP_VERSION);
    expect(pluginVersion).toBe(pkg.version);
    expect(assertVersionsSynced(pkg.version, pluginVersion)).toBe(pkg.version);
  });

  test("computeNextVersion handles patch, minor, major, explicit semver, and invalid inputs", () => {
    expect(computeNextVersion("0.1.0", "patch")).toBe("0.1.1");
    expect(computeNextVersion("0.1.0", "minor")).toBe("0.2.0");
    expect(computeNextVersion("0.1.0", "major")).toBe("1.0.0");
    expect(computeNextVersion("0.1.0-rc.1", "patch")).toBe("0.1.0");
    expect(computeNextVersion("0.1.0", "0.2.5")).toBe("0.2.5");
    expect(computeNextVersion("0.1.0", "v1.2.3-beta.1")).toBe("1.2.3-beta.1");

    expect(() => computeNextVersion("0.1.0", "")).toThrow();
    expect(() => computeNextVersion("0.1.0", "invalid")).toThrow();
    expect(() => computeNextVersion("not-semver", "patch")).toThrow();
  });

  test("updatePluginTomlVersion and bumpProjectVersion update both files cleanly", () => {
    const toml = [
      "schema = 1",
      'id = "agy-omp"',
      'version = "0.1.0"',
      'host = "host.luau"',
      "",
    ].join("\n");

    const updated = updatePluginTomlVersion(toml, "0.2.0");
    expect(updated).toContain('version = "0.2.0"');
    expect(updated).toContain('id = "agy-omp"');
    expect(() => updatePluginTomlVersion('id = "agy-omp"\n', "0.2.0")).toThrow();
    expect(() => updatePluginTomlVersion(toml, "bad")).toThrow();

    const synthRoot = makeTempDir("agy-omp-bump-");
    mkdirSync(join(synthRoot, "plugin"), { recursive: true });
    writeFileSync(
      join(synthRoot, "package.json"),
      `${JSON.stringify({ name: "agy-omp", version: "0.1.0" }, null, 2)}\n`,
      "utf8",
    );
    writeFileSync(join(synthRoot, "plugin", "plugin.toml"), toml, "utf8");

    const res = bumpProjectVersion(synthRoot, "minor");
    expect(res).toEqual({ previous: "0.1.0", next: "0.2.0" });

    const nextPkg = JSON.parse(readFileSync(join(synthRoot, "package.json"), "utf8")) as {
      version: string;
    };
    const nextToml = readFileSync(join(synthRoot, "plugin", "plugin.toml"), "utf8");
    expect(nextPkg.version).toBe("0.2.0");
    expect(parsePluginTomlVersion(nextToml)).toBe("0.2.0");
  });

  test("assertVersionsSynced rejects mismatched or invalid versions", () => {
    expect(() => assertVersionsSynced("0.1.0", "0.2.0")).toThrow(/mismatch/i);
    expect(() => assertVersionsSynced("0.1.0", null)).toThrow(/missing/i);
    expect(() => assertVersionsSynced("bad", "bad")).toThrow(/invalid/i);
    expect(() => assertVersionsSynced("0.1.0", "0.1.0", "v0.2.0")).toThrow(/mismatch/i);
    expect(assertVersionsSynced("0.1.0", "0.1.0", "v0.1.0")).toBe("0.1.0");
  });

  test("formatSha256Sums uses standard sha256sum formatting", () => {
    expect(
      formatSha256Sums([
        { hash: "abc123", file: "a.tar.gz" },
        { hash: "def456", file: "b.zip" },
      ]),
    ).toBe("abc123  a.tar.gz\ndef456  b.zip\n");
  });
});

describe("release build & install.sh end-to-end", () => {
  let builtOutDir = "";
  let builtTag = "";
  let builtVersion = "";
  let tarArchivePath = "";

  test("buildRelease creates verified bundles, archives, and SHA256SUMS.txt", async () => {
    builtOutDir = makeTempDir("agy-omp-release-out-");
    const result = await buildRelease({
      rootDir: REPO_ROOT,
      outDir: builtOutDir,
    });

    builtVersion = result.version;
    builtTag = result.tag;
    tarArchivePath = join(builtOutDir, `agy-omp-${builtTag}.tar.gz`);
    const zipArchivePath = join(builtOutDir, `agy-omp-${builtTag}.zip`);

    expect(result.version).toBe(AGY_OMP_VERSION);
    expect(result.tag).toBe(`v${AGY_OMP_VERSION}`);
    expect(existsSync(tarArchivePath)).toBe(true);
    expect(existsSync(zipArchivePath)).toBe(true);
    expect(existsSync(join(builtOutDir, "install.sh"))).toBe(true);
    expect(existsSync(join(builtOutDir, "install.ps1"))).toBe(true);
    expect(existsSync(result.checksumsFile)).toBe(true);
    expect(existsSync(join(builtOutDir, "stage"))).toBe(false);

    // Verify SHA256SUMS.txt matches every asset on disk
    const sumsLines = readFileSync(result.checksumsFile, "utf8").trim().split("\n");
    expect(sumsLines.length).toBe(4);
    for (const line of sumsLines) {
      const [expectedHash, fileName] = line.split(/\s+/);
      expect(expectedHash).toBeDefined();
      expect(fileName).toBeDefined();
      const actualHash = createHash("sha256")
        .update(readFileSync(join(builtOutDir, fileName!)))
        .digest("hex");
      expect(actualHash).toBe(expectedHash);
    }

    // Extract .tar.gz and verify staged files + executable bundles
    const extractDir = makeTempDir("agy-omp-tar-extract-");
    const untar = Bun.spawnSync(["tar", "-xzf", tarArchivePath, "-C", extractDir], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(untar.exitCode).toBe(0);

    const pkgRoot = join(extractDir, `agy-omp-${builtTag}`);
    const manifest = JSON.parse(readFileSync(join(pkgRoot, "manifest.json"), "utf8")) as {
      name: string;
      version: string;
      tag: string;
      runtime: string;
      bins: string[];
      plugin: string[];
    };
    expect(manifest.name).toBe("agy-omp");
    expect(manifest.version).toBe(builtVersion);
    expect(manifest.tag).toBe(builtTag);
    expect(manifest.runtime).toBe("bun");
    expect(manifest.bins).toEqual(["bin/agy-omp.js", "bin/agy-acp-omp.js"]);
    expect(manifest.plugin).toEqual([
      "plugin/plugin.toml",
      "plugin/host.luau",
      "plugin/window.luau",
      "plugin/widget.css",
    ]);

    for (const rel of [
      "bin/agy-omp.js",
      "bin/agy-acp-omp.js",
      "plugin/plugin.toml",
      "plugin/host.luau",
      "plugin/window.luau",
      "plugin/widget.css",
      "LICENSE",
      "README.md",
    ]) {
      expect(existsSync(join(pkgRoot, rel))).toBe(true);
    }

    const ompVerProc = Bun.spawnSync([process.execPath, join(pkgRoot, "bin/agy-omp.js"), "--version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(ompVerProc.exitCode).toBe(0);
    expect(ompVerProc.stdout.toString().trim()).toBe(`agy-omp ${builtVersion}`);

    const ompHelpProc = Bun.spawnSync([process.execPath, join(pkgRoot, "bin/agy-omp.js"), "--help"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(ompHelpProc.exitCode).toBe(0);
    expect(ompHelpProc.stdout.toString()).toContain("agy-omp");

    const proxyVerProc = Bun.spawnSync(
      [process.execPath, join(pkgRoot, "bin/agy-acp-omp.js"), "--version"],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(proxyVerProc.exitCode).toBe(0);
    expect(proxyVerProc.stdout.toString().trim()).toBe(`agy-acp-omp ${builtVersion}`);

    // Verify .zip integrity
    if (process.platform !== "win32") {
      const unzipBin = Bun.which("unzip");
      if (unzipBin) {
        const checkZip = Bun.spawnSync([unzipBin, "-t", zipArchivePath], {
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(checkZip.exitCode).toBe(0);
      } else {
        const pyBin = Bun.which("python3") ?? Bun.which("python");
        expect(pyBin).not.toBeNull();
        const checkZip = Bun.spawnSync([pyBin!, "-m", "zipfile", "-t", zipArchivePath], {
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(checkZip.exitCode).toBe(0);
      }
    }
  }, 30_000);

  if (process.platform !== "win32") {
    function createFakeTern(dir: string): { ternBin: string; logFile: string } {
      const ternBin = join(dir, "tern");
      const logFile = join(dir, "tern-calls.log");
      writeFileSync(logFile, "", "utf8");
      const script = [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `LOG_FILE='${logFile.replace(/'/g, "'\\''")}'`,
        'printf "%s\\n" "$*" >> "$LOG_FILE"',
        'if [ "${1:-}" = "plugin" ] && [ "${2:-}" = "dir" ]; then',
        `  printf "%s\\n" '${join(dir, "tern-plugins").replace(/'/g, "'\\''")}'`,
        "fi",
        "exit 0",
        "",
      ].join("\n");
      writeFileSync(ternBin, script, "utf8");
      chmodSync(ternBin, 0o755);
      return { ternBin, logFile };
    }

    test("install.sh installs shims, verifies CLI, registers Tern plugin, and uninstalls cleanly", () => {
      const sandbox = makeTempDir("agy-omp-sh-happy-");
      const homeDir = join(sandbox, "home");
      const binDir = join(sandbox, "bin");
      const installDir = join(sandbox, "share", "agy-omp");
      mkdirSync(homeDir, { recursive: true });

      const { ternBin, logFile } = createFakeTern(sandbox);
      const env = {
        ...process.env,
        HOME: homeDir,
        XDG_CONFIG_HOME: join(homeDir, ".config"),
        XDG_DATA_HOME: join(homeDir, ".local", "share"),
        AGY_OMP_BUN_BIN: process.execPath,
        AGY_OMP_TERN_BIN: ternBin,
      };

      const installProc = Bun.spawnSync(
        [
          "bash",
          join(REPO_ROOT, "install.sh"),
          "--archive",
          tarArchivePath,
          "--bin-dir",
          binDir,
          "--install-dir",
          installDir,
        ],
        { env, stdout: "pipe", stderr: "pipe" },
      );
      expect(installProc.exitCode).toBe(0);

      const ompShimOut = Bun.spawnSync([join(binDir, "agy-omp"), "--version"], {
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(ompShimOut.exitCode).toBe(0);
      expect(ompShimOut.stdout.toString().trim()).toBe(`agy-omp ${builtVersion}`);

      const proxyShimOut = Bun.spawnSync([join(binDir, "agy-acp-omp"), "--version"], {
        env,
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proxyShimOut.exitCode).toBe(0);
      expect(proxyShimOut.stdout.toString().trim()).toBe(`agy-acp-omp ${builtVersion}`);

      const installMeta = JSON.parse(readFileSync(join(installDir, "install-meta.json"), "utf8")) as {
        installDir: string;
        binDir: string;
        repo: string;
        noPlugin: boolean;
        ternPluginDir: string;
      };
      expect(installMeta).toEqual({
        installDir,
        binDir,
        repo: "CandySunPlus/agy-omp",
        noPlugin: false,
        ternPluginDir: "",
      });

      const ternLog = readFileSync(logFile, "utf8");
      expect(ternLog).toContain(`plugin install ${join(installDir, "plugin")} --force`);
      expect(ternLog).toContain("plugin reload");

      const uninstallProc = Bun.spawnSync(
        [
          "bash",
          join(REPO_ROOT, "install.sh"),
          "--uninstall",
          "--bin-dir",
          binDir,
          "--install-dir",
          installDir,
        ],
        { env, stdout: "pipe", stderr: "pipe" },
      );
      expect(uninstallProc.exitCode).toBe(0);
      expect(existsSync(join(binDir, "agy-omp"))).toBe(false);
      expect(existsSync(join(binDir, "agy-acp-omp"))).toBe(false);
      expect(existsSync(installDir)).toBe(false);

      const postUninstallLog = readFileSync(logFile, "utf8");
      expect(postUninstallLog).toContain("plugin remove agy-omp");
    });

    test("install.sh prompts to install Bun when Bun runtime is missing", () => {
      const sandbox = makeTempDir("agy-omp-sh-nobun-");
      const homeDir = join(sandbox, "home");
      const binDir = join(sandbox, "bin");
      const installDir = join(sandbox, "share", "agy-omp");
      const cleanPathDir = join(sandbox, "posix-tools");
      mkdirSync(homeDir, { recursive: true });
      mkdirSync(cleanPathDir, { recursive: true });

      for (const tool of [
        "bash",
        "sh",
        "mkdir",
        "rm",
        "cp",
        "chmod",
        "cat",
        "sed",
        "awk",
        "tar",
        "mktemp",
        "dirname",
        "basename",
        "tr",
        "head",
        "printf",
      ]) {
        const resolved = Bun.which(tool);
        if (resolved) {
          symlinkSync(resolved, join(cleanPathDir, tool));
        }
      }

      const env: Record<string, string> = {
        HOME: homeDir,
        PATH: cleanPathDir,
        BUN_INSTALL: join(homeDir, ".bun"),
        AGY_OMP_IGNORE_SYSTEM_BUN: "1",
        AGY_OMP_IGNORE_SYSTEM_TERN: "1",
      };

      const proc = Bun.spawnSync(
        [
          join(cleanPathDir, "bash"),
          join(REPO_ROOT, "install.sh"),
          "--archive",
          tarArchivePath,
          "--bin-dir",
          binDir,
          "--install-dir",
          installDir,
        ],
        { env, stdout: "pipe", stderr: "pipe" },
      );

      expect(proc.exitCode).not.toBe(0);
      expect(proc.stderr.toString()).toContain("https://bun.sh/install");
      expect(existsSync(join(binDir, "agy-omp"))).toBe(false);
    });

    test("install.sh supports --tern-plugin-dir and --no-plugin", () => {
      const sandbox = makeTempDir("agy-omp-sh-plugin-opts-");
      const homeDir = join(sandbox, "home");
      const binDir = join(sandbox, "bin");
      const installDir = join(sandbox, "share", "agy-omp");
      const customPluginDir = join(sandbox, "custom-tern-plugins");
      mkdirSync(homeDir, { recursive: true });

      const env = {
        ...process.env,
        HOME: homeDir,
        AGY_OMP_BUN_BIN: process.execPath,
        AGY_OMP_IGNORE_SYSTEM_TERN: "1",
      };

      const explicitProc = Bun.spawnSync(
        [
          "bash",
          join(REPO_ROOT, "install.sh"),
          "--archive",
          tarArchivePath,
          "--bin-dir",
          binDir,
          "--install-dir",
          installDir,
          "--tern-plugin-dir",
          customPluginDir,
        ],
        { env, stdout: "pipe", stderr: "pipe" },
      );
      expect(explicitProc.exitCode).toBe(0);
      expect(existsSync(join(customPluginDir, "agy-omp", "plugin.toml"))).toBe(true);
      expect(existsSync(join(customPluginDir, "agy-omp", "host.luau"))).toBe(true);
      expect(existsSync(join(customPluginDir, "agy-omp", "window.luau"))).toBe(true);
      expect(existsSync(join(customPluginDir, "agy-omp", "widget.css"))).toBe(true);

      // Clean and test --no-plugin with fake tern
      const noPluginSandbox = makeTempDir("agy-omp-sh-noplugin-");
      const noPluginHome = join(noPluginSandbox, "home");
      const noPluginBin = join(noPluginSandbox, "bin");
      const noPluginInstall = join(noPluginSandbox, "share", "agy-omp");
      mkdirSync(noPluginHome, { recursive: true });
      const { ternBin, logFile } = createFakeTern(noPluginSandbox);

      const noPluginProc = Bun.spawnSync(
        [
          "bash",
          join(REPO_ROOT, "install.sh"),
          "--archive",
          tarArchivePath,
          "--bin-dir",
          noPluginBin,
          "--install-dir",
          noPluginInstall,
          "--no-plugin",
        ],
        {
          env: {
            ...process.env,
            HOME: noPluginHome,
            AGY_OMP_BUN_BIN: process.execPath,
            AGY_OMP_TERN_BIN: ternBin,
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(noPluginProc.exitCode).toBe(0);
      expect(existsSync(join(noPluginBin, "agy-omp"))).toBe(true);
      expect(existsSync(join(noPluginInstall, "plugin"))).toBe(false);
      expect(readFileSync(logFile, "utf8").trim()).toBe("");
    });
  }
});
