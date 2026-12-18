import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { AgyOmpApp } from "../src/app.ts";
import type { TspEvent, TspNode } from "../src/tsp/types.ts";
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
    { type: "PLANNER_RESPONSE", content: "<reasoning type=\"draft\">private</reasoning><SYSTEM_MESSAGE>private" },
    { type: "USER_INPUT", content: "<USER_REQUEST><ADDITIONAL_METADATA>private</USER_REQUEST>" },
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
  expect(flatten(f.browser.previewHighlights("s1")).filter(n => n.p?.class === "sg-hit").map(n => n.p?.text)).toEqual(["needle"]);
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

function flatten(nodes: TspNode[]): TspNode[] {
  return nodes.flatMap(n => [n, ...flatten(n.c ?? [])]);
}

test("the native family draws public split context, separates current and selected, and skips split rows", async () => {
  const f = fixture(true, async id => [
    { role: "prompt", text: "Shared question" }, { role: "reply", text: `Result ${id}` },
  ]);
  const rows = sessions(4);
  rows[1]!.parentSessionId = rows[2]!.parentSessionId = "s0";
  rows[3]!.parentSessionId = "s1";
  f.state.currentId = "s1";
  await f.browser.load(async () => ({ sessions: rows }), s => ({
    id: s.sessionId, label: s.title!, facts: { when: "2m" },
  }), f.links);
  f.browser.toggleGraph();
  const layer = (styles: boolean) => buildLayerRegion({
    overlay: { type: "picker", state: f.state }, completion: null, permission: null,
    supportsEl: true, supportsStyles: styles, supportsButtonKind: true,
  });
  expect(layer(false).c?.some(node => node.k === "overlay")).toBe(false);
  const overlay = () => layer(true).c!.find(node => node.p?.role === "omp.overlay.sessions.graph")!;
  expect(overlay().p).toMatchObject({ anchor: "center", modal: true, head: "Forks of “Topic 0”" });
  await setImmediate();
  expect(layer(true).c?.some(node => node.k === "picker")).toBe(false);
  const graph = overlay().c![0]!;
  expect(graph.p?.role).toBe("omp.picker.sessions.graph");
  const split = graph.c![0]!;
  expect(split.p?.title).toBe("Shared question");
  expect(split.p?.actions).toBeUndefined();
  expect(f.browser.graphEvent({ ev: "action", act: "resume-branch", id: split.id })).toBeUndefined();
  const leaves = graph.c!.filter(row => row.p?.actions);
  expect(leaves.map(row => row.p?.title)).toEqual([0, 1, 3, 2].map(i => `Topic ${i} · Shared question → Result s${i}`));
  expect(leaves[0]!.p?.class).toContain(" sel");
  expect(leaves[1]!.p?.class).not.toContain(" sel");
  expect(flatten([leaves[1]!]).some(n => String(n.p?.class).endsWith(" cur"))).toBe(true);
  expect(flatten([leaves[1]!]).some(n => n.p?.text === "2m")).toBe(true);
  expect(flatten([split]).map(n => n.p?.class)).toEqual(expect.arrayContaining([
    "sg-fork l0 w1 c1", "sg-fork l0 w2 c2", "sg-node l0 c0 split",
  ]));
  expect(f.browser.takeGraphReveal()).toBe(leaves[0]!.id);
  expect(f.browser.takeGraphReveal()).toBeUndefined();
  f.browser.move(key("up"));
  expect(f.state.selectedId).toBe("s0");
  f.browser.move(key("down"));
  expect(f.browser.takeGraphReveal()).toBe(leaves[1]!.id);
  f.browser.move(key("end"));
  f.browser.move(key("down"));
  expect(f.state.selectedId).toBe("s2");
  expect(f.browser.graphEvent({ ev: "action", id: overlay().id, act: "back" })).toBe("handled");
  expect(f.browser.inGraph).toBe(false);
  f.browser.toggleGraph();
  expect(f.browser.graphEvent({ ev: "action", act: "resume-branch", id: leaves[0]!.id })).toBeUndefined();
});

test("wide families clip forks and keep the selected lane and its palette color when scrolling horizontally", async () => {
  const f = fixture(true, async () => []);
  const rows = sessions(22);
  for (const row of rows.slice(1)) row.parentSessionId = "s0";
  await f.load(async () => ({ sessions: rows }));
  f.browser.toggleGraph();
  const graph = () => f.browser.graphOverlay()!.c![0]!;
  expect(flatten([graph()]).some(n => n.p?.class === "sg-fork stub l0 w15 c6")).toBe(true);
  f.browser.select("s20");
  const scrolled = graph();
  expect(flatten([scrolled.c![0]!]).some(n => n.p?.class === "sg-fork edge w16 c1")).toBe(true);
  const selected = scrolled.c!.find(n => String(n.p?.class).endsWith(" sel"))!;
  expect(flatten([selected]).some(n => n.p?.class === "sg-node l15 c1")).toBe(true);
});

test("a cycle is traversed once; unknown parents are neither graph targets nor preview content", async () => {
  const f = fixture(true, async () => []);
  const rows = sessions(4);
  rows[0]!.parentSessionId = "s1";
  rows[1]!.parentSessionId = "s0";
  rows[2]!.parentSessionId = "missing-private-id";
  rows[3]!.parentSessionId = "s3";
  await f.load(async () => ({ sessions: rows }));
  f.browser.toggleGraph();
  expect(f.props().order).toEqual(["s0", "s1"]);
  expect(f.browser.graphOverlay()!.c![0]!.c!.filter(row => row.p?.actions)).toHaveLength(2);
  f.browser.toggleGraph();
  for (const id of ["s2", "s3"]) {
    f.browser.select(id);
    f.browser.toggleGraph();
    expect(f.browser.inGraph).toBe(false);
    expect(f.browser.preview(id)).toEqual([]);
  }
});

test("returning from a nonmatching branch restores the original search result", async () => {
  const f = fixture(true, async () => []);
  const rows = sessions(3);
  rows[2]!.parentSessionId = "s0";
  rows[1]!.title = rows[2]!.title = "Match";
  await f.load(async () => ({ sessions: rows }));
  f.state.query = "Match";
  f.browser.syncQuery();
  f.browser.select("s2");
  f.browser.toggleGraph();
  f.browser.move(key("home"));
  expect(f.state.selectedId).toBe("s0");
  f.browser.move(key("escape"));
  expect(f.state.selectedId).toBe("s2");
  expect(f.state.query).toBe("Match");
});

test("TSP range, hover, folder switch, graph and activation address the current scope only", async () => {
  const { links, dir } = fixture();
  const app = new AgyOmpApp({ cwd: dir, initialLanguage: "en", splash: false }) as unknown as {
    acp: { listSessions(cwd?: string, cursor?: string): Promise<AcpListSessionsResult> };
    tsp: { hasFeature(feature: string): boolean; hasKind(kind: string): boolean };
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
  app.tsp.hasFeature = feature => feature === "window" || feature === "styles";
  app.tsp.hasKind = kind => kind === "el" || kind === "overlay" || kind === "picker";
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
  const graph = app.overlay.state.browser!.graphOverlay()!;
  const child = graph.c![0]!.c!.find(row => row.p?.title === "Child · /elsewhere")!;
  expect(child.p?.actions).toEqual({ click: "pick-branch", dblclick: "resume-branch" });
  send({ ev: "action", id: child.id, act: "pick-branch" });
  expect(app.overlay.state.selectedId).toBe("child");
  expect(resumed).toEqual([]);
  send({ ev: "action", id: child.id, act: "resume-branch" });
  expect(resumed).toEqual(["child"]);
  expect(app.overlay.type).toBe("none");
  await app.openResumePicker();
  send({ ev: "activate", item: "s450" });
  expect(resumed).toEqual(["child", "s450"]);
  expect(app.overlay.type).toBe("none");
});
