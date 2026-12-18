import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daysAgo, localDay, UsageHistory } from "../src/usage-history.ts";
import { AgyOmpApp } from "../src/app.ts";
import type { KeyEvent, TspEvent } from "../src/tsp/types.ts";
import type { ActiveOverlay } from "../src/ui/overlays.ts";
import { buildActivity, contextFacts, sessionUsage } from "../src/ui/usage-dashboard.ts";
import { buildLayerRegion } from "../src/ui/overlays.ts";
import type { TranscriptItem } from "../src/ui/transcript.ts";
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
    overlay: ActiveOverlay;
  };
  const key = (name: string) => app.handleKey({ name, ctrl: false, alt: false, shift: false, meta: false });
  const view = () => app.overlay.type === "usage" ? app.overlay.data.tab : app.overlay.type;
  app.selectUsageTab("overview");
  key("d");
  expect(view()).toBe("details");
  key("escape");
  expect(view()).toBe("overview");
  app.handleTspEvent({ ev: "select", id: "layer.usage.body.tabs", item: "details" });
  expect(view()).toBe("details");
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
  store.record(daysAgo(now, 365).getTime(), "Gemini Pro", { inputTokens: 900 });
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

test("the rolling year covers exactly 365 local days with leap day, weekday padding and 30-day model shares", () => {
  const rows = [364, 30, 29, 10, 0].map((ago, i) => ({
    day: localDay(daysAgo(now, ago)), model: ago >= 30 ? "Older" : "Current", turns: i + 1,
  }));
  const activity = buildActivity(rows, now, "en", true, false);
  const heatmap = activity.overview.find(node => node.p?.kind === "heatmap")!.p!;
  const cells = (heatmap.cells as (number | null)[][]).flat();
  expect(cells.filter(n => n !== null)).toHaveLength(365);
  expect(cells.filter(n => n)).toHaveLength(5);
  expect((heatmap.tips as (string | null)[][])[3]!.at(-2)).toContain("2024-02-29 · Turns 4");
  expect((heatmap.cells as number[][])[6]!.at(-1)).toBe(1);
  expect(JSON.stringify(activity.details)).toContain("12 (100%)");
  expect(JSON.stringify(activity.details)).not.toContain("Older");
  const fallback = buildActivity(rows, now, "zh", false, false);
  expect(fallback.overview.some(n => n.k === "chart")).toBe(false);
  expect(JSON.stringify(fallback.overview)).toContain("12 (100%)");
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
  expect(text).toContain("quota unavailable");
  expect(text).toContain("Local usage history unavailable");
  expect(text).not.toMatch(/101|old transcript|private text|private follow-up/);
});
