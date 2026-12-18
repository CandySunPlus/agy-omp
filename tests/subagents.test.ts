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
