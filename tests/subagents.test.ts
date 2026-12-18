import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SubagentTracker } from "../src/acp/subagents.ts";
import { buildToolNode, type ToolBlock, type TranscriptContext } from "../src/ui/transcript.ts";

const parent = "12345678-1111-1111-1111-123456789012";
const a = "12345678-2222-2222-2222-123456789012";
const b = "12345678-3333-3333-3333-123456789012";
const roots: string[] = [];
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "agy-delegation-"));
  roots.push(base);
  const root = join(base, "brain", parent, ".system_generated");
  function put(path: string, data: unknown) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data));
  }
  mkdirSync(join(base, "conversations"));
  using steps = new Database(join(base, "conversations", `${parent}.db`));
  steps.run("CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB)");
  using db = new Database(join(base, "conversation_summaries.db"));
  db.run(`CREATE TABLE conversation_summaries(conversation_id TEXT, parent_conversation_id TEXT,
    status TEXT, killed INTEGER, not_fully_idle INTEGER, last_modified_time TEXT)`);
  for (const [index, child] of [a, b].entries()) {
    const idx = 6 + index;
    steps.run("INSERT INTO steps VALUES (?, ?)", [idx, Buffer.from(`\x0acall_${idx}\x12\x0finvoke_subagent`)]);
    put(join(root, "steps", String(idx), "output.txt"), `Created the following subagent:\n${JSON.stringify({ conversationId: child })}\n`);
    put(join(root, "subagents", `${child}.json`), {
      conversationId: child, spawnStepIndex: 7, state: "SUBAGENT_STATE_ALIVE", subagentDescriptor: { role: "Reader" },
    });
    put(join(base, "brain", child, ".system_generated/logs/transcript.jsonl"), JSON.stringify({
      type: "PLANNER_RESPONSE", created_at: "2026-12-18T14:00:45Z", model: "neon", input_tokens: idx,
      tool_calls: [{ name: "read_file", args: { Path: JSON.stringify(`/work/${idx}.txt`) } }],
    }) + "\n");
    db.run("INSERT INTO conversation_summaries VALUES (?, ?, 'CASCADE_RUN_STATUS_RUNNING', 0, 1, '')", [child, parent]);
  }
  return { base, root, put };
}

afterEach(() => {
  for (const base of roots.splice(0)) rmSync(base, { recursive: true, force: true });
});

const call = { toolCallId: "call_6", status: "completed", rawInput: { Role: "Reader", Model: "inherit", Prompt: "Read A" } } as const;

test("parallel siblings with the same role and spawn index retain independent activity, replies and replay states", async () => {
  const { base, root, put } = fixture();
  const tracker = new SubagentTracker(parent, base);
  const second = tracker.track({ ...call, toolCallId: "call_7" });
  const first = tracker.track(call);
  expect(first.state).toBe("delegated");
  await tracker.refresh();
  expect(tracker.all).toEqual([second, first]);
  expect(second.state).toBe("running");
  expect(first).toMatchObject({ model: "neon", activities: ["read_file 6.txt"], inputTokens: 6 });
  expect(second).toMatchObject({ activities: ["read_file 7.txt"], inputTokens: 7 });
  const msg = { sender: a, recipient: parent, timestamp: "2026-12-18T14:00:54Z", content: "Read A result",
    sourceMetadata: { tool: { toolCall: { name: "send_message" } } } };
  put(join(root, "messages", "one.json"), msg);
  put(join(root, "messages", "hidden.json"), { ...msg, sender: b, hideFromUser: true });
  put(join(root, "messages", "foreign.json"), { ...msg, sender: b, recipient: a });
  await tracker.refresh();
  expect(first).toMatchObject({ state: "running", result: "Read A result" });
  expect(second.result).toBeUndefined();
  using db = new Database(join(base, "conversation_summaries.db"));
  db.run("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE', not_fully_idle=0, last_modified_time='2026-12-18 14:00:55.000000000+00:00' WHERE conversation_id=?", [a]);
  await tracker.refresh();
  expect(first).toMatchObject({ state: "reported", endedAt: Date.parse("2026-12-18T14:00:55Z") });
  expect(tracker.all.map(view => view.state)).toEqual(["running", "reported"]);
  tracker.interrupt();
  expect(second.state).toBe("stopped");
  expect(first.state).toBe("reported");
  db.run("UPDATE conversation_summaries SET killed=1 WHERE conversation_id=?", [b]);
  const replay = new SubagentTracker(parent, base);
  const restored = replay.track(call);
  const stopped = replay.track({ ...call, toolCallId: "call_7" });
  await replay.refresh();
  expect(restored).toEqual(first);
  expect(stopped.state).toBe("stopped");
  expect(replay.all.map(view => view.state)).toEqual(["reported", "stopped"]);
});

test("follows only verified descendants, preserves their public reports and stops their live subtree", async () => {
  const { base, put } = fixture();
  const leaf = "12345678-4444-4444-4444-123456789012";
  const nested = "12345678-5555-5555-5555-123456789012";
  const folder = (id: string) => join(base, "brain", id, ".system_generated");
  using db = new Database(join(base, "conversation_summaries.db"));
  function reference(owner: string, child: string) {
    db.run("INSERT INTO conversation_summaries VALUES (?, ?, 'CASCADE_RUN_STATUS_RUNNING', 0, 1, '')", [child, owner]);
    put(join(folder(owner), "subagents", `${child}.json`), {
      conversationId: child, subagentDescriptor: { role: "Reader", typeName: "research", prompt: "private prompt" },
    });
  }
  reference(a, nested);
  reference(nested, leaf);
  reference(leaf, parent); // A cycle, not an agent.
  put(join(folder(a), "subagents", `${b}.json`), { conversationId: b }); // Wrong parent in the index.
  put(join(folder(nested), "subagents", `${leaf}.json`), { conversationId: b }); // Incomplete descriptor.
  put(join(folder(leaf), "logs", "transcript.jsonl"), JSON.stringify({
    type: "PLANNER_RESPONSE", input_tokens: 412, tool_calls: [{ name: "send_message", args: { Message: "private text" } }],
  }) + "\n");
  const report = {
    sender: leaf, recipient: nested, timestamp: "2026-12-18T14:01:01Z", content: "First report",
    sourceMetadata: { tool: { toolCall: { name: "send_message" } } },
  };
  put(join(folder(nested), "messages", "b.json"), report);
  put(join(folder(nested), "messages", "a.json"), { ...report, timestamp: "2026-12-18T14:01:02Z", content: "Second report" });
  put(join(folder(nested), "messages", "c.json"), { ...report, content: "private reply", hideFromUser: true });
  const tracker = new SubagentTracker(parent, base);
  const top = tracker.track({ ...call, rawInput: { ...call.rawInput, TypeName: "Supervisor" } });
  await tracker.refresh();
  expect(top).toMatchObject({ typeName: "Supervisor", conversationId: a });
  expect(tracker.all.map(view => view.conversationId)).toEqual([a, nested]);
  put(join(folder(nested), "subagents", `${leaf}.json`), { conversationId: leaf });
  await Promise.all([tracker.refresh(), tracker.refresh()]);
  expect(tracker.all.map(view => view.conversationId)).toEqual([a, nested, leaf]);
  const [, middle, child] = tracker.all;
  expect(middle).toMatchObject({ parentId: top.id, typeName: "research", role: "Reader" });
  expect(child).toMatchObject({ parentId: middle.id, state: "running", requests: 1, inputTokens: 412, result: "Second report" });
  expect(child.events).toEqual([
    { kind: "result", at: Date.parse(report.timestamp), text: report.content },
    { kind: "result", at: Date.parse(report.timestamp) + 1000, text: "Second report" },
  ]);
  expect(JSON.stringify(tracker.all)).not.toContain("private");
  db.run("UPDATE conversation_summaries SET parent_conversation_id=? WHERE conversation_id=?", [b, nested]);
  put(join(folder(leaf), "logs", "transcript.jsonl"), '{"type":"PLANNER_RESPONSE","input_tokens":999}\n');
  await tracker.refresh();
  expect(middle.conversationId).toBeUndefined();
  expect(child.conversationId).toBeUndefined();
  expect(child.inputTokens).toBe(412);
  db.run("UPDATE conversation_summaries SET parent_conversation_id=?, killed=1 WHERE conversation_id=?", [a, nested]);
  await tracker.refresh();
  expect(tracker.all.map(view => view.state)).toEqual(["running", "stopped", "stopped"]);
  expect(child.result).toBe("Second report");
});

test("switching from idle to running and back retains prior reports without double counting the log", async () => {
  const { base, root, put } = fixture();
  using db = new Database(join(base, "conversation_summaries.db"));
  const tracker = new SubagentTracker(parent, base);
  const view = tracker.track(call);
  const report = { sender: a, recipient: parent, timestamp: "2026-12-18T14:00:54Z", content: "Initial",
    sourceMetadata: { tool: { toolCall: { name: "send_message" } } } };
  put(join(root, "messages", "one.json"), report);
  db.run("UPDATE conversation_summaries SET status='CASCADE_RUN_STATUS_IDLE', not_fully_idle=0 WHERE conversation_id=?", [a]);
  await tracker.refresh();
  expect(view.state).toBe("reported");
  const at = Date.parse(report.timestamp) + 1000;
  tracker.recordAnswer(view, "  Initial\n", at);
  tracker.recordAnswer(view, "\u202eFull answer", at);
  expect(view.result).toBe("Initial");
  expect(view.events?.at(-1)).toEqual({ kind: "message", at, text: "Full answer" });
  db.run("UPDATE conversation_summaries SET not_fully_idle=1 WHERE conversation_id=?", [a]);
  await tracker.refresh();
  expect(view.state).toBe("running");
  expect(view.endedAt).toBeUndefined();
  put(join(root, "messages", "two.json"), { ...report, timestamp: "2026-12-18T14:01:58Z", content: "Updated" });
  db.run("UPDATE conversation_summaries SET not_fully_idle=0 WHERE conversation_id=?", [a]);
  await tracker.refresh();
  expect(view).toMatchObject({ state: "reported", requests: 1, inputTokens: 6, result: "Updated" });
  expect(view.events?.map(event => event.text)).toEqual(["read_file 6.txt", "Initial", "Full answer", "Updated"]);
});

test("interruption preserves history without reviving stopped children on later delegations", async () => {
  const { base } = fixture();
  const tracker = new SubagentTracker(parent, base);
  const stopped = tracker.track(call);
  const inFlight = tracker.refresh();
  tracker.interrupt();
  await inFlight;
  const endedAt = stopped.endedAt;
  expect(endedAt).toBeDefined();
  tracker.track(call);
  const next = tracker.track({ ...call, toolCallId: "call_7" });
  await tracker.refresh();
  expect(stopped).toMatchObject({ state: "stopped", endedAt, activities: [] });
  expect(next).toMatchObject({ state: "running", activities: ["read_file 7.txt"] });
  expect(tracker.all).toEqual([stopped, next]);
});

test("child reports render updated figures without auto-opening pages or interpreting errors as results", async () => {
  const { base, root, put } = fixture();
  const tracker = new SubagentTracker(parent, base);
  const agent = tracker.track(call);
  const tool: ToolBlock = {
    ...call, id: "task", title: "Invoke", name: "invoke_subagent", kind: "other",
    startedAt: 0, content: [], locations: [], subagent: agent,
  };
  const ctx: TranscriptContext = {
    agentName: "agy", agentVersion: "1", cwd: "/workspace", modelLabel: "Neon", modeLabel: "Default",
    effortLabel: null, connecting: false, connectionError: null, now: Date.parse("2026-12-18T14:00:58Z"), items: [],
    settings: { diffMode: "auto", foldThinking: true, toolPreviewLines: 6, showRate: false, showUsage: false },
    supportsStatsKind: true, supportsWebKind: true, supportsAgentKind: true,
  };
  const msg = {
    sender: a, recipient: parent, timestamp: "2026-12-18T14:00:54Z",
    content: ':::stats\n- 42 · tests\n:::\n\n<iframe src="demo.html"></iframe>',
    sourceMetadata: { tool: { toolCall: { name: "send_message" } } },
  };
  put(join(root, "messages", "one.json"), msg);
  await tracker.refresh();
  const first = buildToolNode(tool, ctx);
  expect(first.p?.stats).toMatchObject({ tools: 1 });
  expect(first.c?.find(n => n.k === "stats")?.p?.items).toMatchObject([{ label: "tests", value: "42" }]);
  expect(first.c?.some(n => n.k === "web")).toBe(false);
  put(join(root, "messages", "two.json"), {
    ...msg, timestamp: "2026-12-18T14:00:56Z", content: msg.content.replace("42", "44"),
  });
  await tracker.refresh();
  const fallback = buildToolNode(tool, { ...ctx, supportsAgentKind: false });
  expect(fallback.k).toBe("tool");
  expect(fallback.c?.find(n => n.k === "stats")?.p?.items).toMatchObject([{ value: "44" }]);
  tracker.track({ ...call, status: "failed", rawOutput: msg.content });
  const failed = buildToolNode({ ...tool, status: "failed" }, ctx);
  expect(failed.c?.some(n => n.k === "stats")).toBe(false);
  expect(failed.c?.find(n => n.p?.role === "omp.task.output")?.p).toMatchObject({ tone: "error", text: msg.content });
});

test("missing local storage leaves delegation neutral, never creates a database or guesses a child", async () => {
  const base = mkdtempSync(join(tmpdir(), "agy-missing-"));
  roots.push(base);
  const tracker = new SubagentTracker(parent, base);
  const view = tracker.track(call);
  await tracker.refresh();
  expect(view).toMatchObject({ state: "delegated", prompt: "Read A", role: "Reader" });
  expect(readdirSync(base)).toEqual([]);
  tracker.track({ toolCallId: call.toolCallId, status: "failed", rawOutput: "Permission denied" });
  expect(view).toMatchObject({ state: "failed", result: "Permission denied" });
  const local = new SubagentTracker(parent, fixture().base);
  const unmatched = local.track({ ...call, toolCallId: "call_60" });
  await local.refresh();
  expect(unmatched).toMatchObject({ state: "delegated", activities: [] });
});
