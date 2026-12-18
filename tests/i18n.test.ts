import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildEnrichedConfigOptions,
  buildEnrichedLegacyModes,
  buildTernAvailableCommands,
  formatSkillsMarkdown,
  ORCH_EXECUTOR_CONFIG_ID,
  ORCH_PLANNER_CONFIG_ID,
  ORCH_PRESET_CONFIG_ID,
} from "../src/acp-proxy.ts";
import {
  formatQuotaSummarySeg,
  formatResetCountdown,
  formatUsageMarkdown,
  parseAgyUsageJson,
} from "../src/acp/agy-usage.ts";
import type { AcpConfigOption, AcpLegacyModel } from "../src/acp/types.ts";
import {
  AgyOmpApp,
  extractHostLocaleFromTspEvent,
  formatExitResumeHint,
  HOST_LOCALE_BRIDGE_ACT,
} from "../src/app.ts";
import { CommandRegistry } from "../src/commands/registry.ts";
import { AGY_OMP_VERSION } from "../src/version.ts";
import {
  createTranslator,
  detectSystemLocale,
  en,
  localeFromSettings,
  normalizeLanguagePreference,
  normalizeLocale,
  parseLanguageList,
  readTernHostLocale,
  resolveLocale,
  resolveTernLocaleStatePath,
  t,
  writeTernHostLocale,
  zh,
} from "../src/i18n/index.ts";
import { buildDockRegion } from "../src/ui/composer.ts";
import { buildLayerRegion } from "../src/ui/overlays.ts";
import { buildPrefsNode, DEFAULT_HOST_CHIPS, DEFAULT_ORCH_EXECUTOR, DEFAULT_ORCH_PLANNER, DEFAULT_TOOL_PREVIEW_LINES } from "../src/ui/prefs.ts";
import { buildMainRegion, type UiSettings } from "../src/ui/transcript.ts";

function extractPlaceholders(str: string): string[] {
  const matches = [...str.matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]!);
  return [...new Set(matches)].sort();
}

describe("i18n catalogs & locale resolution", () => {
  test("en and zh catalogs have identical keys, non-empty strings, and matching placeholders", () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zh).sort();
    expect(zhKeys).toEqual(enKeys);

    for (const k of enKeys) {
      const key = k as keyof typeof en;
      expect(en[key].trim().length).toBeGreaterThan(0);
      expect(zh[key].trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(zh[key])).toEqual(extractPlaceholders(en[key]));
    }
  });

  test("normalizes locales, preferences, and system/host resolution precedence", () => {
    expect(normalizeLocale("zh_CN.UTF-8")).toBe("zh");
    expect(normalizeLocale("zh-Hans")).toBe("zh");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("C.UTF-8")).toBe("en");
    expect(normalizeLocale("auto")).toBeNull();
    expect(normalizeLocale("fr-FR")).toBeNull();

    expect(normalizeLanguagePreference("zh")).toBe("zh");
    expect(normalizeLanguagePreference("中文")).toBe("zh");
    expect(normalizeLanguagePreference("English")).toBe("en");
    expect(normalizeLanguagePreference("unknown")).toBe("auto");
    expect(normalizeLanguagePreference(undefined)).toBe("auto");

    expect(parseLanguageList("zh_CN:zh:en_US:en")).toBe("zh");
    expect(parseLanguageList("fr_FR:zh_TW:en")).toBe("zh");
    expect(parseLanguageList(":en_US:zh_CN")).toBe("en");
    expect(parseLanguageList("fr:de")).toBeNull();
    expect(parseLanguageList(undefined)).toBeNull();

    expect(detectSystemLocale({ AGY_OMP_LANG: "zh", LANG: "en_US.UTF-8" }, "en-US")).toBe("zh");
    expect(detectSystemLocale({ LC_ALL: "zh_CN.UTF-8", LANG: "en_US.UTF-8" }, "en-US")).toBe("zh");
    expect(
      detectSystemLocale({ LANGUAGE: "zh_CN:zh", LANG: "en_US.UTF-8" }, "en-US"),
    ).toBe("zh");
    expect(
      detectSystemLocale({ LC_ALL: "en_US.UTF-8", LANGUAGE: "zh_CN:zh" }, "zh-CN"),
    ).toBe("en");
    expect(
      detectSystemLocale({ LC_ALL: "", LANGUAGE: "fr_FR:zh_TW", LANG: "en_US.UTF-8" }, "en-US"),
    ).toBe("zh");
    expect(detectSystemLocale({ LANG: "en_GB.UTF-8" }, "zh-CN")).toBe("en");
    expect(detectSystemLocale({}, "zh-CN")).toBe("zh");
    expect(detectSystemLocale({}, "fr-FR")).toBe("en");

    // Explicit preference beats AGY_OMP_LANG and hostLocale
    expect(
      resolveLocale("en", { hostLocale: "zh-CN", env: { AGY_OMP_LANG: "zh" }, intlLocale: "zh-CN" }),
    ).toBe("en");
    // Auto uses AGY_OMP_LANG -> hostLocale -> AGY_OMP_HOST_LOCALE -> system
    expect(
      resolveLocale("auto", {
        hostLocale: "en-US",
        env: { AGY_OMP_LANG: "zh", AGY_OMP_HOST_LOCALE: "en-US" },
        intlLocale: "en-US",
      }),
    ).toBe("zh");
    expect(
      resolveLocale("auto", {
        hostLocale: "zh-CN",
        env: { AGY_OMP_HOST_LOCALE: "en-US" },
        intlLocale: "en-US",
      }),
    ).toBe("zh");
    expect(
      resolveLocale("auto", {
        hostLocale: "en-US",
        env: { AGY_OMP_HOST_LOCALE: "zh-CN" },
        intlLocale: "zh-CN",
      }),
    ).toBe("en");
    expect(
      resolveLocale("auto", {
        hostLocale: null,
        env: { AGY_OMP_HOST_LOCALE: "zh-CN", LANG: "en_US.UTF-8" },
        intlLocale: "en-US",
      }),
    ).toBe("zh");
    expect(
      resolveLocale("auto", { hostLocale: null, env: { LANG: "zh_CN.UTF-8" }, intlLocale: "en-US" }),
    ).toBe("zh");

    expect(resolveTernLocaleStatePath({ XDG_STATE_HOME: "/tmp/custom-state" }, "/home/u")).toBe(
      join("/tmp/custom-state", "agy-omp", "tern-locale.json"),
    );
    expect(resolveTernLocaleStatePath({}, "/home/u")).toBe(
      join("/home/u", ".local", "state", "agy-omp", "tern-locale.json"),
    );

    const tmpStateDir = mkdtempSync(join(tmpdir(), "agy-omp-locale-"));
    try {
      expect(readTernHostLocale(join(tmpStateDir, "missing.json"))).toBeNull();

      const badFile = join(tmpStateDir, "bad.json");
      writeFileSync(badFile, "{not valid json", "utf8");
      expect(readTernHostLocale(badFile)).toBeNull();

      const unsupportedFile = join(tmpStateDir, "unsupported.json");
      writeFileSync(unsupportedFile, JSON.stringify({ locale: "fr-FR" }), "utf8");
      expect(readTernHostLocale(unsupportedFile)).toBeNull();

      const validFile = join(tmpStateDir, "valid.json");
      writeFileSync(validFile, JSON.stringify({ locale: "zh-CN", updatedAt: 123 }), "utf8");
      expect(readTernHostLocale(validFile)).toBe("zh");

      const xdgSubdir = join(tmpStateDir, "agy-omp");
      mkdirSync(xdgSubdir, { recursive: true });
      writeFileSync(join(xdgSubdir, "tern-locale.json"), JSON.stringify({ locale: "en-US" }), "utf8");
      expect(readTernHostLocale(undefined, { XDG_STATE_HOME: tmpStateDir })).toBe("en");
    } finally {
      rmSync(tmpStateDir, { recursive: true, force: true });
    }

    expect(localeFromSettings({ language: "zh" })).toBe("zh");
    expect(localeFromSettings({ language: "auto" })).toBe("en");
    expect(localeFromSettings({ language: "en" }, "zh")).toBe("zh");

    const tr = createTranslator("zh");
    expect(tr("prefs.title")).toBe("Antigravity 设置");
    expect(t("en", "composer.queuedCount", { count: 3 })).toBe("3 queued");
    expect(t("zh", "composer.queuedCount", { count: 3 })).toBe("已排队 3 条");
  });
});

describe("bilingual UI builders, CommandRegistry, Usage, CLI & ACP proxy", () => {
  const zhSettings: UiSettings = {
    diffMode: "auto",
    foldThinking: false,
    toolPreviewLines: DEFAULT_TOOL_PREVIEW_LINES,
    showRate: true,
    showUsage: true,
    language: "zh",
    syncAgySettings: true,
    permissionStyle: "inline",
    showTodoHud: true,
    useToasts: true,
    attachmentStyle: "tile",
    autocompleteStyle: "bar",
    hostChips: [...DEFAULT_HOST_CHIPS],
  };

  test("renders Chinese transcript, dock, prefs, help, context, usage, permission, and completion", () => {
    const main = buildMainRegion({
      agentName: "Antigravity",
      agentVersion: "1.5.32",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: true,
      connectionError: null,
      settings: zhSettings,
      now: 5000,
      items: [
        {
          id: "th1",
          kind: "thought",
          at: 1000,
          data: { id: "th1", text: "思考", startedAt: 1000, live: true },
        },
        {
          id: "th2",
          kind: "thought",
          at: 2000,
          data: { id: "th2", text: "完成", startedAt: 2000, endedAt: 2500, live: false },
        },
        {
          id: "tb1",
          kind: "tool",
          at: 3000,
          data: {
            id: "tb1",
            toolCallId: "tc-bash",
            name: "bash",
            title: "ls",
            kind: "execute",
            status: "completed",
            startedAt: 3000,
            endedAt: 3200,
            rawInput: { command: "ls" },
            content: [],
            locations: [],
          },
        },
      ],
    });
    const welcome = main.c?.[0]?.c?.[1];
    expect(
      welcome?.c?.find((n) => n.id === "main.e0.lockup")?.c?.find((n) => n.id === "main.e0.lockup.mark")
        ?.c?.find((n) => n.id === "main.e0.lockup.mark.version")?.p?.spans,
    ).toEqual([{ t: `正在连接… · agy-omp ${AGY_OMP_VERSION}`, s: "dim mono" }]);
    expect(main.c?.[1]?.c?.[0]?.c?.[0]?.c?.[1]?.p?.spans).toEqual([{ t: "思考中…", s: "muted" }]);
    expect(main.c?.[2]?.c?.[0]?.c?.[0]?.p?.spans).toEqual([{ t: "已思考", s: "muted" }]);
    expect(main.c?.[3]?.p?.title).toBe("命令");
    expect(main.c?.[3]?.p?.tools).toEqual([{ id: "copy", label: "复制" }]);

    const dock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "思考中",
      turnStartedAt: 1000,
      queuedPrompts: ["下一步"],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: { used: 10000, size: 100000 },
      tokensPerSec: 12.5,
      settings: zhSettings,
      now: 2000,
    });
    const working = dock.c?.[0]?.c?.[0]?.c?.find(n => n.p?.role === "omp.working");
    expect(working?.c?.find(n => n.id === "dock.hud.working.stop")?.c?.[1]?.p?.text).toBe("停止");
    const composer = dock.c?.[2];
    const editor = composer?.c?.find((n) => n.id === "dock.composer.line")?.c?.[0];
    expect(editor?.p?.placeholder).toContain("排队后续消息");
    const extras = composer?.c
      ?.find((n) => n.id === "dock.composer.bar")
      ?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(extras?.c?.find((n) => n.id === "dock.composer.bar.extras.delivery")).toBeUndefined();

    const steerDock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "正在引导…",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: { ...zhSettings, queuedMessages: "send-immediately" },
      now: 2000,
    });
    const steerComposer = steerDock.c?.[1];
    expect(steerComposer?.c?.find((n) => n.id === "dock.composer.line")?.c?.[0]?.p?.placeholder).toContain(
      "直接引导当前轮次",
    );
    const steerExtras = steerComposer
      ?.c?.find((n) => n.id === "dock.composer.bar")
      ?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(steerExtras?.c?.find((n) => n.id === "dock.composer.bar.extras.delivery")).toBeUndefined();

    const idleDock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "处理中",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: zhSettings,
      now: 2000,
    });
    expect(idleDock.c?.[0]?.c?.find((n) => n.id === "dock.composer.line")?.c?.[0]?.p?.placeholder).toContain(
      "向 Antigravity 提问",
    );
    const idleSendBtn = idleDock.c?.[0]
      ?.c?.find((n) => n.id === "dock.composer.bar")
      ?.c?.find((n) => n.id === "dock.composer.bar.send");
    expect(idleSendBtn?.k).toBe("kbd");
    expect(idleSendBtn?.p?.title).toContain("发送");
    expect(idleSendBtn?.p?.title).toContain("⏎ 排队");
    expect(idleSendBtn?.p?.title).toContain("⌥⏎ / ⌃⏎ 引导");
    expect(idleSendBtn?.p?.title).toContain("⌃Q 始终排队");

    const busyQueueSendDock = buildDockRegion({
      draftText: "继续",
      cursor: 2,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "思考中",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: { ...zhSettings, queuedMessages: "queue" },
      now: 2000,
    });
    const busyQueueSendBtn = busyQueueSendDock.c?.[1]
      ?.c?.find((n) => n.id === "dock.composer.bar")
      ?.c?.find((n) => n.id === "dock.composer.bar.send");
    expect(busyQueueSendBtn?.k).toBe("kbd");
    expect(busyQueueSendBtn?.p?.title).toContain("排队");
    expect(busyQueueSendBtn?.p?.title).toContain("立即引导");
    expect(busyQueueSendBtn?.p?.title).toContain("⌥⏎ / ⌃⏎");
    expect(busyQueueSendBtn?.p?.title).toContain("⌃Q");

    const busySteerSendDock = buildDockRegion({
      draftText: "继续",
      cursor: 2,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "思考中",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: { ...zhSettings, queuedMessages: "send-immediately" },
      now: 2000,
    });
    const busySteerSendBtn = busySteerSendDock.c?.[1]
      ?.c?.find((n) => n.id === "dock.composer.bar")
      ?.c?.find((n) => n.id === "dock.composer.bar.send");
    expect(busySteerSendBtn?.k).toBe("kbd");
    expect(busySteerSendBtn?.p?.title).toContain("引导当前轮次");
    expect(busySteerSendBtn?.p?.title).toContain("排队到本轮后");
    expect(busySteerSendBtn?.p?.title).toContain("⌥⏎ / ⌃⏎");
    expect(busySteerSendBtn?.p?.title).toContain("⌃Q");

    const sessionPrefsNode = buildPrefsNode(
      { page: "session", query: "", cursor: 0, focus: null },
      {
        settings: zhSettings,
        configOptions: [],
        legacyModels: null,
        modes: null,
        modelId: "neon",
        modelLabel: "Gemini 4 Neon",
        modeId: "default",
        effortValue: "high",
        effortSteps: [{ id: "high", label: "High" }],
        orchestrator: { planner: DEFAULT_ORCH_PLANNER, executor: DEFAULT_ORCH_EXECUTOR },
        isOrchestrator: false,
      },
    );
    const sessionSections = sessionPrefsNode.p?.sections as Array<{
      id: string;
      rows: Array<{ id: string; label: string }>;
    }>;
    expect(
      sessionSections.find((s) => s.id === "execution")?.rows.find((r) => r.id === "ui:queuedMessages")?.label,
    ).toBe("排队消息");

    const pastePreviewLayer = buildLayerRegion({
      locale: "zh",
      overlay: {
        type: "paste-preview",
        data: {
          paste: {
            n: 2,
            token: "[Paste #2, +3 lines]",
            content: "a\nb\nc",
            lineCount: 3,
            charCount: 5,
          },
          supportsDocKind: true,
        },
      },
      completion: null,
      permission: null,
    });
    expect(pastePreviewLayer.c?.[0]?.p?.head).toBe("粘贴 #2");
    expect(pastePreviewLayer.c?.[0]?.p?.meta).toBe("+3 行");

    const prefsNode = buildPrefsNode(
      { page: "display", query: "", cursor: 0, focus: null },
      {
        settings: zhSettings,
        configOptions: [],
        legacyModels: null,
        modes: null,
        modelId: "neon",
        modelLabel: "Gemini 4 Neon",
        modeId: "default",
        effortValue: "high",
        effortSteps: [{ id: "high", label: "High" }],
        orchestrator: { planner: DEFAULT_ORCH_PLANNER, executor: DEFAULT_ORCH_EXECUTOR },
        isOrchestrator: false,
      },
    );
    expect(prefsNode.p?.title).toBe("Antigravity 设置");
    const sections = prefsNode.p?.sections as Array<{ id: string; title: string; rows: Array<{ id: string; label: string }> }>;
    expect(sections.find((s) => s.id === "language")?.title).toBe("语言");
    expect(sections.find((s) => s.id === "transcript")?.rows.find((r) => r.id === "ui:foldThinking")?.label).toBe(
      "始终折叠思考过程",
    );

    const helpLayer = buildLayerRegion({
      locale: "zh",
      overlay: { type: "help" },
      completion: null,
      permission: null,
    });
    expect(helpLayer.c?.[0]?.p?.head).toBe("命令与快捷键");

    const ctxLayer = buildLayerRegion({
      locale: "zh",
      overlay: {
        type: "context",
        data: {
          sessionId: "s1",
          cwd: "/workspace",
          modelLabel: "Neon",
          effortLabel: "High",
          modeLabel: "Default",
          isOrchestrator: false,
          orchestratorSummary: "",
          usage: { used: 1000, size: 10000 },
          turnCount: 1,
          skillCount: 2,
          toolCount: 3,
        },
      },
      completion: null,
      permission: null,
    });
    expect(ctxLayer.c?.[0]?.p?.head).toContainEqual({ t: "上下文与会话", s: "strong" });

    const permLayer = buildLayerRegion({
      locale: "zh",
      overlay: { type: "none" },
      completion: null,
      permission: {
        toolCallId: "tc1",
        title: "执行命令？",
        options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
      },
    });
    expect(
      permLayer.c?.[0]?.c?.[1]?.c?.find((n) => n.id === "layer.permission.foot.deny")?.c?.[0]?.p?.text,
    ).toBe("拒绝");

    const compLayer = buildLayerRegion({
      locale: "zh",
      autocompleteStyle: "bar",
      overlay: { type: "none" },
      completion: {
        trigger: { kind: "flag", triggerStart: 6, queryStart: 6, queryEnd: 6, query: "", commandName: "ck:cook" },
        items: [{ id: "flag:--fast", label: "--fast", detail: "快速", value: "recommended" }],
        selectedId: "flag:--fast",
      },
      permission: null,
    });
    expect(compLayer.c?.[0]?.p?.placeholder).toBe("筛选参数…");
    expect((compLayer.c?.[0]?.p?.items as Array<{ badges?: Array<{ text: string; tone?: string }> }>)[0]?.badges).toEqual([
      { text: "推荐", tone: "accent" },
    ]);
  });

  test("localizes CommandRegistry, quota formatters, exit hint, and ACP proxy helpers", () => {
    const reg = new CommandRegistry([], "zh");
    reg.setAcpCommands([{ name: "ck:cook", description: "Implement features" }]);
    expect(reg.getByName("lang")?.name).toBe("lang");
    expect(reg.getByName("language")?.name).toBe("lang");
    expect(reg.getByName("model")?.group).toBe("会话");
    expect(reg.getByName("ck:cook")?.group).toBe("ClaudeKit");
    expect(reg.getFlagsForCommand("lang")[0]?.detail).toContain("跟随");
    expect(reg.getInputHint("ck:cook")).toContain("<任务>");

    reg.setLocale("en");
    expect(reg.getByName("model")?.group).toBe("Session");
    expect(reg.getInputHint("ck:cook")).toContain("<task>");

    const nowMs = Date.parse("2026-12-17T08:05:00Z");
    const snap = parseAgyUsageJson(
      JSON.stringify({
        command: {
          data: {
            groups: [
              {
                name: "Gemini Models",
                description: "Gemini 4 Neon",
                buckets: [
                  {
                    id: "g-5h",
                    name: "Five Hour",
                    window: "5h",
                    remaining_fraction: 0.9,
                    reset_time: "2026-12-17T11:57:24Z",
                  },
                  {
                    id: "g-wk",
                    name: "Weekly",
                    window: "weekly",
                    remaining_fraction: 0.5,
                  },
                ],
              },
            ],
          },
        },
      }),
      nowMs,
    )!;
    expect(formatResetCountdown("2026-12-17T11:57:24Z", nowMs, "zh")).toBe("3小时52分");
    const seg = formatQuotaSummarySeg(snap, "Gemini 4 Neon", nowMs, "zh")!;
    expect(seg.text).toBe("5h 90% · 周 50%");
    expect(seg.tooltip).toContain("Gemini Models（当前）");
    expect(seg.tooltip).toContain("3小时52分后重置");
    const md = formatUsageMarkdown(snap, "Gemini 4 Neon", nowMs, "zh");
    expect(md).toContain("**Antigravity 配额**（Gemini Models）");
    expect(md).toContain("| 分组 | 窗口 | 剩余 | 重置倒计时 |");
    expect(md).toContain("已满");

    expect(
      formatExitResumeHint("sess-1", {}, { isTTY: false, locale: "zh" }),
    ).toBe("\n可通过以下命令恢复此会话：\nagy-omp --resume sess-1\n");

    const legacyModels: AcpLegacyModel[] = [
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
      { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
    ];
    const baseOpts: AcpConfigOption[] = [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "gemini-pro-orchestrator-neon",
        options: [{ value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" }],
      },
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: "default",
        options: [{ value: "default", name: "Default" }],
      },
    ];
    const enriched = buildEnrichedConfigOptions(
      baseOpts,
      legacyModels,
      { planner: "Gemini 4 Neon (High)", executor: "Gemini 4 Hydrogen (High)" },
      false,
      "zh",
    );
    expect(enriched.find((o) => o.id === ORCH_PLANNER_CONFIG_ID)?.name).toBe("Orchestrator 规划器");
    expect(enriched.find((o) => o.id === ORCH_EXECUTOR_CONFIG_ID)?.name).toBe("Orchestrator 执行器");
    expect(enriched.find((o) => o.id === ORCH_PRESET_CONFIG_ID)?.name).toBe("Orchestrator 预设");
    const modes = buildEnrichedLegacyModes(
      { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }] },
      true,
      "zh",
    );
    expect(modes?.availableModes.find((m) => m.id === "yolo")?.description).toContain("自动批准");

    reg.setLocale("zh");
    expect(reg.getByName("update")?.description).toContain("更新");
    reg.setLocalSkills([
      { name: "proj-check", description: "项目检查", skillPath: "/tmp/SKILL.md", source: "project" },
    ]);
    const ternCmds = buildTernAvailableCommands(reg, "zh");
    expect(ternCmds.find((c) => c.name === "proj-check")?.description).toStartWith("[项目] ");
    expect(formatSkillsMarkdown(reg, "", "zh")).toContain("已安装技能");
  });
});

describe("cross-host Tern UI locale bridge", () => {
  test("writeTernHostLocale writes atomically, skips identical locales, and rejects invalid tags", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agy-omp-write-loc-"));
    try {
      const target = join(tmpDir, "nested", "tern-locale.json");

      expect(writeTernHostLocale("", target)).toBe(false);
      expect(writeTernHostLocale("x", target)).toBe(false);
      expect(writeTernHostLocale("fr-FR", target)).toBe(false);
      expect(writeTernHostLocale("auto", target)).toBe(false);
      expect(writeTernHostLocale("zh-CN; rm -rf /", target)).toBe(false);
      expect(writeTernHostLocale("zh-" + "a".repeat(34), target)).toBe(false);
      expect(readTernHostLocale(target)).toBeNull();

      expect(writeTernHostLocale("zh-CN", target)).toBe(true);
      expect(readTernHostLocale(target)).toBe("zh");
      const firstJson = JSON.parse(readFileSync(target, "utf8")) as {
        locale: string;
        updatedAt: number;
      };
      expect(firstJson.locale).toBe("zh-CN");
      expect(typeof firstJson.updatedAt).toBe("number");

      // Rewrite with sentinel timestamp to prove identical locale skips disk rewrite
      writeFileSync(target, JSON.stringify({ locale: "zh-CN", updatedAt: 42 }), "utf8");
      expect(writeTernHostLocale("zh-CN", target)).toBe(true);
      const afterSkip = JSON.parse(readFileSync(target, "utf8")) as {
        locale: string;
        updatedAt: number;
      };
      expect(afterSkip.updatedAt).toBe(42);

      expect(writeTernHostLocale("en-US", target)).toBe(true);
      expect(readTernHostLocale(target)).toBe("en");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("extractHostLocaleFromTspEvent parses native, bridged, and legacy actions safely", () => {
    expect(extractHostLocaleFromTspEvent({ ev: "locale", locale: "zh-CN" })).toBe("zh-CN");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        act: HOST_LOCALE_BRIDGE_ACT,
        value: "zh-CN",
      }),
    ).toBe("zh-CN");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        act: `${HOST_LOCALE_BRIDGE_ACT}=zh-Hans`,
      }),
    ).toBe("zh-Hans");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        id: "main",
        act: `${HOST_LOCALE_BRIDGE_ACT}=zh-CN`,
        value: "zh-CN",
      }),
    ).toBe("zh-CN");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        sf: "acp",
        id: "main",
        act: `${HOST_LOCALE_BRIDGE_ACT}=zh-Hans`,
        value: "zh-Hans",
      }),
    ).toBe("zh-Hans");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        sf: "splash",
        id: "main",
        act: `${HOST_LOCALE_BRIDGE_ACT}=zh-Hans`,
        value: "zh-Hans",
      }),
    ).toBe("zh-Hans");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        id: "agy.host",
        act: "locale",
        value: "en-US",
      }),
    ).toBe("en-US");
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        id: "agy.host",
        act: "locale=zh-TW",
      }),
    ).toBe("zh-TW");

    // Negative / invalid cases
    expect(extractHostLocaleFromTspEvent({ ev: "locale", locale: "" })).toBeNull();
    expect(
      extractHostLocaleFromTspEvent({ ev: "action", act: `${HOST_LOCALE_BRIDGE_ACT}=fr-FR` }),
    ).toBeNull();
    expect(
      extractHostLocaleFromTspEvent({
        ev: "action",
        act: `${HOST_LOCALE_BRIDGE_ACT}=zh-CN;id`,
      }),
    ).toBeNull();
    expect(
      extractHostLocaleFromTspEvent({ ev: "action", act: "other", value: "zh-CN" }),
    ).toBeNull();
  });

  test("AgyOmpApp honors --host-locale, live TSP bridge pushes (including splash), and explicit language lock", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agy-omp-app-locale-"));
    const origLang = process.env.LANG;
    const origLcAll = process.env.LC_ALL;
    const origLanguage = process.env.LANGUAGE;
    const origAgyLang = process.env.AGY_OMP_LANG;
    const origHostLoc = process.env.AGY_OMP_HOST_LOCALE;
    const origXdgConfig = process.env.XDG_CONFIG_HOME;
    const origXdgState = process.env.XDG_STATE_HOME;

    process.env.LANG = "en_US.UTF-8";
    delete process.env.LC_ALL;
    delete process.env.LANGUAGE;
    delete process.env.AGY_OMP_LANG;
    delete process.env.AGY_OMP_HOST_LOCALE;
    process.env.XDG_CONFIG_HOME = tmpDir;
    process.env.XDG_STATE_HOME = tmpDir;
    mkdirSync(join(tmpDir, "agy-omp"), { recursive: true });
    writeFileSync(join(tmpDir, "agy-omp", "settings.json"), JSON.stringify({ language: "auto" }), "utf8");

    const statePath = join(tmpDir, "agy-omp", "tern-locale.json");

    type AppInternal = {
      getLocale: () => string;
      handleTspEvent: (ev: Record<string, unknown>) => void;
      splashActive: boolean;
      disposed: boolean;
      commands: CommandRegistry;
      settings: UiSettings;
      tsp: Record<string, unknown>;
    };

    const attachMockTsp = (app: AgyOmpApp) => {
      const renders: unknown[] = [];
      const internal = app as unknown as AppInternal;
      internal.tsp = {
        render: (regions: unknown) => renders.push(regions),
        focus: () => {},
        hasKind: () => true,
        hasFeature: () => true,
        isDark: () => true,
        isReduceMotion: () => false,
        isHour12: () => false,
        getLocale: () => null,
      };
      return { internal, renders };
    };

    try {
      // 1. Startup hostLocale initializes locale to zh even when remote LANG=en_US.UTF-8
      const app1 = new AgyOmpApp({
        cwd: tmpDir,
        hostLocale: "zh-CN",
        ternLocaleStatePath: statePath,
      });
      const h1 = attachMockTsp(app1);
      try {
        expect(h1.internal.getLocale()).toBe("zh");
        expect(h1.internal.commands.getByName("update")?.description).toContain("更新");
        expect(readTernHostLocale(statePath)).toBe("zh");
      } finally {
        h1.internal.disposed = true;
      }

      // 2. Live push during splash AND after splash updates locale, commands, file, and re-renders
      rmSync(statePath, { force: true });
      const app2 = new AgyOmpApp({
        cwd: tmpDir,
        ternLocaleStatePath: statePath,
      });
      const h2 = attachMockTsp(app2);
      try {
        expect(h2.internal.getLocale()).toBe("en");
        h2.internal.splashActive = true;
        h2.internal.handleTspEvent({
          ev: "action",
          id: "main",
          act: `${HOST_LOCALE_BRIDGE_ACT}=zh-CN`,
          value: "zh-CN",
        });
        await new Promise((r) => setTimeout(r, 0));

        expect(h2.internal.getLocale()).toBe("zh");
        expect(h2.internal.commands.getByName("update")?.description).toContain("更新");
        expect(readTernHostLocale(statePath)).toBe("zh");
        expect(h2.renders.length).toBe(1);

        // After splash ends, switching back to en-US updates live again
        h2.internal.splashActive = false;
        h2.renders.length = 0;
        h2.internal.handleTspEvent({
          ev: "action",
          id: "main",
          act: HOST_LOCALE_BRIDGE_ACT,
          value: "en-US",
        });
        await new Promise((r) => setTimeout(r, 0));

        expect(h2.internal.getLocale()).toBe("en");
        expect(h2.internal.commands.getByName("update")?.description).toContain("Check for updates");
        expect(readTernHostLocale(statePath)).toBe("en");
        expect(h2.renders.length).toBe(1);
      } finally {
        h2.internal.disposed = true;
      }

      // 3. Explicit user preference ("en") is NOT overridden by bridged host locale,
      //    while tern-locale.json still persists the UI locale.
      writeFileSync(join(tmpDir, "agy-omp", "settings.json"), JSON.stringify({ language: "en" }), "utf8");
      const app3 = new AgyOmpApp({
        cwd: tmpDir,
        ternLocaleStatePath: statePath,
      });
      const h3 = attachMockTsp(app3);
      try {
        expect(h3.internal.getLocale()).toBe("en");
        h3.internal.handleTspEvent({
          ev: "action",
          id: "main",
          act: `${HOST_LOCALE_BRIDGE_ACT}=zh-CN`,
          value: "zh-CN",
        });
        await new Promise((r) => setTimeout(r, 0));
        expect(h3.internal.getLocale()).toBe("en");
        expect(readTernHostLocale(statePath)).toBe("zh");
        expect(h3.renders.length).toBe(0);
      } finally {
        h3.internal.disposed = true;
      }
    } finally {
      if (origLang === undefined) delete process.env.LANG;
      else process.env.LANG = origLang;
      if (origLcAll === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = origLcAll;
      if (origLanguage === undefined) delete process.env.LANGUAGE;
      else process.env.LANGUAGE = origLanguage;
      if (origAgyLang === undefined) delete process.env.AGY_OMP_LANG;
      else process.env.AGY_OMP_LANG = origAgyLang;
      if (origHostLoc === undefined) delete process.env.AGY_OMP_HOST_LOCALE;
      else process.env.AGY_OMP_HOST_LOCALE = origHostLoc;
      if (origXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = origXdgConfig;
      if (origXdgState === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = origXdgState;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("CLI --host-locale flag localizes --help output", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "agy-omp-cli-loc-"));
    try {
      mkdirSync(join(tmpDir, "agy-omp"), { recursive: true });
      writeFileSync(join(tmpDir, "agy-omp", "settings.json"), JSON.stringify({ language: "auto" }), "utf8");
      const entry = join(import.meta.dir, "..", "src", "index.ts");

      for (const args of [
        ["--host-locale", "zh-CN", "--help"],
        ["--host-locale=zh-CN", "--help"],
      ]) {
        const proc = Bun.spawnSync([process.execPath, "run", entry, ...args], {
          env: {
            ...process.env,
            LANG: "en_US.UTF-8",
            LC_ALL: "",
            LANGUAGE: "",
            AGY_OMP_LANG: "",
            AGY_OMP_HOST_LOCALE: "",
            XDG_STATE_HOME: tmpDir,
            XDG_CONFIG_HOME: tmpDir,
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        expect(proc.exitCode).toBe(0);
        const stdout = proc.stdout.toString();
        expect(stdout).toContain("用法：");
        expect(stdout).toContain("显示此帮助信息");
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
