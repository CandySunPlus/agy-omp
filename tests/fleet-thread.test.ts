import { expect, test } from "bun:test";
import type { SubagentView } from "../src/acp/subagents.ts";
import type { TspNode } from "../src/tsp/types.ts";
import { createFleet } from "../src/ui/fleet.ts";
import { buildMainRegion, type TranscriptContext } from "../src/ui/transcript.ts";

const uuid = "12345678-1111-1111-1111-123456789012";
function context(agents: SubagentView[]): TranscriptContext {
  return {
    fleet: createFleet(), subagents: agents, items: [], agentName: "agy", agentVersion: "1", cwd: "/work",
    modelLabel: "model", modeLabel: "Default", effortLabel: null, connecting: false, connectionError: null,
    supportsButtonKind: true, supportsAgentKind: true, locale: "en", now: 6000,
    settings: { diffMode: "auto", foldThinking: true, toolPreviewLines: 6, showRate: false, showUsage: false },
  };
}

function nodes(ctx: TranscriptContext) {
  const all: TspNode[] = [];
  function visit(node: TspNode) {
    all.push(node);
    node.c?.forEach(visit);
  }
  visit(buildMainRegion(ctx));
  expect(new Set(all.map(n => n.id)).size).toBe(all.length);
  return all;
}

const root: SubagentView = {
  id: "call_top", role: "Supervisor", state: "running", inputTokens: 5, outputTokens: 9, activities: [],
};

test("a nested reveal opens its ancestors, not siblings; folding releases the live controls", () => {
  const child: SubagentView = {
    ...root, parentId: root.id, role: "Leaf", id: `child_${uuid}`, requests: 2, typeName: "review",
    events: [
      { at: 100, kind: "message", text: "one\ntwo\nthree\nfour\nfive" },
      { at: 200, kind: "tool", tool: "Read", text: "Read", state: "failed" },
      { at: 200, kind: "tool", tool: "Search", text: "Search", state: "run" },
    ],
  };
  const ctx = context([root, child, { ...child, id: "other", role: "Other" }]);
  ctx.items.push({ id: "task", kind: "tool", at: 0, data: {
    id: "task", toolCallId: root.id, subagent: root, kind: "other", name: "invoke_subagent", title: "Invoke",
    status: "completed", startedAt: 0, content: [], locations: [],
  } });
  ctx.fleet!.thread = child.id;
  ctx.fleet!.reveal = 2;
  const tree = nodes(ctx);
  const agents = tree.filter(n => n.k === "agent");
  expect(agents[0]?.p).toMatchObject({ open: true, collapsed: false });
  expect(agents[0]?.p?.reveal).toBeUndefined();
  expect(agents[1]?.p).toMatchObject({ depth: 1, agent: "review", open: true, reveal: 2, stats: { requests: 2 },
    tool: { name: "Search", age: 5800 } });
  expect(agents[2]?.p?.collapsed).toBe(true);
  expect(tree.filter(n => n.p?.role === "omp.agent.ev").map(n => n.p?.state)).toEqual(["err", "run"]);
  expect(tree.find(n => n.p?.role === "omp.agent.out")?.c?.map(n => n.p?.text)).toEqual(["two", "three", "four", "five"]);
  expect(tree.find(n => n.p?.role === "omp.agent.acts")?.c?.map(n => n.p?.actions)).toEqual([
    { click: `tray.open=${child.id}` }, { click: `agent.fold=${child.id}` },
  ]);
  ctx.fleet!.thread = undefined;
  const folded = nodes(ctx);
  expect(folded.some(n => n.p?.role === "omp.agent.acts")).toBe(false);
  expect(folded.find(n => n.id === agents[1]?.id)?.p).toMatchObject({ collapsed: true });
});

test("settled Markdown chips follow verified children and ambiguity without changing copied text", () => {
  const agent = { ...root };
  const agents = [agent];
  const ctx = context(agents);
  const text = `前 **agent://Supervisor** and agent://call_top. [Supervisor](conversation://${uuid})\n\n` +
    "`agent://Supervisor` [agent://Supervisor](https://example.org) [site](agent://call_top) " +
    "<b>agent://Supervisor</b> agent://Supervisor/output agent://Supervisor?x agent://Supervisor#y " +
    "path/agent://Supervisor agent://missing\n\n```\nagent://Supervisor\n```";
  const item = { id: "answer", kind: "reply" as const, live: true, at: 0, text };
  ctx.items.push(item);
  const body = () => nodes(ctx).find(n => n.id === "main.answer.body")!.p!;
  expect(body().marks).toBeUndefined();
  item.live = false;
  expect(body().marks).toEqual([
    { t: "Supervisor", from: 4, to: 14, href: "agent://call_top", status: "running" },
    { t: "call_top", from: 21, to: 29, href: "agent://call_top", status: "running" },
  ]);
  expect(body().text).toContain(`(conversation://${uuid})`);
  agent.conversationId = uuid;
  agent.state = "reported";
  agents.push({ ...root, id: "second" });
  const updated = body();
  expect(updated.text).toBe(text.replace("agent://call_top.", "call_top.").replace(`[Supervisor](conversation://${uuid})`, "Supervisor · call_top"));
  expect(updated.marks).toMatchObject([
    { t: "call_top", href: "agent://call_top", status: "done" },
    { t: "Supervisor · call_top", href: "agent://call_top", status: "done" },
  ]);
  expect(item.text).toBe(text);
  agents.length = 0;
  expect(body().text).toBe(text);
  expect(body().marks).toBeUndefined();
});

test("receipts preserve the prior report while follow-up eligibility uses the current child", () => {
  const agent: SubagentView = { ...root, conversationId: uuid, state: "reported", result: "first\nreport" };
  const ctx = context([agent]);
  ctx.fleet!.canAddress = true;
  ctx.items.push({ id: "first", at: 0, kind: "receipt", agent: { ...agent } });
  expect(nodes(ctx).find(n => n.p?.role === "omp.fleet.receipt.acts")?.c?.map(n => n.p?.actions)).toEqual([
    { click: "tray.open=call_top" }, { click: "agent.steer=call_top" },
  ]);
  ctx.items.push({ id: "sent", at: 1, kind: "sent", agent, text: "Check again" });
  agent.state = "failed";
  agent.result = "failed to load";
  ctx.items.push({ id: "second", at: 2, kind: "receipt", agent });
  const tree = nodes(ctx);
  expect(tree.filter(n => n.p?.role === "omp.fleet.receipt.verb").map(n => n.p?.text)).toEqual(["Reported", "Failed"]);
  expect(tree.find(n => n.p?.role === "omp.fleet.sent")?.c?.at(-1)?.p?.text).toBe("Check again");
  expect(tree.filter(n => n.p?.role === "omp.fleet.receipt.line").map(n => n.p?.text)).toEqual(["first report", "failed to load"]);
  for (const row of tree.filter(n => n.p?.role === "omp.fleet.receipt.acts")) {
    expect(row.c?.map(n => n.p?.actions)).toEqual([{ click: "tray.open=call_top" }]);
  }
});
