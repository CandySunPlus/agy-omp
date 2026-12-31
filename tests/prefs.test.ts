import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { AGY_OMP_SURFACE_CSS, AgyOmpApp } from "../src/app.ts";
import type { SurfaceRegions, TspEvent, TspNode, TspOp } from "../src/tsp/types.ts";
import {
  buildPrefsNode,
  buildPrefsPages,
  buildPrefsSections,
  DEFAULT_HOST_CHIPS,
  DEFAULT_ORCH_EXECUTOR,
  DEFAULT_ORCH_PLANNER,
  DEFAULT_TOOL_PREVIEW_LINES,
  getVisiblePrefsRows,
  getVisiblePrefsSections,
  PREFS_NODE_ID,
  PREFS_SEARCH_INPUT_ID,
  PREFS_SEARCH_ROLE,
  type PrefsBuildContext,
  type PrefsPageId,
  type PrefsState,
} from "../src/ui/prefs.ts";
import type { UiSettings } from "../src/ui/transcript.ts";

const VALID_PREFS_ICONS = new Set(["cpu", "sliders", "ink", "keyboard", "help"]);

function makeSettings(overrides: Partial<UiSettings> = {}): UiSettings {
  return {
    diffMode: "auto",
    foldThinking: false,
    toolPreviewLines: DEFAULT_TOOL_PREVIEW_LINES,
    showRate: true,
    showUsage: true,
    syncAgySettings: true,
    permissionStyle: "inline",
    showTodoHud: true,
    useToasts: true,
    attachmentStyle: "tile",
    autocompleteStyle: "bar",
    hostChips: [...DEFAULT_HOST_CHIPS],
    ...overrides,
  };
}

function makePrefsContext(overrides: Partial<PrefsBuildContext> = {}): PrefsBuildContext {
  return {
    settings: makeSettings(),
    configOptions: [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "orchestrator-neon",
        options: [
          { value: "orchestrator-neon", name: "Orchestrator (Neon)" },
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
        ],
      },
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: "default",
        options: [
          { value: "default", name: "Default" },
          { value: "plan", name: "Plan" },
        ],
      },
      {
        id: "thought_level",
        name: "Thinking",
        category: "thought_level",
        type: "select",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
        ],
      },
      {
        id: "auto_approve",
        name: "Auto approve safe reads",
        description: "Skip prompt for read-only workspace checks",
        type: "boolean",
        currentValue: true,
      },
      {
        id: "sandbox_mode",
        name: "Sandbox profile",
        type: "select",
        currentValue: "workspace",
        options: [
          { value: "workspace", name: "Workspace" },
          { value: "strict", name: "Strict" },
        ],
      },
    ],
    legacyModels: {
      currentModelId: "orchestrator-neon",
      availableModels: [
        { modelId: "orchestrator-neon", name: "Orchestrator (Neon)" },
        { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
        { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
      ],
    },
    modes: {
      currentModeId: "default",
      availableModes: [
        { id: "default", name: "Default" },
        { id: "plan", name: "Plan" },
      ],
    },
    modelId: "orchestrator-neon",
    modelLabel: "Orchestrator (Neon)",
    modeId: "default",
    effortValue: "high",
    effortSteps: [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ],
    orchestrator: {
      planner: DEFAULT_ORCH_PLANNER,
      executor: DEFAULT_ORCH_EXECUTOR,
    },
    isOrchestrator: true,
    ...overrides,
  };
}

describe("Native OMP Prefs Builder", () => {
  test("builds prefs pages with valid icons and accurate per-page changed counters", () => {
    const defaultCtx = makePrefsContext();
    const defaultPages = buildPrefsPages(defaultCtx);

    expect(defaultPages.map((p) => p.id)).toEqual([
      "models",
      "session",
      "omp",
      "display",
      "composer",
      "shortcuts",
    ]);
    for (const p of defaultPages) {
      expect(VALID_PREFS_ICONS.has(p.icon)).toBe(true);
      expect(p.changed).toBeUndefined();
    }

    const modifiedCtx = makePrefsContext({
      settings: makeSettings({
        syncAgySettings: false, // models (+1)
        permissionStyle: "modal", // session (+1)
        queuedMessages: "send-immediately", // session (+2)
        diffMode: "split", // display (+1)
        useToasts: false, // display (+2)
        autocompleteStyle: "list", // composer (+1)
      }),
      orchestrator: {
        planner: "Gemini 4 Carbon (High)", // models (+2)
        executor: DEFAULT_ORCH_EXECUTOR,
      },
    });
    const modifiedPages = buildPrefsPages(modifiedCtx);
    const byId = Object.fromEntries(modifiedPages.map((p) => [p.id, p]));

    expect(byId.models?.changed).toBe(2);
    expect(byId.session?.changed).toBe(2);
    expect(byId.display?.changed).toBe(2);
    expect(byId.composer?.changed).toBe(1);
    expect(byId.shortcuts?.changed).toBeUndefined();
  });

  test("OMP opt-ins start off and explain what goes to a provider in both languages", () => {
    for (const locale of ["en", "zh"] as const) {
      const ctx = makePrefsContext({ locale, omp: { state: "ready", version: "19.9.0", models: ["provider/model"] } });
      const rows = getVisiblePrefsRows({ page: "omp", query: "", cursor: 0, focus: null }, ctx);
      const row = (id: string) => rows.find(r => r.id === id)!;
      expect(row("omp:refresh").hint).toContain("19.9.0");
      expect(row("omp:model").disabled).toBeUndefined();
      expect(row("ui:ompPrediction").disabled).toBeTruthy();
      expect(row("ui:ompPredictionTimeoutMs").control).toMatchObject({ k: "number", value: 5000 });
      for (const id of ["ompPrediction", "ompAlternatives", "ompFind", "ompTools", "ompWrite", "ompEdit", "ompTodo", "ompBash"]) {
        expect(row(`ui:${id}`).control).toEqual({ k: "switch", on: false });
      }
      for (const [id, tool] of [["ompWrite", "omp_write"], ["ompEdit", "omp_edit"]] as const) {
        const draft = row(`ui:${id}`);
        expect(draft.label).toContain(tool);
        expect(draft.hint).toContain("/new");
        expect(draft.hint).toContain(locale === "en" ? "YOLO saves automatically, even outside the workspace" : "YOLO 模式自动保存，包括工作区外的文件");
      }
      for (const id of ["ompPrediction", "ompFind"]) {
        expect(row(`ui:${id}`).hint).toContain(locale === "en" ? "quota" : "额度");
      }
      expect(row("ui:ompFind").hint).toContain(locale === "en" ? "file contents" : "文件内容");
      const bash = row("ui:ompBash");
      expect(bash.label).toContain("omp_bash");
      const warnings = locale === "en"
        ? ["Trusted workspaces", "outside the agy sandbox", "your privileges", "workspace directory"]
        : ["可信工作区", "agy 沙箱外", "用户权限", "工作区目录"];
      for (const text of [...warnings, "/new"]) expect(bash.hint).toContain(text);
      if (process.platform === "win32") expect(bash.disabled).toContain("POSIX");
      expect(row("ui:ompPrediction").hint).toContain(locale === "en" ? "recent messages" : "消息");
    }
  });

  test("empty, failed and unavailable catalogs do not offer agy models or block local tools", () => {
    for (const omp of [
      { state: "ready", version: "19.9.0", models: [] },
      { state: "error" },
      { state: "unavailable" },
    ] satisfies PrefsBuildContext["omp"][]) {
      const ctx = makePrefsContext({ omp });
      const rows = getVisiblePrefsRows({ page: "omp", query: "", cursor: 0, focus: null }, ctx);
      const row = (id: string) => rows.find(r => r.id === id)!;
      expect(row("omp:model").disabled).toMatch(/No chat models|Could not load|unavailable/);
      expect(row("omp:refresh").disabled).toBeUndefined();
      expect(row("ui:ompTools").disabled).toBeUndefined();
      expect(row("ui:ompWrite").disabled).toBeUndefined();
      expect(row("ui:ompEdit").disabled).toBeUndefined();
      expect(row("ui:ompTodo").disabled).toBeUndefined();
      if (process.platform !== "win32") expect(row("ui:ompBash").disabled).toBeUndefined();
      expect(row("ui:ompPrediction").disabled).toBeTruthy();
      if (omp.state === "unavailable") expect(row("ui:ompFind").disabled).toBeTruthy();
      ctx.settings.ompPredictionModel = "former/provider/model";
      ctx.settings.ompPrediction = true;
      ctx.settings.ompFind = true;
      const saved = getVisiblePrefsRows({ page: "omp", query: "", cursor: 0, focus: null }, ctx);
      expect(saved.find(r => r.id === "omp:model")?.hint).toBe("former/provider/model");
      for (const id of ["ui:ompPrediction", "ui:ompFind"]) {
        expect(saved.find(r => r.id === id)?.disabled).toBeUndefined();
      }
    }
  });

  test("buildPrefsNode renders active page sections, controls, and ACP extra options", () => {
    const ctx = makePrefsContext();
    const sessionState: PrefsState = {
      page: "session",
      query: "",
      cursor: 1,
      focus: "sections",
      editing: { row: "ui:permissionStyle" },
    };

    const node = buildPrefsNode(sessionState, ctx);
    expect(node.id).toBe(PREFS_NODE_ID);
    expect(node.k).toBe("prefs");
    expect(node.p?.key).toBeUndefined();
    expect(node.p?.cursor).toBeUndefined();
    expect(node.p?.query).toBeUndefined();
    expect(node.p?.lead).toBeString();
    expect(node.p?.title).toBe("Antigravity Settings");
    expect(node.p?.page).toBe("session");
    expect(node.p?.focus).toBe("sections");
    expect(node.p?.editing).toEqual({ row: "ui:permissionStyle" });
    expect(node.c).toBeUndefined();

    const idleNode = buildPrefsNode(
      { page: "session", query: "", cursor: 0, focus: null },
      ctx,
    );
    expect(idleNode.p?.query).toBeUndefined();
    expect(idleNode.p?.lead).toBeString();
    expect(idleNode.c).toEqual([
      {
        id: PREFS_SEARCH_INPUT_ID,
        k: "input",
        p: {
          role: PREFS_SEARCH_ROLE,
          text: "",
          cursor: 0,
          placeholder: "Search settings",
        },
      },
    ]);

    const searchNode = buildPrefsNode(
      { page: "session", query: "toast", cursor: 5, focus: null },
      ctx,
    );
    expect(searchNode.p?.query).toBe("toast");
    expect(searchNode.p?.lead).toBeUndefined();
    expect(searchNode.c).toEqual([
      {
        id: PREFS_SEARCH_INPUT_ID,
        k: "input",
        p: {
          role: PREFS_SEARCH_ROLE,
          text: "toast",
          cursor: 5,
          placeholder: "Search settings",
        },
      },
    ]);

    const sections = getVisiblePrefsSections(sessionState, ctx);
    expect(sections.map((s) => s.id)).toEqual(["execution", "acp-extra"]);
    // Without a search query, sections belong to the active page without page badges
    expect(sections[0]?.page).toBeUndefined();
    expect(sections[0]?.rows.map((r) => r.id)).toEqual([
      "ui:permissionStyle",
      "mode",
      "ui:sandboxMode",
      "ui:queuedMessages",
      "ui:projectMcpMode",
    ]);
    const mcpModeRow = sections[0]?.rows.find((r) => r.id === "ui:projectMcpMode");
    expect(mcpModeRow?.control).toMatchObject({
      k: "choice",
      value: "trusted",
      style: "segmented",
    });
    const queuedRow = sections[0]?.rows.find((r) => r.id === "ui:queuedMessages");
    expect(queuedRow?.control).toMatchObject({
      k: "choice",
      value: "queue",
      style: "segmented",
    });
    const modeRow = sections[0]?.rows.find((r) => r.id === "mode");
    expect(modeRow?.control.k).toBe("choice");
    if (modeRow?.control.k === "choice") {
      expect(modeRow.control.style).toBe("menu");
      expect(modeRow.control.options.map((o) => o.value)).toEqual(["default", "plan", "yolo"]);
      for (const opt of modeRow.control.options) {
        if (opt.detail) {
          expect(opt.detail).not.toContain("\n");
          expect(opt.detail.length).toBeLessThanOrEqual(28);
        }
      }
    }

    const yoloRows = getVisiblePrefsRows(
      { page: "session", query: "", cursor: 0, focus: null },
      makePrefsContext({ modeId: "yolo" }),
    );
    const yoloModeRow = yoloRows.find((r) => r.id === "mode");
    if (yoloModeRow?.control.k === "choice") {
      expect(yoloModeRow.control.value).toBe("yolo");
    }

    // Verify ACP extra options exclude duplicate model/mode/thought_level options
    const acpExtraRows = sections[1]?.rows ?? [];
    expect(acpExtraRows.map((r) => r.id)).toEqual(["acp:auto_approve", "acp:sandbox_mode"]);
    expect(acpExtraRows[0]?.control).toEqual({ k: "switch", on: true });
    expect(acpExtraRows[1]?.control.k).toBe("choice");

    // Verify control kinds across composer, display, models, and shortcuts pages
    const composerRows = getVisiblePrefsRows({ page: "composer", query: "", cursor: 0, focus: null }, ctx);
    expect(composerRows.find((r) => r.id === "ui:autocompleteStyle")?.control.k).toBe("choice");
    expect(composerRows.find((r) => r.id === "ui:hostChips")?.control).toMatchObject({
      k: "multi",
      values: DEFAULT_HOST_CHIPS,
    });

    const displayRows = getVisiblePrefsRows({ page: "display", query: "", cursor: 0, focus: null }, ctx);
    expect(displayRows.find((r) => r.id === "ui:language")?.control).toMatchObject({
      k: "choice",
      value: "auto",
    });
    expect(displayRows.find((r) => r.id === "ui:foldThinking")).toMatchObject({
      label: "Always fold thinking",
      control: { k: "switch", on: false },
    });
    expect(displayRows.find((r) => r.id === "ui:toolPreviewLines")?.control).toMatchObject({
      k: "number",
      value: DEFAULT_TOOL_PREVIEW_LINES,
      min: 3,
      max: 30,
    });
    const splashRow = displayRows.find((r) => r.id === "ui:startupSplash");
    expect(splashRow?.changed).toBeUndefined();
    expect(splashRow?.defaultLabel).toBeUndefined();
    expect(splashRow?.control).toEqual({ k: "switch", on: true });
    const sceneRow = displayRows.find((r) => r.id === "ui:splashStyle");
    expect(sceneRow?.control).toMatchObject({
      k: "choice",
      options: [
        { value: "tide", label: "Particle Tide" },
        { value: "orbit", label: "Orbital Dawn" },
        { value: "gate", label: "Warp Gate" },
        { value: "terrain", label: "Neon Terrain" },
      ],
    });

    const disabledSplashCtx = makePrefsContext({ settings: makeSettings({ startupSplash: false }) });
    const disabledSplashPages = buildPrefsPages(disabledSplashCtx);
    expect(disabledSplashPages.find((p) => p.id === "display")?.changed).toBe(1);
    const disabledSplashRow = getVisiblePrefsRows(
      { page: "display", query: "", cursor: 0, focus: null },
      disabledSplashCtx,
    ).find((r) => r.id === "ui:startupSplash");
    expect(disabledSplashRow?.changed).toBe(true);
    expect(disabledSplashRow?.defaultLabel).toBe("On");

    const modelRows = getVisiblePrefsRows({ page: "models", query: "", cursor: 0, focus: null }, ctx);
    expect(modelRows.find((r) => r.id === "orch:reload")?.control).toMatchObject({
      k: "action",
      act: "orch-reload",
    });

    const shortcutRows = getVisiblePrefsRows({ page: "shortcuts", query: "", cursor: 0, focus: null }, ctx);
    expect(shortcutRows.find((r) => r.id === "key:context")?.control).toEqual({
      k: "keys",
      keys: [["alt", "i"]],
    });
    expect(shortcutRows.find((r) => r.id === "key:alt-submit")?.control).toEqual({
      k: "keys",
      keys: [["alt", "enter"], ["ctrl", "enter"]],
    });
    expect(shortcutRows.find((r) => r.id === "key:queue")?.control).toEqual({
      k: "keys",
      keys: [["ctrl", "q"]],
    });
    expect(shortcutRows.find((r) => r.id === "key:dequeue")?.control).toEqual({
      k: "keys",
      keys: [["alt", "up"], ["shift", "up"]],
    });
  });

  test("searches across all prefs pages and annotates matched sections with page IDs", () => {
    const ctx = makePrefsContext();
    const searched = getVisiblePrefsSections(
      { page: "models", query: "toast", cursor: 0, focus: null },
      ctx,
    );

    expect(searched.length).toBe(1);
    expect(searched[0]?.page).toBe("display");
    expect(searched[0]?.rows.map((r) => r.id)).toEqual(["ui:useToasts"]);

    const crossPage = getVisiblePrefsSections(
      { page: "shortcuts", query: "host", cursor: 0, focus: null },
      ctx,
    );
    expect(crossPage.map((section) => [section.page, section.rows.map((r) => r.id)])).toEqual([
      ["session", ["ui:sandboxMode"]],
      ["omp", ["ui:ompBash"]],
      ["composer", ["ui:hostChips"]],
    ]);

    const zhCtx = makePrefsContext({
      locale: "zh",
      settings: makeSettings({ language: "zh", foldThinking: true }),
    });
    const zhPages = buildPrefsPages(zhCtx);
    const zhDisplayPage = zhPages.find((p) => p.id === "display");
    expect(zhDisplayPage?.changed).toBe(2); // ui:language ("zh") + ui:foldThinking (true)

    const zhDisplayRows = getVisiblePrefsRows({ page: "display", query: "", cursor: 0, focus: null }, zhCtx);
    expect(zhDisplayRows.find((r) => r.id === "ui:foldThinking")?.label).toBe("始终折叠思考过程");

    // Both Chinese label queries and English ID queries match in Chinese mode
    const zhQuery = getVisiblePrefsSections({ page: "models", query: "思考", cursor: 0, focus: null }, zhCtx);
    expect(zhQuery.some((s) => s.rows.some((r) => r.id === "ui:foldThinking"))).toBe(true);
    const idQuery = getVisiblePrefsSections({ page: "models", query: "foldThinking", cursor: 0, focus: null }, zhCtx);
    expect(idQuery.some((s) => s.rows.some((r) => r.id === "ui:foldThinking"))).toBe(true);
  });

  test("exposes dock permission style and composer effort/secret-guard toggles with accurate changed tracking", () => {
    const defaultCtx = makePrefsContext();
    const sessionRows = getVisiblePrefsRows({ page: "session", query: "", cursor: 0, focus: null }, defaultCtx);
    const permRow = sessionRows.find((r) => r.id === "ui:permissionStyle");
    expect(permRow?.control.k).toBe("choice");
    if (permRow?.control.k === "choice") {
      expect(permRow.control.options.map((o) => o.value)).toEqual(["dock", "inline", "modal"]);
    }

    const composerDefault = getVisiblePrefsRows(
      { page: "composer", query: "", cursor: 0, focus: null },
      defaultCtx,
    );
    const compactRow = composerDefault.find((r) => r.id === "ui:compactThinkingLevel");
    const secretRow = composerDefault.find((r) => r.id === "ui:secretPasteGuard");
    expect(compactRow?.control).toEqual({ k: "switch", on: false });
    expect(compactRow?.changed).toBeUndefined();
    expect(compactRow?.defaultLabel).toBeUndefined();
    expect(secretRow?.control).toEqual({ k: "switch", on: true });
    expect(secretRow?.changed).toBeUndefined();
    expect(secretRow?.defaultLabel).toBeUndefined();

    const modifiedCtx = makePrefsContext({
      settings: makeSettings({
        permissionStyle: "dock",
        compactThinkingLevel: true,
        secretPasteGuard: false,
      }),
    });
    const composerModified = getVisiblePrefsRows(
      { page: "composer", query: "", cursor: 0, focus: null },
      modifiedCtx,
    );
    expect(composerModified.find((r) => r.id === "ui:compactThinkingLevel")?.changed).toBe(true);
    expect(composerModified.find((r) => r.id === "ui:compactThinkingLevel")?.defaultLabel).toBe("Off");
    expect(composerModified.find((r) => r.id === "ui:secretPasteGuard")?.changed).toBe(true);
    expect(composerModified.find((r) => r.id === "ui:secretPasteGuard")?.defaultLabel).toBe("On");
    const pages = buildPrefsPages(modifiedCtx);
    const byId = Object.fromEntries(pages.map((p) => [p.id, p]));
    expect(byId.session?.changed).toBe(1);
    expect(byId.composer?.changed).toBe(2);
  });

  test("exposes ui:gitViewMode on display page with split default and changed counter", () => {
    const defaultCtx = makePrefsContext();
    const displayRows = getVisiblePrefsRows({ page: "display", query: "", cursor: 0, focus: null }, defaultCtx);
    const gitRow = displayRows.find((r) => r.id === "ui:gitViewMode");
    expect(gitRow?.changed).toBeUndefined();
    expect(gitRow?.defaultLabel).toBeUndefined();
    expect(gitRow?.control.k).toBe("choice");
    if (gitRow?.control.k === "choice") {
      expect(gitRow.control.value).toBe("split");
      expect(gitRow.control.options.map((o) => o.value)).toEqual(["file", "split", "inline", "hunks"]);
    }

    const customCtx = makePrefsContext({
      settings: makeSettings({ gitViewMode: "inline" }),
    });
    const customGitRow = getVisiblePrefsRows(
      { page: "display", query: "", cursor: 0, focus: null },
      customCtx,
    ).find((r) => r.id === "ui:gitViewMode");
    expect(customGitRow?.changed).toBe(true);
    expect(customGitRow?.defaultLabel).toBe("Split");
    const customDisplay = buildPrefsPages(customCtx).find((p) => p.id === "display");
    expect(customDisplay?.changed).toBe(1);
  });

  test("keeps prefs row IDs unique (single ui:projectMcpMode on session) and isolates segmented controls below dropdown menus", () => {
    const ctx = makePrefsContext();
    const sections = buildPrefsSections(ctx);
    const allRowIds = sections.flatMap((s) => s.rows.map((r) => r.id));
    expect(new Set(allRowIds).size).toBe(allRowIds.length);

    const mcpLocations = sections.flatMap((s) =>
      s.rows
        .filter((r) => r.id === "ui:projectMcpMode")
        .map((r) => ({ section: s.id, page: s.page, row: r.id })),
    );
    expect(mcpLocations).toEqual([
      { section: "execution", page: "session", row: "ui:projectMcpMode" },
    ]);

    const displayRows = getVisiblePrefsRows(
      { page: "display", query: "", cursor: 0, focus: null },
      ctx,
    );
    expect(displayRows.some((r) => r.id === "ui:projectMcpMode")).toBe(false);

    const searchedMcp = getVisiblePrefsSections(
      { page: "models", query: "mcp", cursor: 3, focus: null },
      ctx,
    );
    expect(searchedMcp.length).toBe(1);
    expect(searchedMcp[0]?.id).toBe("execution");
    expect(searchedMcp[0]?.page).toBe("session");
    expect(searchedMcp[0]?.rows.map((r) => r.id)).toEqual(["ui:projectMcpMode"]);

    const mcpChangedPages = buildPrefsPages(
      makePrefsContext({ settings: makeSettings({ projectMcpMode: "always" }) }),
    );
    const byId = Object.fromEntries(mcpChangedPages.map((p) => [p.id, p]));
    expect(byId.session?.changed).toBe(1);
    expect(byId.display?.changed).toBeUndefined();

    expect(AGY_OMP_SURFACE_CSS).toMatch(/\.sf-prefs\s+\.pf\s+\.pf-row\.editing\s*\{[^}]*z-index:\s*4;/);
    expect(AGY_OMP_SURFACE_CSS).toMatch(/\.sf-prefs\s+\.pf\s+\.pf-seg\s*\{[^}]*isolation:\s*isolate;/);
  });
});

describe("AgyOmpApp Prefs Search & Focus Parity", () => {
  const tempDirs: string[] = [];
  const origXdgConfig = process.env.XDG_CONFIG_HOME;

  afterEach(() => {
    if (origXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origXdgConfig;
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  function createPrefsAppHarness(settings: Record<string, unknown> = {}) {
    const configDir = mkdtempSync(join(tmpdir(), "agy-omp-prefs-"));
    tempDirs.push(configDir);
    process.env.XDG_CONFIG_HOME = configDir;
    const settingsDir = join(configDir, "agy-omp");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(
      join(settingsDir, "settings.json"),
      JSON.stringify({ language: "en", syncAgySettings: false, ...settings }),
      "utf8",
    );

    const renders: Array<{ regions: SurfaceRegions; extraOps?: TspOp[] }> = [];
    const focusCalls: Array<string | null> = [];
    const app = new AgyOmpApp({ cwd: configDir, initialLanguage: "en", splash: false });
    const internal = app as unknown as {
      disposed: boolean;
      overlay: { type: string; state?: PrefsState };
      tsp: {
        render: (regions: SurfaceRegions, extraOps?: TspOp[]) => void;
        focus: (id: string | null) => void;
        hasKind: () => boolean;
        hasFeature: () => boolean;
        isHour12: () => boolean;
      };
      openConfigPicker: (initialPage?: PrefsPageId) => void;
      handleTspEvent: (ev: TspEvent) => void;
    };

    internal.tsp = {
      render: (regions, extraOps) => {
        renders.push({ regions, extraOps });
      },
      focus: (id) => {
        focusCalls.push(id);
      },
      hasKind: () => true,
      hasFeature: () => true,
      isHour12: () => false,
    };

    const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    return {
      app,
      renders,
      focusCalls,
      internal,
      flush,
      dispose: () => {
        internal.disposed = true;
      },
    };
  }

  function findPrefsNode(regions: SurfaceRegions | undefined): TspNode | undefined {
    return regions?.layer?.c?.find((n) => n.id === PREFS_NODE_ID);
  }

  test("OMP picker searches the full catalog, returns to settings, and saves only an explicit selector", async () => {
    const h = createPrefsAppHarness();
    const { app, internal } = h;
    const key = (name: string, text?: string) =>
      app["handleKey"]({ name, text, ctrl: false, alt: false, meta: false, shift: false });
    const chooseModel = { ev: "action", sf: "acp", id: PREFS_NODE_ID, act: "omp-model" } satisfies TspEvent;
    const change = (item: string, value: boolean | number | null) =>
      internal.handleTspEvent({ ev: "change", sf: "acp", id: PREFS_NODE_ID, item, value });
    const model = "second/vendor/model-x";
    const original = app["getCurrentModelId"]();
    app["ompCatalog"] = {
      state: "ready", version: "19.9.0",
      models: [...Array.from({ length: 125 }, (_, i) => `first/m${i}`), model],
    };
    internal.openConfigPicker("omp");
    internal.handleTspEvent(chooseModel);
    key("text", "nonexistent");
    key("enter");
    expect(internal.overlay.type).toBe("picker");
    key("escape");
    expect(internal.overlay.state?.page).toBe("omp");
    expect(app["settings"].ompPredictionModel).toBeUndefined();

    key("enter");
    key("text", "second/vendor");
    await h.flush();
    const picker = h.renders.at(-1)?.regions.layer?.c?.find(n => n.id === "layer.omp-model");
    expect(picker?.p?.selected).toBe(model);
    key("enter");
    expect(internal.overlay.state?.page).toBe("omp");
    expect(app["settings"].ompPredictionModel).toBe(model);
    expect(app["settings"].ompPrediction).toBe(false);
    expect(app["getCurrentModelId"]()).toBe(original);
    change("ui:ompPrediction", true);
    change("ui:ompAlternatives", true);
    change("ui:ompPredictionTimeoutMs", 8000);
    change("ui:ompTools", true);
    change("ui:ompTodo", true);
    const launch = { cwd: process.env.XDG_CONFIG_HOME!, splash: false };
    expect(new AgyOmpApp(launch)["settings"]).toMatchObject({
      ompPredictionModel: model, ompPrediction: true, ompAlternatives: true,
      ompPredictionTimeoutMs: 8000, ompTools: true, ompTodo: true, ompFind: false, syncAgySettings: false,
    });
    change("ui:ompPredictionTimeoutMs", null);
    internal.handleTspEvent(chooseModel);
    internal.handleTspEvent({ ev: "activate", sf: "acp", id: "layer.omp-model", item: "clear" });
    const cleared = new AgyOmpApp(launch)["settings"];
    expect(cleared.ompPredictionModel).toBeUndefined();
    expect(cleared.ompPrediction).toBe(false);
    expect(cleared.ompPredictionTimeoutMs).toBe(5000);
    h.dispose();
  });

  test.skipIf(process.platform === "win32")("discovery and Find ignore --cwd shims and their aliases, but allow external OMP", async () => {
    const h = createPrefsAppHarness();
    const workspace = process.env.XDG_CONFIG_HOME!;
    const shim = join(workspace, "bin");
    const external = mkdtempSync(join(tmpdir(), "agy-omp-bin-"));
    tempDirs.push(external);
    const alias = join(external, "alias");
    mkdirSync(shim);
    symlinkSync(shim, alias);
    for (const [dir, version] of [[shim, "workspace"], [external, "trusted"]]) {
      writeFileSync(join(dir, "omp"), `#!/bin/sh
if [ "$1" = --version ]; then echo ${version}; else echo '{"models":[{"selector":"provider/model"}]}'; fi
`, { mode: 0o755 });
    }
    const path = process.env.PATH;
    try {
      for (const dir of [shim, alias]) {
        process.env.PATH = dir;
        await h.app["refreshOmpModels"]();
        expect(h.app["ompCatalog"]?.state).toBe("unavailable");
        await h.app["applyPrefsChange"]("ui:ompFind", true);
        expect(h.app["settings"].ompFind).toBe(false);
      }
      process.env.PATH = [shim, external].join(delimiter);
      await h.app["refreshOmpModels"]();
      expect(h.app["ompCatalog"]).toEqual({ state: "ready", version: "trusted", models: ["provider/model"] });
      await h.app["applyPrefsChange"]("ui:ompFind", true);
      expect(h.app["settings"].ompFind).toBe(true);
    } finally {
      if (path === undefined) delete process.env.PATH;
      else process.env.PATH = path;
      h.dispose();
    }
  });

  test("draft permissions reject non-booleans and persist independently of local lookups", async () => {
    const h = createPrefsAppHarness({ ompWrite: "true", ompEdit: 1, ompTools: true });
    try {
      expect(h.app["settings"]).toMatchObject({ ompWrite: false, ompEdit: false });
      h.internal.openConfigPicker("omp");
      for (const [ompWrite, ompEdit] of [[true, false], [true, true], [false, true], [false, false]] as const) {
        await h.app["applyPrefsChange"]("ui:ompWrite", ompWrite);
        await h.app["applyPrefsChange"]("ui:ompEdit", ompEdit);
        const next = new AgyOmpApp({ cwd: process.env.XDG_CONFIG_HOME!, splash: false });
        expect(next["settings"]).toMatchObject({ ompWrite, ompEdit, ompTools: true });
      }
    } finally {
      h.dispose();
    }
  });

  test.skipIf(process.platform === "win32")("host Bash requires a separate opt-in and persists across launches", async () => {
    const h = createPrefsAppHarness({ ompTools: true, ompBash: "true" });
    try {
      expect(h.app["settings"].ompBash).toBe(false);
      h.app["ompCatalog"] = { state: "unavailable" };
      h.internal.openConfigPicker("omp");
      await h.app["applyPrefsChange"]("ui:ompTools", false);
      for (const value of [true, false]) {
        await h.app["applyPrefsChange"]("ui:ompBash", value);
        const next = new AgyOmpApp({ cwd: process.env.XDG_CONFIG_HOME!, splash: false });
        expect(next["settings"]).toMatchObject({ ompBash: value, ompTools: false, ompFind: false });
      }
    } finally {
      h.dispose();
    }
  });

  test("without OMP, bad saved opt-ins stay off and local preferences still work", async () => {
    const h = createPrefsAppHarness({
      ompPredictionModel: "unqualified", ompPrediction: true, ompFind: "false",
      ompTools: 1, ompTodo: "false", ompAlternatives: "true", ompPredictionTimeoutMs: "oops",
    });
    const path = process.env.PATH;
    try {
      process.env.PATH = process.env.XDG_CONFIG_HOME;
      h.internal.openConfigPicker("session");
      h.internal.handleTspEvent({ ev: "action", sf: "acp", id: PREFS_NODE_ID, act: "page", value: "omp" });
      await h.flush();
      expect(h.app["ompCatalog"]?.state).toBe("unavailable");
      expect(h.app["settings"]).toMatchObject({
        ompPrediction: false, ompFind: false, ompTools: false, ompTodo: false, ompAlternatives: false, ompPredictionTimeoutMs: 5000,
      });
      for (const item of ["ui:ompPrediction", "ui:ompFind", "ui:ompTodo"]) {
        h.internal.handleTspEvent({ ev: "change", sf: "acp", id: PREFS_NODE_ID, item, value: true });
      }
      expect(h.app["settings"]).toMatchObject({ ompPrediction: false, ompFind: false, ompTodo: true, ompTools: false });
      h.internal.handleTspEvent({ ev: "change", sf: "acp", id: PREFS_NODE_ID, item: "ui:ompTools", value: true });
      expect(h.app["settings"].ompTools).toBe(true);
    } finally {
      if (path === undefined) delete process.env.PATH;
      else process.env.PATH = path;
      h.dispose();
    }
  });

  test("sandbox changes persist for the next launch and reset to inherited policy", async () => {
    const h = createPrefsAppHarness();
    h.internal.openConfigPicker("session");
    for (const [value, expected] of [["off", false], ["on", true], [null, undefined]] as const) {
      h.internal.handleTspEvent({
        ev: "change", sf: "acp", id: PREFS_NODE_ID, item: "ui:sandboxMode", value,
      });
      await h.flush();
      const next = new AgyOmpApp({ cwd: process.env.XDG_CONFIG_HOME!, splash: false });
      expect(next["launchSandbox"]).toBe(expected);
      expect(next["settings"].sandboxMode).toBe(value ?? "inherit");
      if (value === "off") {
        const forced = new AgyOmpApp({ cwd: process.env.XDG_CONFIG_HOME!, sandbox: true });
        expect(forced["launchSandbox"]).toBe(true);
      }
    }
    h.dispose();
  });

  test("openConfigPicker attaches search input and emits atomic focus in render extraOps", async () => {
    const h = createPrefsAppHarness();
    h.internal.openConfigPicker("session");
    await h.flush();

    expect(h.renders.length).toBe(1);
    const first = h.renders[0]!;
    const prefsNode = findPrefsNode(first.regions);
    expect(prefsNode?.c).toEqual([
      {
        id: PREFS_SEARCH_INPUT_ID,
        k: "input",
        p: {
          role: PREFS_SEARCH_ROLE,
          text: "",
          cursor: 0,
          placeholder: "Search settings",
        },
      },
    ]);
    expect(first.extraOps).toEqual([["focus", PREFS_SEARCH_INPUT_ID]]);
    expect(h.focusCalls).toEqual([]);
    h.dispose();
  });

  test("handles native search input edit, stale len rejection, page clear, and menu editing focus handoff", async () => {
    const h = createPrefsAppHarness();
    h.internal.openConfigPicker("session");
    await h.flush();
    h.renders.length = 0;

    // Stale edit length is ignored
    h.internal.handleTspEvent({
      ev: "edit",
      sf: "acp",
      id: PREFS_SEARCH_INPUT_ID,
      from: 0,
      to: 0,
      text: "bad",
      cursor: 3,
      len: 99,
    });
    await h.flush();
    expect(h.renders.length).toBe(0);

    // Valid edit updates query/cursor, resets row focus, and omits lead
    h.internal.overlay.state!.focus = "mode";
    h.internal.handleTspEvent({
      ev: "edit",
      sf: "acp",
      id: PREFS_SEARCH_INPUT_ID,
      from: 0,
      to: 0,
      text: "toast",
      cursor: 5,
      len: 0,
    });
    await h.flush();
    expect(h.renders.length).toBe(1);
    const searchedNode = findPrefsNode(h.renders[0]!.regions);
    expect(searchedNode?.p?.query).toBe("toast");
    expect(searchedNode?.p?.lead).toBeUndefined();
    expect(searchedNode?.p?.focus).toBeUndefined();
    expect(searchedNode?.c?.[0]?.p).toMatchObject({
      role: PREFS_SEARCH_ROLE,
      text: "toast",
      cursor: 5,
    });

    // Clicking a sidebar page clears search query and cursor
    h.renders.length = 0;
    h.internal.handleTspEvent({
      ev: "action",
      sf: "acp",
      id: PREFS_NODE_ID,
      act: "page",
      value: "session",
    });
    await h.flush();
    expect(h.renders.length).toBe(1);
    const pageNode = findPrefsNode(h.renders[0]!.regions);
    expect(pageNode?.p?.query).toBeUndefined();
    expect(pageNode?.c?.[0]?.p).toMatchObject({ text: "", cursor: 0 });

    // Entering menu editing drops search child and clears focus; closing restores both
    h.renders.length = 0;
    h.internal.handleTspEvent({
      ev: "activate",
      sf: "acp",
      id: PREFS_NODE_ID,
      item: "mode",
    });
    await h.flush();
    expect(h.renders.length).toBe(1);
    expect(findPrefsNode(h.renders[0]!.regions)?.c).toBeUndefined();
    expect(h.renders[0]!.extraOps).toEqual([["focus", null]]);

    h.renders.length = 0;
    h.internal.handleTspEvent({
      ev: "action",
      sf: "acp",
      id: PREFS_NODE_ID,
      act: "close",
      value: "mode",
    });
    await h.flush();
    expect(h.renders.length).toBe(1);
    expect(findPrefsNode(h.renders[0]!.regions)?.c?.[0]?.id).toBe(PREFS_SEARCH_INPUT_ID);
    expect(h.renders[0]!.extraOps).toEqual([["focus", PREFS_SEARCH_INPUT_ID]]);

    // Focus events on prefs sheet or search input direct focus to search input when not editing
    h.internal.handleTspEvent({ ev: "focus", sf: "acp", id: PREFS_NODE_ID });
    h.internal.handleTspEvent({ ev: "focus", sf: "acp", id: PREFS_SEARCH_INPUT_ID });
    expect(h.focusCalls).toEqual([PREFS_SEARCH_INPUT_ID, PREFS_SEARCH_INPUT_ID]);

    h.dispose();
  });
});
