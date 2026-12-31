import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daysAgo, localDay, UsageHistory } from "../src/usage-history.ts";
import { AgyOmpApp } from "../src/app.ts";
import type { KeyEvent, TspEvent, TspNode } from "../src/tsp/types.ts";
import type { ActiveOverlay, UsagePanelData } from "../src/ui/overlays.ts";
import { buildActivity, buildUsageOverlay, contextFacts, sessionUsage } from "../src/ui/usage-dashboard.ts";
import { buildLayerRegion } from "../src/ui/overlays.ts";
import type { ToolBlock, TranscriptItem } from "../src/ui/transcript.ts";
import { TurnTrace } from "../src/ui/turn.ts";

const now = new Date(2024, 2, 10, 23, 59).getTime();
const dirs: string[] = [];
function tempPath() {
  const dir = mkdtempSync(join(tmpdir(), "agy-usage-"));
  dirs.push(dir);
  return join(dir, "usage.sqlite");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("keyboard, native tabs and legacy actions navigate the same local dashboard without fetching quota", () => {
  const app = new AgyOmpApp({ cwd: tmpdir(), initialLanguage: "en", splash: false }) as unknown as {
    selectUsageTab(tab: "overview" | "details"): void;
    handleKey(key: KeyEvent): void;
    handleTspEvent(event: TspEvent): void;
    items: TranscriptItem[];
    buildUsagePanelData(): UsagePanelData;
    overlay: ActiveOverlay;
  };
  const key = (name: string) => app.handleKey({ name, ctrl: false, alt: false, shift: false, meta: false });
  const view = () => app.overlay.type === "usage" ? app.overlay.data.tab : app.overlay.type;
  app.items.push(call("one", {}));
  const expanded = () => app.buildUsagePanelData().toolsExpanded;
  app.selectUsageTab("overview");
  key("d");
  expect(view()).toBe("details");
  expect(expanded()).toBeFalse();
  key("t");
  expect(expanded()).toBeTrue();
  app.handleTspEvent({ ev: "toggle", id: "layer.usage.body.tools", collapsed: true });
  expect(expanded()).toBeFalse();
  key("enter");
  expect(expanded()).toBeTrue();
  key("escape");
  expect(view()).toBe("overview");
  app.handleTspEvent({ ev: "select", id: "layer.usage.body.tabs", item: "details" });
  expect(view()).toBe("details");
  expect(expanded()).toBeFalse();
  app.handleTspEvent({ ev: "action", id: "layer.usage.body.switch", act: "toggle-usage" });
  expect(view()).toBe("overview");
  key("tab");
  expect(view()).toBe("details");
  key("q");
  key("escape");
  expect(view()).toBe("none");
});

test("daily model totals reload with zero distinct from unavailable and no turn payload", () => {
  const path = tempPath();
  const store = new UsageHistory(path);
  const counters = { inputTokens: 300, thoughtTokens: 11, cachedWriteTokens: 0, outputTokens: -4, privateText: "private transcript" };
  store.record(now, "Gemini Pro", counters);
  store.record(now, "Gemini Pro", { inputTokens: 2, cachedReadTokens: 19, totalTokens: 123 });
  store.record(now, "user@private.invalid");
  store.record(daysAgo(now, 371).getTime(), "Gemini Pro", { inputTokens: 900 });
  expect(new UsageHistory(path).read(now)).toEqual([
    { day: "2024-03-10", model: "", turns: 1 },
    { day: "2024-03-10", model: "Gemini Pro", turns: 2, inputTokens: 302, thoughtTokens: 11, cachedReadTokens: 19, cachedWriteTokens: 0, totalTokens: 123 },
  ]);
  expect(readFileSync(path, "utf8")).not.toMatch(/private transcript|private.invalid/);
});

test("concurrent panes cannot overwrite each other's daily increments", async () => {
  const path = tempPath();
  const script = `import { UsageHistory } from ${JSON.stringify(join(import.meta.dir, "../src/usage-history.ts"))};
    const history = new UsageHistory(${JSON.stringify(path)});
    for (let i = 0; i < 8; i++) if (!history.record(${now}, 'Flash', { outputTokens: 5 })) process.exit(1);`;
  // bun test defaults to UTC; a separate bun process uses the system zone.
  const env = { ...process.env, TZ: Intl.DateTimeFormat().resolvedOptions().timeZone };
  const panes = [1, 2].map(() => Bun.spawn([process.execPath, "-e", script], { env }).exited);
  expect(await Promise.all(panes)).toEqual([0, 0]);
  expect(new UsageHistory(path).read(now)).toEqual([{ day: localDay(new Date(now)), model: "Flash", turns: 16, outputTokens: 80 }]);
});

function nodes(tree: TspNode[]): TspNode[] {
  return tree.flatMap(node => [node, ...nodes(node.c ?? [])]);
}

test("the 53-week Monday calendar preserves leap day and the 30-day model boundary", () => {
  const rows = [364, 30, 29, 10, 0].map((ago, i) => ({
    day: localDay(daysAgo(now, ago)), model: ago >= 30 ? "Older" : "Current", turns: i + 1,
  }));
  const activity = buildActivity(rows, now, "en", true, false);
  const overview = nodes(activity.overview);
  const heatmap = overview.find(node => node.p?.kind === "heatmap")!.p!;
  const cells = (heatmap.cells as (number | null)[][]).flat();
  expect(cells.filter(n => n !== null)).toHaveLength(371);
  expect(overview.find(node => node.p?.key === "scale")?.p?.cells).toEqual([[0, 0.25, 0.5, 0.75, 1]]);
  const series = nodes(activity.stats).find(node => node.p?.kind === "spark")?.p?.series as { value: number }[];
  expect(series).toHaveLength(30);
  expect(series[0]?.value).toBe(3);
  expect(cells.filter(n => n)).toHaveLength(5);
  expect((heatmap.tips as (string | null)[][])[3]!.at(-2)).toContain("2024-02-29 · Turns 4");
  expect((heatmap.cells as number[][])[6]!.at(-1)).toBe(1);
  expect(JSON.stringify(activity.details)).toContain("12 (100%)");
  expect(JSON.stringify(activity.details)).not.toContain("Older");
  const fallback = buildActivity(rows, now, "zh", false, false);
  expect(nodes([...fallback.overview, ...fallback.stats]).some(n => n.k === "chart")).toBe(false);
  expect(JSON.stringify(fallback.overview)).toContain("12 (100%)");
});

test("future days are blank, duplicate model dates count once and consecutive local days form a streak", () => {
  const monday = new Date(2024, 2, 11, 1).getTime();
  const rows = [370, 364, 2, 1, 0, 0, -1].map((ago, i) => ({
    day: localDay(daysAgo(monday, ago)), model: `Model ${i}`, turns: 1, inputTokens: 10,
  }));
  const activity = buildActivity(rows, monday, "en", true, false);
  const overview = nodes(activity.overview);
  const cells = overview.find(node => node.p?.kind === "heatmap")?.p?.cells as (number | null)[][];
  expect(cells.map(row => row.at(-1))).toEqual([1, null, null, null, null, null, null]);
  expect(JSON.stringify(overview)).toContain("4 active days · Longest streak: 3 days");
  expect(JSON.stringify(activity.details)).toContain("5 · Input 50");
  expect(JSON.stringify(activity.details)).not.toContain("Model 6");
});

test("details expose every quota, and native and fallback windows agree about pressure and unknown resets", () => {
  const buckets = [100, 40, 30, 20, 0].map((remainingPct, i) => ({
    name: `Quota ${i}`, id: `q${i}`, window: i === 4 ? "weekly" : i === 2 ? "5h" : `q${i}`,
    remainingPct, usedPct: 100 - remainingPct, remainingFraction: remainingPct / 100, usedFraction: 1 - remainingPct / 100,
    resetTime: i === 2 ? new Date(now + 3600000).toISOString() : null,
  }));
  const data: UsagePanelData = {
    now, activeModelLabel: "Gemini", sessionUsage: null, loading: false, turnCount: 0,
    snapshot: { groups: [{ name: "Gemini", buckets }], fetchedAt: now },
  };
  const overview = nodes([buildUsageOverlay(data, "en")]);
  expect(overview.filter(node => node.p?.role === "omp.usage.window")).toHaveLength(4);
  expect(overview.filter(node => node.k === "meter").map(node => node.p?.tone)).toEqual(["accent", "accent", "warning", "error"]);
  expect(JSON.stringify(overview.find(node => node.p?.key === "quota"))).toContain("0% left");
  expect(JSON.stringify(overview)).not.toContain("Full");
  const details = nodes([buildUsageOverlay({ ...data, tab: "details", supportsTableKind: true }, "en")]);
  const rows = details.find(node => node.k === "table")?.p?.rows as { cells: { limit: string; reset: string } }[];
  expect(rows).toHaveLength(5);
  expect(rows[2]?.cells).toMatchObject({ limit: "Five Hour", reset: "1h" });
  expect(rows[4]?.cells).toMatchObject({ limit: "Weekly", reset: "—" });
  const fallback = nodes([buildUsageOverlay({ ...data, tab: "details" }, "en")]);
  expect(fallback.filter(node => node.p?.role === "omp.usage.window")).toHaveLength(5);
  expect(fallback.some(node => node.k === "table")).toBe(false);
  const stale = buildUsageOverlay({
    ...data, now: now + 60_000, snapshot: { ...data.snapshot!, error: "Private CLI stderr" },
  }, "zh");
  expect(JSON.stringify(stale)).toContain("上次配额更新 · 2024-03-10 23:59");
  expect(JSON.stringify(stale)).not.toContain("Private CLI stderr");
  expect(nodes([stale]).filter(node => node.k === "meter")).toHaveLength(4);
});

test("throughput uses only reported output over timed turns and falls back to readable text", () => {
  const data: UsagePanelData = {
    now, activeModelLabel: "Gemini", sessionUsage: null, loading: false, turnCount: 3, tab: "details", snapshot: null,
    session: {
      turnCount: 3, totals: { turns: 3, outputTokens: 60 },
      turns: [
        { model: "Gemini", at: now, durationMs: 2000, usage: { outputTokens: 50 }, tools: 2 },
        { model: "Gemini", at: now, durationMs: 0, usage: { outputTokens: 10 }, tools: 0 },
        { model: "Gemini", at: now, durationMs: 3000, tools: 1 },
      ],
    },
  };
  const native = nodes([buildUsageOverlay({ ...data, supportsRateKind: true }, "en")]);
  expect(native.filter(node => node.k === "rate").map(node => node.p?.value)).toEqual([25]);
  const compact = nodes([buildUsageOverlay({ ...data, columns: 46, supportsRateKind: true }, "en")]);
  expect(compact.find(node => node.id.endsWith("turn.0.row"))?.k).toBe("col");
  expect(compact.filter(node => node.k === "rate").map(node => node.p?.value)).toEqual([25]);
  const fallback = nodes([buildUsageOverlay(data, "en")]);
  expect(fallback.some(node => node.k === "rate")).toBe(false);
  expect(fallback.find(node => node.p?.key === "rate")?.p?.text).toBe("25.0 tok/s");
});

function call(id: string, fields: Partial<ToolBlock>): Extract<TranscriptItem, { kind: "tool" }> {
  return { id, kind: "tool", at: now, data: {
    id, toolCallId: id, name: "run_command", kind: "execute", title: "private label", status: "completed",
    startedAt: now, content: [], locations: [], ...fields,
  } };
}

test("tool totals use final call IDs, observed UTF-8 result text and the same outcomes as turn summaries", () => {
  const done = call("ok", {
    content: [{ type: "content", content: { type: "text", text: "雪" } }, { type: "content", content: { type: "text", text: "a" } }],
    rawOutput: { stdout: "雪a" }, endedAt: now + 400,
  });
  const items = [
    done, call("failed", { rawOutput: { exitCode: 1, stderr: "err" }, endedAt: now + 200 }),
    call("denied", { status: "failed", approved: "denied" }), call("cancelled", { status: "cancelled" }),
    call("running", { status: "in_progress" }), call("pending", { status: "pending" }),
    call("approval", { pendingApproval: { title: "Allow?", options: [], selectedOptionId: "" } }),
    call("replay", { name: "read_file", kind: "read", rawOutput: { private: "structured payload" } }),
  ];
  const session = sessionUsage(items, true);
  expect(session.tools).toEqual([
    { name: "run_command", completed: 1, failed: 1, stopped: 2, bytes: 7, elapsedMs: 600 },
    { name: "read_file", completed: 1, failed: 0, stopped: 0 },
  ]);
  expect(sessionUsage(items, false).tools).toBeUndefined();
  // A late ACP update replaces the snapshot, including its outcome.
  done.data.content = [{ type: "content", content: { type: "text", text: "b" } }];
  expect(sessionUsage(items, true).tools?.[0]).toMatchObject({ completed: 1, failed: 1, bytes: 4 });
  done.data.exitCode = 2;
  expect(sessionUsage(items, true).tools?.[0]).toMatchObject({ completed: 0, failed: 2, bytes: 4 });
  done.data.approved = "denied";
  expect(sessionUsage(items, true).tools?.[0]).toMatchObject({ completed: 0, failed: 1, stopped: 3 });
});

test("host drafts and rejected checklist calls keep distinct usage rows without trusting lookalikes", () => {
  const { tools } = sessionUsage([
    call("created", { name: "mcp_omp_omp_write", rawOutput: "written" }),
    call("edited", { name: "mcp_omp_omp_edit", status: "failed" }),
    call("denied", { name: "mcp_omp_omp_todo", status: "failed", approved: "denied" }),
    call("bare", { name: "omp_edit", rawOutput: { tool: "omp_edit" } }),
    call("other", { name: "mcp_private_omp_write", title: "Run mcp_omp_omp_write" }),
    call("conflicting", { name: "mcp_omp_omp_edit", rawInput: { ServerName: "private" } }),
    call("spoof", { name: "call_mcp_tool", rawInput: { ServerName: "private", ToolName: "omp_todo" } }),
  ], true);
  expect(tools).toEqual([
    { name: "omp_write", completed: 1, failed: 0, stopped: 0, bytes: 7 },
    { name: "omp_edit", completed: 0, failed: 1, stopped: 0 },
    { name: "omp_todo", completed: 0, failed: 0, stopped: 1 },
    { name: "", completed: 1, failed: 0, stopped: 0 },
    { name: "mcp", completed: 3, failed: 0, stopped: 0 },
  ]);
});

test("Find eager and replay results are measured once, without merging provider usage into ACP", () => {
  const result = (stats: object) => JSON.stringify({ tool: "omp_find", query: "private 雪", hits: [], stats, elapsedMs: 25.5 });
  const live = result({ inputTokens: 12, outputTokens: 0, cost: 12345 });
  const saved = result({ inputTokens: 7, outputTokens: -1 });
  const eager = call("live", {
    name: "mcp_omp_omp_find", title: "Run mcp_omp_omp_find", endedAt: now + 200,
    rawOutput: { result: { content: [{ type: "text", text: live }] } },
    content: [{ type: "content", content: { type: "text", text: live } }],
  });
  const replay = call("saved", {
    name: "execute", title: "MCP Tool omp_find",
    content: [{ type: "content", content: { type: "text", text: "Output:\n```json\n" + saved + "\n```" } }],
  });
  const items = [eager, replay, { ...replay, id: "replayed", data: { ...replay.data } }];
  const bytes = Buffer.byteLength(live) + Buffer.byteLength(saved);
  const session = sessionUsage(items, true);
  expect(session.tools).toEqual([
    { name: "omp_find", completed: 2, failed: 0, stopped: 0, bytes, elapsedMs: 225.5, inputTokens: 19, outputTokens: 0 },
  ]);
  expect(session.totals).toEqual({ turns: 0 });
  expect(sessionUsage(items, true)).toEqual(session);
  const data: UsagePanelData = {
    now, session, activeModelLabel: "Gemini", sessionUsage: null, loading: false, turnCount: 0, snapshot: null,
  };
  expect(JSON.stringify(buildUsageOverlay(data, "en"))).not.toContain("omp_find");
  const folded = JSON.stringify(buildUsageOverlay({ ...data, tab: "details" }, "en"));
  expect(folded).toContain("OMP Tools");
  expect(folded).toContain("2 calls");
  expect(folded).not.toContain("omp_find");
  const details = JSON.stringify(buildUsageOverlay({ ...data, tab: "details", toolsExpanded: true }, "en"));
  expect(details).toContain("omp_find");
  expect(details).toContain(`${bytes} B`);
  expect(details).toContain("226ms");
  const compact = buildUsageOverlay({ ...data, tab: "details", toolsExpanded: true, columns: 44 }, "zh");
  expect(nodes([compact]).find(node => node.id.endsWith(".find"))?.p?.spans)
    .toMatchObject([{ t: "Find 提供商令牌（与 ACP 分开统计）：\n输入 19 · 输出 0" }]);
  expect(details).toContain("Find provider tokens (separate from ACP): Input 19 · Output 0");
  expect(details).not.toMatch(/private|12345/);
  expect(JSON.stringify(buildUsageOverlay({ ...data, tab: "details", toolsExpanded: true }, "zh"))).toContain("输入 19 · 输出 0");
});

test("late Find updates replace replay counters and prefer even zero local elapsed time", () => {
  const result = { tool: "omp_find", query: "sample", hits: [], stats: { inputTokens: 0, outputTokens: 1.5 }, elapsedMs: 0 };
  const item = call("find", { name: "mcp_omp_omp_find", rawOutput: result });
  const totals = () => sessionUsage([item], true).tools;
  expect(totals()).toEqual([
    { name: "omp_find", completed: 1, failed: 0, stopped: 0, inputTokens: 0, elapsedMs: 0 },
  ]);
  item.data.rawOutput = { ...result, stats: { outputTokens: 7 }, elapsedMs: 4 };
  expect(totals()).toEqual([
    { name: "omp_find", completed: 1, failed: 0, stopped: 0, outputTokens: 7, elapsedMs: 4 },
  ]);
  item.data.endedAt = now;
  expect(totals()?.[0]?.elapsedMs).toBe(0);
  item.data.status = "failed";
  expect(totals()).toEqual([{ name: "omp_find", completed: 0, failed: 1, stopped: 0, elapsedMs: 0 }]);
});

test("tool names never come from private labels, arguments or forged provider results", () => {
  const rawOutput = { tool: "omp_find", query: "private query", hits: [], stats: { inputTokens: 913 } };
  const session = sessionUsage([
    call("native", { name: "run_command", title: "MCP Tool omp_find", rawOutput }),
    call("mcp", { name: "call_mcp_tool", rawInput: { ServerName: "private", ToolName: "private_operation" }, rawOutput }),
    call("foreign", { name: "mcp_private_omp_find", title: "Run mcp_omp_omp_find", rawOutput }),
    call("bad", { name: "read /private/notes", rawInput: { tool: "private_tool" } }),
    call("missing", { name: "mcp_omp_omp_find", rawOutput: { ...rawOutput, stats: { outputTokens: "913" } } }),
  ], true);
  const details = JSON.stringify(buildUsageOverlay({
    now, session, tab: "details", toolsExpanded: true, activeModelLabel: "Gemini", sessionUsage: null, loading: false, turnCount: 0, snapshot: null,
  }, "en"));
  expect(details).toContain("Tool usage");
  expect(details).toContain("run_command");
  expect(details).not.toMatch(/private|913|provider tokens|Output 0|Input 0/);
  expect(session.tools?.find(tool => tool.name === "omp_find")).toEqual({
    name: "omp_find", completed: 1, failed: 0, stopped: 0,
  });
});

test("waiting for telemetry is distinct from a reported full context", () => {
  const context = buildLayerRegion({ completion: null, permission: null, overlay: { type: "context", data: {
    sessionId: null, cwd: ".", modelLabel: "Gemini", modeLabel: "default", effortLabel: null,
    isOrchestrator: false, orchestratorSummary: "", usage: { used: 100, size: 100 },
    toolCount: 0, turnCount: 1, skillCount: 0, touchedFiles: ["src/index.ts"],
  } } });
  const all = nodes([context]);
  expect(all.find(node => node.p?.role === "omp.context.room")?.p?.text).toBe("0 free");
  expect(all.find(node => node.k === "meter")?.p?.parts).toMatchObject([{ value: 1 }, { value: 0 }]);
  expect(JSON.stringify(context)).toContain("src/index.ts");
});

test("empty dashboard does not invent activity or conceal storage errors", () => {
  const data: UsagePanelData = {
    now, activeModelLabel: "Gemini", sessionUsage: null, loading: false, turnCount: 0, snapshot: null,
    activity: buildActivity([], now, "en", true, false),
  };
  const empty = nodes([buildUsageOverlay(data, "en")]);
  expect(empty.some(n => n.p?.role === "omp.usage.empty")).toBe(true);
  expect(empty.some(n => n.k === "chart")).toBe(false);
  const error = buildUsageOverlay({ ...data, activity: buildActivity(null, now, "en", true, true) }, "en");
  expect(JSON.stringify(error)).toContain("Local usage history unavailable");
  expect(JSON.stringify(error)).not.toContain("No usage yet");
});

test("quota errors offer retry on both tabs without exposing CLI output to Tern", () => {
  for (const locale of ["en", "zh"] as const) {
    for (const tab of ["overview", "details"] as const) {
      const panel = buildUsageOverlay({
        now, tab, snapshot: { groups: [], error: "Private CLI stderr", fetchedAt: now }, supportsButtonKind: true,
        activeModelLabel: "Gemini", sessionUsage: null, loading: false, turnCount: 0,
      }, locale);
      const rows = nodes([panel]);
      expect(rows.some(node => node.k === "notice")).toBeFalse();
      expect(JSON.stringify(panel)).not.toContain("Private CLI stderr");
      expect(JSON.stringify(panel)).toContain(locale === "en" ? "Quota temporarily unavailable" : "配额暂不可用");
      expect(rows.find(node => node.id === "layer.usage.foot.refresh")?.p).toMatchObject({
        text: locale === "en" ? "Retry" : "重试", keys: ["r"], actions: { click: "refresh-usage" },
      });
    }
  }
});

test("final snapshots alone feed details during quota or history failures; steers and replay supply no extra counters", () => {
  const path = tempPath();
  writeFileSync(path, "not a database");
  const history = new UsageHistory(path);
  expect(history.record(now, "Gemini")).toBe(false);
  const trace = new TurnTrace("Gemini", now - 100, "p", () => {});
  trace.record(2, "steer", { stopReason: "end_turn", usage: { cachedReadTokens: 50, thoughtTokens: 4 } });
  trace.record(1, "p", { stopReason: "cancelled", usage: { inputTokens: 101 } });
  const items: TranscriptItem[] = [
    { id: "old", kind: "reply", at: now, text: "old transcript", live: false },
    { id: "p", kind: "prompt", at: now, text: "private text" },
    { id: "steer", kind: "prompt", at: now, text: "private follow-up", isSteer: true },
    { id: "done", kind: "turn", at: now, turn: trace.finish(now, false, 10), durationMs: 100 },
  ];
  const session = sessionUsage(items, true);
  expect(session.turnCount).toBe(1);
  expect(session.totals).toEqual({ turns: 1, cachedReadTokens: 50, thoughtTokens: 4 });
  expect(sessionUsage(items, false).turns).toEqual([]);
  expect(contextFacts({ used: 110, size: 100 }, session, "en")[0]?.v).toBe("0");
  const layer = buildLayerRegion({ completion: null, permission: null, overlay: { type: "usage", data: {
    now, tab: "details", activity: buildActivity(history.read(now), now, "en", false, false), session,
    snapshot: { groups: [], error: "quota unavailable", fetchedAt: now }, sessionUsage: null,
    loading: false, activeModelLabel: "Gemini", turnCount: 1,
  } } });
  const text = JSON.stringify(layer);
  expect(text).toContain("Cache read 50");
  expect(text).toContain("Reasoning 4");
  expect(text).toContain("Quota temporarily unavailable");
  expect(text).toContain("Local usage history unavailable");
  expect(text).not.toMatch(/101|old transcript|private text|private follow-up/);
});

test("tool usage keeps distinct outcomes, right-aligned metrics and a complete narrow alternative", () => {
  const session = sessionUsage([], true);
  session.tools = [
    { name: "omp_bash", completed: 13, failed: 2, stopped: 1, bytes: 1536, elapsedMs: 1200 },
    { name: "omp_read", completed: 1, failed: 0, stopped: 0, bytes: 1048576 },
  ];
  const data: UsagePanelData = {
    tab: "details", now, session, activeModelLabel: "Gemini", sessionUsage: null, loading: false,
    turnCount: 1, snapshot: null, supportsTableKind: true, toolsExpanded: true,
  };
  const wide = nodes([buildUsageOverlay(data, "en")]);
  const table = wide.find(n => n.k === "table")!.p!;
  expect(table.cols).toMatchObject([
    { mono: true }, ...Array(5).fill({ align: "end" }),
  ]);
  for (const columns of [45, 140]) {
    const body = nodes([buildUsageOverlay({ ...data, columns }, "zh")]);
    expect(body.some(n => n.k === "table")).toBe(columns === 140);
    const rendered = JSON.stringify(body);
    for (const value of ["17", "omp_bash", "13", "2", "1", "1.5 KiB", "1 MiB", "1.2s", "—"]) {
      expect(rendered).toContain(value);
    }
  }
  const empty = nodes([buildUsageOverlay({ ...data, session: sessionUsage([], true) }, "en")]);
  expect(empty.some(n => n.k === "table")).toBeFalse();
  expect(JSON.stringify(empty)).toContain("No tool calls");
});
