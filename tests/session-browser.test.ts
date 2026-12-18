import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { AgyOmpApp } from "../src/app.ts";
import type { TspEvent } from "../src/tsp/types.ts";
import { ForkLinks, type Passage, readSessionHistory } from "../src/acp/session-history.ts";
import type { AcpListSessionsResult, AcpSessionInfo } from "../src/acp/types.ts";
import { buildLayerRegion, type ModalPickerState } from "../src/ui/overlays.ts";
import { SessionBrowser } from "../src/ui/session-browser.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(windowed = true, read = readSessionHistory) {
  const dir = mkdtempSync(join(tmpdir(), "agy-session-browser-"));
  dirs.push(dir);
  const links = new ForkLinks(join(dir, "forks.sqlite"));
  const state: ModalPickerState = {
    kind: "sessions", title: "Sessions", noun: "sessions", query: "", items: [],
    selectedId: null, currentId: null, loading: true, error: null,
    customActions: [{ id: "use" }, { id: "close" }],
  };
  let active = true;
  const browser = new SessionBrowser(state, "en", () => active, () => {
    if (!active) throw new Error("published after close");
  }, () => windowed, read);
  state.browser = browser;
  return {
    dir, links, state, browser,
    close() { active = false; },
    props() {
      return buildLayerRegion({ overlay: { type: "picker", state }, completion: null, permission: null }).c![0]!.p!;
    },
    load(list: (cursor?: string) => Promise<AcpListSessionsResult>) {
      return browser.load(list, s => ({ id: s.sessionId, label: s.title!, group: "Today" }), links);
    },
  };
}

function sessions(count: number): AcpSessionInfo[] {
  return Array.from({ length: count }, (_, i) => ({ sessionId: `s${i}`, title: `Topic ${i}`, cwd: "/work" }));
}

const key = (name: string, alt = false) => ({ name, ctrl: false, alt, shift: false, meta: false });

test("window is over unique ids, serves ranges without changing focus and follows keyboard selection", async () => {
  const f = fixture();
  const rows = sessions(601);
  const cursors: (string | undefined)[] = [];
  await f.load(async cursor => {
    cursors.push(cursor);
    return { sessions: cursor ? rows.slice(290) : rows.slice(0, 300), nextCursor: "opaque" };
  });
  expect(cursors).toEqual([undefined, "opaque"]);
  expect(f.props().window).toEqual({ at: 0, size: 601 });
  f.browser.range(513, 530);
  const slice = f.props();
  expect(slice.order).toContain("s529");
  expect(slice.order).not.toContain("s0");
  expect(slice.selected).toBe("s0");
  expect((slice.order as string[]).every(id => typeof id === "string")).toBe(true);
  expect(f.browser.select("s525")).toBe(true);
  f.browser.move(key("pagedown"));
  expect(f.props().selected).toBe("s533");
  f.browser.move(key("end"));
  expect(f.props().selected).toBe("s600");
  f.browser.move(key("down"));
  expect(f.props().order).toContain("s0");
  expect(f.props().selected).toBe("s0");
});

test("no cursor and older hosts keep a growing prefix; a new query resets the selection", async () => {
  const f = fixture(false, async () => []);
  let calls = 0;
  await f.load(async () => { calls++; return { sessions: sessions(401) }; });
  expect(calls).toBe(1);
  expect(f.props().window).toBeUndefined();
  expect(f.props().order).not.toContain("s400");
  f.browser.move(key("end"));
  expect(f.props().order).toContain("s400");
  f.state.query = "Topic 317";
  expect(f.props().selected).toBe("s317");
  expect(f.browser.select("s400")).toBe(false);
  f.close();
});

test("closing or switching scope while paging discards stale results; partial failure preserves rows", async () => {
  const old = fixture();
  const page = Promise.withResolvers<AcpListSessionsResult>();
  const pending = old.load(() => page.promise);
  old.close();
  page.resolve({ sessions: sessions(3), nextCursor: "more" });
  await pending;
  expect(old.state.selectedId).toBeNull();
  const next = fixture();
  await next.load(async cursor => {
    if (cursor) throw new Error("unsafe server error");
    return { sessions: sessions(2), nextCursor: "next" };
  });
  expect(next.props().state).toBe("ready");
  expect(next.props().order).toEqual(["s0", "s1"]);
  expect(next.props().subtitle).not.toContain("unsafe");
});

test("only public transcript fields, not metadata, tools, reasoning, credentials or links, are searchable", async () => {
  const { dir } = fixture();
  const id = "11111111-2222-3333-4444-555555555555";
  const folder = join(dir, "brain", id, ".system_generated", "logs");
  mkdirSync(folder, { recursive: true });
  const records = [
    { type: "USER_INPUT", content: "<USER_INPUT>查找分支</USER_INPUT><ADDITIONAL_METADATA>private" },
    { type: "GENERIC", content: "private" },
    { type: "SYSTEM_MESSAGE", content: "private" },
    { type: "PLANNER_RESPONSE", hideFromUser: true, content: "private draft" },
    { type: "PLANNER_RESPONSE", thinking: "private", tool_calls: [{ args: "private" }], content: "<think>private</think>Found branch sk-" + "x".repeat(24) },
  ];
  writeFileSync(join(folder, "transcript.jsonl"), "{invalid\n" + records.map(r => JSON.stringify(r)).join("\n"));
  const history = await readSessionHistory(id, () => true, dir);
  expect(history).toEqual([{ role: "prompt", text: "查找分支" }, { role: "reply", text: expect.stringContaining("Found branch [REDACTED:") }]);
  expect(JSON.stringify(history)).not.toMatch(/private|xxxx/);
  const other = id.replace(/^1/, "2");
  symlinkSync(join(dir, "brain", id), join(dir, "brain", other));
  expect(await readSessionHistory(other, () => true, dir)).toEqual([]);
  expect(await readSessionHistory(`../brain/${id}`, () => true, dir)).toEqual([]);
});

test("a pending history search uses the latest query, previews its matching exchange and releases stale selection", async () => {
  const read = Promise.withResolvers<Passage[]>();
  const f = fixture(true, async id => id === "s1" ? read.promise : []);
  await f.load(async () => ({ sessions: sessions(3) }));
  f.state.query = "first";
  f.browser.syncQuery();
  f.state.query = "NEEDLE";
  f.browser.syncQuery();
  read.resolve([
    { role: "prompt", text: "Where?" }, { role: "reply", text: "Haystack needle" },
    { role: "prompt", text: "Later" }, { role: "reply", text: "A different turn" },
  ]);
  await setImmediate();
  expect(f.props().selected).toBe("s1");
  expect(f.browser.preview("s1").map(i => i.v)).toEqual(["Where?", "Haystack needle"]);
  f.state.query = "not present";
  expect(f.props().selected).toBeUndefined();
  expect(f.props().order).toEqual([]);
});

test("local and ACP links form a selectable family with stable hover, back and deletion", async () => {
  const f = fixture();
  f.links.save("s1", "s0");
  const rows = sessions(4);
  rows[2]!.parentSessionId = "s1";
  await f.load(async () => ({ sessions: rows }));
  f.browser.select("s1");
  f.browser.move(key("e", true));
  expect(f.props().layout).toBe("tree");
  expect(f.props().order).toEqual(["s0", "s1", "s2"]);
  expect((f.props().items as { depth: number }[]).map(i => i.depth)).toEqual([0, 1, 2]);
  f.browser.move(key("down"));
  expect(f.props().selected).toBe("s2");
  f.state.confirm = { text: "Delete s2?" };
  expect(f.browser.select("s1")).toBe(false);
  f.state.confirm = undefined;
  f.browser.move(key("escape"));
  expect(f.props().layout).toBe("cards");
  expect(f.props().selected).toBe("s2");
  f.links.remove("s0");
  expect(f.links.read().has("s1")).toBe(false);
});

test("TSP range, hover, folder switch, graph and activation address the current scope only", async () => {
  const { links, dir } = fixture();
  const app = new AgyOmpApp({ cwd: dir, initialLanguage: "en", splash: false }) as unknown as {
    acp: { listSessions(cwd?: string, cursor?: string): Promise<AcpListSessionsResult> };
    tsp: { hasFeature(feature: string): boolean };
    forkLinks: ForkLinks;
    overlay: { type: string; state: ModalPickerState };
    handleTspEvent(event: TspEvent): void;
    openResumePicker(): Promise<void>;
    scheduleRender(): void;
    syncFocus(): void;
    resumeSession(id: string): Promise<void>;
  };
  app.scheduleRender = () => {};
  app.syncFocus = () => {};
  app.forkLinks = links;
  app.tsp.hasFeature = feature => feature === "window";
  const scopes: (string | undefined)[] = [];
  const resumed: string[] = [];
  app.resumeSession = async id => { resumed.push(id); };
  app.acp.listSessions = async cwd => {
    scopes.push(cwd);
    return { sessions: cwd ? sessions(452) : [
      { sessionId: "parent", title: "Parent", cwd: "/elsewhere" },
      { sessionId: "child", title: "Child", cwd: "/elsewhere", parentSessionId: "parent" },
    ] };
  };
  const send = (event: TspEvent) => app.handleTspEvent({ id: "layer.sessions", ...event });
  await app.openResumePicker();
  send({ ev: "range", from: 420, to: 451 });
  expect(app.overlay.state.browser?.view().rows.some(it => it.id === "s450")).toBe(true);
  send({ ev: "select", item: "s450" });
  expect(app.overlay.state.selectedId).toBe("s450");
  send({ ev: "action", act: "tab", value: "all" });
  await setImmediate();
  expect(scopes).toEqual([dir, undefined]);
  send({ ev: "activate", item: "s450" });
  expect(resumed).toEqual([]);
  send({ ev: "action", act: "family" });
  expect(app.overlay.state.browser?.inGraph).toBe(true);
  send({ ev: "activate", item: "child" });
  expect(resumed).toEqual(["child"]);
  expect(app.overlay.type).toBe("none");
});
