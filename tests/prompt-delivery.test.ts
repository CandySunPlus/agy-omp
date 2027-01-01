import { afterEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import * as runtime from "../src/omp/runtime.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpClient } from "../src/acp/client.ts";
import { newSessionGuidance } from "../src/acp/conversation.ts";
import type { AcpContentBlock, AcpPromptResult, AcpSessionUpdate } from "../src/acp/types.ts";
import { AgyOmpApp } from "../src/app.ts";
import * as clipboard from "../src/editor/clipboard.ts";
import type { AttachedImage } from "../src/editor/clipboard.ts";
import type { EditorState } from "../src/editor/state.ts";
import type { KeyEvent, TspEvent, TspNode } from "../src/tsp/types.ts";
import type { ToastData, TranscriptItem, UiSettings } from "../src/ui/transcript.ts";
import type { TurnTrace } from "../src/ui/turn.ts";
import { sessionUsage } from "../src/ui/usage-dashboard.ts";
import { UsageHistory } from "../src/usage-history.ts";

interface DeferredPrompt {
  sessionId: string;
  blocks: AcpContentBlock[];
  resolve: (res: AcpPromptResult) => void;
  reject: (err: Error) => void;
}

interface InternalApp {
  buildRegions: () => { main: TspNode; dock: TspNode; layer: TspNode };
  tryRunBuiltinCommand: (command: string, arg: string) => Promise<boolean>;
  submitDraft: () => Promise<void>;
  sessionId: string | null;
  connecting: boolean;
  busy: boolean;
  workingLabel: string;
  request?: TurnTrace;
  items: TranscriptItem[];
  queuedPrompts: Array<{ text: string; displayText?: string; images?: AttachedImage[] }>;
  attachedImages: AttachedImage[];
  pendingPermission: {
    toolCallId: string;
    options: Array<{ optionId: string; name: string; kind: "allow_once" | "reject_once" }>;
    overlay: { toolCallId: string; title: string; options: [] };
    resolve: (res: { outcome: "selected"; optionId: string } | { outcome: "cancelled" }) => void;
  } | null;
  toast: ToastData | null;
  settings: UiSettings;
  editor: EditorState;
  acp: {
    prompt: (sessionId: string, blocks: AcpContentBlock[]) => Promise<AcpPromptResult>;
    cancel: (sessionId: string) => void;
    closeSession: (sessionId: string) => Promise<void>;
    newSession: (cwd: string, addDirs?: string[]) => Promise<Record<string, unknown>>;
    loadSession: (sessionId: string, cwd: string) => Promise<Record<string, unknown>>;
    setConfigOption: (sid: string, id: string, val: string | boolean) => Promise<Record<string, unknown>>;
    setMode: (sid: string, modeId: string) => Promise<void>;
    stop: () => void;
  };
  tsp: {
    render: (regions: unknown) => void;
    focus: (id: string | null) => void;
    reveal: (id: string, to?: string) => void;
    setProgramStatus: (status: string) => void;
    setTitle: (title: string) => void;
    copyToClipboard: (text: string) => void;
    sendBlob: (mime: string, data: Uint8Array) => string;
    sendStylesheet: (name: string, css: string | null) => void;
    start: (opts: unknown) => void;
    close: (keep?: boolean) => void;
    hasKind: (kind: string) => boolean;
    hasFeature: (feature: string) => boolean;
    isHour12: () => boolean;
  };
  handleKey: (key: KeyEvent) => void;
  handlePaste: (text: string) => void;
  handleTspEvent: (ev: TspEvent) => void;
  handleSessionUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  applyPrefsChange: (itemId: string, value: unknown) => Promise<void>;
  startNewSession: () => Promise<void>;
  resumeSession: (sessionId: string) => Promise<void>;
}

const tempDirs: string[] = [];
const origXdgConfig = process.env.XDG_CONFIG_HOME;
const origXdgState = process.env.XDG_STATE_HOME;

function createHarness(initialSettings: Partial<UiSettings> = {}) {
  const configDir = mkdtempSync(join(tmpdir(), "agy-omp-delivery-"));
  tempDirs.push(configDir);
  process.env.XDG_CONFIG_HOME = configDir;
  process.env.XDG_STATE_HOME = configDir;

  const settingsDir = join(configDir, "agy-omp");
  mkdirSync(settingsDir, { recursive: true });
  const settingsPath = join(settingsDir, "settings.json");
  writeFileSync(
    settingsPath,
    JSON.stringify({
      language: "en",
      syncAgySettings: false,
      queuedMessages: "queue",
      ...initialSettings,
    }),
    "utf8",
  );

  const app = new AgyOmpApp({ cwd: configDir, agent: "coder" });
  const internal = app as unknown as InternalApp;

  const promptCalls: DeferredPrompt[] = [];
  const cancelledSessions: string[] = [];
  const programStatuses: string[] = [];

  internal.sessionId = "sess-1";
  internal.connecting = false;

  internal.tsp = {
    render: () => {},
    focus: () => {},
    reveal: () => {},
    setProgramStatus: (status: string) => {
      programStatuses.push(status);
    },
    setTitle: () => {},
    copyToClipboard: () => {},
    sendBlob: () => "blob-1",
    sendStylesheet: () => {},
    start: () => {},
    close: () => {},
    hasKind: () => true,
    hasFeature: () => true,
    isHour12: () => false,
  };

  internal.acp = {
    prompt: (sessionId, blocks) =>
      new Promise<AcpPromptResult>((resolve, reject) => {
        promptCalls.push({ sessionId, blocks, resolve, reject });
      }),
    cancel: (sessionId) => {
      cancelledSessions.push(sessionId);
    },
    closeSession: async () => {},
    newSession: async () => ({ sessionId: "sess-new", configOptions: [] }),
    loadSession: async (sessionId) => ({ sessionId, configOptions: [] }),
    setConfigOption: async () => ({}),
    setMode: async () => {},
    stop: () => {},
  };

  return { app, internal, promptCalls, cancelledSessions, programStatuses, settingsPath };
}

function keyEvt(
  name: string,
  mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; text: string }> = {},
): KeyEvent {
  return {
    name,
    ctrl: mods.ctrl ?? false,
    alt: mods.alt ?? false,
    shift: mods.shift ?? false,
    meta: mods.meta ?? false,
    ...(mods.text !== undefined ? { text: mods.text } : {}),
  };
}

function promptTextOf(call: DeferredPrompt): string {
  return call.blocks
    .filter((b): b is { type: "text"; text: string } => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  if (origXdgState === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = origXdgState;
  if (origXdgConfig === undefined) {
    delete process.env.XDG_CONFIG_HOME;
  } else {
    process.env.XDG_CONFIG_HOME = origXdgConfig;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

test("only new, capable ACP sessions receive guidance; user turns and replay stay clean", async () => {
  const original = process.env.AGY_OMP_GUIDANCE;
  try {
    delete process.env.AGY_OMP_GUIDANCE;
    const client = new AcpClient({
      cwd: "/project",
      onSessionUpdate: () => {},
      onPermissionRequest: async () => ({ outcome: "cancelled" }),
    });
    const calls: unknown[] = [];
    Object.assign(client, {
      request: async (_method: string, params: unknown) => {
        calls.push(params);
        return {};
      },
    });
    await client.newSession("/project");
    expect(calls[0]).not.toHaveProperty("_meta");

    Object.assign(client, {
      initResult: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: true,
          _meta: { antigravity: { systemPrompt: { append: true } } },
        },
      },
    });
    await client.newSession("/project");
    expect(calls[1]).toHaveProperty(
      "_meta.antigravity.systemPrompt.append",
      expect.stringContaining("progress message"),
    );
    expect(calls[1]).toHaveProperty(
      "_meta.antigravity.systemPrompt.append",
      expect.stringMatching(/selected orchestrator.*approvals.*Skip optional planning.*simple tasks.*handoffs.*brief decisions and source references.*unless explicitly requested/),
    );
    const caps = { _meta: { antigravity: { systemPrompt: { append: true } } } };
    const routes = (tools: Parameters<typeof newSessionGuidance>[3]) =>
      newSessionGuidance(caps, undefined, false, tools)._meta?.antigravity?.systemPrompt?.append;
    expect(routes([])).not.toMatch(/omp_find|omp_todo|update_steps|focused edits/);
    const findOnly = routes(["omp_find"]);
    expect(findOnly).toContain("native text search");
    expect(findOnly).toMatch(/hit's ranges.*rel.*start, end/);
    expect(findOnly).not.toMatch(/omp_grep|omp_glob|omp_read|omp_lsp/);
    const localOnly = routes(["omp_grep", "omp_glob", "omp_read"]);
    expect(localOnly).not.toMatch(/omp_find|omp_lsp|omp_ast_grep/);
    expect(localOnly).toMatch(/omp_grep.*only matches needing context/);
    expect(localOnly).toMatch(/Known paths.*omp_read.*start and end.*only missing lines/);
    expect(localOnly).toMatch(/Stop gathering evidence.*page only for missing evidence.*comprehensive coverage/);
    const both = routes(["omp_find", "omp_read", "omp_glob", "omp_grep", "omp_lsp", "omp_ast_grep"]);
    expect(both).toMatch(/Only for broad, unfamiliar.*omp_find.*not an inventory/);
    expect(both).toMatch(/Skip for known paths, exact names, Git history or tags/);
    expect(both).toMatch(/lexicalFallback.*timeout.*don't retry Find.*omp_grep.*omp_glob/);
    expect(both).toMatch(/definitions.*omp_lsp/);
    expect(both).toMatch(/Structural.*omp_ast_grep/);
    expect(both).toMatch(/Never bypass a denial/);
    const bash = routes(["omp_bash"]);
    expect(bash).toMatch(/omp_bash.*run_command/);
    expect(bash).not.toMatch(/read-only MCP|omp_find|omp_read/);
    expect(bash).toMatch(/Git history or release tags.*focused Git queries.*avoid combining large outputs/);
    expect(both).not.toMatch(/omp_bash|next\.cursor/);
    const mixed = routes(["omp_read", "omp_bash"]);
    expect(mixed).toMatch(/read-only lookups only.*merge next/);
    expect(mixed).toMatch(/preview lacks required evidence.*omp_bash with \{cursor: next\.cursor\} alone.*omitted middle only.*replace the preview marker.*concatenated pages.*Never resend the command/);
    expect(mixed).not.toMatch(/replay from the start|follow each next/);
    const prompt: AcpContentBlock[] = [{ type: "text", text: "/review changes" }];
    await client.prompt("s", prompt);
    expect(calls[2]).toEqual({ sessionId: "s", prompt: [{ type: "text", text: "/review changes" }] });
    await client.loadSession("s", "/project");
    await client.forkSession("s", "/project");
    expect(calls[3]).not.toHaveProperty("_meta");
    expect(calls[4]).not.toHaveProperty("_meta");

    process.env.AGY_OMP_GUIDANCE = "0";
    await client.newSession("/project");
    expect(calls[5]).not.toHaveProperty("_meta");
  } finally {
    if (original === undefined) delete process.env.AGY_OMP_GUIDANCE;
    else process.env.AGY_OMP_GUIDANCE = original;
  }
});

test("session/load keeps Find's reported duration without timing replayed tool updates", async () => {
  const { internal } = createHarness();
  const send = (update: AcpSessionUpdate) => internal.handleSessionUpdate("saved", update);
  internal.acp.loadSession = async sessionId => {
    send({ sessionUpdate: "tool_call", toolCallId: "native", name: "read_file", status: "in_progress" });
    send({ sessionUpdate: "tool_call_update", toolCallId: "native", status: "failed" });
    send({ sessionUpdate: "tool_call", toolCallId: "find", title: "Run mcp_omp_omp_find", status: "in_progress" });
    send({
      sessionUpdate: "tool_call_update", toolCallId: "find", status: "completed",
      content: [{ type: "content", content: {
        type: "text", text: JSON.stringify({ tool: "omp_find", query: "load", hits: [], elapsedMs: 125 }),
      } }],
    });
    return { sessionId, configOptions: [] };
  };
  await internal.resumeSession("saved");
  const tools = sessionUsage(internal.items, true).tools;
  expect(tools?.[0]).toMatchObject({ name: "read_file", failed: 1 });
  expect(tools?.[0]).not.toHaveProperty("elapsedMs");
  expect(tools?.[1]).toMatchObject({ name: "omp_find", completed: 1, elapsedMs: 125 });

  try {
    const now = Date.now();
    setSystemTime(now);
    send({ sessionUpdate: "tool_call", toolCallId: "live", name: "read_file", status: "in_progress" });
    setSystemTime(now + 75);
    send({ sessionUpdate: "tool_call_update", toolCallId: "live", status: "completed" });
    expect(sessionUsage(internal.items, true).tools?.[0]).toMatchObject({ completed: 1, failed: 1, elapsedMs: 75 });
  } finally {
    setSystemTime();
  }
});

test("copy on a replayed OMP read preserves indentation rather than copying the MCP envelope", () => {
  const { internal } = createHarness();
  const text = "  return price;\n";
  let copied = "";
  internal.tsp.copyToClipboard = value => { copied = value; };
  internal.handleSessionUpdate("sess-1", {
    sessionUpdate: "tool_call", toolCallId: "read", title: "Run mcp_omp_omp_read", kind: "other",
    status: "completed", content: [{ type: "content", content: {
      type: "text", text: JSON.stringify({ tool: "omp_read", path: "price.ts", start: 2, end: 2, totalLines: 3, truncated: false, text }),
    } }],
  });
  internal.handleTspEvent({ ev: "action", act: "copy", id: "main.tool:read" });
  expect(copied).toBe(text);
});

describe("optional follow-up suggestions", () => {
  const config = { ompPrediction: true, ompPredictionModel: "example/model", ompAlternatives: true };

  async function pendingPrediction(h = createHarness(config)) {
    const { app, internal, promptCalls } = h;
    const started = Promise.withResolvers<Parameters<typeof runtime.runOmp>[1]>();
    const reply = Promise.withResolvers<string>();
    using runner = spyOn(runtime, "runOmp").mockImplementation((_, opts) => {
      started.resolve(opts);
      return reply.promise;
    });
    internal.editor.setText("Fix the color");
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private" } });
    internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fixed." } });
    promptCalls[0].resolve({ stopReason: "end_turn" });
    const { signal, workspace, input } = await started.promise;
    return {
      ...h, signal, workspace, input,
      async publish() {
        reply.resolve("Run the tests\nShow me the changes");
        await flushMicrotasks();
      },
      checkDismissed() {
        expect(app["prediction"].text).toBeUndefined();
        internal.handleKey(keyEvt("tab"));
        expect(internal.editor.text).toBe("");
        expect(promptCalls).toHaveLength(1);
      },
    };
  }

  test("a side thread taking and releasing focus in one frame invalidates a late suggestion", async () => {
    const h = await pendingPrediction();
    h.app["handleSideCommand"]("btw", "history");
    h.app["sideTurns"]!.threads.set(1, { id: 1, kind: "btw", turns: [
      { question: "Side question", answer: "Answer", status: "done", startedAt: 1, tools: new Map() },
    ] });
    h.internal.handleTspEvent({ ev: "action", act: "btw.focus=1" });
    expect(h.app["sideTurns"]!.focused).toBe(1);
    h.internal.handleTspEvent({ ev: "action", act: "btw.exit=1" });
    expect(h.signal.aborted).toBe(true);
    await h.publish();
    h.checkDismissed();
  });

  test("addressing a worker discards the main draft suggestion even after unaddressing", async () => {
    const worker = delegated();
    Object.assign(worker.internal.settings, config);
    const h = await pendingPrediction(worker);
    await h.publish();
    expect(h.app["prediction"].text).toBe("Run the tests");
    worker.action("agent.steer", "worker");
    expect(h.app["fleet"].to).toBe("worker");
    worker.action("agent.unaddress");
    h.checkDismissed();
  });

  test("resolving permission before a late result does not revive a suggestion", async () => {
    const h = await pendingPrediction();
    const permission = h.app["handlePermissionRequest"]({
      sessionId: "sess-1", toolCall: { toolCallId: "test", title: "Run tests" },
      options: [{ optionId: "deny", name: "Deny", kind: "reject_once" }],
    });
    h.app["resolvePermission"]("deny");
    await permission;
    expect(h.signal.aborted).toBe(true);
    await h.publish();
    h.checkDismissed();
  });

  for (const kind of ["image", "text"] as const) {
    test(`a delayed clipboard ${kind} ${kind === "image" ? "discards" : "hides"} a published suggestion`, async () => {
      const app = createHarness(config);
      const content = Promise.withResolvers<clipboard.ClipboardReadResult>();
      using read = spyOn(clipboard, "readClipboard").mockReturnValue(content.promise);
      const paste = app.app["handleClipboardPaste"]();
      const h = await pendingPrediction(app);
      await h.publish();
      content.resolve(kind === "image"
        ? { kind, mimeType: "image/png", bytes: new Uint8Array([1]), path: "draft.png" }
        : { kind, text: "pasted" });
      await paste;
      if (kind === "image") {
        const id = h.internal.attachedImages[0].id;
        h.internal.handleTspEvent({ ev: "action", act: "remove", id: `dock.composer.chips.img:${id}` });
        expect(h.internal.attachedImages).toHaveLength(0);
        h.checkDismissed();
      } else {
        expect(h.internal.editor.text).toBe("pasted");
        h.internal.handleTspEvent({ ev: "undo", id: "dock.composer.line.input" });
        h.internal.handleKey(keyEvt("tab"));
        expect(h.internal.editor.text).toBe("Run the tests");
      }
    });
  }

  for (const [label, text, collapsed, remove] of [
    ["10 lines", "line\n".repeat(9) + "end", false, false],
    ["11 lines", "line\n".repeat(10) + "end", true, true],
    ["1000 characters", "x".repeat(1000), false, false],
    ["1001 characters", "x".repeat(1001), true, false],
  ] as const) {
    test(`pasting ${label} hides the selected alternative until ${remove ? "chip removal" : "undo"}`, async () => {
      const { app, internal, publish } = await pendingPrediction();
      await publish();
      using request = spyOn(app["prediction"], "request");
      internal.handleKey(keyEvt("down", { alt: true }));
      internal.handlePaste(text);
      expect(internal.editor.text).toBe(collapsed ? app["pastedTexts"][0].token : text);
      expect(JSON.stringify(internal.buildRegions().dock)).not.toContain('"ghost":');
      if (remove) {
        internal.handleTspEvent({ ev: "action", act: `remove-paste=${app["pastedTexts"][0].n}` });
      } else {
        internal.handleTspEvent({ ev: "undo", id: "dock.composer.line.input" });
      }
      expect(internal.editor.text).toBe("");
      expect(JSON.stringify(internal.buildRegions().dock)).toContain('"ghost":"Show me the changes"');
      internal.handleKey(keyEvt("tab"));
      expect(internal.editor.text).toBe("Show me the changes");
      expect(request).not.toHaveBeenCalled();
    });
  }

  test("pasting and undoing a text chip in one frame aborts a pending prediction", async () => {
    const h = await pendingPrediction();
    h.internal.handlePaste("x".repeat(1001));
    h.internal.handleTspEvent({ ev: "undo", id: "dock.composer.line.input" });
    expect(h.signal.aborted).toBe(true);
    await h.publish();
    h.checkDismissed();
  });

  test("clearing a draft restores the selected alternative without another model request", async () => {
    const { app, internal, publish } = await pendingPrediction();
    await publish();
    using request = spyOn(app["prediction"], "request");
    const dock = () => JSON.stringify(internal.buildRegions().dock);
    internal.handleKey(keyEvt("down", { alt: true }));
    internal.handleKey(keyEvt("x", { text: "x" }));
    internal.handleKey(keyEvt("y", { text: "y" }));
    internal.handleKey(keyEvt("backspace"));
    expect(internal.editor.text).toBe("x");
    expect(dock()).not.toContain('"ghost":');
    internal.handleKey(keyEvt("backspace"));
    expect(dock()).toContain('"ghost":"Show me the changes"');
    internal.handleKey(keyEvt("tab"));
    expect(internal.editor.text).toBe("Show me the changes");
    internal.handleKey(keyEvt("u", { ctrl: true }));
    expect(internal.editor.text).toBe("");
    expect(dock()).not.toContain('"ghost":');
    expect(request).not.toHaveBeenCalled();
  });

  test("native edits hide a suggestion until the draft is empty; Esc dismisses it permanently", async () => {
    const h = await pendingPrediction();
    await h.publish();
    const replace = (text: string) => {
      const len = h.internal.editor.text.length;
      h.internal.handleTspEvent({ ev: "edit", id: "dock.composer.line.input", from: 0, to: len, text, cursor: text.length, len });
    };
    replace("试试");
    expect(JSON.stringify(h.internal.buildRegions().dock)).not.toContain('"ghost":');
    replace("");
    expect(JSON.stringify(h.internal.buildRegions().dock)).toContain('"ghost":"Run the tests"');
    h.internal.handleKey(keyEvt("escape"));
    replace("别的内容");
    replace("");
    h.checkDismissed();
  });

  test("returning from draft history cannot revive a pending prediction", async () => {
    const h = await pendingPrediction();
    h.internal.handleKey(keyEvt("up"));
    expect(h.internal.editor.text).toBe("Fix the color");
    h.internal.handleKey(keyEvt("down"));
    expect(h.signal.aborted).toBe(true);
    await h.publish();
    h.checkDismissed();
  });

  test("same-session reload cancels before the new session is ready", async () => {
    const h = await pendingPrediction();
    const loading = Promise.withResolvers<{ sessionId: string }>();
    h.internal.acp.loadSession = () => loading.promise;
    const reload = h.app["reloadActiveSession"]({ busyTitle: "", busyBody: "", failTitle: "", onSuccess() {} });
    expect(h.signal.aborted).toBe(true);
    loading.resolve({ sessionId: "sess-1" });
    expect(await reload).toBe(true);
    expect(h.internal.sessionId).toBe("sess-1");
    await h.publish();
    h.checkDismissed();
  });

  test("a local model switch and an upstream mode change invalidate outstanding suggestions", async () => {
    const h = await pendingPrediction();
    h.app["configOptions"] = [{ id: "model", name: "Model", type: "select", currentValue: "old" }];
    await h.internal.applyPrefsChange("model", "new");
    expect(h.signal.aborted).toBe(true);
    await h.publish();
    h.checkDismissed();

    const next = await pendingPrediction();
    await next.publish();
    next.internal.handleSessionUpdate("sess-1", { sessionUpdate: "current_mode_update", currentModeId: "plan" });
    next.checkDismissed();
  });

  for (const key of ["tab", "right", "escape", "typing"]) {
    test(`completed main turn: ${key} updates only the draft, never sends a suggestion`, async () => {
      const { internal, promptCalls, publish, workspace, input } = await pendingPrediction();
      await publish();
      expect(workspace).toBe(process.env.XDG_CONFIG_HOME!);
      expect(JSON.parse(input!)).toEqual([
        { role: "user", text: "Fix the color" }, { role: "assistant", text: "Fixed." },
      ]);
      expect(internal.editor.text).toBe("");
      const dock = () => JSON.stringify(internal.buildRegions().dock);
      expect(dock()).toContain('"ghost":"Run the tests"');
      internal.handleKey(keyEvt("down", { alt: true }));
      expect(dock()).toContain('"ghost":"Show me the changes"');
      internal.handleKey(key === "typing" ? keyEvt("x", { text: "x" }) : keyEvt(key));
      expect(dock()).not.toContain('"ghost":');
      expect(internal.editor.text).toBe(key === "typing" ? "x" : key === "escape" ? "" : "Show me the changes");
      expect(promptCalls).toHaveLength(1);
    });
  }

  for (const stop of ["draft", "queue", "cancelled", "disabled", "error"]) {
    test(`${stop} suppresses prediction`, async () => {
      const { internal, promptCalls, app } = createHarness({ ...config, ompPrediction: stop !== "disabled" });
      using request = spyOn(app["prediction"], "request");
      internal.editor.setText("Fix it");
      internal.handleKey(keyEvt("enter"));
      await flushMicrotasks();
      internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Result" } });
      if (stop === "draft") internal.editor.setText("already typing");
      if (stop === "queue") internal.queuedPrompts.push({ text: "next" });
      if (stop === "error") promptCalls[0].reject(new Error("not available"));
      else promptCalls[0].resolve({ stopReason: stop === "cancelled" ? "cancelled" : "end_turn" });
      await flushMicrotasks();
      expect(request).not.toHaveBeenCalled();
      if (stop === "queue") {
        expect(promptTextOf(promptCalls[1])).toBe("next");
        promptCalls[1].resolve({ stopReason: "cancelled" });
        await flushMicrotasks();
      }
    });
  }
});

describe("turn feedback", () => {
  async function start() {
    const harness = createHarness({ showUsage: true });
    harness.internal.editor.setText("private request");
    harness.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    return harness;
  }

  test("continuous tool and thought events do not hide progress or impersonate assistant text", async () => {
    const { internal, promptCalls } = await start();
    const send = (u: AcpSessionUpdate) => internal.handleSessionUpdate("sess-1", u);
    const main = () => internal.buildRegions().main.c!;
    const progress = () => main().find(n => n.p?.role === "omp.activity");
    const startAt = internal.request!.startedAt;
    try {
      setSystemTime(startAt + 15_000);
      send({ sessionUpdate: "tool_call", toolCallId: "r", name: "read_file", status: "completed", rawInput: { Path: "private.ts" } });
      expect(progress()).toBeUndefined();
      setSystemTime(startAt + 31_000);
      send({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private thought" } });
      send({ sessionUpdate: "tool_call", toolCallId: "b", name: "run_command", status: "completed",
        rawInput: { CommandLine: "private command" }, rawOutput: { exit_code: 2 } });
      send({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "completed" });
      expect(internal.busy).toBe(true);
      expect(main().some(n => n.p?.role === "omp.assistant.request")).toBe(false);
      expect(progress()?.p?.chatPart).toBe("reply");
      expect(JSON.stringify(progress())).toContain("Reads: 1");
      expect(JSON.stringify(progress())).toContain("Failed: 1");
      expect(JSON.stringify(progress())).not.toContain("private");
      expect(internal.items.some(i => i.kind === "reply")).toBe(false);

      send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Found the issue." } });
      send({ sessionUpdate: "tool_call", toolCallId: "c", kind: "edit", status: "in_progress" });
      expect(JSON.stringify(main())).toContain("Found the issue.");
      expect(progress()).toBeUndefined();
      setSystemTime(startAt + 130_000);
      send({ sessionUpdate: "plan", entries: [{ content: "Check migration", priority: "medium", status: "in_progress" }] });
      expect(JSON.stringify(progress())).toContain("Check migration");
      send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
      promptCalls[0]!.resolve({ stopReason: "end_turn" });
      await flushMicrotasks();
      expect(progress()).toBeUndefined();
      let copied = "";
      internal.tsp.copyToClipboard = text => { copied = text; };
      internal.handleTspEvent({ ev: "action", act: `copy-turn=${internal.items.at(-1)!.id}` });
      expect(copied).toBe("Found the issue.\n\nDone.");
    } finally {
      setSystemTime();
    }
  });

  test("a long thinking interval has a public status without exposing its contents", async () => {
    const { internal, promptCalls } = await start();
    try {
      internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private thought" } });
      setSystemTime(internal.request!.startedAt + 164_000);
      const status = () => internal.buildRegions().main.c?.find(n => n.p?.role === "omp.activity");
      expect(status()?.p?.chatPart).toBe("reply");
      expect(JSON.stringify(status())).not.toContain("private");
      internal.handleKey(keyEvt("escape"));
      expect(status()).toBeUndefined();
      promptCalls[0]!.resolve({ stopReason: "cancelled" });
      await flushMicrotasks();
    } finally {
      setSystemTime();
    }
  });

  test("quiet diagnostics distinguish tools from initial wait, reset on data and never replay a command on F5", async () => {
    const { internal, promptCalls, cancelledSessions } = await start();
    const trace = internal.request!;
    const line = () => internal.buildRegions().main.c?.find(n => n.p?.role === "omp.assistant.request");
    expect(line()).toBeUndefined();
    trace.lastAt = Date.now() - 21_000;
    expect(line()?.p?.collapsed).toBe(true);
    expect(JSON.stringify(line())).toContain("Waiting for the first response");
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call", name: "run_command", toolCallId: "shell",
      rawInput: { CommandLine: "private command" }, status: "in_progress",
    });
    expect(line()).toBeUndefined();
    trace.lastAt = Date.now() - 31_000;
    internal.handleSessionUpdate("old", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } });
    internal.handleSessionUpdate("sess-1", { sessionUpdate: "usage_update", used: 20, size: 100 });
    expect(line()?.p?.collapsed).toBe(false);
    expect(JSON.stringify(line())).toContain("Tool still running: run_command");
    let copied = "";
    internal.tsp.copyToClipboard = text => { copied = text; };
    internal.handleTspEvent({ ev: "action", act: "copy-request" });
    expect(copied).toContain("tool_call");
    expect(copied).not.toContain("private");
    internal.handleKey(keyEvt("f5"));
    expect(cancelledSessions).toEqual(["sess-1"]);
    expect(internal.editor.text).toBe("private request");
    expect(line()).toBeUndefined();
    promptCalls[0]!.resolve({ stopReason: "cancelled" });
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(1);
    expect(internal.items.at(-1)).toMatchObject({ kind: "turn", turn: { reason: "cancelled", stopped: 1 } });
  });

  test("tool totals, incomplete steps and agy usage snapshots survive a slow turn without double counting", async () => {
    const { internal, promptCalls } = await start();
    const send = (u: AcpSessionUpdate) => internal.handleSessionUpdate("sess-1", u);
    const usage = { inputTokens: 28872, outputTokens: 2324, cachedReadTokens: 8734, cachedWriteTokens: 0, thoughtTokens: 1994, totalTokens: 39930 };
    internal.request!.lastAt = Date.now() - 61_000;
    send({ sessionUpdate: "plan", entries: [{ content: "Unfinished", priority: "medium", status: "in_progress" }] });
    send({ sessionUpdate: "tool_call", toolCallId: "a", kind: "edit", status: "completed",
      content: [{ type: "diff", path: "x", oldText: "before", newText: "after" }] });
    send({ sessionUpdate: "tool_call", toolCallId: "b", status: "completed", rawOutput: { exit_code: 1 } });
    send({ sessionUpdate: "usage_update", used: 123, size: 500, _meta: { antigravity: { turnUsage: usage } } });
    send({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Result" } });
    promptCalls[0]!.resolve({ stopReason: "end_turn", usage });
    await flushMicrotasks();
    expect(internal.items.at(-1)).toMatchObject({ kind: "reply", live: false, turn: {
      reason: "end_turn", usage, contextPct: 25, done: 1, failed: 1, files: 1, added: 1, removed: 1,
    } });
    const main = internal.buildRegions().main;
    expect(main.c?.find(n => n.p?.role === "omp.tool.todo")?.p).toMatchObject({ status: "cancelled", target: "0/1 · Unfinished" });
    const footer = main.c?.at(-1)?.c?.find(n => n.p?.role === "omp.turn.usage");
    expect(footer?.c?.at(-1)?.p?.head).toContain("Longest silence");
    expect(JSON.stringify(footer)).toContain("39930 tok");
    internal.settings.showUsage = false;
    expect(JSON.stringify(internal.buildRegions().main)).not.toContain("39930 tok");
  });

  for (const [stopReason, label] of [
    ["refusal", "Agent declined"], ["max_tokens", "Output limit"], ["max_turn_requests", "Request limit"],
  ] as const) {
    test(`${stopReason} is actionable even without assistant text`, async () => {
      const { internal, promptCalls } = await start();
      promptCalls[0]!.resolve({ stopReason });
      await flushMicrotasks();
      const main = JSON.stringify(internal.buildRegions().main);
      expect(main).toContain(label);
      expect(main).toContain("open-model");
      expect(main).toContain(`retry-turn=${internal.items[0]!.id}`);
    });
  }

  test("errors preserve partial replies; retry respects drafts and requires review", async () => {
    const { internal, promptCalls } = await start();
    internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "partial" } });
    promptCalls[0]!.reject(new Error("quota exceeded (-32000)"));
    await flushMicrotasks();
    expect(internal.items.at(-1)).toMatchObject({ kind: "reply", text: "partial", interrupted: true, live: false });
    const id = internal.items[0]!.id;
    let copied = "";
    internal.tsp.copyToClipboard = text => { copied = text; };
    internal.handleTspEvent({ ev: "action", act: `copy-error=${id}` });
    expect(copied).toBe("quota exceeded (-32000)");
    const reply = internal.buildRegions().main.c?.find(n => n.p?.interrupted);
    const error = reply?.c?.find(n => n.p?.role === "omp.error");
    expect(error?.c?.find(n => n.p?.role === "omp.error.message")?.p?.spans).toMatchObject([{ t: "quota exceeded" }]);
    expect(error?.c?.[0]?.c?.[1]?.p?.text).toBe("-32000");
    internal.editor.setText("draft");
    internal.handleTspEvent({ ev: "action", act: `retry-turn=${id}` });
    expect(internal.editor.text).toBe("draft");
    internal.editor.clear();
    internal.handleTspEvent({ ev: "action", act: `retry-turn=${id}` });
    expect(internal.editor.text).toBe("private request");
    expect(promptCalls).toHaveLength(1);
  });

  test("an older cancelled request cannot overwrite the steering result or leak it into replay", async () => {
    const { internal, promptCalls } = await start();
    internal.settings.queuedMessages = "send-immediately";
    internal.editor.setText("steer");
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    await internal.resumeSession("other");
    expect(internal.sessionId).toBe("sess-1");
    internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
    promptCalls[1]!.resolve({ stopReason: "end_turn", usage: { outputTokens: 54 } });
    await flushMicrotasks();
    promptCalls[0]!.resolve({ stopReason: "cancelled", usage: { outputTokens: 7 } });
    await flushMicrotasks();
    expect(internal.items.at(-1)).toMatchObject({ kind: "reply", turn: {
      reason: "end_turn", promptId: internal.items[1]!.id, usage: { outputTokens: 54 },
    } });
    internal.acp.loadSession = async sid => {
      internal.handleSessionUpdate(sid, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "old" } });
      internal.handleSessionUpdate(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "answer" } });
      return { sessionId: sid };
    };
    await internal.resumeSession("other");
    expect(internal.items.at(-1)).toMatchObject({ kind: "reply", live: false, text: "answer" });
    expect(JSON.stringify(internal.buildRegions().main)).not.toContain("omp.turn.usage");
    expect(new UsageHistory().read(Date.now())).toEqual([
      expect.objectContaining({ turns: 1, outputTokens: 54 }),
    ]);
  });

  test("switching the shell view only affects the selected call, not the command or execution", async () => {
    const { internal, promptCalls } = await start();
    Object.assign(internal, { tspHelloReceived: true });
    const script = "echo a && echo b";
    for (const id of ["one", "two"]) {
      internal.handleSessionUpdate("sess-1", { sessionUpdate: "tool_call", toolCallId: id, name: "run_command",
        kind: "execute", rawInput: { CommandLine: script }, status: "in_progress" });
    }
    const commands = () => internal.buildRegions().main.c!.filter(n => n.p?.role === "omp.tool.bash").map(n => n.c![0]!.c![0]!);
    const [first, second] = commands();
    expect(first?.k).toBe("shell");
    internal.handleTspEvent({ ev: "action", id: first!.id, act: "shell-viz", value: "view:raw" });
    const [raw, unchanged] = commands();
    expect(raw?.p?.presentation).toMatchObject({ rows: [{ role: "raw" }] });
    expect(unchanged?.p?.presentation).toEqual(second?.p?.presentation);
    expect(promptCalls).toHaveLength(1);
    internal.tsp.hasKind = kind => kind !== "shell";
    expect(commands()[0]).toMatchObject({ k: "code", p: { text: script } });
    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
  });

  test("a media event closes the streaming text without swallowing the final answer", async () => {
    const { internal, promptCalls } = await start();
    const send = (content: AcpContentBlock) => internal.handleSessionUpdate("sess-1", { sessionUpdate: "agent_message_chunk", content });
    send({ type: "text", text: "before" });
    send({ type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" });
    send({ type: "text", text: "after" });
    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(internal.items.slice(1)).toMatchObject([
      { kind: "reply", live: false, text: "before" },
      { kind: "media", data: { blob: "blob-1" } },
      { kind: "reply", live: false, text: "after", turn: { reason: "end_turn" } },
    ]);
  });
});

function delegated() {
  const harness = createHarness();
  const { internal } = harness;
  Object.assign(internal.acp, {
    getInitializeResult: () => ({ agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } } }),
  });
  internal.handleSessionUpdate("sess-1", {
    sessionUpdate: "tool_call", name: "invoke_subagent", status: "completed",
    toolCallId: "worker", rawInput: { Role: "Reader", Prompt: "Inspect" },
  });
  const owner = internal.items.find(item => item.kind === "tool")!;
  const agent = owner.data.subagent!;
  Object.assign(agent, {
    state: "reported", conversationId: "child", result: "First report", startedAt: 200, endedAt: 900,
    events: [{ kind: "tool", at: 205, endedAt: 835, tool: "read_file", text: "read_file a", state: "failed" }],
  });
  internal.buildRegions();
  const action = (act: string, value?: string) => internal.handleTspEvent({ ev: "action", act, value });
  return { ...harness, agent, action };
}

describe("fleet session isolation", () => {
  test("addresses a verified worker, not the main conversation, ignoring replay and private chunks", async () => {
    const { internal, promptCalls, action } = delegated();
    const closed: string[] = [];
    internal.acp.closeSession = async id => { closed.push(id); };
    internal.acp.loadSession = async sessionId => {
      internal.handleSessionUpdate(sessionId, {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Stale replay" },
      });
      return { sessionId };
    };
    action("agent.steer", "worker");
    internal.editor.setText("please explain");
    const turn = internal.submitDraft();
    await flushMicrotasks();
    expect(promptCalls.map(p => [p.sessionId, promptTextOf(p)])).toEqual([["child", "please explain"]]);
    internal.handleSessionUpdate("child", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Private" } });
    internal.handleSessionUpdate("child", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "New answer" } });
    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await turn;
    expect(internal.sessionId).toBe("sess-1");
    expect(closed).toEqual(["child"]);
    expect(internal.items.slice(-2)).toMatchObject([
      { kind: "sent", text: "please explain" },
      { kind: "receipt", agent: { state: "reported", result: "New answer" } },
    ]);
    expect(JSON.stringify(internal.buildRegions())).not.toMatch(/Stale replay|Private/);
    expect(internal.busy).toBe(false);
  });

  test("only the active addressed turn can be stopped, even when the main delivery mode is steer", async () => {
    const { internal, cancelledSessions, promptCalls, action } = delegated();
    internal.settings.queuedMessages = "send-immediately";
    action("agent.steer=worker");
    internal.editor.setText("follow up");
    const turn = internal.submitDraft();
    await flushMicrotasks();
    action("tray.stop", "someone-else");
    expect(cancelledSessions).toEqual([]);
    action("tray.stop=worker");
    expect(cancelledSessions).toEqual(["child"]);
    promptCalls[0]!.resolve({ stopReason: "cancelled" });
    await turn;
    expect(internal.items.at(-1)).toMatchObject({ kind: "receipt", agent: { state: "stopped" } });
    internal.editor.setText("parent");
    internal.handleKey(keyEvt("enter"));
    action("tray.stop=worker");
    expect(cancelledSessions).toEqual(["child"]);
    expect(promptCalls[1]?.sessionId).toBe("sess-1");
    promptCalls[1]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
  });

  test("stale addresses and cancellation during load preserve the draft without falling back to parent", async () => {
    const { internal, agent, cancelledSessions, promptCalls, action } = delegated();
    action("agent.steer=worker");
    internal.editor.setText("not for parent");
    agent.state = "running";
    await internal.submitDraft();
    expect(internal.editor.text).toBe("not for parent");
    agent.state = "idle";
    const loading = Promise.withResolvers<{ sessionId: string }>();
    internal.acp.loadSession = () => loading.promise;
    const turn = internal.submitDraft();
    await flushMicrotasks();
    internal.handleKey(keyEvt("escape"));
    loading.resolve({ sessionId: "child" });
    await turn;
    expect(promptCalls).toHaveLength(0);
    expect(cancelledSessions).toEqual([]);
    expect(internal.editor.text).toBe("not for parent");
    expect(internal.items.some(i => i.kind === "sent")).toBe(false);
  });

  test("Tern action values, Esc, feature loss, and history switching preserve the current draft", async () => {
    const { internal, action } = delegated();
    internal.editor.setText("keep me");
    action("tray.peek", "worker");
    expect(internal.buildRegions().dock.c?.find(n => n.p?.role === "omp.tray")?.p?.peek).toBe("worker");
    action("tray.open=worker");
    expect(internal.buildRegions().layer.c?.[0]?.id).toBe("layer.agents.child");
    action("fleet.thread", "worker");
    const reader = internal.buildRegions().main.c;
    expect(reader?.[0]?.p?.role).toBe("omp.hub.title");
    expect(JSON.stringify(reader)).toContain("First report");
    internal.tsp.hasFeature = f => f !== "inline";
    expect(internal.buildRegions().main.c?.find(n => n.k === "agent")?.p?.open).toBe(true);
    internal.handleKey(keyEvt("escape"));
    expect(internal.buildRegions().main.c?.find(n => n.k === "agent")?.p?.open).toBeUndefined();
    await internal.tryRunBuiltinCommand("hub", "");
    const tape = internal.buildRegions().layer.c?.[0]?.c?.[0];
    expect(tape?.p).toMatchObject({ role: "omp.tape", start: 200 });
    expect(tape?.c?.[0]?.c?.[0]?.p).toMatchObject({ state: "err", t0: 205, t1: 835, target: { kind: "agent", value: "worker" } });
    internal.tsp.hasFeature = f => f !== "tray";
    internal.handleTspEvent({ ev: "features", features: [] });
    expect(internal.buildRegions().layer.c?.[0]?.p?.tab).toBe("activity");
    internal.handleKey(keyEvt("escape"));
    internal.handleKey(keyEvt("s", { ctrl: true }));
    expect(internal.buildRegions().layer.c?.[0]?.p?.tab).toBe("agents");
    expect(internal.editor.text).toBe("keep me");
    await internal.tryRunBuiltinCommand("clear", "");
    expect(internal.buildRegions().layer.c).toEqual([]);
    expect(JSON.stringify(internal.buildRegions())).not.toContain("First report");
  });
});

describe("agy task progress", () => {
  test("late delegations cannot enter another session and cancelled children do not appear completed", async () => {
    const { internal, promptCalls } = createHarness();
    internal.editor.setText("Delegate", 8);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    const call = {
      sessionUpdate: "tool_call", name: "invoke_subagent", title: "Run invoke_subagent",
      toolCallId: "call_1", status: "in_progress", rawInput: { Role: "Reviewer", Prompt: "Check tax" },
    } as const;
    internal.handleSessionUpdate("old", { ...call, toolCallId: "other" });
    internal.handleSessionUpdate("sess-1", call);
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call_update", toolCallId: "call_1", status: "completed",
    });
    const tasks = internal.items.filter(i => i.kind === "tool");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.data.subagent).toMatchObject({ state: "delegated", role: "Reviewer", prompt: "Check tax" });
    internal.handleKey(keyEvt("escape"));
    promptCalls[0]!.resolve({ stopReason: "cancelled" });
    await flushMicrotasks();
    expect(tasks[0]?.data.subagent?.state).toBe("stopped");
    expect(internal.buildRegions().main.c?.find(n => n.k === "agent")?.p?.status).toBe("aborted");
  });
  test("live updates and completed replay snapshots share one checklist per turn", () => {
    const { internal } = createHarness({ showTodoHud: true });
    const send = (update: AcpSessionUpdate) => internal.handleSessionUpdate("sess-1", update);
    const snapshot = {
      sessionUpdate: "tool_call", title: "Run update_steps", kind: "other",
      toolCallId: "first", status: "in_progress",
      rawInput: { steps: [
        { title: "Read", status: "done" },
        { title: "Compare", status: "in_progress" },
        { title: "Report", status: "pending" },
      ] },
    } as const;
    send(snapshot);
    send({ sessionUpdate: "tool_call_update", toolCallId: "first", status: "completed" });
    const { main, dock } = internal.buildRegions();
    const card = main.c?.find((n) => n.p?.role === "omp.tool.todo");
    expect(card?.p?.target).toBe("1/3");
    const hud = dock.c?.find((n) => n.id === "dock.activity")?.c?.find((n) => n.k === "checklist");
    expect(hud?.p?.phases).toMatchObject([{ items: [
      { text: "Read", status: "done" },
      { text: "Compare", status: "active" },
      { text: "Report", status: "pending" },
    ] }]);
    internal.handleKey(keyEvt("t", { ctrl: true }));
    expect(internal.buildRegions().main.c?.find((n) => n.id === card?.id)?.p?.collapsed).toBe(true);

    send({ ...snapshot, toolCallId: "last", status: "completed",
      rawInput: { steps: snapshot.rawInput.steps.map(({ title }) => ({ title, status: "done" })) } });
    expect(internal.items.map((item) => item.kind)).toEqual(["plan"]);
    expect(internal.buildRegions().main.c?.find((n) => n.id === card?.id)?.p?.target).toBe("3/3");
    send({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Next" } });
    send({ ...snapshot, toolCallId: "next", status: "completed" });
    expect(internal.items.map((item) => item.kind)).toEqual(["plan", "prompt", "plan"]);
    send({ ...snapshot, toolCallId: "clear", status: "completed", rawInput: { steps: [] } });
    expect(internal.buildRegions().dock.c?.some((n) => n.c?.some(child => child.k === "checklist"))).toBe(false);
    expect(internal.items.map((item) => item.kind)).toEqual(["plan", "prompt"]);
  });

  test("failed, unrelated and malformed calls stay visible without overwriting native progress", () => {
    const { internal } = createHarness();
    const send = (update: AcpSessionUpdate) => internal.handleSessionUpdate("sess-1", update);
    send({ sessionUpdate: "plan", entries: [{ content: "Original", priority: "high", status: "pending" }] });
    const call = {
      sessionUpdate: "tool_call", title: "Run update_steps", toolCallId: "bad",
      rawInput: { steps: [{ title: "Incorrect", status: "done" }] },
    } as const;
    send({ ...call, status: "in_progress" });
    send({ sessionUpdate: "tool_call_update", toolCallId: "bad", status: "failed" });
    send({ ...call, title: "Other", toolCallId: "other", status: "completed" });
    send({ ...call, toolCallId: "invalid", status: "completed", rawInput: { steps: [null] } });
    expect(internal.items).toMatchObject([
      { kind: "plan", entries: [{ content: "Original", status: "pending" }] },
      { kind: "tool", data: { title: "Run update_steps", status: "failed" } },
      { kind: "tool", data: { title: "Other" } },
      { kind: "tool", data: { toolCallId: "invalid" } },
    ]);
  });
});

describe("prompt delivery (queue vs mid-turn steer)", () => {
  test("default queue mode holds Enter submissions while busy and drains FIFO on completion", async () => {
    const { internal, promptCalls, programStatuses } = createHarness({ queuedMessages: "queue" });

    internal.editor.setText("first task", 10);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    expect(internal.busy).toBe(true);
    expect(promptCalls.length).toBe(1);
    expect(promptTextOf(promptCalls[0]!)).toBe("first task");

    internal.editor.setText("second task", 11);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    expect(promptCalls.length).toBe(1);
    expect(internal.queuedPrompts.map((q) => q.text)).toEqual(["second task"]);

    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    expect(promptCalls.length).toBe(2);
    expect(promptTextOf(promptCalls[1]!)).toBe("second task");
    expect(internal.queuedPrompts).toEqual([]);
    expect(internal.busy).toBe(true);

    promptCalls[1]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    expect(internal.busy).toBe(false);
    expect(programStatuses).toEqual(["working", "done", "working", "done"]);
  });

  test("send-immediately mode steers active turn on Enter and handles both P1-first and P2-first completion", async () => {
    // Case A: P1 resolves first (superseded with cancelled stopReason) while P2 finishes later
    const h1 = createHarness({ queuedMessages: "send-immediately" });
    h1.internal.editor.setText("initial run", 11);
    h1.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    h1.internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "thinking..." },
    });
    h1.internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "partial reply" },
    });

    h1.internal.editor.setText("steer now", 9);
    h1.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    expect(h1.promptCalls.length).toBe(2);
    expect(h1.internal.busy).toBe(true);
    expect(h1.internal.workingLabel).toBe("Steering…");

    // Previous thought & reply blocks were closed cleanly before optimistic steer prompt
    const thoughtItem = h1.internal.items.find((i) => i.kind === "thought");
    const replyItem = h1.internal.items.find((i) => i.kind === "reply");
    expect(thoughtItem?.kind === "thought" && thoughtItem.data.live).toBe(false);
    expect(replyItem?.kind === "reply" && replyItem.live).toBe(false);

    // Queue a third message via Ctrl+Q while both P1 & P2 are in flight
    h1.internal.editor.setText("after steer", 11);
    h1.internal.handleKey(keyEvt("q", { ctrl: true }));
    await flushMicrotasks();
    expect(h1.internal.queuedPrompts.map((q) => q.text)).toEqual(["after steer"]);

    // P1 returns first (even with stopReason: "cancelled" from backend steering handoff)
    h1.promptCalls[0]!.resolve({ stopReason: "cancelled" });
    await flushMicrotasks();
    expect(h1.internal.busy).toBe(true);
    expect(h1.promptCalls.length).toBe(2); // queued prompt must NOT fire early
    expect(replyItem?.kind === "reply" && replyItem.interrupted).toBeUndefined();

    // P2 finishes -> turn ends and queued prompt starts
    h1.promptCalls[1]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(h1.promptCalls.length).toBe(3);
    expect(promptTextOf(h1.promptCalls[2]!)).toBe("after steer");

    h1.promptCalls[2]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(h1.internal.busy).toBe(false);
    // P1 + P2 steer shared a single "working" cycle before P3 started
    expect(h1.programStatuses).toEqual(["working", "done", "working", "done"]);

    // Case B: P2 resolves immediately after injection while P1 finishes later
    const h2 = createHarness({ queuedMessages: "send-immediately" });
    h2.internal.editor.setText("p1", 2);
    h2.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    h2.internal.editor.setText("p2", 2);
    h2.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    h2.internal.editor.setText("queued", 6);
    h2.internal.handleKey(keyEvt("q", { ctrl: true }));
    await flushMicrotasks();

    h2.promptCalls[1]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(h2.internal.busy).toBe(true);
    expect(h2.promptCalls.length).toBe(2);

    h2.promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(h2.promptCalls.length).toBe(3);
    expect(promptTextOf(h2.promptCalls[2]!)).toBe("queued");
  });

  test("Alt+Enter and Ctrl+Enter flip the active queuedMessages mode per submission", async () => {
    // Queue default -> Alt+Enter steers, Ctrl+Enter steers
    const hQueue = createHarness({ queuedMessages: "queue" });
    hQueue.internal.editor.setText("base", 4);
    hQueue.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    hQueue.internal.editor.setText("alt steer", 9);
    hQueue.internal.handleKey(keyEvt("enter", { alt: true }));
    await flushMicrotasks();
    expect(hQueue.promptCalls.length).toBe(2);
    expect(promptTextOf(hQueue.promptCalls[1]!)).toBe("alt steer");

    hQueue.internal.editor.setText("ctrl steer", 10);
    hQueue.internal.handleKey(keyEvt("enter", { ctrl: true }));
    await flushMicrotasks();
    expect(hQueue.promptCalls.length).toBe(3);
    expect(promptTextOf(hQueue.promptCalls[2]!)).toBe("ctrl steer");

    // Send-immediately default -> Alt+Enter & Ctrl+Enter queue instead of steering
    const hSteer = createHarness({ queuedMessages: "send-immediately" });
    hSteer.internal.editor.setText("base", 4);
    hSteer.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    hSteer.internal.editor.setText("alt queue", 9);
    hSteer.internal.handleKey(keyEvt("enter", { alt: true }));
    await flushMicrotasks();
    expect(hSteer.promptCalls.length).toBe(1);
    expect(hSteer.internal.queuedPrompts.map((q) => q.text)).toEqual(["alt queue"]);

    hSteer.internal.editor.setText("ctrl queue", 10);
    hSteer.internal.handleKey(keyEvt("enter", { ctrl: true }));
    await flushMicrotasks();
    expect(hSteer.promptCalls.length).toBe(1);
    expect(hSteer.internal.queuedPrompts.map((q) => q.text)).toEqual(["alt queue", "ctrl queue"]);
  });

  test("pending permission guard queues steer attempts and rejection falls back to queue head", async () => {
    const hPerm = createHarness({ queuedMessages: "send-immediately" });
    hPerm.internal.editor.setText("run tool", 8);
    hPerm.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    hPerm.internal.pendingPermission = {
      toolCallId: "tc-1",
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      overlay: { toolCallId: "tc-1", title: "Allow?", options: [] },
      resolve: () => {},
    };

    hPerm.internal.handleTspEvent({ ev: "send", text: "steer while blocked" });
    await flushMicrotasks();

    expect(hPerm.promptCalls.length).toBe(1);
    expect(hPerm.internal.queuedPrompts.map((q) => q.text)).toEqual(["steer while blocked"]);
    expect(hPerm.internal.toast?.text).toContain("Waiting for permission");

    // Steer rejection while P1 is still running unshifts onto queue head without dropping P1
    const hRej = createHarness({ queuedMessages: "send-immediately" });
    hRej.internal.editor.setText("base", 4);
    hRej.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    hRej.internal.editor.setText("later", 5);
    hRej.internal.handleKey(keyEvt("q", { ctrl: true }));
    await flushMicrotasks();

    hRej.internal.editor.setText("steer rejected", 14);
    hRej.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(hRej.promptCalls.length).toBe(2);
    expect(hRej.internal.items.filter((i) => i.kind === "prompt").length).toBe(2);

    hRej.promptCalls[1]!.reject(new Error("waiting for question answer"));
    await flushMicrotasks();

    expect(hRej.internal.busy).toBe(true);
    expect(hRej.internal.items.filter((i) => i.kind === "prompt").length).toBe(1);
    expect(hRej.internal.queuedPrompts.map((q) => q.text)).toEqual(["steer rejected", "later"]);
    expect(hRej.internal.toast?.text).toContain("queued for after turn");

    hRej.promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(hRej.promptCalls.length).toBe(3);
    expect(promptTextOf(hRej.promptCalls[2]!)).toBe("steer rejected");
  });

  test("allows lossless editing of any unsent queued prompt with images, large pastes, and draft preservation", async () => {
    const { internal, promptCalls } = createHarness({ queuedMessages: "queue" });

    internal.editor.setText("running", 7);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    // Queue #0 with a large collapsed paste + image
    const bigPaste = Array.from({ length: 12 }, (_, i) => `line-${i + 1}`).join("\n");
    internal.handlePaste(bigPaste);
    const img: AttachedImage = {
      id: "img1",
      name: "shot.png",
      mimeType: "image/png",
      data: "AQID",
      size: 3,
      blobId: "b1",
    };
    internal.attachedImages.push(img);
    internal.editor.insert(" check paste");
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    // Queue #1
    internal.editor.setText("second queued", 13);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    expect(internal.queuedPrompts.length).toBe(2);

    // Clicking queued item 0 pulls it out for editing while keeping item 1 queued
    // and preserves any existing draft text in the composer
    internal.editor.setText("draft tail", 10);
    internal.handleTspEvent({ ev: "action", act: "edit-queued:0" });

    expect(internal.queuedPrompts.map((q) => q.text)).toEqual(["second queued"]);
    expect(internal.attachedImages.map((i) => i.id)).toEqual(["img1"]);
    expect(internal.editor.text).toContain("[Paste #1, +12 lines]");
    expect(internal.editor.text).toContain("draft tail");

    // Alt+Up / Shift+Up dequeues the remaining queued item without losing its text
    internal.editor.clear();
    internal.attachedImages = [];
    internal.handleKey(keyEvt("up", { shift: true }));
    expect(internal.editor.text).toBe("second queued");
    expect(internal.queuedPrompts.length).toBe(0);

    // Re-queue #0 and verify resubmit after edit still expands the paste token
    internal.editor.clear();
    internal.handlePaste(bigPaste);
    internal.editor.insert(" edited");
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(internal.queuedPrompts.length).toBe(1);

    internal.handleKey(keyEvt("up", { alt: true }));
    expect(internal.queuedPrompts.length).toBe(0);
    internal.editor.insert(" +more");
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    expect(internal.queuedPrompts[0]!.text).toContain("line-12");
    expect(internal.queuedPrompts[0]!.text).toContain("edited +more");
    expect(promptCalls.length).toBe(1);
  });

  test("Esc cancels active turn, restores queued prompts to editor, and does not auto-send them", async () => {
    const { internal, promptCalls, cancelledSessions } = createHarness({ queuedMessages: "queue" });

    internal.editor.setText("long turn", 9);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "working on it" },
    });

    internal.editor.setText("follow 1", 8);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.editor.setText("follow 2", 8);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    internal.handleKey(keyEvt("escape"));
    expect(cancelledSessions).toEqual(["sess-1"]);
    expect(internal.queuedPrompts).toEqual([]);
    expect(internal.editor.text).toBe("follow 1\n\nfollow 2");

    promptCalls[0]!.resolve({ stopReason: "cancelled" });
    await flushMicrotasks();

    expect(internal.busy).toBe(false);
    expect(promptCalls.length).toBe(1);
    const reply = internal.items.find((i) => i.kind === "reply");
    expect(reply?.kind === "reply" && reply.interrupted).toBe(true);
  });

  test("persists queuedMessages changes via prefs and clears queue on /new or /resume", async () => {
    const { internal, settingsPath } = createHarness({ queuedMessages: "queue" });

    await internal.applyPrefsChange("ui:queuedMessages", "send-immediately");
    expect(internal.settings.queuedMessages).toBe("send-immediately");
    expect(JSON.parse(readFileSync(settingsPath, "utf8")).queuedMessages).toBe("send-immediately");

    await internal.applyPrefsChange("ui:queuedMessages", "queue");
    expect(internal.settings.queuedMessages).toBe("queue");
    expect(JSON.parse(readFileSync(settingsPath, "utf8")).queuedMessages).toBe("queue");

    internal.queuedPrompts.push({ text: "stale 1" });
    await internal.startNewSession();
    expect(internal.queuedPrompts).toEqual([]);

    internal.queuedPrompts.push({ text: "stale 2" });
    await internal.resumeSession("sess-old");
    expect(internal.queuedPrompts).toEqual([]);
  });

  test("pauses queued image prompts while ask_question is pending, guards direct image sends, and resumes after text reply", async () => {
    const { internal, promptCalls } = createHarness({ queuedMessages: "queue" });
    const img: AttachedImage = {
      id: "img1",
      name: "shot.png",
      mimeType: "image/png",
      data: "AQID",
      size: 3,
      blobId: "b1",
    };

    // Start turn 1
    internal.editor.setText("ask me", 6);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(1);

    // Queue #0 with image and #1 text-only while busy
    internal.attachedImages.push(img);
    internal.editor.setText("inspect screenshot", 18);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.editor.setText("follow up 2", 11);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(internal.queuedPrompts).toHaveLength(2);

    // Turn 1 emits ask_question (in_progress -> pending) and resolves end_turn
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "q1",
      name: "ask_question",
      title: "Run ask_question",
      kind: "other",
      status: "in_progress",
      rawInput: { questions: [{ question: "Red or Blue?", options: ["Red", "Blue"], is_multi_select: false }] },
    });
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call_update",
      toolCallId: "q1",
      name: "ask_question",
      title: "Run ask_question",
      status: "pending",
    });
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Red or Blue?" },
    });
    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    // ask_question remains pending, stopped count is 0, and queued prompts are NOT drained
    const q1Item = internal.items.find((i) => i.kind === "tool" && i.data.toolCallId === "q1");
    expect(q1Item?.kind === "tool" && q1Item.data.status).toBe("pending");
    const lastReply = internal.items.findLast((i) => i.kind === "reply");
    expect(lastReply?.kind === "reply" && lastReply.turn?.stopped).toBe(0);
    expect(promptCalls).toHaveLength(1);
    expect(internal.queuedPrompts).toHaveLength(2);
    expect(internal.toast?.text).toContain("paused");

    // Composer placeholder reflects pending question
    expect(JSON.stringify(internal.buildRegions().dock)).toContain("Reply in text");

    // Direct Enter with an image attached while idle with pending question is blocked without losing draft/image
    const extraImg: AttachedImage = {
      id: "img2",
      name: "extra.png",
      mimeType: "image/png",
      data: "BAUG",
      size: 3,
      blobId: "b2",
    };
    internal.attachedImages.push(extraImg);
    internal.editor.setText("with extra image", 16);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(1);
    expect(internal.editor.text).toBe("with extra image");
    expect(internal.attachedImages.map((i) => i.id)).toEqual(["img2"]);
    expect(internal.toast?.text).toContain("send text only");

    // Ctrl+Q queues the image prompt instead of sending it
    internal.handleKey(keyEvt("q", { ctrl: true }));
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(1);
    expect(internal.queuedPrompts).toHaveLength(3);
    expect(internal.attachedImages).toEqual([]);

    // Text-only answer resolves ask_question and auto-drains the queued image prompt
    internal.editor.setText("Red", 3);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(2);
    expect(promptTextOf(promptCalls[1]!)).toBe("Red");
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call_update",
      toolCallId: "q1",
      name: "ask_question",
      status: "in_progress",
    });
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call_update",
      toolCallId: "q1",
      name: "ask_question",
      status: "completed",
    });
    promptCalls[1]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    // Queue #0 (with image) is now drained automatically
    expect(promptCalls).toHaveLength(3);
    expect(promptCalls[2]!.blocks).toEqual([
      { type: "image", mimeType: "image/png", data: "AQID" },
      { type: "text", text: "inspect screenshot" },
    ]);
    promptCalls[2]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    // Queue #1 and #2 drain sequentially afterwards
    expect(promptCalls).toHaveLength(4);
    expect(promptTextOf(promptCalls[3]!)).toBe("follow up 2");
    promptCalls[3]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(5);
    expect(promptCalls[4]!.blocks).toEqual([
      { type: "image", mimeType: "image/png", data: "BAUG" },
      { type: "text", text: "with extra image" },
    ]);
    promptCalls[4]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(internal.queuedPrompts).toEqual([]);
  });

  test("keeps queued prompts paused across chained ask_question calls until the last question is answered", async () => {
    const { internal, promptCalls } = createHarness({ queuedMessages: "queue" });
    const img: AttachedImage = {
      id: "img1",
      name: "shot.png",
      mimeType: "image/png",
      data: "AQID",
      size: 3,
      blobId: "b1",
    };

    internal.editor.setText("start", 5);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.attachedImages.push(img);
    internal.editor.setText("queued img", 10);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    // Q1 opens and ends turn 1
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "q1",
      name: "ask_question",
      title: "Run ask_question",
      status: "pending",
      rawInput: { questions: [{ question: "First?", options: ["A", "B"], is_multi_select: false }] },
    });
    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(1);
    expect(internal.queuedPrompts).toHaveLength(1);

    // Answer Q1; turn 2 completes Q1 and immediately opens Q2
    internal.editor.setText("A", 1);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(2);
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call_update",
      toolCallId: "q1",
      name: "ask_question",
      status: "completed",
    });
    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "q2",
      name: "ask_question",
      title: "Run ask_question",
      status: "pending",
      rawInput: { questions: [{ question: "Second?", options: ["C", "D"], is_multi_select: false }] },
    });
    promptCalls[1]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    // Q2 is still pending -> queue remains paused!
    expect(promptCalls).toHaveLength(2);
    expect(internal.queuedPrompts).toHaveLength(1);
    const q2Item = internal.items.find((i) => i.kind === "tool" && i.data.toolCallId === "q2");
    expect(q2Item?.kind === "tool" && q2Item.data.status).toBe("pending");

    // Answer Q2 -> turn 3 resolves -> queued image prompt finally drains
    internal.editor.setText("C", 1);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    promptCalls[2]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();

    expect(promptCalls).toHaveLength(4);
    expect(promptCalls[3]!.blocks).toEqual([
      { type: "image", mimeType: "image/png", data: "AQID" },
      { type: "text", text: "queued img" },
    ]);
  });

  test("idle Esc dismisses pending ask_question, restores queued image prompt to editor, and allows sending images afterwards", async () => {
    const { internal, promptCalls, cancelledSessions } = createHarness({ queuedMessages: "queue" });
    const img: AttachedImage = {
      id: "img1",
      name: "shot.png",
      mimeType: "image/png",
      data: "AQID",
      size: 3,
      blobId: "b1",
    };

    internal.editor.setText("ask", 3);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.attachedImages.push(img);
    internal.editor.setText("after question", 14);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    internal.handleSessionUpdate("sess-1", {
      sessionUpdate: "tool_call",
      toolCallId: "q1",
      name: "ask_question",
      title: "Run ask_question",
      status: "pending",
    });
    promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(internal.busy).toBe(false);
    expect(internal.queuedPrompts).toHaveLength(1);

    // Idle Esc cancels the pending question on the server and restores queued items
    internal.handleKey(keyEvt("escape"));
    expect(cancelledSessions).toEqual(["sess-1"]);
    const q1Item = internal.items.find((i) => i.kind === "tool" && i.data.toolCallId === "q1");
    expect(q1Item?.kind === "tool" && q1Item.data.status).toBe("cancelled");
    expect(internal.queuedPrompts).toEqual([]);
    expect(internal.editor.text).toBe("after question");
    expect(internal.attachedImages.map((i) => i.id)).toEqual(["img1"]);
    expect(internal.toast?.text).toContain("Dismissed pending question");

    // Sending the restored image prompt directly now succeeds
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(promptCalls).toHaveLength(2);
    expect(promptCalls[1]!.blocks).toEqual([
      { type: "image", mimeType: "image/png", data: "AQID" },
      { type: "text", text: "after question" },
    ]);
  });

  test("recovers cleanly from -32602 pending-question media rejection for both queued and direct prompts", async () => {
    const mediaErr = () => new Error("Media attachments can't answer the agent's pending question; reply in text (-32602)");
    const img: AttachedImage = {
      id: "img1",
      name: "shot.png",
      mimeType: "image/png",
      data: "AQID",
      size: 3,
      blobId: "b1",
    };

    // Case A: Queued image prompt hits -32602 without prior ask_question tool event
    const hQueued = createHarness({ queuedMessages: "queue" });
    hQueued.internal.editor.setText("turn 1", 6);
    hQueued.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    hQueued.internal.attachedImages.push(img);
    hQueued.internal.editor.setText("queued shot", 11);
    hQueued.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    hQueued.promptCalls[0]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(hQueued.promptCalls).toHaveLength(2);

    hQueued.promptCalls[1]!.reject(mediaErr());
    await flushMicrotasks();

    // No error turn card or duplicate optimistic prompt remains, and entry is back at queue head
    expect(hQueued.internal.busy).toBe(false);
    expect(hQueued.internal.items.filter((i) => i.kind === "prompt")).toHaveLength(1);
    expect(hQueued.internal.items.some((i) => i.kind === "turn" && i.turn.reason === "error")).toBe(false);
    expect(hQueued.internal.queuedPrompts).toHaveLength(1);
    expect(hQueued.internal.queuedPrompts[0]!.images?.map((i) => i.id)).toEqual(["img1"]);
    expect(hQueued.internal.toast?.text).toContain("paused");

    // Answering in text clears serverPendingQuestion and drains the queued image prompt cleanly
    hQueued.internal.editor.setText("Yes", 3);
    hQueued.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    expect(hQueued.promptCalls).toHaveLength(3);
    expect(promptTextOf(hQueued.promptCalls[2]!)).toBe("Yes");
    hQueued.promptCalls[2]!.resolve({ stopReason: "end_turn" });
    await flushMicrotasks();
    expect(hQueued.promptCalls).toHaveLength(4);
    expect(hQueued.promptCalls[3]!.blocks).toEqual([
      { type: "image", mimeType: "image/png", data: "AQID" },
      { type: "text", text: "queued shot" },
    ]);

    // Case B: Direct image prompt hits -32602 without prior ask_question tool event
    const hDirect = createHarness({ queuedMessages: "queue" });
    hDirect.internal.attachedImages.push(img);
    hDirect.internal.editor.setText("direct shot", 11);
    hDirect.internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    hDirect.promptCalls[0]!.reject(mediaErr());
    await flushMicrotasks();

    expect(hDirect.internal.busy).toBe(false);
    expect(hDirect.internal.items.filter((i) => i.kind === "prompt")).toHaveLength(0);
    expect(hDirect.internal.items.some((i) => i.kind === "turn" && i.turn.reason === "error")).toBe(false);
    expect(hDirect.internal.queuedPrompts).toEqual([]);
    expect(hDirect.internal.editor.text).toBe("direct shot");
    expect(hDirect.internal.attachedImages.map((i) => i.id)).toEqual(["img1"]);
    expect(hDirect.internal.toast?.text).toContain("send text only");
  });

  test("does not blindly drain queued prompts after a non-end_turn error", async () => {
    const { internal, promptCalls } = createHarness({ queuedMessages: "queue" });

    internal.editor.setText("first", 5);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();
    internal.editor.setText("queued next", 11);
    internal.handleKey(keyEvt("enter"));
    await flushMicrotasks();

    promptCalls[0]!.reject(new Error("network failure"));
    await flushMicrotasks();

    expect(internal.busy).toBe(false);
    expect(promptCalls).toHaveLength(1);
    expect(internal.queuedPrompts.map((q) => q.text)).toEqual(["queued next"]);
  });
});
