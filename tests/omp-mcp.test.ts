import { expect, spyOn, test } from "bun:test";
import { diffChildren } from "../src/tsp/differ.ts";
import { AgyOmpApp } from "../src/app.ts";
import { loadMcpInventory } from "../src/acp/project-mcp.ts";
import type { AcpMcpServer, AcpToolCallData } from "../src/acp/types.ts";
import * as runtime from "../src/omp/runtime.ts";
import { readTool } from "../src/tools/read.ts";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { OmpTools, registeredTools } from "../src/acp/omp-tools.ts";
import { newSessionGuidance } from "../src/acp/conversation.ts";
import { ompCopyText, ompToolNode } from "../src/ui/omp-tools.ts";
import type { ToolBlock } from "../src/ui/transcript.ts";

async function call(url: string, id: number, name: string, args: Record<string, unknown>, _meta?: Record<string, string>) {
  const res = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args, _meta } }),
  });
  return JSON.parse(await res.text()).result;
}

function page(result: { content: { text: string }[] }) {
  return JSON.parse(result.content[0].text);
}

function read(url: string, path = "sample.ts") {
  return call(url, 1, "omp_read", { path, start: 2 });
}

function endpoint(servers: AcpMcpServer[] = []) {
  const server = servers.find(s => s.name === "omp");
  if (!server || !("url" in server)) throw new Error("Missing OMP endpoint");
  return server.url;
}

async function withWorkspace(run: (app: AgyOmpApp, cwd: string) => Promise<void>, sandbox?: boolean) {
  const cwd = await mkdtemp(join(tmpdir(), "agy-mcp-session-"));
  const env = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
  process.env.XDG_CONFIG_HOME = process.env.XDG_STATE_HOME = cwd;
  const app = new AgyOmpApp({ cwd, splash: false, sandbox });
  try {
    await writeFile(join(cwd, "sample.ts"), "// local\nconst price = 321;\n");
    app["scheduleRender"] = () => {};
    app["connecting"] = false;
    app["settings"].ompTools = true;
    app["settings"].ompFind = false;
    app["refreshMcpInventory"] = () => loadMcpInventory({ cwd, homeDir: cwd, agySettings: {}, env: {} });
    const client = app["acp"];
    client.getMcpCapabilities = () => ({ http: true });
    client.newSession = async () => ({ sessionId: "original" });
    await app["startNewSession"]();
    await run(app, cwd);
  } finally {
    app["disposed"] = true;
    app["ompServer"]?.dispose();
    app["askServer"].dispose();
    clearTimeout(app["toastTimer"] ?? undefined);
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(cwd, { recursive: true, force: true });
  }
}

test("Todo alone is eager, renders live phases, and resumes from the last acknowledged snapshot", async () => {
  await withWorkspace(async app => {
    app["settings"].ompTools = false;
    app["settings"].ompTodo = true;
    await app["startNewSession"]();
    const server = app["ompServer"]!;
    const descriptor = server.start();
    const tools = registeredTools([descriptor]);
    const caps = { _meta: { antigravity: { systemPrompt: { append: true } } } };
    const meta = newSessionGuidance(caps, undefined, false, tools)._meta?.antigravity;
    expect(meta).toMatchObject({ eagerMcpServers: ["omp"] });
    expect(meta?.systemPrompt?.append).toMatch(/omp_todo.*instead of update_steps/);
    expect(meta?.systemPrompt?.append).not.toContain("read-only MCP");
    server.beginTurn();
    const result = await call(descriptor.url, 1, "omp_todo", { op: "init", list: [
      { phase: "Build", items: ["Compile"] }, { phase: "Check", items: ["Verify"] },
    ] });
    const send = (id: string, rawOutput: unknown) => {
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call", toolCallId: id, title: "Run mcp_omp_omp_todo", status: "in_progress",
      });
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call_update", toolCallId: id, status: "completed", rawOutput,
      });
    };
    send("init", result);
    const child = await call(descriptor.url, 2, "omp_todo", { op: "drop" }, {
      "antigravity.google/conversation_id": "child", "antigravity.google/root_conversation_id": "original",
    });
    expect(child.isError).toBeTrue();
    const done = await call(descriptor.url, 3, "omp_todo", { op: "done", task: "Compile" });
    send("done", done);
    app["handleSessionUpdate"]("original", { sessionUpdate: "plan", entries: [] });
    app["handleSessionUpdate"]("original", {
      sessionUpdate: "tool_call", toolCallId: "fallback", name: "update_steps",
      status: "completed", rawInput: { steps: [{ title: "Wrong", status: "done" }] },
    });
    const { main, dock } = app["buildRegions"]();
    const cards = main.c?.filter(n => n.p?.role === "omp.tool.todo");
    expect(cards).toHaveLength(1);
    expect(cards?.[0]?.p?.target).toBe("1/2");
    const phases = [
      { title: "Build", items: [{ text: "Compile", status: "done" }] },
      { title: "Check", items: [{ text: "Verify", status: "active" }] },
    ];
    expect(cards?.[0]?.c?.[0]?.p?.phases).toMatchObject(phases);
    expect(dock.c?.find(n => n.id === "dock.activity")?.c?.find(n => n.k === "checklist")?.p?.phases).toMatchObject(phases);
    const usage = () => app["buildUsagePanelData"]().session?.tools;
    expect(usage()).toMatchObject([{ name: "omp_todo", completed: 2 }]);
    await app["startNewSession"]();
    expect(usage()).toBeUndefined();
    const fresh = app["ompServer"]!;
    fresh.beginTurn(app["todoEntries"]);
    expect(page(await call(fresh.start().url, 4, "omp_todo", { op: "view" })).entries).toEqual([]);
    app["handleSessionUpdate"]("original", {
      sessionUpdate: "tool_call", toolCallId: "replay", title: "MCP Tool omp_todo", status: "completed",
      content: [{ type: "content", content: done.content[0] }],
    });
    expect(usage()).toEqual([{
      name: "omp_todo", completed: 1, failed: 0, stopped: 0, bytes: Buffer.byteLength(done.content[0].text),
    }]);
    send("replay", done);
    expect(usage()).toMatchObject([{ name: "omp_todo", completed: 1 }]);
    app["finishPlan"]();
    fresh.beginTurn(app["todoEntries"]);
    const continued = await call(fresh.start().url, 5, "omp_todo", { op: "done", task: "Verify" });
    expect(page(continued).entries).toMatchObject([{ status: "completed" }, { status: "completed" }]);
    app["handleSessionUpdate"]("original", { sessionUpdate: "plan", entries: [{ content: "Native", priority: "low", status: "pending" }] });
    expect(app["latestPlanEntries"][0]?.content).toBe("Native");
    app["updateOmpPrefs"]({ ompTodo: false });
    expect((await call(fresh.start().url, 6, "omp_todo", { op: "view" })).isError).toBeTrue();
  });
});

test("successful Todo approvals become one live checklist; a denied call cannot replace it across turns", async () => {
  await withWorkspace(async app => {
    app["settings"].ompTodo = true;
    await app["startNewSession"]();
    const server = app["ompServer"]!;
    const { url } = server.start();
    const invoke = async (id: number, rawInput: Record<string, unknown>, approve = true) => {
      const toolCallId = `progress-${id}`;
      const toolCall = { name: "mcp_omp_omp_todo", toolCallId, rawInput };
      app["handleSessionUpdate"]("original", { ...toolCall, sessionUpdate: "tool_call", status: "in_progress" });
      const permission = app["handlePermissionRequest"]({
        sessionId: "original", toolCall, options: [
          { optionId: "once", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      });
      if (app["pendingPermission"]) {
        const card = app["buildRegions"]().main.c?.find(n => n.id === `main.tool:${toolCallId}`);
        expect(card?.p?.status).toBe("ask");
        if (approve) app["resolvePermission"]("option", "once");
        else app["resolvePermission"]("deny");
      }
      expect(await permission).toMatchObject({ outcome: "selected", optionId: approve ? "once" : "deny" });
      if (approve) app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call_update", toolCallId, status: "in_progress",
      });
      const rawOutput = approve ? await call(url, id, "omp_todo", rawInput) : { isError: true };
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call_update", toolCallId, status: approve ? "completed" : "failed", rawOutput,
      });
    };
    const cards = () => app["buildRegions"]().main.c?.filter(n => n.p?.role === "omp.tool.todo");
    const duringTurn = async (prompt: string, run: () => Promise<void>) => {
      const wait = Promise.withResolvers<{ stopReason: "end_turn" }>();
      app["acp"].prompt = () => wait.promise;
      const turn = app["executeTurn"](prompt);
      try {
        await run();
      } finally {
        wait.resolve({ stopReason: "end_turn" });
        await turn;
      }
    };
    await duringTurn("Inspect and check", async () => {
      await invoke(1, { op: "init", items: ["Inspect", "Check"] });
      expect(cards()?.[0]?.p?.target).toBe("0/2");
      await invoke(2, { op: "done", task: "Inspect" });
      expect(cards()?.map(n => n.p?.target)).toEqual(["1/2"]);
      const { main, dock } = app["buildRegions"]();
      expect(main.c?.some(n => n.p?.role === "omp.tool.mcp")).toBeFalse();
      expect(dock.c?.find(n => n.id === "dock.activity")?.c?.find(n => n.k === "checklist")?.p?.phases)
        .toMatchObject([{ items: [{ text: "Inspect", status: "done" }, { text: "Check", status: "active" }] }]);
      await invoke(3, { op: "drop" }, false);
      expect(cards()?.map(n => n.p?.target)).toEqual(["1/2"]);
      expect(app["toolsByCallId"].get("progress-3")?.approved).toBe("denied");
      expect(app["request"]?.runningTool()).toBeUndefined();
    });
    await app["selectMode"]("yolo", false);
    await duringTurn("Continue", async () => {
      await invoke(4, { op: "done", task: "Check" });
      expect(cards()?.at(-1)?.p).toMatchObject({ status: "done", target: "2/2" });
      expect(app["pendingPermission"]).toBeNull();
    });
    expect(app["buildUsagePanelData"]().session?.turns.map(turn => turn.tools)).toEqual([3, 1]);
    const usage = app["buildUsagePanelData"]().session?.tools;
    expect(usage).toMatchObject([{ name: "omp_todo", completed: 3, failed: 0, stopped: 1 }]);
    expect(usage?.[0]?.bytes).toBeGreaterThan(0);
    expect(usage?.[0]?.elapsedMs).toBeGreaterThanOrEqual(0);
    app["openContextPanel"]();
    expect(app["overlay"]).toMatchObject({ type: "context", data: { toolCount: 4 } });
    await duringTurn("Direct checklist", async () => {
      const rawOutput = await call(url, 5, "omp_todo", { op: "view" });
      for (let i = 0; i < 2; i++) app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call", toolCallId: "direct", name: "mcp_omp_omp_todo", status: "completed", rawOutput,
      });
    });
    expect(app["buildUsagePanelData"]().session?.turns.map(turn => turn.tools)).toEqual([3, 1, 1]);
    expect(app["buildUsagePanelData"]().session?.tools).toMatchObject([{ name: "omp_todo", completed: 4, stopped: 1 }]);
  });
});

async function draftWorkspace(app: AgyOmpApp) {
  const client = app["acp"];
  client.getInitializeResult = () => ({
    protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } },
  });
  app["settings"].ompTools = false;
  app["settings"].ompWrite = app["settings"].ompEdit = true;
  await app["startNewSession"]();
  const server = app["ompServer"]!;
  const url = endpoint([server.start()]);
  const message = (text: string) => app["handleSessionUpdate"]("original", {
    sessionUpdate: "agent_message_chunk", content: { type: "text", text },
  });
  const emit = (id: string, kind: "write" | "edit", rawInput: object) => {
    const toolCall = { toolCallId: id, name: `mcp_omp_omp_${kind}`, rawInput };
    app["handleSessionUpdate"]("original", { ...toolCall, status: "in_progress", sessionUpdate: "tool_call" });
    return () => app["handlePermissionRequest"]({
      sessionId: "original", toolCall, options: [
        { optionId: "always", name: "Always", kind: "allow_always" },
        { optionId: "once", name: "Once", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
  };
  return { server, url, emit, message };
}

test("inline approval updates the mounted edit preview and routes decisions to the bound call", async () => {
  await withWorkspace(async (app, cwd) => {
    const { server, message, emit, url } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    const args = { ticket: server.beginDraft()!, paths: ["sample.ts"] };
    const { ticket } = args;
    message(`<<<EDIT ${ticket} sample.ts>>>\nconst price = 321;\n<<<WITH ${ticket}>>>\nconst price = 42;\n<<<END ${ticket}>>>`);
    const card = () => app["buildRegions"]().main.c!.find(n => n.p?.role === "omp.tool.edit")!;
    const preview = card();
    expect(preview.p?.status).toBe("running");
    const ask = emit("submit", "edit", args);
    const bound = card();
    let revealed = "";
    app["tsp"].reveal = id => { revealed = id; };
    const decision = ask();
    await Promise.resolve();
    const review = card();
    expect(revealed).toBe(preview.id);
    expect(review.p).toMatchObject({ status: "ask", key: preview.p?.key, collapsed: false });
    expect(review.c![1]?.p?.hunks).toMatchObject([{ lines: ["-const price = 321;", "+const price = 42;"] }]);
    const ops = [...diffChildren("main", [preview], [bound]), ...diffChildren("main", [bound], [review])];
    expect(ops.some(([op]) => op === "add" || op === "del")).toBeFalse();

    app["handleTspEvent"]({ ev: "action", act: "deny", id: "main.tool:unrelated" });
    expect(app["pendingPermission"]?.toolCallId).toBe("submit");
    app["handleTspEvent"]({ ev: "action", act: "deny", id: preview.id });
    expect(app["pendingPermission"]).toBeNull();
    expect(await decision).toEqual({ outcome: "selected", optionId: "deny" });
    expect((await call(url, 1, "omp_edit", args)).isError).toBeTrue();
    expect(await readFile(join(cwd, "sample.ts"), "utf8")).toBe("// local\nconst price = 321;\n");
  });
});

test("a streamed edit survives local Todo done/start, still requires approval, and replays without raw frames", async () => {
  await withWorkspace(async (app, cwd) => {
    app["settings"].ompTodo = true;
    const { server, url, message, emit } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    const ticket = server.beginDraft()!;
    const entries = ["Inspect", "Edit"];
    await call(url, 1, "omp_todo", { op: "init", items: entries });
    const path = "sample.ts";
    const args = { ticket, paths: [path] };
    const frame = `<<<EDIT ${ticket} ${path}>>>\nconst price = 321;\n<<<WITH ${ticket}>>>\nconst price = 42;\n<<<END ${ticket}>>>`;
    message(frame);
    const todo = async (id: number, op: string, task: string) => {
      const toolCallId = `todo-${id}`;
      const rawInput = { op, task };
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call", toolCallId, name: "mcp_omp_omp_todo", rawInput, status: "in_progress",
      });
      const rawOutput = await call(url, id, "omp_todo", rawInput);
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call_update", toolCallId, status: "completed", rawOutput,
      });
      return rawOutput;
    };
    await todo(2, "done", "Inspect");
    const snapshot = await todo(3, "start", "Edit");
    expect(app["latestPlanEntries"].map(e => e.status)).toEqual(["completed", "in_progress"]);
    const decision = emit("edit", "edit", args)();
    expect(app["pendingPermission"]?.overlay.detailCode?.text).toContain("-const price = 321;\n+const price = 42;");
    expect(await readFile(join(cwd, path), "utf8")).toBe("// local\nconst price = 321;\n");
    app["resolvePermission"]("option", "once");
    expect(await decision).toMatchObject({ outcome: "selected", optionId: "once" });
    expect(page(await call(url, 4, "omp_edit", args)).paths).toEqual([path]);
    expect(await readFile(join(cwd, path), "utf8")).toBe("// local\nconst price = 42;\n");
    expect((await call(url, 5, "omp_edit", args)).isError).toBeTrue();

    app["inFlightPrompts"].clear();
    await app["startNewSession"]();
    message(frame);
    app["handleSessionUpdate"]("original", {
      sessionUpdate: "tool_call", toolCallId: "history-todo", name: "mcp_omp_omp_todo", status: "completed", rawOutput: snapshot,
    });
    app["handleSessionUpdate"]("original", {
      sessionUpdate: "tool_call", toolCallId: "history-edit", name: "mcp_omp_omp_edit", status: "completed", rawInput: args,
    });
    expect(app["items"].some(item => item.kind === "reply" && item.text.includes("<<<EDIT"))).toBeFalse();
    expect(app["toolsByCallId"].get("history-edit")?.draft?.files[0]?.after).toBe("const price = 42;");
  });
});

test("only registered, enabled, explicitly named local Todo calls can interleave before binding", async () => {
  await withWorkspace(async (app, cwd) => {
    app["settings"].ompTodo = true;
    const { server, url, message, emit } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    for (const [id, tool] of [
      { title: "Run mcp_omp_omp_todo" },
      { name: "update_steps" },
      { name: "mcp_omp_omp_todo", rawInput: { server: "foreign" } },
      { name: "mcp_omp_omp_read" },
      { name: "mcp_omp_omp_todo", disabled: true },
    ].entries()) {
      server.beginTurn();
      const ticket = server.beginDraft()!;
      const args = { ticket, paths: ["new.ts"] };
      message(`<<<WRITE ${ticket} new.ts>>>\ntext\n<<<END ${ticket}>>>`);
      const { disabled, ...data } = tool;
      if (disabled) app["updateOmpPrefs"]({ ompTodo: false });
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call", toolCallId: `other-${id}`, status: "in_progress", ...data,
      });
      expect(await emit(`write-${id}`, "write", args)()).toEqual({ outcome: "cancelled" });
      const result = await call(url, id, "omp_write", args);
      expect(result.isError).toBeTrue();
      expect(result.content[0].text).toMatch(/interrupt/i);
      expect(app["toolsByCallId"].get(`write-${id}`)?.draft?.error).toMatch(/interrupt/i);
    }
    expect(await Bun.file(join(cwd, "new.ts")).exists()).toBeFalse();
  });
});

test("turning on an unregistered Todo cannot grant an exception, and a bound approval stays exclusive", async () => {
  await withWorkspace(async (app, cwd) => {
    for (const registered of [false, true]) {
      app["settings"].ompTodo = registered;
      const { server, url, message, emit } = await draftWorkspace(app);
      app["inFlightPrompts"].add(1);
      server.beginTurn();
      app["updateOmpPrefs"]({ ompTodo: true });
      const ticket = server.beginDraft()!;
      const args = { ticket, paths: ["new.ts"] };
      message(`<<<WRITE ${ticket} new.ts>>>\ntext\n<<<END ${ticket}>>>`);
      const request = () => emit("write", "write", args)();
      const waiting = registered ? request() : undefined;
      if (waiting) expect(app["pendingPermission"]?.hostKind).toBe("draft");
      app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call", toolCallId: "todo", name: "mcp_omp_omp_todo", status: "in_progress", rawInput: { op: "view" },
      });
      if (waiting) expect(await waiting).toMatchObject({ outcome: "selected", optionId: "deny" });
      else expect(await request()).toEqual({ outcome: "cancelled" });
      expect((await call(url, 1, "omp_write", args)).isError).toBeTrue();
      expect(await Bun.file(join(cwd, "new.ts")).exists()).toBeFalse();
      app["inFlightPrompts"].clear();
    }
  });
});

test("the streamed batch, review and committed bytes agree, and the next ticket permits a literal edit only once", async () => {
  await withWorkspace(async (app, cwd) => {
    const { server, url, emit, message } = await draftWorkspace(app);
    expect(registeredTools([server.start()])).toEqual(["omp_write", "omp_edit"]);
    const client = app["acp"];
    const wait = Promise.withResolvers<{ stopReason: "end_turn" }>();
    let wire = "";
    client.prompt = async (_, blocks) => {
      const block = blocks[0];
      if (block?.type === "text") wire = block.text ?? "";
      return wait.promise;
    };
    const turn = app["executeTurn"]("Create and edit files");
    const ticket = wire.match(/\[omp-draft:([0-9a-f]{12})\]$/)?.[1];
    expect(ticket).toBeDefined();
    const paths = ["nested/guide.md", "numbers.txt"];
    const args = { ticket, paths, crlf: [paths[1]], noFinalNewline: [paths[1]] };
    const md = "````md\n```ts\n\tconst n = 1;  \n```\n<<<END>>>\n<<<FILE extra.md>>>\n````";
    const frames = `<<<WRITE ${ticket} ${paths[0]}>>>\n${md}\n<<<END ${ticket}>>>\n<<<WRITE ${ticket} ${paths[1]}>>>\none\ntwo\n<<<END ${ticket}>>>`;
    message("Starting.\n<<<W");
    message(frames.slice(4, 60));
    expect(app["draftPreview"]?.data.draft?.files[0]?.after).toContain("```ts");
    expect(app["items"].filter(i => i.kind === "reply").map(i => i.text)).toEqual(["Starting.\n"]);
    message(frames.slice(60));
    const permission = emit("write", "write", { ...args, toolSummary: "test" })();
    expect(app["draftPreview"]).toBeUndefined();
    const pending = app["pendingPermission"];
    expect(pending?.options.map(o => o.kind)).toEqual(["allow_once", "reject_once"]);
    const review = pending?.overlay.detailCode?.text;
    expect(review).toContain("nested/guide.md");
    expect(review).toContain("numbers.txt");
    expect(review).toContain("CRLF");
    expect(review).toContain("finalNewline=false");
    expect(review).not.toContain(ticket!);
    expect(await Bun.file(join(cwd, paths[1]!)).exists()).toBeFalse();
    app["resolvePermission"]("option", "once");
    expect(await permission).toEqual({ outcome: "selected", optionId: "once" });
    const result = page(await call(url, 1, "omp_write", args));
    expect(result.paths).toEqual(paths);
    expect(result).not.toHaveProperty("resolvedPaths");
    expect(result.nextTicket).not.toBe(ticket);
    expect(await readFile(join(cwd, paths[0]!), "utf8")).toBe(md + "\n");
    expect(await readFile(join(cwd, paths[1]!), "utf8")).toBe("one\r\ntwo");
    expect(await Bun.file(join(cwd, "extra.md")).exists()).toBeFalse();
    app["handleSessionUpdate"]("original", { sessionUpdate: "tool_call_update", toolCallId: "write", status: "completed" });
    let copied = "";
    app["tsp"].copyToClipboard = text => { copied = text; };
    const saved = app["buildRegions"]().main.c!.find(n => n.p?.role === "omp.tool.write")!;
    app["handleTspEvent"]({ ev: "action", act: "copy", id: saved.id });
    expect(copied).toBe(review!);
    const next = result.nextTicket;
    const edit = { ticket: next, paths: ["numbers.txt"] };
    message(`<<<EDIT ${next} numbers.txt>>>\ntwo\n<<<WITH ${next}>>>\nsecond\n<<<END ${next}>>>`);
    expect(app["draftPreview"]?.data.draft?.files[0]?.before).toBe("two");
    emit("edit", "edit", edit);
    await app["selectMode"]("yolo", false);
    expect(page(await call(url, 2, "omp_edit", edit)).paths).toEqual(edit.paths);
    expect(app["pendingPermission"]).toBeNull();
    expect(await readFile(join(cwd, "numbers.txt"), "utf8")).toBe("one\r\nsecond");
    expect((await call(url, 3, "omp_edit", edit)).isError).toBeTrue();
    app["handleSessionUpdate"]("original", { sessionUpdate: "tool_call_update", toolCallId: "edit", status: "completed" });
    message("Done.");
    wait.resolve({ stopReason: "end_turn" });
    await turn;
    expect(app["items"].filter(i => i.kind === "reply").at(-1)?.text).toBe("Done.");
    expect(app["items"].filter(i => i.kind === "tool" && i.data.draft)).toHaveLength(2);
  });
});

async function withExternalDraft(run: (app: AgyOmpApp, cwd: string, path: string) => Promise<void>) {
  await withWorkspace(async (app, cwd) => {
    const outside = await mkdtemp(join(await realpath(tmpdir()), "agy-outside-"));
    try {
      await run(app, cwd, join(outside, "notes.txt"));
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
}

// Run home-relative drafts in a child so concurrent tests never see a temporary HOME.
function homeDraftTest(name: string, run: (app: AgyOmpApp, cwd: string, path: string) => Promise<void>) {
  test(name, async () => {
    const home = process.env.AGY_TEST_DRAFT_HOME;
    if (home) {
      expect(homedir()).toBe(home);
      return withWorkspace((app, cwd) => run(app, cwd, join(home, "notes.txt")));
    }
    const outside = await mkdtemp(join(await realpath(tmpdir()), "agy-draft-home-"));
    try {
      const child = Bun.spawnSync([process.execPath, "test", import.meta.path, "-t", name], {
        env: { ...process.env, HOME: outside, USERPROFILE: outside, AGY_TEST_DRAFT_HOME: outside },
      });
      if (child.exitCode !== 0) throw new Error(child.stdout.toString() + child.stderr.toString());
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
}

homeDraftTest("an external write and edit each need a fresh decision, with full paths inline and in the modal",
  async (app, cwd, path) => {
    const { server, message, emit, url } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    const ticket = server.beginDraft()!;
    const write = { ticket, paths: ["local.txt", "~/notes.txt"] };
    message(write.paths.map(p => `<<<WRITE ${ticket} ${p}>>>\nfirst\n<<<END ${ticket}>>>`).join("\n"));
    const decision = emit("write", "write", write)();
    const warning = app["t"]("draft.reviewExternal");
    const card = app["buildRegions"]().main.c!.find(node => node.p?.role === "omp.tool.write")!;
    expect(card.p).toMatchObject({ status: "ask", ask: { text: warning, always: false } });
    expect(card.c?.[2]?.p?.spans).toContainEqual({ t: path, s: "path" });
    expect(app["pendingPermission"]?.options.map(o => o.kind)).toEqual(["allow_once", "reject_once"]);
    expect(await Bun.file(path).exists()).toBeFalse();
    app["resolvePermission"]("option", "once");
    expect(await decision).toEqual({ outcome: "selected", optionId: "once" });
    const receipt = page(await call(url, 1, "omp_write", write));
    expect(receipt.paths).toEqual(write.paths);
    expect(receipt.resolvedPaths).toEqual(["local.txt", path]);
    expect(await readFile(join(cwd, "local.txt"), "utf8")).toBe("first\n");
    expect(await readFile(path, "utf8")).toBe("first\n");
    app["handleSessionUpdate"]("original", { sessionUpdate: "tool_call_update", toolCallId: "write", status: "completed" });

    // With no upstream permission request, the host must still review the new ticket.
    app["settings"].permissionStyle = "modal";
    const edit = { ticket: receipt.nextTicket, paths: ["~/notes.txt"] };
    message(`<<<EDIT ${edit.ticket} ${edit.paths[0]}>>>\nfirst\n<<<WITH ${edit.ticket}>>>\nsecond\n<<<END ${edit.ticket}>>>`);
    emit("edit", "edit", edit);
    const ready = Promise.withResolvers<void>();
    app["scheduleRender"] = () => { if (app["pendingPermission"]) ready.resolve(); };
    const result = call(url, 2, "omp_edit", edit);
    await Promise.race([ready.promise, result]);
    const modal = JSON.stringify(app["buildRegions"]().layer);
    expect(modal).toContain(warning);
    expect(modal).toContain(JSON.stringify(path).slice(1, -1));
    expect(await readFile(path, "utf8")).toBe("first\n");
    app["resolvePermission"]("option", "once");
    expect(page(await result)).toMatchObject({ paths: edit.paths, resolvedPaths: [path] });
    expect(await readFile(path, "utf8")).toBe("second\n");
    expect((await call(url, 3, "omp_edit", edit)).isError).toBeTrue();
  });

homeDraftTest("denying or cancelling an external batch leaves both targets untouched",
  async (app, cwd, path) => {
    const { server, message, emit, url } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    app["acp"].cancel = () => {};
    for (const [id, reason] of ["deny", "cancel"].entries()) {
      server.beginTurn();
      const ticket = server.beginDraft()!;
      const args = { ticket, paths: ["local.txt", "~/notes.txt"] };
      message(args.paths.map(p => `<<<WRITE ${ticket} ${p}>>>\ntext\n<<<END ${ticket}>>>`).join("\n"));
      const decision = emit(reason, "write", args)();
      expect(app["pendingPermission"]?.overlay.title).toBe(app["t"]("draft.reviewExternal"));
      if (reason === "deny") app["resolvePermission"]("deny");
      else app["cancelTurn"]();
      expect(await decision).toEqual({ outcome: "selected", optionId: "deny" });
      const result = await call(url, id, "omp_write", args);
      expect(result.isError).toBeTrue();
      expect(JSON.stringify(result)).not.toContain("resolvedPaths");
      expect(result.content[0].text).not.toContain(path);
      expect(await Bun.file(join(cwd, "local.txt")).exists()).toBeFalse();
      expect(await Bun.file(path).exists()).toBeFalse();
    }
  });

test("switching to YOLO approves the pending external write and auto-approves a subsequent host edit", async () => {
  await withExternalDraft(async (app, _cwd, path) => {
    const { server, message, emit, url } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    const ticket = server.beginDraft()!;
    const args = { ticket, paths: [path] };
    message(`<<<WRITE ${ticket} ${path}>>>\nfirst\n<<<END ${ticket}>>>`);
    const decision = emit("write", "write", args)();
    expect(app["pendingPermission"]?.hostKind).toBe("draft");
    await app["selectMode"]("yolo", false);
    expect(app["pendingPermission"]).toBeNull();
    expect(await decision).toEqual({ outcome: "selected", optionId: "once" });
    const receipt = page(await call(url, 1, "omp_write", args));
    expect(await readFile(path, "utf8")).toBe("first\n");
    app["handleSessionUpdate"]("original", { sessionUpdate: "tool_call_update", toolCallId: "write", status: "completed" });
    const edit = { ticket: receipt.nextTicket, paths: [path] };
    message(`<<<EDIT ${edit.ticket} ${path}>>>\nfirst\n<<<WITH ${edit.ticket}>>>\nsecond\n<<<END ${edit.ticket}>>>`);
    emit("edit", "edit", edit);
    expect(page(await call(url, 2, "omp_edit", edit)).paths).toEqual(edit.paths);
    expect(await readFile(path, "utf8")).toBe("second\n");
    expect(app["pendingPermission"]).toBeNull();
  });
});

test("draft denial, disabled settings, plan mode and cancellation revoke the entire batch", async () => {
  await withWorkspace(async (app, cwd) => {
    const { server, url, emit, message } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    app["acp"].cancel = () => {};
    for (const [id, reason] of ["denied", "plan", "cancel", "tampered", "disabled"].entries()) {
      app["turnCancelled"] = false;
      server.beginTurn();
      const ticket = server.beginDraft();
      const args = { ticket, paths: ["untouched.ts"] };
      message(`<<<WRITE ${ticket} untouched.ts>>>\ncontent\n<<<END ${ticket}>>>`);
      const decision = emit(reason, "write", args)();
      expect(app["pendingPermission"]?.hostKind).toBe("draft");
      if (reason === "plan") await app["selectMode"]("plan", false);
      else if (reason === "cancel") app["cancelTurn"]();
      else if (reason === "disabled") app["updateOmpPrefs"]({ ompWrite: false });
      else if (reason === "tampered") app["handleSessionUpdate"]("original", {
        sessionUpdate: "tool_call_update", toolCallId: reason, rawInput: { ticket, paths: ["substitute.ts"] },
      });
      else app["resolvePermission"]("deny");
      expect(await decision).toEqual({ outcome: "selected", optionId: "deny" });
      expect((await call(url, id, "omp_write", args)).isError).toBeTrue();
      expect(await Bun.file(join(cwd, "untouched.ts")).exists()).toBeFalse();
      if (reason === "plan") await app["selectMode"]("default", false);
    }
  });
});

test("only disabling the active draft kind discards its preview and revokes its ticket", async () => {
  await withWorkspace(async (app, cwd) => {
    const { server, message, emit, url } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    const ticket = server.beginDraft()!;
    message(`<<<WRITE ${ticket} pending.txt>>>\npartial`);
    const preview = app["draftPreview"]!.data;
    app["updateOmpPrefs"]({ ompEdit: false });
    message(` text\n<<<END ${ticket}>>>`);
    expect(preview.draft?.files[0]?.after).toBe("partial text");
    app["updateOmpPrefs"]({ ompWrite: false });
    expect(preview.status).toBe("cancelled");
    expect(preview.draft?.live).toBeFalse();
    app["updateOmpPrefs"]({ ompWrite: true });
    const args = { ticket, paths: ["pending.txt"] };
    expect(await emit("late", "write", args)()).toEqual({ outcome: "cancelled" });
    expect((await call(url, 1, "omp_write", args)).isError).toBeTrue();
    expect(await Bun.file(join(cwd, "pending.txt")).exists()).toBeFalse();
  });
});

test("ending a turn flushes a partial ordinary header; disposal cancels an unbound preview", async () => {
  await withWorkspace(async app => {
    const { server, message } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    server.beginDraft();
    message("Example:\n<<<W");
    server.cancelTurn();
    expect(app["items"].filter(i => i.kind === "reply").at(-1)?.text).toBe("Example:\n<<<W");
    server.beginTurn();
    message(`<<<WRITE ${server.beginDraft()} unused.txt>>>\nexample`);
    const preview = app["draftPreview"]!.data;
    server.dispose();
    expect(preview.status).toBe("cancelled");
    expect(preview.draft?.live).toBeFalse();
  });
});

test("large source stays on the streamed path, not in the MCP request, result, or normal reply", async () => {
  await withWorkspace(async (app, cwd) => {
    const { server, url, message, emit } = await draftWorkspace(app);
    app["inFlightPrompts"].add(1);
    server.beginTurn();
    const ticket = server.beginDraft()!;
    const args = { ticket, paths: ["routes.ts"] };
    const source = Array.from({ length: 4096 }, (_, i) =>
      `export const route${i} = "/api/v1/reports/${i}/summary" as const;`,
    ).join("\n");
    const frame = `<<<WRITE ${ticket} routes.ts>>>\n${source}\n<<<END ${ticket}>>>`;
    for (let i = 0; i < frame.length; i += 4093) message(frame.slice(i, i + 4093));
    emit("routes", "write", args);
    const ready = Promise.withResolvers<void>();
    app["scheduleRender"] = () => { if (app["pendingPermission"]) ready.resolve(); };
    const result = call(url, 1, "omp_write", args);
    await ready.promise;
    expect(app["pendingPermission"]?.overlay.detailCode?.text).toContain("+export const route4095 ");
    expect(app["items"].some(item => item.kind === "reply")).toBeFalse();
    app["resolvePermission"]("option", "once");
    const receipt = await result;
    expect(page(receipt).paths).toEqual(args.paths);
    expect(JSON.stringify(receipt)).not.toContain("route4095");
    expect(await readFile(join(cwd, "routes.ts"), "utf8")).toBe(source + "\n");
  });
});

test("history reconstructs an inert preview without leaking chunked tickets into prompts", async () => {
  await withWorkspace(async (app, cwd) => {
    const { message, url } = await draftWorkspace(app);
    const ticket = "123456abcdef";
    const rawInput = { ticket, paths: ["history.txt"] };
    for (const text of ["Create this file\n\n[omp-", `draft:${ticket}]`]) {
      app["handleSessionUpdate"]("original", { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    }
    message(`<<<WRITE ${ticket} history.txt>>>\nold\n<<<END ${ticket}>>>`);
    app["handleSessionUpdate"]("original", {
      sessionUpdate: "tool_call", toolCallId: "old", name: "mcp_omp_omp_write", status: "completed", rawInput,
    });
    expect(app["items"].filter(i => i.kind === "prompt").at(-1)?.text).toBe("Create this file");
    expect(app["items"].some(i => i.kind === "reply")).toBeFalse();
    expect(app["toolsByCallId"].get("old")?.draft?.files[0]?.after).toBe("old\n");
    expect((await call(url, 1, "omp_write", rawInput)).isError).toBeTrue();
    expect(await Bun.file(join(cwd, "history.txt")).exists()).toBeFalse();
  });
});

test("no host file tools or draft ticket under explicit terminal sandbox", async () => {
  await withWorkspace(async app => {
    const client = app["acp"];
    client.getInitializeResult = () => ({
      protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } },
    });
    app["settings"].ompWrite = app["settings"].ompEdit = true;
    await app["startNewSession"]();
    const server = app["ompServer"]!;
    expect(server.beginDraft()).toBeUndefined();
    expect(registeredTools([server.start()])).not.toContain("omp_write");
    expect(registeredTools([server.start()])).not.toContain("omp_edit");
  }, true);
});

async function bashWorkspace(app: AgyOmpApp) {
  app["settings"].ompTools = false;
  app["settings"].ompBash = true;
  await app["startNewSession"]();
  const server = app["ompServer"]!;
  const { url } = server.start();
  app["inFlightPrompts"].add(1);
  server.beginTurn();
  const start = (id: string, input: Record<string, unknown>) => {
    const toolCall = { toolCallId: id, name: "mcp_omp_omp_bash", rawInput: input };
    app["handleSessionUpdate"]("original", { sessionUpdate: "tool_call", ...toolCall, status: "in_progress" });
    return toolCall;
  };
  const request = (toolCall: AcpToolCallData) => app["handlePermissionRequest"]({
    sessionId: "original", toolCall, options: [
      { optionId: "always", name: "Always", kind: "allow_always" },
      { optionId: "once", name: "Allow", kind: "allow_once" },
    ],
  });
  const allow = async (toolCall: AcpToolCallData) => {
    const decision = request(toolCall);
    expect(app["pendingPermission"]?.options.map(o => o.kind)).toEqual(["allow_once"]);
    app["resolvePermission"]("option", "once");
    expect(await decision).toMatchObject({ outcome: "selected", optionId: "once" });
  };
  return { server, url, start, request, allow };
}

const bashTest = test.skipIf(process.platform === "win32");
bashTest("Bash page permission cannot authorize a different tool, payload, session or command", async () => {
  await withWorkspace(async app => {
    const { server, url, start, request, allow } = await bashWorkspace(app);
    const args = { command: "printf '%10000s' x" };
    await allow(start("source", args));
    const { next } = page(await call(url, 1, "omp_bash", args));
    expect(next.cursor).toBeString();
    const read = start("page", next);
    const cancelled = { outcome: "cancelled" } as const;
    expect(await request({ ...read, name: "mcp_foreign_omp_bash" })).toEqual(cancelled);
    expect(await request({ ...read, rawInput: { ...next, command: "printf injected" } })).toEqual(cancelled);
    expect(await request({ ...read, rawInput: { ...next, server: "foreign" } })).toEqual(cancelled);
    expect(await app["handlePermissionRequest"]({
      sessionId: "other", toolCall: read, options: [{ optionId: "once", name: "Allow", kind: "allow_once" }],
    })).toEqual(cancelled);

    const command = start("command", { command: "printf gated" });
    expect(await request({ ...command, rawInput: next })).toEqual(cancelled);
    const decision = request(command);
    expect(app["pendingPermission"]?.hostKind).toBe("bash");
    expect(await request(read)).toEqual(cancelled);
    app["resolvePermission"]("deny");
    expect(await decision).toEqual(cancelled);
    expect((await call(url, 2, "omp_bash", command.rawInput)).isError).toBeTrue();
    server.beginTurn();
    expect(await request(read)).toEqual(cancelled);
  });
});

bashTest("YOLO approves matched Bash calls once with or without an upstream prompt, then restores manual approval", async () => {
  await withWorkspace(async app => {
    const { url, start, request } = await bashWorkspace(app);
    const input = { command: "printf local" };
    const waiting = request(start("waiting", input));
    expect(app["pendingPermission"]?.hostKind).toBe("bash");
    await app["selectMode"]("yolo", false);
    expect(await waiting).toEqual({ outcome: "selected", optionId: "once" });
    expect(page(await call(url, 1, "omp_bash", input))).toMatchObject({ output: "local", exitCode: 0 });

    const approved = request(start("via-acp", input));
    expect(app["pendingPermission"]).toBeNull();
    expect(await approved).toEqual({ outcome: "selected", optionId: "once" });
    expect((await call(url, 2, "omp_bash", { ...input, background: true })).isError).toBeTrue();
    expect(page(await call(url, 3, "omp_bash", input))).toMatchObject({ output: "local" });
    expect((await call(url, 4, "omp_bash", input)).isError).toBeTrue();

    const background = { ...input, background: true };
    start("local-only", background);
    expect(page(await call(url, 5, "omp_bash", background))).toMatchObject({ jobId: "local-only" });
    expect(app["pendingPermission"]).toBeNull();
    await app["ompServer"]!.bash!.drain();

    await app["selectMode"]("default", false);
    const manual = request(start("manual", input));
    expect(app["pendingPermission"]?.hostKind).toBe("bash");
    app["resolvePermission"]("deny");
    expect(await manual).toEqual({ outcome: "cancelled" });
    expect((await call(url, 6, "omp_bash", input)).isError).toBeTrue();
  });
});

bashTest("a failed switch to YOLO leaves host commands gated", async () => {
  await withWorkspace(async app => {
    const { start, request } = await bashWorkspace(app);
    app["modes"] = { currentModeId: "default", availableModes: [{ id: "auto", name: "Auto" }] };
    app["acp"].setMode = async () => { throw new Error("Mode rejected"); };
    await expect(app["selectMode"]("yolo", false)).rejects.toThrow("Mode rejected");
    const decision = request(start("manual", { command: "printf manual" }));
    expect(app["pendingPermission"]?.hostKind).toBe("bash");
    app["resolvePermission"]("deny");
    expect(await decision).toEqual({ outcome: "cancelled" });
  });
});

bashTest("host commands require a matching live call and one grant per command", async () => {
  await withWorkspace(async (app, cwd) => {
    expect(registeredTools([app["ompServer"]!.start()])).not.toContain("omp_bash");
    const { server, url, start, allow } = await bashWorkspace(app);
    expect(registeredTools([server.start()])).toEqual(["omp_bash"]);
    const input = { command: "printf X >> approved; printf result" };
    expect((await call(url, 1, "omp_bash", input)).isError).toBeTrue();
    const tool = start("grant", input);
    await allow(tool);
    for (const change of [{ command: "printf tampered >> approved" }, { background: true }, { timeout: 999 }]) {
      expect((await call(url, 1, "omp_bash", { ...input, ...change })).isError).toBeTrue();
    }
    expect(page(await call(url, 1, "omp_bash", input))).toMatchObject({ output: "result", exitCode: 0 });
    expect((await call(url, 2, "omp_bash", input)).isError).toBeTrue();
    start("fallback", input);
    const ready = Promise.withResolvers<void>();
    app["scheduleRender"] = () => { if (app["pendingPermission"]) ready.resolve(); };
    const waiting = call(url, 3, "omp_bash", input);
    await ready.promise;
    expect(app["pendingPermission"]?.overlay.detailCode?.text).toBe(input.command);
    app["resolvePermission"]("deny");
    expect((await waiting).isError).toBeTrue();
    expect(await readFile(join(cwd, "approved"), "utf8")).toBe("X");
    await allow(start("stale", input));
    server.beginTurn();
    expect((await call(url, 4, "omp_bash", input)).isError).toBeTrue();
  });
});

bashTest("Bash cursors fill only the omitted middle without another grant or execution", async () => {
  await withWorkspace(async (app, cwd) => {
    const { url, start, allow, request } = await bashWorkspace(app);
    const marker = "\n[... middle omitted ...]\n";
    const input = { command: `printf X >> runs; printf '\\033[31m𝄞start\\033[0m${marker}'; printf '%9000s' x; printf '\\nghp_123456789012345678901234\\n'; printf '%9000s' y; printf '${marker}界END'; exit 7` };
    await allow(start("run", input));
    const result = await call(url, 1, "omp_bash", input);
    expect(result.isError).toBeTrue();
    const snapshot = page(result);
    expect(snapshot).toMatchObject({ status: "failed", exitCode: 7, truncated: true });
    const { start: from, end } = snapshot.omitted;
    expect(snapshot.output.slice(from, end)).toBe(marker);
    const head = snapshot.output.slice(0, from);
    const tail = snapshot.output.slice(end);
    expect(head).toStartWith(`𝄞start${marker}`);
    expect(tail).toEndWith(`${marker}界END`);
    const first = snapshot.next;
    expect(first.cursor).toBeString();
    for (const extra of [input, { background: false }, { timeout: 10 }, { offset: 1 }, { toolSummary: true }]) {
      expect((await call(url, 2, "omp_bash", { ...first, ...extra })).isError).toBeTrue();
    }
    let output = "";
    let next = first;
    for (let id = 3; next && id < 10; id++) {
      const args = { ...next, toolSummary: "Read saved command output" };
      expect(await request(start(`page-${id}`, args))).toEqual({ outcome: "selected", optionId: "once" });
      const response = await call(url, id, "omp_bash", args);
      expect(response.isError).toBeFalsy();
      const part = page(response);
      expect(part.tool).toBe("omp_bash");
      expect(Buffer.byteLength(JSON.stringify(part.output))).toBeLessThanOrEqual(8400);
      output += part.output;
      next = part.next;
    }
    expect(next).toBeUndefined();
    expect(head + output + tail).toBe(`𝄞start${marker}${"x".padStart(9000)}\n[REDACTED:github-token]\n${"y".padStart(9000)}${marker}界END`);
    expect((await call(url, 10, "omp_bash", first)).isError).toBeTrue();
    expect(await readFile(join(cwd, "runs"), "utf8")).toBe("X");
  });
});

bashTest("Bash cursors are private to each conversation and expire on revoke and turn change", async () => {
  await withWorkspace(async app => {
    const { server, url, start, allow } = await bashWorkspace(app);
    const meta = (id: string) => ({
      "antigravity.google/root_conversation_id": "original", "antigravity.google/conversation_id": id,
    });
    const owner = meta("child");
    const run = async (id: number) => {
      const input = { command: "printf '%18000s' x" };
      await allow(start(`run-${id}`, input));
      return page(await call(url, id, "omp_bash", input, owner)).next;
    };
    const first = await run(1);
    for (const other of [undefined, meta("original"), meta("sibling")]) {
      expect((await call(url, 2, "omp_bash", first, other)).isError).toBeTrue();
    }
    const second = page(await call(url, 3, "omp_bash", first, owner)).next;
    expect(second.cursor).not.toBe(first.cursor);
    app["settings"].ompBash = false;
    server.revokeDisabled();
    app["settings"].ompBash = true;
    expect((await call(url, 4, "omp_bash", second, owner)).isError).toBeTrue();

    const fresh = await run(5);
    server.beginTurn();
    expect((await call(url, 6, "omp_bash", fresh, owner)).isError).toBeTrue();
  });
});

bashTest("host Bash does not register in an explicitly sandboxed session", async () => {
  await withWorkspace(async app => {
    app["settings"].ompBash = true;
    await app["startNewSession"]();
    const tools = registeredTools([app["ompServer"]!.start()]);
    expect(tools).toContain("omp_read");
    expect(tools).not.toContain("omp_bash");
  }, true);
});

bashTest("a local background task survives its turn, ignores late launch receipts and stops on opt-out", async () => {
  await withWorkspace(async app => {
    const { server, url, start, allow } = await bashWorkspace(app);
    const input = { command: "printf 'ready\\n'; sleep 30", background: true };
    const ready = Promise.withResolvers<void>();
    app["scheduleRender"] = () => { if (app["jobs"].get("local")?.output.includes("ready")) ready.resolve(); };
    await allow(start("local", input));
    const receipt = page(await call(url, 1, "omp_bash", input));
    expect(receipt).toMatchObject({ status: "running", jobId: "local" });
    await ready.promise;
    app["handleSessionUpdate"]("original", { sessionUpdate: "tool_call_update", toolCallId: "local",
      status: "completed", rawOutput: JSON.stringify(receipt) });
    server.cancelTurn();
    expect(app["jobs"].get("local")).toMatchObject({ status: "running", tail: "ready" });
    expect(app["toolsByCallId"].get("local")?.rawOutput).toMatchObject({ output: expect.stringContaining("ready") });
    app["updateOmpPrefs"]({ ompBash: false });
    await server.bash!.drain();
    expect(app["jobs"].get("local")?.status).toBe("cancelled");
    expect(app["jobs"].live).toEqual([]);
  });
});

test("only a successful session switch retires the previous capability, including switches without HTTP", async () => {
  await withWorkspace(async app => {
    const original = app["ompServer"]!.start().url;
    const client = app["acp"];
    const closed: string[] = [];
    const candidates: string[] = [];
    client.closeSession = async id => { closed.push(id); };
    const reject = async (_id: string, _cwd: unknown, servers?: AcpMcpServer[]) => {
      candidates.push(endpoint(servers));
      throw new Error("session failed");
    };
    client.forkSession = client.newSession = client.loadSession = reject;
    await app["forkCurrentSession"]();
    await app["startNewSession"]();
    await app["resumeSession"]("missing");
    expect(app["sessionId"]).toBe("original");
    expect(closed).toEqual([]);
    expect(candidates).toHaveLength(3);
    for (const url of candidates) await expect(read(url)).rejects.toThrow();
    app["ompServer"]!.beginTurn();
    expect(page(await read(original)).text).toBe("const price = 321;");
    app["ompServer"]!.cancelTurn();

    client.newSession = async () => ({ sessionId: "replacement" });
    await app["startNewSession"]();
    const replacement = app["ompServer"]!.start().url;
    expect(closed).toEqual(["original"]);
    await expect(read(original)).rejects.toThrow();
    client.getMcpCapabilities = () => ({});
    client.newSession = async () => ({ sessionId: "plain" });
    await app["startNewSession"]();
    expect(app["sessionId"]).toBe("plain");
    await expect(read(replacement)).rejects.toThrow();
  });
});

test("same-id MCP reload restores the old registration on failure without duplicating replay", async () => {
  await withWorkspace(async app => {
    const active = app["ompServer"]!.start().url;
    const client = app["acp"];
    const restored: string[] = [];
    let closed = false;
    client.getInitializeResult = () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } });
    client.closeSession = async () => { closed = true; };
    client.loadSession = async (sessionId, _, servers) => {
      restored.push(endpoint(servers));
      if (restored.length === 1) throw new Error("bad new configuration");
      app["handleSessionUpdate"](sessionId, {
        sessionUpdate: "user_message_chunk", content: { type: "text", text: "existing question" },
      });
      return { sessionId };
    };
    app["sessionHasTurns"] = true;
    app["items"].push({ id: "q", at: 0, kind: "prompt", text: "existing question" });
    const ok = await app["reloadActiveSession"]({
      busyTitle: "Busy", busyBody: "Busy", failTitle: "Reload failed", onSuccess: () => { throw new Error("unexpected success"); },
    });
    expect(ok).toBeFalse();
    expect(closed).toBeTrue();
    expect(restored[1]).toBe(active);
    expect(app["items"].filter(item => item.kind === "prompt")).toHaveLength(1);
    await expect(read(restored[0])).rejects.toThrow();
    app["ompServer"]!.beginTurn();
    expect(page(await read(active)).text).toBe("const price = 321;");
  });
});

test("disabling one tool group cancels its in-flight requests, not the other group or the current turn", async () => {
  await withWorkspace(async (app, cwd) => {
    using binary = spyOn(runtime, "ompBinary").mockReturnValue(process.execPath);
    app["settings"].ompFind = true;
    const client = app["acp"];
    client.newSession = async () => ({ sessionId: "both" });
    await app["startNewSession"]();
    const server = app["ompServer"]!;
    const { url } = server.start();
    const started = Promise.withResolvers<AbortSignal>();
    const reading = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    const findOutput = JSON.stringify({ hits: [], coverage: "complete", stats: {}, keywords: [], elapsedMs: 2, threshold: 0.5 });
    using find = spyOn(runtime, "runOmp").mockImplementation(async (_, { signal }) => {
      started.resolve(signal);
      await release.promise;
      return findOutput;
    });
    const actualRead = readTool.run;
    using reader = spyOn(readTool, "run").mockImplementationOnce(async (args, ctx) => {
      reading.resolve(ctx.signal);
      await releaseRead.promise;
      return actualRead(args, ctx);
    });
    const runFind = () => call(url, 2, "omp_find", { query: "price" });
    server.beginTurn();
    const active = runFind();
    const other = read(url);
    const [findSignal, readSignal] = await Promise.all([started.promise, reading.promise]);
    app["updateOmpPrefs"]({ ompFind: false });
    release.resolve();
    releaseRead.resolve();
    expect(findSignal.aborted).toBeTrue();
    expect(readSignal.aborted).toBeFalse();
    expect((await active).isError).toBeTrue();
    expect(page(await other).text).toBe("const price = 321;");
    expect((await runFind()).isError).toBeTrue();
    expect(page(await read(url)).path).toBe("sample.ts");

    app["updateOmpPrefs"]({ ompFind: true, ompTools: false });
    expect((await read(url)).isError).toBeTrue();
    expect(page(await runFind()).coverage).toBe("complete");
    expect(find.mock.calls[1][1].workspace).toBe(await realpath(cwd));
  });
});

test.skipIf(!Bun.which("rg"))("Find routes only missing information to registered, still enabled search tools", async () => {
  using binary = spyOn(runtime, "ompBinary").mockReturnValue(process.execPath);
  const settings = { ompFind: true, ompTools: true };
  const server = OmpTools.create(process.cwd(), () => settings)!;
  const { url } = server.start();
  const hit = { rel: "src/app.ts", contentScore: 0.9, linesSeen: 1, truncated: false, ranges: [] };
  const stats = { requests: 1, inputTokens: 42 };
  const reply = (coverage: string, hits: typeof hit[]) => JSON.stringify({ coverage, hits, stats });
  using cli = spyOn(runtime, "runOmp")
    .mockResolvedValueOnce(reply("unavailable", []))
    .mockResolvedValueOnce(reply("partial", [hit]))
    .mockResolvedValueOnce(reply("complete", [hit]))
    .mockResolvedValueOnce(reply("complete", []))
    .mockResolvedValueOnce("invalid JSON")
    .mockRejectedValueOnce(Object.assign(new Error("private path"), { code: "EACCES" }))
    .mockResolvedValueOnce(reply("unavailable", []));
  const find = (path = "src") => call(url, 1, "omp_find", { query: "session reload", path });
  try {
    server.beginTurn();
    const denied = await find("../outside");
    expect(denied.isError).toBeTrue();
    expect(denied.content[0].text).not.toMatch(/omp_grep|omp_glob|native search/);
    expect(cli).not.toHaveBeenCalled();
    const unavailable = page(await find());
    expect(unavailable.hint).toMatch(/omp_grep.*omp_glob/);
    const partial = page(await find());
    expect(partial).toMatchObject({ coverage: "partial", stats, hits: [hit] });
    expect(partial.hint).toMatch(/gaps.*omp_grep.*omp_glob/);
    expect(page(await find()).hint).toBeUndefined();
    expect(page(await find()).hint).toMatch(/omp_grep.*omp_glob/);
    const invalid = await find();
    expect(invalid.isError).toBeTrue();
    expect(invalid.content[0].text).toMatch(/omp_grep.*omp_glob/);
    const forbidden = await find();
    expect(forbidden.isError).toBeTrue();
    expect(forbidden.content[0].text).not.toMatch(/private path|omp_grep|omp_glob|native text/);
    settings.ompTools = false;
    const afterDisable = page(await find());
    expect(afterDisable.hint).not.toMatch(/omp_grep|omp_glob/);
    expect(afterDisable.hint).toContain("native text or filename search");
    expect(cli).toHaveBeenCalledTimes(7);
  } finally {
    server.dispose();
  }
});

test("large escaped source pages survive agy replay and copy without duplicated payloads or skipped lines", async () => {
  await withWorkspace(async (app, cwd) => {
    const source = Array.from({ length: 500 }, (_, i) => `const row${i} = "中文\\\\${i}";`).join("\n");
    await writeFile(join(cwd, "sample.ts"), source);
    const server = app["ompServer"]!;
    const { url } = server.start();
    server.beginTurn();
    const pages: string[] = [];
    let start = 1;
    for (;;) {
      const result = await call(url, start, "omp_read", { path: "sample.ts", start, end: 500 });
      const snapshot = page(result);
      expect(Buffer.byteLength(result.content[0].text)).toBeLessThan(10_000);
      expect(JSON.stringify(result).split(`const row${start - 1} =`)).toHaveLength(2);
      expect(snapshot.start).toBe(start);
      const tool: ToolBlock = {
        id: "read", toolCallId: String(start), name: "mcp_omp_omp_read", title: "Run mcp_omp_omp_read",
        kind: "read", status: "completed", startedAt: 0, locations: [],
        content: [{ type: "content", content: result.content[0] }],
      };
      const card = ompToolNode("read", tool, cwd, false, "en");
      expect(card?.c?.[0]?.p?.start).toBe(start);
      const text = ompCopyText(tool);
      expect(card?.c?.[0]?.p?.text).toBe(text);
      pages.push(text!);
      if (!snapshot.next) break;
      expect(snapshot.next.start).toBeGreaterThan(start);
      start = snapshot.next.start;
    }
    expect(pages.join("\n")).toBe(source);
  });
});

test("only the active workspace can answer its own tool calls; disabling revokes a live capability", async () => {
  const a = await mkdtemp(join(tmpdir(), "agy-mcp-a-"));
  const b = await mkdtemp(join(tmpdir(), "agy-mcp-b-"));
  const settings = { ompTools: true };
  const first = OmpTools.create(a, () => settings)!;
  const second = OmpTools.create(b, () => settings)!;
  try {
    expect(OmpTools.create(a, () => ({}))).toBeUndefined();
    await writeFile(join(a, "sample.ts"), "// first\nconst a = 1;\n");
    await writeFile(join(b, "sample.ts"), "// second\nconst b = 2;\n");
    const one = first.start(), two = second.start();
    expect(registeredTools([{ ...one }])).toBeUndefined();
    expect(registeredTools([one])).toContain("omp_read");
    expect(registeredTools([one])).not.toContain("omp_find");
    expect((await read(one.url)).isError).toBeTrue();
    first.beginTurn();
    second.beginTurn();
    const [left, right] = await Promise.all([read(one.url), read(two.url)]);
    expect(page(left)).toMatchObject({ tool: "omp_read", text: "const a = 1;", start: 2, totalLines: 2 });
    expect(page(right).text).toBe("const b = 2;");
    expect((await read(one.url, join(b, "sample.ts"))).isError).toBeTrue();
    first.cancelTurn();
    expect((await read(one.url)).isError).toBeTrue();
    settings.ompTools = false;
    expect((await read(two.url)).isError).toBeTrue();
    await writeFile(join(a, "sample.ts"), "// changed\nconst c = 3;\n");
    const replay = ompToolNode("main.t", {
      id: "t", toolCallId: "1", name: "other", title: "Run mcp_omp_omp_read", kind: "other", status: "completed",
      startedAt: 0, locations: [], content: [{ type: "content", content: left.content[0] }],
    }, a, false, "en");
    expect(replay?.c?.[0].p).toMatchObject({ text: "const a = 1;", start: 2 });
  } finally {
    first.dispose();
    second.dispose();
    await Promise.all([a, b].map(dir => rm(dir, { recursive: true, force: true })));
  }
});
