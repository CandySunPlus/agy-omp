import { expect, test } from "bun:test";
import type { AcpClientOptions } from "../src/acp/client.ts";
import { SideTurns } from "../src/acp/side-turns.ts";
import type { AcpPromptResult } from "../src/acp/types.ts";
import { AgyOmpApp } from "../src/app.ts";
import type { EditorState } from "../src/editor/state.ts";
import type { KeyEvent, TspEvent, TspNode } from "../src/tsp/types.ts";
import { appendSideTurns } from "../src/ui/side-turns.ts";
import { buildDockRegion } from "../src/ui/composer.ts";

function fixture(session = "side") {
  const cancelled: string[] = [], closed: string[] = [], loaded: string[] = [];
  const prompts: { id: string; text?: string }[] = [];
  const createWorker = (opts: AcpClientOptions) => ({
    opts, ready: Promise.withResolvers<void>(), ended: Promise.withResolvers<void>(),
    result: Promise.withResolvers<AcpPromptResult>(),
  });
  const workers: ReturnType<typeof createWorker>[] = [];
  const sides = new SideTurns({ cwd: "/workspace" }, () => {}, opts => {
    const worker = createWorker(opts);
    workers.push(worker);
    const sessionId = workers.length === 1 ? session : `side${workers.length}`;
    return {
      start: async () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
      authenticate: async () => null,
      newSession: async () => ({ sessionId }),
      loadSession: async id => { loaded.push(id); return { sessionId: id }; },
      prompt: (id, blocks) => {
        prompts.push({ id, text: blocks[0]?.text });
        worker.ready.resolve();
        return worker.result.promise;
      },
      cancel: id => { cancelled.push(id); },
      closeSession: async id => { closed.push(id); },
      stop: () => worker.ended.resolve(),
    };
  });
  return { sides, workers, cancelled, closed, loaded, prompts };
}

function view(sides: SideTurns, native: boolean) {
  const main: TspNode = { id: "main", k: "col" };
  const side = appendSideTurns(main, sides, {
    locale: "en", now: Date.now(), supportsButtonKind: native, supportsMdKind: native, supportsElapsed: native,
  });
  const dock = buildDockRegion({
    side, draftText: "", cursor: 0, decor: [], busy: false, connecting: false, workingLabel: "Working",
    turnStartedAt: null, queuedPrompts: [], hasPendingPermission: false, hasModalOverlay: false,
    modelLabel: "Neon", modeLabel: "Default", effortLevel: null, hasModeOption: false, hasEffortOption: false,
    usage: { used: 20, size: 1000 }, tokensPerSec: 0, locale: "en", now: Date.now(), supportsButtonKind: native,
    settings: { diffMode: "auto", foldThinking: false, toolPreviewLines: 6, showRate: true, showUsage: true },
  });
  return JSON.stringify({ main, dock });
}

test("independent workers filter updates, report tools, reject permissions and cancel only their own turn", async () => {
  const { sides, workers, cancelled, closed, prompts } = fixture();
  const tangent = sides.start("tan", "Investigate a build", "parent");
  const aside = sides.start("btw", "What is a build?", "parent");
  await Promise.all(workers.map(w => w.ready.promise));
  const [tan, btw] = workers.map(w => w.opts);
  expect(tan.skipPermissions).toBeFalsy();
  expect(tan.disableClientFs).toBe(true);
  expect(prompts.map(p => p.id)).toEqual(["side", "side2"]);
  tan.onSessionUpdate("parent", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "wrong session" } });
  tan.onSessionUpdate("side", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hidden thought" } });
  tan.onSessionUpdate("side", { sessionUpdate: "tool_call", toolCallId: "abc", title: "private payload", kind: "read" });
  tan.onSessionUpdate("side", { sessionUpdate: "tool_call_update", toolCallId: "abc", status: "completed" });
  tan.onSessionUpdate("side", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "building" } });
  expect(await tan.onPermissionRequest({ sessionId: "side", toolCall: { toolCallId: "abc" }, options: [
    { kind: "allow_always", optionId: "yes", name: "Allow" },
  ] })).toEqual({ outcome: "cancelled" });
  const live = view(sides, true);
  expect(live).toContain("read · done");
  expect(live).toContain("building");
  expect(live).toContain('"k":"elapsed"');
  expect(live).not.toMatch(/private payload|hidden thought|wrong session/);
  btw.onSessionUpdate("side2", { sessionUpdate: "tool_call", toolCallId: "1", kind: "edit" });
  expect(aside.turns[0].status).toBe("blocked");
  expect(cancelled).toEqual(["side2"]);
  expect(sides.reply(tangent, "interrupt", "parent")).toBe(false);
  workers[0].result.resolve({ stopReason: "end_turn" });
  await workers[0].ended.promise;
  expect(closed).toEqual(["side2", "side"]);
  expect(tangent.turns[0].status).toBe("done");
  const fallback = view(sides, false);
  expect(fallback).toContain("tan.main=1");
  expect(fallback).not.toMatch(/"k":"(?:md|button|elapsed)"/);
});

test("session reset retires pending starts and active calls, ignores stale events and never reuses card addresses", async () => {
  const { sides, workers, cancelled, prompts } = fixture();
  const old = sides.start("tan", "one", "parent");
  await workers[0].ready.promise;
  sides.focused = old.id;
  sides.start("btw", "pending", "parent");
  sides.reset();
  workers[0].opts.onSessionUpdate("side", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } });
  workers[0].result.resolve({ stopReason: "end_turn" });
  expect(sides.focused).toBeUndefined();
  expect(sides.threads.size).toBe(0);
  expect(sides.reply(old, "stale", "other")).toBe(false);
  const next = sides.start("tan", "two", "other");
  await workers[2].ready.promise;
  expect(next.id).not.toBe(old.id);
  expect(old.turns[0]).toMatchObject({ status: "cancelled", answer: "" });
  expect(cancelled).toEqual(["side"]);
  expect(prompts.map(p => p.id)).toEqual(["side", "side3"]);
  sides.reset();
});

test("a backend returning the main address cannot receive a side prompt or cancel", async () => {
  const { sides, workers, prompts, cancelled, closed } = fixture("parent");
  const thread = sides.start("btw", "question", "parent");
  await workers[0].ended.promise;
  expect(thread.turns[0].status).toBe("failed");
  expect([prompts, cancelled, closed]).toEqual([[], [], []]);
});

test("busy main stays isolated during focus, follow-up, Esc, history and explicit handoff", async () => {
  const { sides, workers, loaded } = fixture();
  const app = new AgyOmpApp({ cwd: "/workspace", initialLanguage: "en", splash: false }) as unknown as {
    editor: EditorState; sessionId: string; connecting: boolean; sideTurns: SideTurns; items: { kind: string }[];
    settings: { useToasts: boolean }; tsp: { scroll(): void }; inFlightPrompts: Set<number>;
    queuedPrompts: { text: string }[]; scheduleRender(): void; recordCommandUsage(): void;
    handleKey(key: KeyEvent): void; submitDraft(): Promise<void>; handleTspEvent(event: TspEvent): void;
  };
  app.sideTurns = sides;
  app.sessionId = "parent";
  app.connecting = false;
  app.inFlightPrompts.add(1);
  app.settings.useToasts = false;
  app.scheduleRender = app.recordCommandUsage = app.tsp.scroll = () => {};
  const submit = (text: string) => { app.editor.setText(text); return app.submitDraft(); };
  await submit("/btw what is it?");
  await workers[0].ready.promise;
  workers[0].opts.onSessionUpdate("side", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "A build" } });
  workers[0].result.resolve({ stopReason: "end_turn" });
  await workers[0].ended.promise;
  await submit("/btw hide 1");
  expect(view(sides, true)).not.toContain("A build");
  await submit("/btw");
  expect(view(sides, true)).toContain("omp.btw.history");
  app.handleTspEvent({ ev: "action", act: "btw.focus", value: "1" });
  expect(view(sides, true)).toContain("A build");
  const dock: TspNode = JSON.parse(view(sides, true)).dock;
  const composer = dock.c!.find(node => node.p?.role === "omp.editor")!;
  expect(composer.c![0].k).toBe("meter");
  expect(composer.c![1].c![0].p?.text).toBe("Reply to btw #1");
  expect(JSON.stringify(composer)).toContain("Follow up with btw #1");
  expect(JSON.stringify(composer)).toContain("btw.exit=1");
  await submit("more");
  await workers[1].ready.promise;
  expect(loaded).toEqual(["side"]);
  await submit("unsent");
  expect(app.editor.text).toBe("unsent");
  app.handleKey({ name: "escape", ctrl: false, alt: false, shift: false, meta: false });
  expect(sides.focused).toBeUndefined();
  expect(view(sides, true)).not.toContain("Follow up with btw #1");
  workers[1].opts.onSessionUpdate("side", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "/clear" } });
  workers[1].result.resolve({ stopReason: "end_turn" });
  await workers[1].ended.promise;
  app.handleTspEvent({ ev: "action", act: "btw.draft=1" });
  expect(app.editor.text).toBe("unsent");
  expect(app.queuedPrompts).toEqual([]);
  await submit("/btw draft 1");
  expect(app.editor.text).toContain("more\n\n/clear");
  app.handleTspEvent({ ev: "action", act: "btw.main=1" });
  expect(app.queuedPrompts.map(q => q.text)).toEqual([app.editor.text]);
  expect(app.items.some(item => item.kind === "prompt" || item.kind === "reply")).toBe(false);
  expect(app.inFlightPrompts.size).toBe(1);
});
