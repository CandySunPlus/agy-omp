import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  computeAssetDiff,
  diffTernLuau,
  extractTernLuauInventory,
  extractTspAssetsFromSource,
  readParityConfig,
  runGit,
  scanDirectoryAssets,
  writeParityConfig,
} from "../scripts/omp-parity.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const SCRIPT_PATH = join(REPO_ROOT, "scripts", "omp-parity.ts");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function gitOk(args: string[], cwd: string): string {
  const res = runGit(args, cwd);
  if (!res.ok) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

function initFixtureGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  gitOk(["init"], dir);
  gitOk(["config", "user.email", "parity-test@example.com"], dir);
  gitOk(["config", "user.name", "Parity Test"], dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("extractTspAssetsFromSource", () => {
  test("extracts roles, dynamic templates, kinds, parts, and features without PrefsControl/KV false positives", () => {
    const sampleUi = `
      import type { TspNode } from "../tsp/types.ts";

      const kvItems = [{ k: "Model", v: "Neon" }];
      const ctrl = {
        id: "ui:toggle",
        label: "Toggle",
        control: { k: "switch", on: true },
      };
      const ctrl2 = { k: "choice", value: "a", options: [] };
      const ctrl3 = { k: "multi", values: [], options: [] };
      const ctrl4 = { k: "number", value: 10 };
      const ctrl5 = { k: "action", label: "Go" };
      const ctrl6 = { k: "keys", keys: [["esc"]] };

      const baseId = "main.x";
      const childIdx = 1;
      const node1: TspNode = {
        id: "main.e0",
        k: "card",
        p: { role: "omp.welcome", chatPart: "prompt" },
        c: [
          { id: \`\${baseId}.diff\${childIdx === 0 ? "" : \`.\${childIdx}\`}\`, k: "diff", p: {} },
          { id: "dock.composer", k: "col", p: { role: 'omp.editor', composerPart: "composer" } },
        ],
      };
      const id = "layer.models";
      const node2 = {
        id,
        k: "picker",
        p: { role: \`omp.tool.\${mapped}\` },
      };
      const jsxEl = <box chatPart="reply" composerPart='bar' role="omp.jsx.box" />;
      const inlineNode = { k: "badge", p: { text: "hi" } };
      const ok = client.hasKind("json") && client.hasFeature("styles");
      const tray = shell.host?.feature("tray") && flags.feature("not-tsp");
      const TEXT_KINDS = new Set(["text", "md", "shimmer"]);
      const openOpts = { features: ["edit", "undo", "send"] };
    `;

    const bag = extractTspAssetsFromSource(sampleUi, "src/ui/prefs.ts");
    expect(bag.roles).toEqual(["omp.editor", "omp.jsx.box", "omp.welcome"]);
    expect(bag.dynamicRoleTemplates).toEqual(["omp.tool."]);
    expect(bag.kinds).toEqual([
      "badge",
      "card",
      "col",
      "diff",
      "json",
      "md",
      "picker",
      "shimmer",
      "text",
    ]);
    expect(bag.kinds).not.toContain("switch");
    expect(bag.kinds).not.toContain("choice");
    expect(bag.kinds).not.toContain("multi");
    expect(bag.kinds).not.toContain("number");
    expect(bag.kinds).not.toContain("action");
    expect(bag.kinds).not.toContain("keys");
    expect(bag.kinds).not.toContain("Model");
    expect(bag.chatParts).toEqual(["prompt", "reply"]);
    expect(bag.composerParts).toEqual(["bar", "composer"]);
    expect(bag.features).toEqual(["edit", "send", "styles", "tray", "undo"]);
  });

  test("extracts union/interface kinds from wire schema files", () => {
    const wireSchema = `
      export type TspNodeKind = "text" | "col" | "marquee";
      export interface TspMarqueeNode {
        k: "marquee";
        p?: { speed: number };
      }
    `;
    const bag = extractTspAssetsFromSource(wireSchema, "packages/wire/src/tsp.ts");
    expect(bag.kinds).toEqual(["col", "marquee", "text"]);
  });

  test("filters Symbol/OTel/status-key role noise and prefers exported TSP_KINDS vocabulary", () => {
    const telemetrySrc = `const r = "omp.composer.prediction.outcome";`;
    expect(
      extractTspAssetsFromSource(
        telemetrySrc,
        "packages/coding-agent/src/modes/controllers/composer-prediction-telemetry.ts",
      ).roles,
    ).toEqual([]);

    const noisySrc = `
      const kSym = Symbol("omp.toolMatch");
      const m = meter.createCounter("omp.composer.prediction.requests");
      const h = meter.createHistogram("omp.composer.prediction.duration");
      const SCHEDULED_PROMPTS_STATUS_KEY = "omp.schedule";
      const real = { role: "omp.welcome.block" };
    `;
    expect(extractTspAssetsFromSource(noisySrc, "packages/coding-agent/src/ui/frame.tsx").roles).toEqual([
      "omp.welcome.block",
    ]);

    const wireWithAuthoritativeKinds = `
      export const TSP_KINDS = [
        "col",
        "rate",
        "doc",
      ] as const;
      export interface TspPrefsControl {
        k: "switch" | "choice";
      }
      export interface TspPrefsSwitch {
        k: "switch";
      }
    `;
    expect(extractTspAssetsFromSource(wireWithAuthoritativeKinds, "packages/wire/src/tsp.ts").kinds).toEqual([
      "col",
      "doc",
      "rate",
    ]);
  });
});

describe("scanDirectoryAssets on real agy-omp workspace", () => {
  test("discovers expected TSP assets without PrefsControl leakage", () => {
    const inv = scanDirectoryAssets(REPO_ROOT, ["src/tsp", "src/ui", "src/app.ts"]);
    expect(inv.missingPaths).toEqual([]);
    expect(inv.fileCount).toBeGreaterThanOrEqual(8);

    expect(inv.roles).toContain("omp.session");
    expect(inv.roles).toContain("omp.editor");
    expect(inv.roles).toContain("omp.welcome");
    expect(inv.roles).toContain("omp.working");
    expect(inv.roles).toContain("omp.overlay.permission");

    for (const expectedKind of [
      "card",
      "tool",
      "picker",
      "prefs",
      "editor",
      "checklist",
      "attachment",
      "diff",
      "json",
      "button",
      "buttons",
      "chart",
      "menu",
      "progress",
      "rule",
      "tabs",
      "tree",
    ]) {
      expect(inv.kinds).toContain(expectedKind);
    }

    for (const unexpectedKind of ["switch", "choice", "multi", "number", "action", "keys"]) {
      expect(inv.kinds).not.toContain(unexpectedKind);
    }

    expect(inv.roles).toContain("omp.dock.dialog");
    expect(inv.roles).toContain("omp.approval");
    expect(inv.roles).toContain("omp.composer.effort");
    expect(inv.roles).toContain("omp.secret-paste.line");
    expect(inv.roles).toContain("omp.overlay.sessionInfo");
    expect(inv.roles).toContain("omp.overlay.planReview");
    expect(inv.roles).toContain("omp.plan.doc");
    expect(inv.roles).toContain("omp.plan.toc");
    expect(inv.roles).toContain("omp.app.logs");
    expect(inv.roles).toContain("omp.app.git");
    expect(inv.roles).toContain("omp.app.git.main");
    expect(inv.roles).toContain("omp.app.git.side");
    expect(inv.roles).toContain("omp.app.git.changes");
    expect(inv.roles).toContain("omp.app.ibtn");
    expect(inv.roles).toContain("omp.app.ibtn.set");
    expect(inv.roles).toContain("omp.app.status");
    expect(inv.roles).toContain("omp.prefs.search");

    expect(inv.chatParts).toEqual([
      "hud",
      "note",
      "notice",
      "prompt",
      "queue",
      "reply",
      "thought",
      "welcome",
      "working",
    ]);
    expect(inv.composerParts).toEqual([
      "attachments",
      "bar",
      "composer",
      "extras",
      "fold-row",
      "model",
      "usage",
    ]);
    expect(inv.features).toEqual([
      "annotate",
      "blobs",
      "edit",
      "scroll",
      "send",
      "settle",
      "styles",
      "tray",
      "undo",
    ]);
  });
});

describe("extractTernLuauInventory and diffTernLuau", () => {
  test("parses ui builders, BlockDef fields/features, UiEvent fields and computes diff", () => {
    const localLuau = `
      export type UiEvent = {
        ev: string,
        id: string?,
        act: string?,
      }
      export type BlockDef<S> = {
        init: (cx: BlockCx, args: { string }, saved: any) -> S,
        view: ((state: S, cx: BlockCx) -> BlockView)?,
        features: { "edit" | "undo" | "send" }?,
        chat: boolean?,
      }
      declare tern: {
        ui: UiMounts & {
          text: (spans: Spans) -> Node,
          card: (head: Spans, children: { Node }, props: CardProps?) -> Node,
        },
      }
    `;
    const upstreamLuau = `
      export type UiEvent = {
        ev: string,
        id: string?,
        act: string?,
        mods: { string }?,
      }
      export type BlockDef<S> = {
        init: (cx: BlockCx, args: { string }, saved: any) -> S,
        view: ((state: S, cx: BlockCx) -> BlockView)?,
        features: { "edit" | "undo" | "send" | "copy" }?,
        chat: boolean?,
        density: ("compact" | "snug")?,
      }
      declare tern: {
        ui: UiMounts & {
          text: (spans: Spans) -> Node,
          card: (head: Spans, children: { Node }, props: CardProps?) -> Node,
          sparkline: (series: { any }) -> Node,
        },
      }
    `;

    const localInv = extractTernLuauInventory(localLuau);
    expect(localInv.uiBuilders).toEqual(["card", "text"]);
    expect(localInv.blockDefFields).toEqual(["chat", "features", "init", "view"]);
    expect(localInv.blockDefFeatures).toEqual(["edit", "send", "undo"]);
    expect(localInv.uiEventFields).toEqual(["act", "ev", "id"]);

    const upstreamInv = extractTernLuauInventory(upstreamLuau);
    const diff = diffTernLuau(localInv, upstreamInv);
    expect(diff.available).toBe(true);
    expect(diff.uiBuilders).toEqual({ added: ["sparkline"], removed: [] });
    expect(diff.blockDefFields).toEqual({ added: ["density"], removed: [] });
    expect(diff.blockDefFeatures).toEqual({ added: ["copy"], removed: [] });
    expect(diff.uiEventFields).toEqual({ added: ["mods"], removed: [] });
  });
});

describe("computeAssetDiff", () => {
  test("respects dynamicRolePatterns, ignoredRoles, and ignoredKinds", () => {
    const local = {
      roles: ["omp.welcome"],
      dynamicRoleTemplates: ["omp.tool."],
      kinds: ["card", "text"],
      chatParts: ["prompt"],
      composerParts: ["composer"],
      features: ["edit"],
      fileCount: 1,
      missingPaths: [],
      locations: {},
    };
    const upstream = {
      roles: ["omp.welcome", "omp.tool.edit", "omp.tool.bash.newBar", "omp.ignored.role"],
      dynamicRoleTemplates: [],
      kinds: ["card", "text", "marquee", "secret_kind"],
      chatParts: ["prompt", "aside"],
      composerParts: ["composer", "toolbar"],
      features: ["edit", "styles"],
      fileCount: 1,
      missingPaths: [],
      locations: {},
    };

    const diff = computeAssetDiff(local, upstream, {
      dynamicRolePatterns: [{ pattern: "^omp\\.tool\\.[a-z0-9_-]+$" }],
      ignoredRoles: [{ name: "omp.ignored.role", reason: "Not needed" }],
      ignoredKinds: [{ name: "secret_kind", reason: "Legacy" }],
    });

    expect(diff.upstreamOnlyRoles).toEqual(["omp.tool.bash.newBar"]);
    expect(diff.ignoredUpstreamRoles).toEqual([
      { name: "omp.ignored.role", reason: "Not needed" },
    ]);
    expect(diff.upstreamOnlyKinds).toEqual(["marquee"]);
    expect(diff.ignoredUpstreamKinds).toEqual([{ name: "secret_kind", reason: "Legacy" }]);
    expect(diff.upstreamOnlyChatParts).toEqual(["aside"]);
    expect(diff.upstreamOnlyComposerParts).toEqual(["toolbar"]);
    expect(diff.upstreamOnlyFeatures).toEqual(["styles"]);
  });
});

describe("omp-parity CLI end-to-end with fixture git repos", () => {
  test("detects drift, filters watched commits, supports triage skips, and advances baseline to UP_TO_DATE", () => {
    const sandbox = makeTempDir("agy-omp-parity-e2e-");
    const ompDir = join(sandbox, "omp");
    const sdkDir = join(sandbox, "ternSdk");
    const workspaceDir = join(sandbox, "workspace");
    const cacheDir = join(sandbox, "cache");
    const configPath = join(workspaceDir, "docs", "omp-parity.json");

    // 1. Minimal local workspace
    mkdirSync(join(workspaceDir, "src", "ui"), { recursive: true });
    writeFileSync(
      join(workspaceDir, "src", "ui", "view.ts"),
      `export const v = { id: "main.e0", k: "card", p: { role: "omp.welcome", chatPart: "prompt", composerPart: "composer" } };\n`,
      "utf8",
    );
    writeFileSync(
      join(workspaceDir, "tern.d.luau"),
      `
      export type UiEvent = { ev: string, id: string? }
      export type BlockDef<S> = { init: (cx: BlockCx) -> S, features: { "edit" }? }
      declare tern: { ui: UiMounts & { text: (s: Spans) -> Node } }
      `,
      "utf8",
    );

    // 2. Fixture omp repo at baseline
    initFixtureGitRepo(ompDir);
    mkdirSync(join(ompDir, "packages", "wire", "src"), { recursive: true });
    mkdirSync(join(ompDir, "packages", "coding-agent", "src", "modes", "interactive"), {
      recursive: true,
    });
    mkdirSync(join(ompDir, "docs"), { recursive: true });
    writeFileSync(
      join(ompDir, "packages", "wire", "src", "tsp.ts"),
      `export type TspNodeKind = "card";\n`,
      "utf8",
    );
    writeFileSync(
      join(ompDir, "packages", "coding-agent", "src", "modes", "interactive", "view.ts"),
      `export const x = { id: "main.e0", k: "card", p: { role: "omp.welcome", chatPart: "prompt", composerPart: "composer" } };\n`,
      "utf8",
    );
    gitOk(["add", "."], ompDir);
    gitOk(["commit", "-m", "chore: baseline omp"], ompDir);
    const ompBaseSha = gitOk(["rev-parse", "HEAD"], ompDir);

    // 3. Fixture ternSdk repo at baseline
    initFixtureGitRepo(sdkDir);
    mkdirSync(join(sdkDir, "typescript", "src"), { recursive: true });
    mkdirSync(join(sdkDir, "plugins"), { recursive: true });
    writeFileSync(
      join(sdkDir, "typescript", "src", "tsp.ts"),
      `export type TspNodeKind = "card";\n`,
      "utf8",
    );
    writeFileSync(
      join(sdkDir, "plugins", "tern.d.luau"),
      readFileSync(join(workspaceDir, "tern.d.luau"), "utf8"),
      "utf8",
    );
    gitOk(["add", "."], sdkDir);
    gitOk(["commit", "-m", "chore: baseline sdk"], sdkDir);
    const sdkBaseSha = gitOk(["rev-parse", "HEAD"], sdkDir);

    // Write parity config rooted at baseline
    const baseCfg = readParityConfig(join(REPO_ROOT, "docs", "omp-parity.json"));
    baseCfg.upstreams.omp.repo = ompDir;
    baseCfg.upstreams.omp.baselineSha = ompBaseSha;
    baseCfg.upstreams.omp.watchPaths = [
      "packages/wire/src/tsp.ts",
      "packages/coding-agent/src/modes/interactive",
    ];
    baseCfg.upstreams.omp.scanPaths = [
      "packages/wire/src",
      "packages/coding-agent/src/modes",
    ];
    baseCfg.upstreams.ternSdk.repo = sdkDir;
    baseCfg.upstreams.ternSdk.baselineSha = sdkBaseSha;
    baseCfg.upstreams.ternSdk.watchPaths = ["typescript", "plugins/tern.d.luau"];
    baseCfg.upstreams.ternSdk.scanPaths = ["typescript"];
    baseCfg.local.scanPaths = ["src/ui"];
    baseCfg.local.ternLuauSha256 = null;
    writeParityConfig(configPath, baseCfg);

    // 4. Add unwatched commit + watched drift commit in omp
    writeFileSync(join(ompDir, "docs", "notes.md"), "unrelated docs\n", "utf8");
    gitOk(["add", "."], ompDir);
    gitOk(["commit", "-m", "docs: unrelated note"], ompDir);

    writeFileSync(
      join(ompDir, "packages", "coding-agent", "src", "modes", "interactive", "panel.ts"),
      `export const p = { id: "main.new", k: "marquee", p: { role: "omp.new.role", chatPart: "aside" } };\n`,
      "utf8",
    );
    gitOk(["add", "."], ompDir);
    gitOk(["commit", "-m", "feat(ui): add marquee panel"], ompDir);
    const ompHeadSha = gitOk(["rev-parse", "HEAD"], ompDir);

    // 5. Add watched drift commit in ternSdk
    writeFileSync(
      join(sdkDir, "typescript", "src", "tsp.ts"),
      `export type TspNodeKind = "card" | "marquee";\n`,
      "utf8",
    );
    writeFileSync(
      join(sdkDir, "plugins", "tern.d.luau"),
      `
      export type UiEvent = { ev: string, id: string? }
      export type BlockDef<S> = { init: (cx: BlockCx) -> S, features: { "edit" }? }
      declare tern: { ui: UiMounts & { text: (s: Spans) -> Node, sparkle_pill: (t: string) -> Node } }
      `,
      "utf8",
    );
    gitOk(["add", "."], sdkDir);
    gitOk(["commit", "-m", "feat(sdk): add marquee and sparkle_pill"], sdkDir);

    // 6. Refresh local ternLuauSha256 first
    const refreshRes = Bun.spawnSync(
      [
        "bun",
        "run",
        SCRIPT_PATH,
        "update",
        "--root",
        workspaceDir,
        "--config",
        configPath,
        "--refresh-tern-luau",
      ],
      { cwd: workspaceDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(refreshRes.exitCode).toBe(0);

    // 7. Run check --json and inspect drift
    const check1 = Bun.spawnSync(
      [
        "bun",
        "run",
        SCRIPT_PATH,
        "check",
        "--root",
        workspaceDir,
        "--config",
        configPath,
        "--omp-dir",
        ompDir,
        "--tern-sdk-dir",
        sdkDir,
        "--cache-dir",
        cacheDir,
        "--no-fetch",
        "--files",
        "--json",
        "--exit-code",
      ],
      { cwd: workspaceDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(check1.exitCode).toBe(2);
    const report1 = JSON.parse(Buffer.from(check1.stdout).toString("utf8"));
    expect(report1.status).toBe("DRIFT_DETECTED");
    expect(report1.upstreams.omp.untriagedCommits.map((c: { sha: string }) => c.sha)).toEqual([
      ompHeadSha,
    ]);
    expect(report1.upstreams.omp.untriagedCommits[0].files).toEqual([
      "packages/coding-agent/src/modes/interactive/panel.ts",
    ]);
    expect(report1.diffs.omp.upstreamOnlyRoles).toEqual(["omp.new.role"]);
    expect(report1.diffs.omp.upstreamOnlyKinds).toEqual(["marquee"]);
    expect(report1.diffs.omp.upstreamOnlyChatParts).toEqual(["aside"]);
    expect(report1.diffs.ternSdkKindsAndFeatures.upstreamOnlyKinds).toEqual(["marquee"]);
    expect(report1.diffs.ternLuau.uiBuilders.added).toEqual(["sparkle_pill"]);

    // 8. Record skip for ompHeadSha without advancing baselineSha -> commit moves to alreadySkippedCommits
    const skipRes = Bun.spawnSync(
      [
        "bun",
        "run",
        SCRIPT_PATH,
        "update",
        "--root",
        workspaceDir,
        "--config",
        configPath,
        "--omp-dir",
        ompDir,
        "--skip",
        `omp:${ompHeadSha}:Omp runtime only`,
      ],
      { cwd: workspaceDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(skipRes.exitCode).toBe(0);

    const checkSkipped = Bun.spawnSync(
      [
        "bun",
        "run",
        SCRIPT_PATH,
        "check",
        "--root",
        workspaceDir,
        "--config",
        configPath,
        "--omp-dir",
        ompDir,
        "--tern-sdk-dir",
        sdkDir,
        "--cache-dir",
        cacheDir,
        "--no-fetch",
        "--json",
      ],
      { cwd: workspaceDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(checkSkipped.exitCode).toBe(0);
    const reportSkipped = JSON.parse(Buffer.from(checkSkipped.stdout).toString("utf8"));
    expect(reportSkipped.upstreams.omp.untriagedCommits).toEqual([]);
    expect(reportSkipped.upstreams.omp.alreadySkippedCommits.length).toBe(1);

    // 9. Sync local workspace with aside + sparkle_pill, ignore omp.new.role & marquee, advance baselines
    writeFileSync(
      join(workspaceDir, "src", "ui", "view.ts"),
      `export const v = { id: "main.e0", k: "card", p: { role: "omp.welcome", chatPart: "prompt", composerPart: "composer" }, c: [{ id: "main.aside", k: "text", p: { chatPart: "aside" } }] };\n`,
      "utf8",
    );
    writeFileSync(
      join(workspaceDir, "tern.d.luau"),
      readFileSync(join(sdkDir, "plugins", "tern.d.luau"), "utf8"),
      "utf8",
    );

    const updateAll = Bun.spawnSync(
      [
        "bun",
        "run",
        SCRIPT_PATH,
        "update",
        "--root",
        workspaceDir,
        "--config",
        configPath,
        "--omp-dir",
        ompDir,
        "--tern-sdk-dir",
        sdkDir,
        "--omp-sha",
        "head",
        "--tern-sdk-sha",
        "head",
        "--ignore-role",
        "omp.new.role:Excluded",
        "--ignore-kind",
        "marquee:Excluded",
        "--refresh-tern-luau",
      ],
      { cwd: workspaceDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(updateAll.exitCode).toBe(0);

    const checkFinal = Bun.spawnSync(
      [
        "bun",
        "run",
        SCRIPT_PATH,
        "check",
        "--root",
        workspaceDir,
        "--config",
        configPath,
        "--omp-dir",
        ompDir,
        "--tern-sdk-dir",
        sdkDir,
        "--cache-dir",
        cacheDir,
        "--no-fetch",
        "--json",
        "--exit-code",
      ],
      { cwd: workspaceDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(checkFinal.exitCode).toBe(0);
    const reportFinal = JSON.parse(Buffer.from(checkFinal.stdout).toString("utf8"));
    expect(reportFinal.status).toBe("UP_TO_DATE");
  }, 30_000);
});
