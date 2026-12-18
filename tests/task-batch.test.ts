import { expect, test } from "bun:test";
import type { SubagentView } from "../src/acp/subagents.ts";
import { createFleet } from "../src/ui/fleet.ts";
import { FleetHistory } from "../src/ui/fleet-history.ts";
import { buildMainRegion, type TranscriptContext, type TranscriptItem } from "../src/ui/transcript.ts";

function dispatch(id: string, start: number, role = "Reviewer") {
  const subagent: SubagentView = {
    id, role, typeName: "research", state: "running", startedAt: start, prompt: "Inspect the API.",
    inputTokens: 0, outputTokens: 0, activities: [],
  };
  const item: Extract<TranscriptItem, { kind: "tool" }> = {
    id: `tool:${id}`, kind: "tool", at: start, data: {
      id, toolCallId: id, name: "invoke_subagent", kind: "other", title: "Run invoke_subagent", status: "completed",
      startedAt: start, endedAt: start + 40, subagent, content: [], locations: [],
    },
  };
  return { item, subagent };
}

function scenario() {
  const calls = [dispatch("a", 1000), dispatch("b", 1100), dispatch("c", 1200, "API"), dispatch("d", 1300, "Tests")];
  const fleet = createFleet();
  const agents = calls.map(c => c.subagent);
  const ctx: TranscriptContext = {
    fleet, subagents: agents, items: calls.map(c => c.item), agentName: "agy", agentVersion: "1", cwd: "/work",
    modelLabel: "model", modeLabel: "Default", effortLabel: null, connecting: false, connectionError: null,
    supportsAgentKind: true, locale: "en", now: 6000,
    settings: { diffMode: "auto", foldThinking: true, toolPreviewLines: 6, showRate: false, showUsage: false },
  };
  const main = () => buildMainRegion(ctx).c!;
  const batch = () => main().find(n => n.c?.[0]?.p?.role === "omp.tool.task")!.c![0]!;
  return { calls, agents, ctx, fleet, main, batch };
}

test("four completed invocations remain one live task until the agents settle, with stable action targets", () => {
  const { agents, batch, fleet } = scenario();
  const live = batch();
  expect(live.p).toMatchObject({ title: "Task", target: "4 agents", status: "running", age: 5000 });
  expect(live.c?.map(n => n.p?.name)).toEqual(["Reviewer #1", "Reviewer #2", "API", "Tests"]);
  expect(live.c?.[1]?.p?.actions).toMatchObject({ click: "fleet.thread=b" });
  expect(live.c?.[1]?.p?.hovercard).toMatchObject({ p: { text: "Inspect the API." } });
  expect(live.c?.[1]?.p?.badges).toBeUndefined();
  Object.assign(agents[1]!, { state: "reported", requests: 3, endedAt: 3000 });
  const mixed = batch();
  expect(mixed.id).toBe(live.id);
  expect(mixed.p).toMatchObject({ status: "running", meta: ["1 finished · 3 req"] });
  expect(mixed.c?.[0]?.id).toBe(live.c?.[1]?.id);
  expect(mixed.c?.[0]?.p?.name).toBe("Reviewer #2");
  Object.assign(agents[0]!, { state: "failed", requests: 1, endedAt: 2500 });
  Object.assign(agents[2]!, { state: "idle", requests: 2, endedAt: 4500 });
  Object.assign(agents[3]!, { state: "stopped", endedAt: 1800 });
  fleet.thread = "c";
  const final = batch();
  expect(final.p).toMatchObject({ status: "error", meta: ["2 finished · 1 failed · 1 aborted · 6 req"], took: 3500 });
  expect(final.c?.map(n => n.p?.name)).toEqual(["Tests", "Reviewer #1", "Reviewer #2", "API"]);
  expect(final.c?.filter(n => n.p?.open).map(n => n.p?.name)).toEqual(["API"]);
});

test("reply, unrelated tool, and approval boundaries cannot hide or reorder calls", () => {
  const { calls, ctx, main } = scenario();
  ctx.items.splice(2, 0, { kind: "reply", live: false, at: 1150, id: "status", text: "another batch" });
  expect(main().slice(1).map(n => n.c?.[0]?.p?.target ?? n.p?.role)).toEqual(["2 agents", "omp.assistant", "2 agents"]);
  calls[1]!.item.data.pendingApproval = {
    title: "Proceed?", selectedOptionId: "yes", options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }],
  };
  expect(main().find(n => n.id === "main.tool:b")?.p).toMatchObject({ status: "ask", collapsed: false });
  delete calls[1]!.item.data.pendingApproval;
  const file = dispatch("file", 1150).item;
  delete file.data.subagent;
  file.data.name = "read_file";
  ctx.items[2] = file;
  expect(main().slice(1).map(n => n.p?.name ?? n.c?.[0]?.p?.name)).toEqual(["task", "read", "task"]);
  ctx.supportsAgentKind = false;
  expect(main().slice(1).map(n => n.p?.name)).toEqual(["task", "task", "read", "task", "task"]);
});

test("late replay receipts stay after the full dispatch group even if reports finish in reverse", () => {
  const { agents, ctx, main } = scenario();
  const history = new FleetHistory();
  for (const agent of agents) history.replaying(agent.id);
  let serial = 0;
  for (let i = agents.length - 1; i >= 0; i--) {
    Object.assign(agents[i]!, { state: "reported", endedAt: 4000 - i * 300 });
    history.update(ctx.items, agents, () => `r${++serial}`);
  }
  expect(main()[1]?.p?.chatPart).toBe("reply");
  expect(main()[1]?.c?.[0]?.p).toMatchObject({ target: "4 agents", status: "done", took: 3000 });
  expect(ctx.items.slice(4).map(item => item.at)).toEqual([3100, 3400, 3700, 4000]);
});
