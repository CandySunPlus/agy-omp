import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildRelease } from "../scripts/build-release.ts";
import {
  checkForUpdate,
  compareSemver,
  detectInstallContext,
  type FetchLike,
  parseSemver,
  parseSha256Sums,
  parseUpdateArgs,
  performUpdate,
  verifyFileSha256,
} from "../src/updater.ts";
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

describe("semver & checksum helpers", () => {
  test("parseSemver and compareSemver handle v-prefixes, multi-digit numbers, and prereleases", () => {
    expect(parseSemver("v0.1.0")).toEqual({
      major: 0,
      minor: 1,
      patch: 0,
      prerelease: [],
      raw: "0.1.0",
    });
    expect(parseSemver("1.2.10-beta.2+build.9")?.prerelease).toEqual(["beta", "2"]);
    expect(parseSemver("invalid")).toBeNull();
    expect(parseSemver("1.2.3-")).toBeNull();

    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
    expect(compareSemver("0.2.0", "0.10.0")).toBe(-1);
    expect(compareSemver("v1.0.0", "1.0.0")).toBe(0);
    expect(compareSemver("1.0.0-alpha.1", "1.0.0")).toBe(-1);
    expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBe(1);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.10")).toBe(-1);
    expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBe(-1);
    expect(compareSemver("bad", "1.0.0")).toBeNull();
  });

  test("parseSha256Sums and verifyFileSha256 validate hashes accurately", () => {
    const dir = makeTempDir("agy-omp-sha-");
    const file = join(dir, "sample.txt");
    writeFileSync(file, "hello world\n", "utf8");
    const goodHash = "a948904f2f0f479b8f8197694b30184b0d2ed1c1cd2a1ec0fb85d299a192a447";
    const sums = parseSha256Sums(
      `# comment\n${goodHash}  ./sample.txt\n0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef *other.bin\n`,
    );

    expect(sums.get("sample.txt")).toBe(goodHash);
    expect(sums.get("other.bin")).toBe(
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    expect(() => verifyFileSha256(file, "sample.txt", sums)).not.toThrow();
    expect(() => verifyFileSha256(file, "missing.txt", sums)).toThrow(/not found/i);

    const badSums = new Map<string, string>([["sample.txt", "0".repeat(64)]]);
    expect(() => verifyFileSha256(file, "sample.txt", badSums)).toThrow(/mismatch/i);
  });
});

describe("parseUpdateArgs & detectInstallContext", () => {
  test("parseUpdateArgs parses subcommands, flags, and throws on unknown flags", () => {
    expect(parseUpdateArgs([])).toEqual({
      checkOnly: false,
      force: false,
      noPlugin: false,
      pluginOnly: false,
      json: false,
      showHelp: false,
    });

    expect(
      parseUpdateArgs([
        "check",
        "--version",
        "v0.2.0",
        "--force",
        "--no-plugin",
        "--bin-dir",
        "/tmp/bin",
        "--install-dir",
        "/tmp/install",
        "--tern-plugin-dir",
        "/tmp/plugins",
        "--repo",
        "owner/fork",
        "--archive",
        "/tmp/a.tar.gz",
        "--installer",
        "/tmp/install.sh",
        "--lang",
        "zh",
        "--json",
      ]),
    ).toEqual({
      checkOnly: true,
      targetVersion: "v0.2.0",
      force: true,
      noPlugin: true,
      pluginOnly: false,
      binDir: "/tmp/bin",
      installDir: "/tmp/install",
      ternPluginDir: "/tmp/plugins",
      repo: "owner/fork",
      archivePath: "/tmp/a.tar.gz",
      installerPath: "/tmp/install.sh",
      language: "zh",
      json: true,
      showHelp: false,
    });

    expect(parseUpdateArgs(["-h"]).showHelp).toBe(true);
    expect(parseUpdateArgs(["--plugin-only"]).pluginOnly).toBe(true);
    expect(() => parseUpdateArgs(["--version"])).toThrow(/missing value/i);
    expect(() => parseUpdateArgs(["--bogus"])).toThrow(/unknown update option/i);
  });

  test("detectInstallContext detects source checkout, release install, install-meta.json, and env overrides", () => {
    const sourceCtx = detectInstallContext({
      argv1: join(REPO_ROOT, "src", "index.ts"),
      platform: "linux",
      env: {},
      homeDir: "/tmp/fake-home",
    });
    expect(sourceCtx.mode).toBe("source");
    expect(sourceCtx.sourceRoot).toBe(REPO_ROOT);

    const relRoot = makeTempDir("agy-omp-ctx-");
    const relInstall = join(relRoot, "opt", "agy-omp");
    const relBin = join(relRoot, "custom-bin");
    const relPlugin = join(relRoot, "tern-plugins");
    mkdirSync(join(relInstall, "bin"), { recursive: true });
    writeFileSync(join(relInstall, "manifest.json"), JSON.stringify({ version: "0.1.0" }), "utf8");
    writeFileSync(
      join(relInstall, "install-meta.json"),
      JSON.stringify({
        installDir: relInstall,
        binDir: relBin,
        repo: "CustomOwner/agy-omp",
        noPlugin: true,
        ternPluginDir: relPlugin,
      }),
      "utf8",
    );

    const relCtx = detectInstallContext({
      argv1: join(relInstall, "bin", "agy-omp.js"),
      platform: "linux",
      env: {},
      homeDir: relRoot,
    });
    expect(relCtx).toEqual({
      mode: "release",
      installDir: relInstall,
      binDir: relBin,
      repo: "CustomOwner/agy-omp",
      noPlugin: true,
      ternPluginDir: relPlugin,
    });

    const overrideCtx = detectInstallContext({
      argv1: join(relInstall, "bin", "agy-omp.js"),
      platform: "linux",
      env: {
        AGY_OMP_REPO: "Other/Repo",
        AGY_OMP_NO_PLUGIN: "0",
      },
      homeDir: relRoot,
    });
    expect(overrideCtx.repo).toBe("Other/Repo");
    expect(overrideCtx.noPlugin).toBe(false);
  });
});

describe("checkForUpdate", () => {
  test("detects update_available, up_to_date, and ahead from GitHub API", async () => {
    const apiFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          tag_name: "v0.3.0",
          html_url: "https://github.com/CandySunPlus/agy-omp/releases/tag/v0.3.0",
          published_at: "2026-12-18T12:00:00Z",
          prerelease: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    const avail = await checkForUpdate({ currentVersion: "0.1.0", fetchImpl: apiFetch });
    expect(avail.status).toBe("update_available");
    expect(avail.targetVersion).toBe("0.3.0");
    expect(avail.targetTag).toBe("v0.3.0");
    expect(avail.source).toBe("github-api");

    const same = await checkForUpdate({ currentVersion: "0.3.0", fetchImpl: apiFetch });
    expect(same.status).toBe("up_to_date");

    const ahead = await checkForUpdate({ currentVersion: "0.4.0", fetchImpl: apiFetch });
    expect(ahead.status).toBe("ahead");
  });

  test("falls back to GitHub HTML redirect when API returns 403 rate limit", async () => {
    const fallbackFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("api.github.com")) {
        return new Response("rate limited", { status: 403 });
      }
      return new Response("", {
        status: 302,
        headers: {
          Location: "https://github.com/CandySunPlus/agy-omp/releases/tag/v0.2.5",
        },
      });
    };

    const res = await checkForUpdate({ currentVersion: "0.1.0", fetchImpl: fallbackFetch });
    expect(res.source).toBe("github-redirect");
    expect(res.targetTag).toBe("v0.2.5");
    expect(res.status).toBe("update_available");
  });

  test("throws clear error on 404 and handles explicit targetVersion", async () => {
    const notFoundFetch: FetchLike = async () => new Response("Not Found", { status: 404 });
    await expect(
      checkForUpdate({ currentVersion: "0.1.0", fetchImpl: notFoundFetch }),
    ).rejects.toThrow(/No published GitHub releases/i);

    const explicitFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          tag_name: "v0.1.5",
          html_url: "https://github.com/CandySunPlus/agy-omp/releases/tag/v0.1.5",
          prerelease: false,
        }),
        { status: 200 },
      );

    const pinned = await checkForUpdate({
      currentVersion: "0.2.0",
      targetVersion: "0.1.5",
      fetchImpl: explicitFetch,
    });
    expect(pinned.status).toBe("target_pinned");
    expect(pinned.targetTag).toBe("v0.1.5");
  });
});

describe("performUpdate", () => {
  test("supports checkOnly, up_to_date skip, source_checkout guard, and SHA-256 verification", async () => {
    const apiFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          tag_name: "v0.2.0",
          html_url: "https://github.com/CandySunPlus/agy-omp/releases/tag/v0.2.0",
          prerelease: false,
        }),
        { status: 200 },
      );

    const checkRes = await performUpdate({
      currentVersion: "0.1.0",
      checkOnly: true,
      argv1: join(REPO_ROOT, "src", "index.ts"),
      fetchImpl: apiFetch,
    });
    expect(checkRes.action).toBe("checked");
    expect(checkRes.check?.status).toBe("update_available");

    const sourceGuard = await performUpdate({
      currentVersion: "0.1.0",
      argv1: join(REPO_ROOT, "src", "index.ts"),
      fetchImpl: apiFetch,
    });
    expect(sourceGuard.action).toBe("source_checkout");
    expect(sourceGuard.sourceRoot).toBe(REPO_ROOT);

    const fakeReleaseDir = makeTempDir("agy-omp-up-uptodate-");
    mkdirSync(join(fakeReleaseDir, "bin"), { recursive: true });
    writeFileSync(join(fakeReleaseDir, "manifest.json"), JSON.stringify({ version: "0.2.0" }), "utf8");

    const upToDateRes = await performUpdate({
      currentVersion: "0.2.0",
      argv1: join(fakeReleaseDir, "bin", "agy-omp.js"),
      fetchImpl: apiFetch,
    });
    expect(upToDateRes.action).toBe("up_to_date");

    // Verify SHA-256 mismatch aborts before running installer
    let spawnCalled = false;
    const tamperedFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("api.github.com")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.2.0",
            html_url: "https://github.com/CandySunPlus/agy-omp/releases/tag/v0.2.0",
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/SHA256SUMS.txt")) {
        return new Response(
          `${"a".repeat(64)}  agy-omp-v0.2.0.tar.gz\n${"b".repeat(64)}  agy-omp-v0.2.0.zip\n${"c".repeat(64)}  install.sh\n${"d".repeat(64)}  install.ps1\n`,
          { status: 200 },
        );
      }
      return new Response("tampered-payload", { status: 200 });
    };

    await expect(
      performUpdate({
        currentVersion: "0.1.0",
        argv1: join(fakeReleaseDir, "bin", "agy-omp.js"),
        platform: "linux",
        fetchImpl: tamperedFetch,
        spawnImpl: () => {
          spawnCalled = true;
          return { exitCode: 0 };
        },
      }),
    ).rejects.toThrow(/SHA-256 mismatch/i);
    expect(spawnCalled).toBe(false);
  });

  if (process.platform !== "win32") {
    test("performs end-to-end release download, SHA-256 verification, and install.sh update", async () => {
      const builtDir = makeTempDir("agy-omp-update-build-");
      const buildRes = await buildRelease({
        rootDir: REPO_ROOT,
        outDir: builtDir,
      });

      const sandbox = makeTempDir("agy-omp-self-update-");
      const homeDir = join(sandbox, "home");
      const installDir = join(sandbox, "custom-install");
      const binDir = join(sandbox, "custom-bin");
      const ternPluginDir = join(sandbox, "custom-tern-plugins");
      mkdirSync(join(installDir, "bin"), { recursive: true });
      mkdirSync(homeDir, { recursive: true });

      writeFileSync(
        join(installDir, "manifest.json"),
        JSON.stringify({ version: "0.0.1", tag: "v0.0.1" }),
        "utf8",
      );
      writeFileSync(
        join(installDir, "install-meta.json"),
        JSON.stringify({
          installDir,
          binDir,
          repo: "CandySunPlus/agy-omp",
          noPlugin: false,
          ternPluginDir,
        }),
        "utf8",
      );

      const tag = buildRes.tag;
      const tarBytes = readFileSync(join(builtDir, `agy-omp-${tag}.tar.gz`));
      const shBytes = readFileSync(join(builtDir, "install.sh"));
      const sumsBytes = readFileSync(join(builtDir, "SHA256SUMS.txt"));

      const mockFetch: FetchLike = async (input) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/CandySunPlus/agy-omp/releases/latest") {
          return new Response(
            JSON.stringify({
              tag_name: tag,
              html_url: `https://github.com/CandySunPlus/agy-omp/releases/tag/${tag}`,
              published_at: "2026-12-18T12:00:00Z",
              prerelease: false,
            }),
            { status: 200 },
          );
        }
        if (url === `https://github.com/CandySunPlus/agy-omp/releases/download/${tag}/SHA256SUMS.txt`) {
          return new Response(sumsBytes, { status: 200 });
        }
        if (
          url ===
          `https://github.com/CandySunPlus/agy-omp/releases/download/${tag}/agy-omp-${tag}.tar.gz`
        ) {
          return new Response(tarBytes, { status: 200 });
        }
        if (url === `https://github.com/CandySunPlus/agy-omp/releases/download/${tag}/install.sh`) {
          return new Response(shBytes, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      };

      const stages: string[] = [];
      const result = await performUpdate({
        currentVersion: "0.0.1",
        argv1: join(installDir, "bin", "agy-omp.js"),
        platform: "linux",
        homeDir,
        env: {
          ...process.env,
          HOME: homeDir,
          AGY_OMP_IGNORE_SYSTEM_TERN: "1",
        },
        fetchImpl: mockFetch,
        onStage: (stage) => stages.push(stage),
      });

      expect(stages).toEqual(["checking", "downloading", "verifying", "installing"]);
      expect(result.action).toBe("updated");
      expect(result.previousVersion).toBe("0.0.1");
      expect(result.installedVersion).toBe(AGY_OMP_VERSION);
      expect(result.installDir).toBe(installDir);
      expect(result.binDir).toBe(binDir);

      const ompVer = Bun.spawnSync([join(binDir, "agy-omp"), "--version"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(ompVer.exitCode).toBe(0);
      expect(ompVer.stdout.toString().trim()).toBe(`agy-omp ${AGY_OMP_VERSION}`);

      const proxyVer = Bun.spawnSync([join(binDir, "agy-acp-omp"), "--version"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proxyVer.exitCode).toBe(0);
      expect(proxyVer.stdout.toString().trim()).toBe(`agy-acp-omp ${AGY_OMP_VERSION}`);

      expect(existsSync(join(ternPluginDir, "agy-omp", "plugin.toml"))).toBe(true);
      expect(existsSync(join(ternPluginDir, "agy-omp", "host.luau"))).toBe(true);
      expect(existsSync(join(ternPluginDir, "agy-omp", "window.luau"))).toBe(true);
      expect(existsSync(join(ternPluginDir, "agy-omp", "widget.css"))).toBe(true);

      const meta = JSON.parse(readFileSync(join(installDir, "install-meta.json"), "utf8")) as {
        installDir: string;
        binDir: string;
        repo: string;
        noPlugin: boolean;
        ternPluginDir: string;
      };
      expect(meta).toEqual({
        installDir,
        binDir,
        repo: "CandySunPlus/agy-omp",
        noPlugin: false,
        ternPluginDir,
      });
    }, 30_000);
  }

  test("CLI `agy-omp update --help` exits cleanly and prints options", () => {
    const proc = Bun.spawnSync([process.execPath, "run", join(REPO_ROOT, "src/index.ts"), "update", "--help"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const out = proc.stdout.toString();
    expect(out).toContain("agy-omp update");
    expect(out).toContain("--check");
    expect(out).toContain("--version");
  });
});
