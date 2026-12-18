import { describe, expect, test } from "bun:test";
import { AGY_OMP_SURFACE_CSS } from "../src/app.ts";
import type { TspNode } from "../src/tsp/types.ts";
import {
  buildSessionInfoOverlay,
  formatSessionDuration,
  formatSessionInfoSummary,
  SESSION_INFO_OVERLAY_ID,
  type SessionInfoData,
} from "../src/ui/session-info.ts";

function findNode(root: TspNode, predicate: (node: TspNode) => boolean): TspNode | undefined {
  if (predicate(root)) return root;
  if (!root.c) return undefined;
  for (const child of root.c) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return undefined;
}

function makeSampleData(overrides: Partial<SessionInfoData> = {}): SessionInfoData {
  return {
    sessionId: "sess-abc-12345",
    cwd: "/home/dev/project",
    agentName: "antigravity",
    agentVersion: "1.4.2",
    modelLabel: "gemini-3-pro",
    effortLabel: "high",
    modeLabel: "code",
    isOrchestrator: true,
    orchestratorSummary: "planner=gemini-3-pro · executor=gemini-3-flash",
    startedAt: 1_000_000,
    now: 1_000_000 + 3_720_000, // 1h 2m
    turnCount: 6,
    promptCount: 6,
    replyCount: 6,
    thoughtCount: 4,
    toolCount: 15,
    touchedFilesCount: 7,
    skillCount: 2,
    logCount: 48,
    usage: { used: 42_000, size: 200_000 },
    ternTerm: "kitty",
    ternVersion: "0.40",
    supportedFeatures: ["annotate", "scroll", "settle"],
    supportsProgressKind: true,
    supportsButtonKind: true,
    supportsButtonsKind: true,
    locale: "en",
    ...overrides,
  };
}

describe("session-info view", () => {
  test("formatSessionDuration formats seconds, minutes, and hours", () => {
    expect(formatSessionDuration(-500)).toBe("0s");
    expect(formatSessionDuration(45_000)).toBe("45s");
    expect(formatSessionDuration(125_000)).toBe("2m 5s");
    expect(formatSessionDuration(3_720_000)).toBe("1h 2m");
  });

  test("formatSessionInfoSummary outputs full copyable session breakdown", () => {
    const summary = formatSessionInfoSummary(makeSampleData());
    expect(summary).toContain("Session: sess-abc-12345");
    expect(summary).toContain("Workspace: /home/dev/project");
    expect(summary).toContain("Model: gemini-3-pro (high)");
    expect(summary).toContain("Mode: code");
    expect(summary).toContain("Uptime: 1h 2m");
    expect(summary).toContain("6 turns, 6 prompts, 6 replies, 15 tools, 7 files");
    expect(summary).toContain("Orchestrator: planner=gemini-3-pro · executor=gemini-3-flash");
    expect(summary).toContain("Context: 42k / 200k (21%)");

    const disconnected = formatSessionInfoSummary(
      makeSampleData({
        sessionId: null,
        effortLabel: null,
        isOrchestrator: false,
        usage: null,
      }),
    );
    expect(disconnected).toContain("Session: connecting");
    expect(disconnected).toContain("Model: gemini-3-pro\n");
    expect(disconnected).not.toContain("Orchestrator:");
    expect(disconnected).not.toContain("Context:");
  });

  test("buildSessionInfoOverlay builds OMP overlay structure with copy actions, context meter, and 2-col stats", () => {
    const tree = buildSessionInfoOverlay(makeSampleData());
    expect(tree.id).toBe(SESSION_INFO_OVERLAY_ID);
    expect(tree.k).toBe("overlay");
    expect(tree.p?.role).toBe("omp.overlay.sessionInfo");
    expect(tree.p?.foot).toBe(`${SESSION_INFO_OVERLAY_ID}.foot`);

    const copyIdRow = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.id.id.copy`);
    expect(copyIdRow?.p?.role).toBe("omp.info.copy");
    expect((copyIdRow?.p?.actions as { click?: string })?.click).toBe("session-copy-id");

    const copyCwdRow = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.id.cwd.copy`);
    expect((copyCwdRow?.p?.actions as { click?: string })?.click).toBe("session-copy-cwd");

    const meter = findNode(tree, (n) => n.k === "meter");
    expect(meter).toBeDefined();
    expect(meter?.p?.value).toBeCloseTo(0.21, 5);

    const statsRow = findNode(tree, (n) => n.p?.role === "omp.info.stats");
    expect(statsRow?.c?.length).toBe(2);
    const convKv = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.stats.c0.kv`);
    expect(convKv?.k).toBe("kv");
    expect((convKv?.p?.items as unknown[]).length).toBe(4);
    const actKv = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.stats.c1.kv`);
    expect((actKv?.p?.items as unknown[]).length).toBe(4);

    const note = findNode(tree, (n) => n.p?.role === "omp.info.note");
    expect(JSON.stringify(note?.p?.spans)).toContain("annotate, scroll, settle");

    const copyBtn = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.foot.copy`);
    expect((copyBtn?.p?.actions as { click?: string })?.click).toBe("session-copy-summary");
    const closeBtn = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.foot.close`);
    expect((closeBtn?.p?.actions as { click?: string })?.click).toBe("close-overlay");

    const bodyCol = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.body`);
    expect(bodyCol?.p?.role).toBe("omp.info");

    const idLabel = findNode(tree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.id.id.label`);
    expect(idLabel?.p?.role).toBe("omp.info.label");
    expect(idLabel?.p?.shrink).toBe(0);
    expect(idLabel?.p?.wrap).toBe("none");
    expect(idLabel?.p?.spans).toEqual([{ s: "muted", t: "ID" }]);

    expect(AGY_OMP_SURFACE_CSS).toContain("[data-role='omp.overlay.sessionInfo']");
    expect(AGY_OMP_SURFACE_CSS).not.toContain(".sf-overlay");
  });

  test("reported totals stay distinct from counters and latest-turn gaps, including in the copy summary", () => {
    const data = makeSampleData({
      usage: { used: 120, size: 100, cost: { amount: 0, currency: "USD" } },
      session: {
        turnCount: 2,
        totals: { turns: 2, inputTokens: 90, outputTokens: 20, cachedReadTokens: 0, totalTokens: 100 },
        turns: [
          { model: "Gemini", tools: 2, at: 1000, usage: { inputTokens: 90, outputTokens: 20, cachedReadTokens: 0, totalTokens: 100 } },
          { model: "Gemini", tools: 0, at: 2000 },
        ],
      },
    });
    const tree = buildSessionInfoOverlay(data);
    expect(findNode(tree, n => n.p?.role === "omp.info.total")?.p?.items)
      .toEqual([{ k: "Total", v: [{ s: "mono", t: "100" }] }]);
    expect(JSON.stringify(findNode(tree, n => n.p?.head === "Latest turn"))).toContain("No token counters reported");
    expect(findNode(tree, n => n.k === "meter")?.p?.value).toBe(1);
    const summary = formatSessionInfoSummary(data);
    expect(summary).toContain("Context tokens remaining: 0");
    expect(summary).toContain("Reported cost: 0 USD");
    expect(summary).toContain("Cache read 0 · Total 100");
    expect(summary).toContain("Latest turn: No token counters reported");
  });

  test("invalid context snapshots do not look like an empty window", () => {
    const data = makeSampleData({ usage: { used: -1, size: 100 } });
    const tree = buildSessionInfoOverlay(data);
    expect(findNode(tree, n => n.k === "meter")).toBeUndefined();
    expect(findNode(tree, n => n.k === "progress")?.p?.value).toBeNull();
    expect(formatSessionInfoSummary(data)).not.toContain("Context:");
  });

  test("buildSessionInfoOverlay falls back cleanly when disconnected or missing progress kind and localizes to zh", () => {
    const waitingTree = buildSessionInfoOverlay(
      makeSampleData({
        sessionId: null,
        usage: null,
        supportsProgressKind: true,
        supportsButtonKind: false,
        supportsButtonsKind: false,
        locale: "zh",
      }),
    );

    // No copy action for session ID before session connects
    expect(findNode(waitingTree, (n) => n.id === `${SESSION_INFO_OVERLAY_ID}.id.id.copy`)).toBeUndefined();
    expect(findNode(waitingTree, (n) => n.k === "meter")).toBeUndefined();
    const progress = findNode(waitingTree, (n) => n.k === "progress");
    expect(progress?.p?.value).toBeNull();
    expect(waitingTree.p?.head).toBe("会话信息");

    const noProgressTree = buildSessionInfoOverlay(
      makeSampleData({
        usage: null,
        supportsProgressKind: false,
      }),
    );
    expect(findNode(noProgressTree, (n) => n.k === "progress")).toBeUndefined();
  });
});
