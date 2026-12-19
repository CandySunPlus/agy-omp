import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSingleHunkPatch,
  commitChanges,
  discardFile,
  fetchGitBranchSummary,
  getGitFileDiff,
  getGitSnapshot,
  gitBranchSummariesEqual,
  hasGitRepoMarker,
  parseNumstatZ,
  parsePorcelainZStatus,
  parseUnifiedPatch,
  runGitCli,
  stageFile,
  stageHunk,
  summarizeGitSnapshot,
  summarizeGitStatus,
  unstageFile,
  unstageHunk,
} from "../src/git/client.ts";
import type { TspNode } from "../src/tsp/types.ts";
import {
  buildGitAppOverlay,
  buildGitFileKey,
  createInitialGitAppState,
  GIT_APP_OVERLAY_ID,
  GIT_DESC_EDITOR_ID,
  GIT_HEAD_LIST_ID,
  GIT_STAGED_LIST_ID,
  GIT_STYLE_TABS_ID,
  GIT_SUMMARY_INPUT_ID,
  GIT_SUMMARY_LIMIT,
  GIT_UNSTAGED_LIST_ID,
  GIT_VIEW_TABS_ID,
  gitSidebarKey,
  orderedGitFiles,
} from "../src/ui/git-app.ts";

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "agy-omp-git-test-"));
  tempDirs.push(dir);
  const init = runGitCli(["init"], dir);
  expect(init.ok).toBe(true);
  expect(runGitCli(["config", "user.name", "Test User"], dir).ok).toBe(true);
  expect(runGitCli(["config", "user.email", "test@example.com"], dir).ok).toBe(true);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

function findNode(root: TspNode, predicate: (node: TspNode) => boolean): TspNode | undefined {
  if (predicate(root)) return root;
  if (!root.c) return undefined;
  for (const child of root.c) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return undefined;
}

describe("git client parsers", () => {
  test("parsePorcelainZStatus handles branch tracking, detached HEAD, unborn, renames, unmerged, and untracked", () => {
    const stdout = [
      "## dev...origin/dev [ahead 2, behind 1]",
      "R  src/new-name.ts",
      "src/old-name.ts",
      "MM src/dual.ts",
      "UU src/conflict.ts",
      "?? notes/todo.md",
      "!! ignored.log",
      "",
    ].join("\0");

    const parsed = parsePorcelainZStatus(stdout);
    expect(parsed.branch).toBe("dev");
    expect(parsed.upstream).toBe("origin/dev");
    expect(parsed.ahead).toBe(2);
    expect(parsed.behind).toBe(1);
    expect(parsed.detached).toBe(false);

    expect(parsed.staged).toEqual([
      {
        path: "src/new-name.ts",
        origPath: "src/old-name.ts",
        area: "staged",
        kind: "renamed",
        additions: 0,
        deletions: 0,
      },
      {
        path: "src/dual.ts",
        area: "staged",
        kind: "modified",
        additions: 0,
        deletions: 0,
      },
    ]);

    expect(parsed.unstaged).toEqual([
      {
        path: "src/dual.ts",
        area: "unstaged",
        kind: "modified",
        additions: 0,
        deletions: 0,
      },
      {
        path: "src/conflict.ts",
        area: "unstaged",
        kind: "unmerged",
        additions: 0,
        deletions: 0,
      },
      {
        path: "notes/todo.md",
        area: "unstaged",
        kind: "untracked",
        additions: 0,
        deletions: 0,
      },
    ]);

    expect(parsePorcelainZStatus("## HEAD (no branch)\0")).toMatchObject({
      branch: "HEAD",
      detached: true,
    });
    expect(parsePorcelainZStatus("## No commits yet on main\0")).toMatchObject({
      branch: "main",
      detached: false,
    });
  });

  test("parseNumstatZ handles regular, binary, and NUL-separated rename entries", () => {
    const out = [
      "12\t3\tsrc/app.ts",
      "-\t-\tassets/logo.png",
      "5\t1\t",
      "src/old.ts",
      "src/renamed.ts",
      "",
    ].join("\0");
    const map = parseNumstatZ(out);
    expect(map.get("src/app.ts")).toEqual({ additions: 12, deletions: 3, binary: false });
    expect(map.get("assets/logo.png")).toEqual({ additions: 0, deletions: 0, binary: true });
    expect(map.get("src/renamed.ts")).toEqual({ additions: 5, deletions: 1, binary: false });
  });

  test("parseUnifiedPatch & buildSingleHunkPatch parse multiple hunks and extract single hunk patch", () => {
    const rawPatch = [
      "diff --git a/demo.ts b/demo.ts",
      "index 1111111..2222222 100644",
      "--- a/demo.ts",
      "+++ b/demo.ts",
      "@@ -1,2 +1,2 @@",
      "-const a = 1;",
      "+const a = 10;",
      " const b = 2;",
      "@@ -20,2 +20,3 @@",
      " const z = 9;",
      "+const w = 10;",
    ].join("\n");

    const parsed = parseUnifiedPatch(rawPatch);
    expect(parsed.isBinary).toBe(false);
    expect(parsed.additions).toBe(2);
    expect(parsed.deletions).toBe(1);
    expect(parsed.hunks).toHaveLength(2);
    expect(parsed.hunks[0]!.oldStart).toBe(1);
    expect(parsed.hunks[1]!.oldStart).toBe(20);

    const single = buildSingleHunkPatch(
      {
        path: "demo.ts",
        area: "unstaged",
        lang: "typescript",
        isBinary: false,
        additions: parsed.additions,
        deletions: parsed.deletions,
        unifiedText: rawPatch,
        hunks: parsed.hunks,
        patchHeaderLines: parsed.patchHeaderLines,
      },
      1,
    );
    expect(single).toContain("--- a/demo.ts");
    expect(single).toContain("@@ -20,2 +20,3 @@");
    expect(single).not.toContain("-const a = 1;");
  });
});

describe("git client real repo workflow", () => {
  test("snapshots, hunk stage/unstage, file stage/unstage/discard, unborn unstage, and commit/amend", () => {
    const nonRepo = mkdtempSync(join(tmpdir(), "agy-omp-nongit-"));
    tempDirs.push(nonRepo);
    expect(getGitSnapshot(nonRepo).isRepo).toBe(false);

    const repo = createTempRepo();
    const fileA = join(repo, "src", "demo.ts");
    mkdirSync(join(repo, "src"), { recursive: true });

    // Unborn branch stage + unstage should work before first commit
    writeFileSync(fileA, "export const a = 1;\n", "utf8");
    const unbornSnap1 = getGitSnapshot(repo);
    expect(unbornSnap1.isRepo).toBe(true);
    expect(unbornSnap1.unstaged[0]?.kind).toBe("untracked");
    expect(stageFile(repo, unbornSnap1.unstaged[0]!).ok).toBe(true);
    const unbornSnap2 = getGitSnapshot(repo);
    expect(unbornSnap2.staged[0]?.kind).toBe("added");
    expect(unstageFile(repo, unbornSnap2.staged[0]!).ok).toBe(true);
    expect(getGitSnapshot(repo).staged).toHaveLength(0);

    // Initial commit with 20 lines so edits at top and bottom produce 2 separate hunks
    const baseLines = Array.from({ length: 20 }, (_, i) => `export const line${i + 1} = ${i + 1};`);
    writeFileSync(fileA, `${baseLines.join("\n")}\n`, "utf8");
    expect(runGitCli(["add", "src/demo.ts"], repo).ok).toBe(true);
    expect(commitChanges(repo, "feat: initial demo").ok).toBe(true);

    // Clean tree snapshot exposes headCommit
    const cleanSnap = getGitSnapshot(repo);
    expect(cleanSnap.staged).toHaveLength(0);
    expect(cleanSnap.unstaged).toHaveLength(0);
    expect(cleanSnap.headCommit?.subject).toBe("feat: initial demo");
    expect(cleanSnap.headCommit?.files.map((f) => f.path)).toContain("src/demo.ts");

    // Edit top & bottom + add untracked file
    const edited = [...baseLines];
    edited[0] = "export const line1 = 100;";
    edited[19] = "export const line20 = 200;";
    writeFileSync(fileA, `${edited.join("\n")}\n`, "utf8");
    const untrackedPath = join(repo, "scratch.txt");
    writeFileSync(untrackedPath, "hello scratch\n", "utf8");

    const dirtySnap = getGitSnapshot(repo);
    const demoUnstaged = dirtySnap.unstaged.find((f) => f.path === "src/demo.ts")!;
    expect(demoUnstaged).toBeDefined();
    expect(demoUnstaged.additions).toBe(2);
    expect(demoUnstaged.deletions).toBe(2);

    const diff = getGitFileDiff(repo, demoUnstaged, { includeFileContent: true });
    expect(diff.hunks).toHaveLength(2);
    expect(diff.fileContent).toContain("line20 = 200");

    // Stage hunk #0 only -> both staged and unstaged entries appear for src/demo.ts
    expect(stageHunk(repo, diff, 0).ok).toBe(true);
    const partialSnap = getGitSnapshot(repo);
    expect(partialSnap.staged.some((f) => f.path === "src/demo.ts")).toBe(true);
    expect(partialSnap.unstaged.some((f) => f.path === "src/demo.ts")).toBe(true);

    // Unstage hunk #0
    const stagedFile = partialSnap.staged.find((f) => f.path === "src/demo.ts")!;
    const stagedDiff = getGitFileDiff(repo, stagedFile);
    expect(stagedDiff.hunks).toHaveLength(1);
    expect(unstageHunk(repo, stagedDiff, 0).ok).toBe(true);
    expect(getGitSnapshot(repo).staged).toHaveLength(0);

    // Discard untracked file unlinks it; discard tracked file restores content
    const scratchEntry = getGitSnapshot(repo).unstaged.find((f) => f.path === "scratch.txt")!;
    expect(discardFile(repo, scratchEntry).ok).toBe(true);
    expect(existsSync(untrackedPath)).toBe(false);

    expect(discardFile(repo, getGitSnapshot(repo).unstaged.find((f) => f.path === "src/demo.ts")!).ok).toBe(true);
    expect(readFileSync(fileA, "utf8")).toContain("line1 = 1;");

    // Modify again, stage all via commitChanges fallback or stageFile + commit + amend
    edited[0] = "export const line1 = 999;";
    writeFileSync(fileA, `${edited.join("\n")}\n`, "utf8");
    const toStage = getGitSnapshot(repo).unstaged.find((f) => f.path === "src/demo.ts")!;
    expect(stageFile(repo, toStage).ok).toBe(true);
    expect(commitChanges(repo, "fix: update line1", "body line").ok).toBe(true);
    const head = getGitSnapshot(repo).headCommit;
    expect(head).toMatchObject({
      body: "body line", author: "Test User", authorEmail: "test@example.com", parents: [cleanSnap.headCommit!.hash],
    });
    expect(Number.isNaN(Date.parse(head!.authorDate!))).toBe(false);
    expect(commitChanges(repo, "fix: amended subject", "", true).ok).toBe(true);

    const afterAmend = getGitSnapshot(repo);
    expect(afterAmend.headCommit?.subject).toBe("fix: amended subject");
  }, 30_000);
});

describe("git-app UI builder", () => {
  const sampleSnap = {
    isRepo: true,
    root: "/repo",
    branch: "feat/tier2",
    ahead: 1,
    behind: 0,
    detached: false,
    staged: [
      { path: "src/app.ts", area: "staged" as const, kind: "modified" as const, additions: 5, deletions: 2 },
    ],
    unstaged: [
      { path: "src/ui/git-app.ts", area: "unstaged" as const, kind: "added" as const, additions: 40, deletions: 0 },
    ],
    headCommit: null,
  };

  const sampleDiff = {
    path: "src/ui/git-app.ts",
    area: "unstaged" as const,
    lang: "typescript",
    isBinary: false,
    additions: 40,
    deletions: 0,
    unifiedText: "@@ -1,1 +1,2 @@\n line1\n+line2\n",
    hunks: [
      {
        index: 0,
        header: "@@ -1,1 +1,2 @@",
        oldStart: 1,
        oldCount: 1,
        newStart: 1,
        newCount: 2,
        lines: [" line1", "+line2"],
        rawPatchLines: [" line1", "+line2"],
      },
      {
        index: 1,
        header: "@@ -10,1 +11,2 @@",
        oldStart: 10,
        oldCount: 1,
        newStart: 11,
        newCount: 2,
        lines: [" line10", "+line11"],
        rawPatchLines: [" line10", "+line11"],
      },
    ],
    fileContent: "export const ok = true;\n",
    patchHeaderLines: ["--- a/src/ui/git-app.ts", "+++ b/src/ui/git-app.ts"],
  };

  test("renders view modes (split, inline, file, hunks), tree mode, discard confirm, and commit fields", () => {
    const state = createInitialGitAppState(sampleSnap, sampleDiff);
    // Ordered files puts staged first, then unstaged
    expect(orderedGitFiles(sampleSnap).map((f) => f.path)).toEqual(["src/app.ts", "src/ui/git-app.ts"]);
    expect(state.selectedKey).toBe(buildGitFileKey("staged", "src/app.ts"));

    // Select unstaged file for discard/stage button assertions
    state.selectedKey = buildGitFileKey("unstaged", "src/ui/git-app.ts");
    state.confirmDiscardKey = state.selectedKey;
    state.viewStyle = "tree";
    state.viewMode = "hunks";
    state.editingField = "summary";
    state.summary = "feat: add git viewer";
    state.summaryCursor = state.summary.length;

    const overlay = buildGitAppOverlay(state, {
      supportsTabsKind: true,
      supportsButtonKind: true,
      supportsButtonsKind: true,
      locale: "en",
    });

    expect(overlay.id).toBe(GIT_APP_OVERLAY_ID);
    expect(overlay.k).toBe("overlay");
    expect(overlay.p?.role).toBeUndefined();

    const appRoot = overlay.c?.[0];
    expect(appRoot?.id).toBe(`${GIT_APP_OVERLAY_ID}.app`);
    expect(appRoot?.k).toBe("row");
    expect(appRoot?.p?.role).toBe("omp.app.git");

    const mainCol = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.main`);
    expect(mainCol?.p?.role).toBe("omp.app.git.main");
    expect(mainCol?.c?.some((c) => c.id === `${GIT_APP_OVERLAY_ID}.bar`)).toBe(true);
    expect(mainCol?.c?.some((c) => c.p?.role === "omp.app.git.diff")).toBe(true);

    const sideCol = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.side`);
    expect(sideCol?.p?.role).toBe("omp.app.git.side");
    expect(findNode(sideCol!, (n) => n.id === `${GIT_APP_OVERLAY_ID}.side.changes`)?.p?.role).toBe(
      "omp.app.git.changes",
    );

    const wrapBtn = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.bar.wrap`);
    expect(wrapBtn?.p?.role).toBe("omp.app.ibtn.set");
    const closeBtn = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.bar.close`);
    expect(closeBtn?.p?.role).toBe("omp.app.ibtn");

    expect(findNode(overlay, (n) => n.id === GIT_VIEW_TABS_ID)?.k).toBe("tabs");
    expect(findNode(overlay, (n) => n.id === GIT_STYLE_TABS_ID)?.k).toBe("tabs");

    // Hunks view creates per-hunk nodes + toggle buttons
    const hunk0 = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.diff.hunk:0`);
    expect(hunk0?.p?.role).toBe("omp.app.git.hunk");
    const hunk0Toggle = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.diff.hunk:0.toggle`);
    expect((hunk0Toggle?.p?.actions as { click?: string })?.click).toBe("git-hunk-toggle:0");

    // Discard confirmation uses danger styling and Confirm discard label
    const discardBtn = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.bar.discard`);
    expect(discardBtn?.p?.text).toBe("Confirm discard");
    expect(discardBtn?.p?.variant).toBe("danger");

    // Tree mode emits directory & file roles in unstaged list
    const unstagedList = findNode(overlay, (n) => n.id === GIT_UNSTAGED_LIST_ID);
    expect(unstagedList?.c?.some((item) => String(item.p?.role).startsWith("omp.app.git.dir-d"))).toBe(true);
    expect(unstagedList?.c?.some((item) => String(item.p?.role).startsWith("omp.app.git.file-d"))).toBe(true);
    expect(findNode(overlay, (n) => n.id === GIT_STAGED_LIST_ID)).toBeDefined();

    // Active summary editing emits `input` + remaining character count (`72 - 21 = 51`)
    expect(findNode(overlay, (n) => n.id === GIT_SUMMARY_INPUT_ID)?.k).toBe("input");
    const countNode = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.commit.summaryCount`);
    expect(JSON.stringify(countNode?.p?.spans)).toContain(String(GIT_SUMMARY_LIMIT - state.summary.length));

    // Switch to file mode & description editor
    state.viewMode = "file";
    state.editingField = "description";
    const fileOverlay = buildGitAppOverlay(state, { supportsTabsKind: false, supportsButtonKind: false });
    expect(findNode(fileOverlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.diff.code`)?.p?.text).toBe(
      "export const ok = true;\n",
    );
    expect(findNode(fileOverlay, (n) => n.id === GIT_DESC_EDITOR_ID)?.k).toBe("editor");
    const fallbackSplitBtn = findNode(fileOverlay, (n) => n.id === `${GIT_VIEW_TABS_ID}.split`);
    expect((fallbackSplitBtn?.p?.actions as { click?: string })?.click).toBe("git-view:split");

    // Inline mode sets mode: "unified"
    state.viewMode = "inline";
    const inlineOverlay = buildGitAppOverlay(state);
    expect(findNode(inlineOverlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.diff.view`)?.p?.mode).toBe(
      "unified",
    );
  });

  test("stacked layout preserves selected input and skips folded files during keyboard navigation", () => {
    const state = createInitialGitAppState(sampleSnap, sampleDiff);
    const key = (name: string) => gitSidebarKey(state, { name, ctrl: false, shift: false, alt: false, meta: false });
    key("up");
    expect(state.focusArea).toBe("staged");
    expect(key("enter")).toMatchObject({ act: "git-fold-staged" });
    state.foldedSections.staged = true;
    const narrow = buildGitAppOverlay(state, { columns: 99 });
    expect(narrow.c?.[0]).toMatchObject({ k: "col", p: { role: "omp.app.git-narrow" } });
    expect(findNode(narrow, n => n.p?.role === "omp.app.git.sechead.on")?.id).toBe("layer.git.side.staged.head");
    expect(findNode(narrow, n => n.id === "layer.git.bar.wrap")).toBeUndefined();
    expect(key("b")).toMatchObject({ act: "git-toggle-ws" });
    key("down");
    expect(state.focusArea).toBe("unstaged");
    expect(key("down")).toMatchObject({ id: GIT_UNSTAGED_LIST_ID, item: "unstaged:src/ui/git-app.ts" });
    state.editingField = "summary";
    state.summary = "work in progress";
    state.summaryCursor = 4;
    for (const columns of [99, 100]) {
      const overlay = buildGitAppOverlay(state, { columns });
      expect(findNode(overlay, n => n.id === GIT_SUMMARY_INPUT_ID)?.p).toMatchObject({ text: "work in progress", cursor: 4 });
      expect(overlay.c?.[0]?.k).toBe(columns === 99 ? "col" : "row");
    }
  });

  test("empty repository has no editable commit fields", () => {
    const state = createInitialGitAppState({ ...sampleSnap, staged: [], unstaged: [] }, null);
    const overlay = buildGitAppOverlay(state);
    expect(JSON.stringify(overlay)).toContain("No commits yet");
    expect(JSON.stringify(overlay)).toContain("The working tree is clean.");
    expect(findNode(overlay, n => n.id === GIT_SUMMARY_INPUT_ID)).toBeUndefined();
    expect(gitSidebarKey(state, { name: "tab", ctrl: false, alt: false, shift: false, meta: false })).toBe(true);
  });

  test("renders clean repository HEAD commit inspector and Chinese localization", () => {
    const cleanSnap = {
      isRepo: true,
      root: "/repo",
      branch: "dev",
      ahead: 0,
      behind: 0,
      detached: false,
      staged: [],
      unstaged: [],
      headCommit: {
        hash: "0123456789abcdef",
        shortHash: "0123456",
        subject: "feat: release parity",
        author: "张 Dev Person",
        authorEmail: "dev@example.com",
        body: "First\n\nSecond",
        parents: ["0123456789abcdef", "abcdef0123456789"],
        relativeTime: "2 minutes ago",
        files: [
          { path: "README.md", area: "head" as const, kind: "modified" as const, additions: 3, deletions: 1 },
        ],
      },
    };
    const state = createInitialGitAppState(cleanSnap, null);
    state.showHelp = true;

    const overlay = buildGitAppOverlay(state, { locale: "zh", supportsButtonKind: true });
    expect(findNode(overlay, (n) => n.id === GIT_HEAD_LIST_ID)).toBeDefined();
    expect(findNode(overlay, (n) => n.p?.role === "omp.app.git.subject")).toBeDefined();
    expect(findNode(overlay, n => n.p?.role === "omp.app.git.avatar")?.p).toMatchObject({ text: "张D", title: "dev@example.com" });
    expect(findNode(overlay, n => n.p?.role === "omp.app.git.message")?.p?.text).toBe("First\n\nSecond");
    expect(JSON.stringify(findNode(overlay, n => n.k === "kv"))).toContain("01234567 abcdef01");
    expect(findNode(overlay, (n) => n.p?.role === "omp.app.git.help")).toBeDefined();
    expect(findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.commit`)).toBeUndefined();
    expect(JSON.stringify(findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.side.headBar.count`)?.p?.spans)).toContain("1 个文件");
  });

  test("honors initialViewMode option and renders localized non-undefined button tooltips", () => {
    const inlineInit = createInitialGitAppState(sampleSnap, sampleDiff, "inline");
    expect(inlineInit.viewMode).toBe("inline");
    const fileInit = createInitialGitAppState(sampleSnap, sampleDiff, "file");
    expect(fileInit.viewMode).toBe("file");

    const collectTooltips = (node: TspNode): string[] => {
      const out: string[] = [];
      if (typeof node.p?.title === "string") out.push(node.p.title);
      if (typeof node.p?.aria === "string") out.push(node.p.aria);
      if (node.c) {
        for (const child of node.c) out.push(...collectTooltips(child));
      }
      return out;
    };

    for (const locale of ["en", "zh"] as const) {
      const overlay = buildGitAppOverlay(fileInit, {
        supportsTabsKind: true,
        supportsButtonKind: true,
        supportsButtonsKind: true,
        locale,
      });
      const tips = collectTooltips(overlay);
      expect(tips.length).toBeGreaterThan(0);
      for (const tip of tips) {
        expect(tip).not.toContain("undefined");
      }
      const helpBtn = findNode(overlay, (n) => n.id === `${GIT_APP_OVERLAY_ID}.bar.help`);
      expect(helpBtn?.p?.title).toBe(locale === "zh" ? "快捷键帮助 (?)" : "Keyboard shortcuts (?)");
    }
  });
});

describe("git branch summary helpers", () => {
  test("summarizeGitStatus, summarizeGitSnapshot, and gitBranchSummariesEqual work accurately", () => {
    const parsed = parsePorcelainZStatus(
      [
        "## feat/chip...origin/feat/chip [ahead 2, behind 1]",
        "M  src/a.ts",
        " M src/b.ts",
        "D  src/c.ts",
        "UU src/conflict.ts",
        "?? notes.md",
        "",
      ].join("\0"),
    );

    const summary = summarizeGitStatus(parsed);
    expect(summary).toEqual({
      branch: "feat/chip",
      upstream: "origin/feat/chip",
      ahead: 2,
      behind: 1,
      detached: false,
      staged: 2,
      modified: 1,
      untracked: 1,
      unmerged: 1,
    });
    expect(gitBranchSummariesEqual(summary, { ...summary })).toBe(true);
    expect(gitBranchSummariesEqual(summary, { ...summary, ahead: 3 })).toBe(false);
    expect(gitBranchSummariesEqual(summary, null)).toBe(false);
    expect(gitBranchSummariesEqual(null, null)).toBe(true);

    const detachedParsed = parsePorcelainZStatus(["## HEAD (no branch)", ""].join("\0"));
    expect(summarizeGitStatus(detachedParsed, "abc1234")).toEqual({
      branch: "abc1234",
      ahead: 0,
      behind: 0,
      detached: true,
      staged: 0,
      modified: 0,
      untracked: 0,
      unmerged: 0,
    });

    expect(
      summarizeGitSnapshot({
        isRepo: false,
        root: "/tmp",
        branch: "",
        ahead: 0,
        behind: 0,
        detached: false,
        staged: [],
        unstaged: [],
        headCommit: null,
      }),
    ).toBeNull();

    expect(
      summarizeGitSnapshot({
        isRepo: true,
        root: "/repo",
        branch: "HEAD",
        ahead: 0,
        behind: 0,
        detached: true,
        staged: [],
        unstaged: [],
        headCommit: {
          hash: "0123456789abcdef",
          shortHash: "0123456",
          subject: "init",
          author: "Test",
          relativeTime: "now",
          files: [],
        },
      }),
    ).toEqual({
      branch: "0123456",
      ahead: 0,
      behind: 0,
      detached: true,
      staged: 0,
      modified: 0,
      untracked: 0,
      unmerged: 0,
    });
  });

  test("fetchGitBranchSummary reads clean, dirty, detached HEAD, and non-git directories", async () => {
    const nonGitDir = mkdtempSync(join(tmpdir(), "agy-omp-nongit-test-"));
    tempDirs.push(nonGitDir);
    expect(await fetchGitBranchSummary(nonGitDir)).toBeNull();

    const repo = createTempRepo();
    writeFileSync(join(repo, "a.txt"), "one\n", "utf8");
    writeFileSync(join(repo, "b.txt"), "two\n", "utf8");
    expect(runGitCli(["add", "a.txt", "b.txt"], repo).ok).toBe(true);
    expect(runGitCli(["commit", "-m", "initial"], repo).ok).toBe(true);
    const branchRes = runGitCli(["rev-parse", "--abbrev-ref", "HEAD"], repo);
    const shortRes = runGitCli(["rev-parse", "--short", "HEAD"], repo);
    expect(branchRes.ok).toBe(true);
    expect(shortRes.ok).toBe(true);
    const initialBranch = branchRes.stdout.trim();
    const shortHash = shortRes.stdout.trim();

    const clean = await fetchGitBranchSummary(repo);
    expect(clean).toEqual({
      branch: initialBranch,
      ahead: 0,
      behind: 0,
      detached: false,
      staged: 0,
      modified: 0,
      untracked: 0,
      unmerged: 0,
    });

    // Staged + modified + untracked
    writeFileSync(join(repo, "a.txt"), "one staged\n", "utf8");
    expect(runGitCli(["add", "a.txt"], repo).ok).toBe(true);
    writeFileSync(join(repo, "b.txt"), "two modified\n", "utf8");
    writeFileSync(join(repo, "new.txt"), "untracked\n", "utf8");

    const dirty = await fetchGitBranchSummary(repo);
    expect(dirty).toEqual({
      branch: initialBranch,
      ahead: 0,
      behind: 0,
      detached: false,
      staged: 1,
      modified: 1,
      untracked: 1,
      unmerged: 0,
    });

    // Detached HEAD
    expect(runGitCli(["checkout", "--detach", "HEAD"], repo).ok).toBe(true);
    const detached = await fetchGitBranchSummary(repo);
    expect(detached?.detached).toBe(true);
    expect(detached?.branch).toBe(shortHash);
    expect(detached?.staged).toBe(1);
    expect(detached?.modified).toBe(1);
    expect(detached?.untracked).toBe(1);
  });

  test("hasGitRepoMarker detects repos, subdirectories, worktree files, and env overrides", () => {
    const nonGitDir = mkdtempSync(join(tmpdir(), "agy-omp-marker-nongit-"));
    tempDirs.push(nonGitDir);
    expect(hasGitRepoMarker(nonGitDir, {})).toBe(false);
    expect(hasGitRepoMarker(nonGitDir, { GIT_DIR: "/some/.git" })).toBe(true);
    expect(hasGitRepoMarker(nonGitDir, { GIT_WORK_TREE: "/some/tree" })).toBe(true);

    const repo = createTempRepo();
    const nested = join(repo, "a", "b");
    mkdirSync(nested, { recursive: true });
    expect(hasGitRepoMarker(repo, {})).toBe(true);
    expect(hasGitRepoMarker(nested, {})).toBe(true);

    const worktreeDir = mkdtempSync(join(tmpdir(), "agy-omp-marker-wt-"));
    tempDirs.push(worktreeDir);
    writeFileSync(join(worktreeDir, ".git"), "gitdir: /path/to/gitdir\n", "utf8");
    expect(hasGitRepoMarker(worktreeDir, {})).toBe(true);
  });
});
