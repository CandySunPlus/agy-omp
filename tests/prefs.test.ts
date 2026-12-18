import { describe, expect, test } from "bun:test";
import {
  buildPrefsNode,
  buildPrefsPages,
  DEFAULT_HOST_CHIPS,
  DEFAULT_ORCH_EXECUTOR,
  DEFAULT_ORCH_PLANNER,
  DEFAULT_TOOL_PREVIEW_LINES,
  getVisiblePrefsRows,
  getVisiblePrefsSections,
  PREFS_NODE_ID,
  type PrefsBuildContext,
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
  test("builds 5 prefs pages with valid icons and accurate per-page changed counters", () => {
    const defaultCtx = makePrefsContext();
    const defaultPages = buildPrefsPages(defaultCtx);

    expect(defaultPages.map((p) => p.id)).toEqual([
      "models",
      "session",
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
    expect(node.p?.title).toBe("Antigravity Settings");
    expect(node.p?.page).toBe("session");
    expect(node.p?.cursor).toBe(1);
    expect(node.p?.focus).toBe("sections");
    expect(node.p?.editing).toEqual({ row: "ui:permissionStyle" });

    const sections = getVisiblePrefsSections(sessionState, ctx);
    expect(sections.map((s) => s.id)).toEqual(["execution", "acp-extra"]);
    // Without a search query, sections belong to the active page without page badges
    expect(sections[0]?.page).toBeUndefined();
    expect(sections[0]?.rows.map((r) => r.id)).toEqual([
      "ui:permissionStyle",
      "mode",
      "ui:queuedMessages",
    ]);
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
    expect(displayRows.find((r) => r.id === "ui:startupSplash")).toMatchObject({
      changed: false,
      control: { k: "switch", on: true },
    });

    const disabledSplashPages = buildPrefsPages(
      makePrefsContext({ settings: makeSettings({ startupSplash: false }) }),
    );
    expect(disabledSplashPages.find((p) => p.id === "display")?.changed).toBe(1);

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
    expect(crossPage.length).toBe(1);
    expect(crossPage[0]?.page).toBe("composer");
    expect(crossPage[0]?.rows.map((r) => r.id)).toEqual(["ui:hostChips"]);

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
    expect(compactRow?.changed).toBe(false);
    expect(secretRow?.control).toEqual({ k: "switch", on: true });
    expect(secretRow?.changed).toBe(false);

    const modifiedCtx = makePrefsContext({
      settings: makeSettings({
        permissionStyle: "dock",
        compactThinkingLevel: true,
        secretPasteGuard: false,
      }),
    });
    const pages = buildPrefsPages(modifiedCtx);
    const byId = Object.fromEntries(pages.map((p) => [p.id, p]));
    expect(byId.session?.changed).toBe(1);
    expect(byId.composer?.changed).toBe(2);
  });

  test("exposes ui:gitViewMode on display page with split default and changed counter", () => {
    const defaultCtx = makePrefsContext();
    const displayRows = getVisiblePrefsRows({ page: "display", query: "", cursor: 0, focus: null }, defaultCtx);
    const gitRow = displayRows.find((r) => r.id === "ui:gitViewMode");
    expect(gitRow?.changed).toBe(false);
    expect(gitRow?.control.k).toBe("choice");
    if (gitRow?.control.k === "choice") {
      expect(gitRow.control.value).toBe("split");
      expect(gitRow.control.options.map((o) => o.value)).toEqual(["file", "split", "inline", "hunks"]);
    }

    const customCtx = makePrefsContext({
      settings: makeSettings({ gitViewMode: "inline" }),
    });
    const customDisplay = buildPrefsPages(customCtx).find((p) => p.id === "display");
    expect(customDisplay?.changed).toBe(1);
  });
});
