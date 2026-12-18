import { expect, test } from "bun:test";
import type { SubagentView } from "../src/acp/subagents.ts";
import { agentHubEvent, agentHubFocus, agentHubKey, buildAgentHub, createAgentHub } from "../src/ui/agent-hub.ts";
import { createFleet } from "../src/ui/fleet.ts";

function agent(id: string, fields: Partial<SubagentView> = {}): SubagentView {
  return { id, role: id, state: "idle", inputTokens: 0, outputTokens: 0, activities: [], ...fields };
}

function hub(agents: SubagentView[], child?: string) {
  const state = createAgentHub(agents, child);
  const fleet = createFleet();
  const render = () => buildAgentHub(state, agents, "en", 10_000, fleet);
  const key = (name: string, text?: string) => agentHubKey(state, agents, {
    name, text, ctrl: false, shift: false, alt: false, meta: false,
  });
  const act = (act: string, value?: string) => agentHubEvent(state, agents, { ev: "action", id: agentHubFocus(state), act, value });
  const items = () => render().p!.items as Array<{ id: string; label: string; depth?: number }>;
  return { state, fleet, render, key, act, items };
}

test("a nested Activity filter follows the roster selection, even when the tree arrives out of order", () => {
  const agents = [
    agent("leaf", { parentId: "middle", state: "failed", events: [{ at: 4, kind: "tool", state: "failed", text: "read failed" }] }),
    agent("other", { events: [{ at: 2, kind: "error", text: "unrelated" }] }),
    agent("middle", { parentId: "root", events: [{ at: 3, kind: "tool", text: "search" }] }),
    agent("root", { events: [{ at: 1, kind: "message", text: "starting" }] }),
  ];
  const { key, act, items, state } = hub(agents);
  key("t");
  expect(items().map(r => [r.id, r.depth])).toEqual([["other", 0], ["root", 0], ["middle", 1], ["leaf", 2]]);
  agentHubEvent(state, agents, { ev: "select", item: "root" });
  key("2");
  key("s");
  expect(items().map(r => r.label)).toEqual(["starting"]);
  act("agents");
  expect(items().map(r => r.label)).toEqual(["starting", "search", "read failed"]);
  act("scope", "errors");
  expect(items().map(r => r.label)).toEqual(["read failed"]);
  key("enter");
  expect(act("thread")).toBe("fleet.thread=leaf");
  key("escape");
  key("left");
  expect(act("thread")).toBe("fleet.thread=root");
});

test("child conversation pages through older public activity and searches follow-ups without changing roster search", () => {
  const earlierTools = Array.from({ length: 48 }, (_, i) => ({ kind: "tool" as const, text: `read item ${i}`, at: i }));
  const { key, items, render, state } = hub([agent("child", {
    earlierTools, followUps: [{ at: 52, text: "Verify the second file" }],
    events: [{ at: 53, kind: "message", text: "The file is valid" }],
  })], "child");
  key("v");
  expect(JSON.stringify(render().c)).toContain("The file is valid");
  key("[");
  expect(items()[0].label).toBe("read item 24");
  key("home");
  expect(items()[0].label).toBe("read item 0");
  key("/");
  key("text", "verify");
  expect(items().map(row => row.label)).toEqual(["Verify the second file"]);
  key("escape");
  expect(items()[0].label).toBe("read item 0");
  expect(state.search.agents.text).toBe("");
});

test("manual selection stays on the same event across inserts, then follow jumps to the latest", () => {
  const events: NonNullable<SubagentView["events"]>[number][] = [
    { at: 2, kind: "message", text: "first" }, { at: 2, kind: "message", text: "second" },
  ];
  const agents = [agent("worker", { events })];
  const { key, render, items, state } = hub(agents);
  key("2");
  const [first, second] = items();
  expect(render().p!.selected).toBe(second.id);
  agentHubEvent(state, agents, { ev: "select", item: first.id });
  events.unshift({ at: 1, kind: "tool", text: "earlier" });
  events.push({ at: 3, kind: "result", text: "latest" });
  expect(render().p!.selected).toBe(first.id);
  key("space");
  expect(render().p!.selected).toBe(items().at(-1)!.id);
});

test("child activation preserves full report and returns through parent and filtered roster", () => {
  const result = "report\n" + "visible text ".repeat(100) + "last line";
  const agents = [agent("parent"), agent("child", {
    parentId: "parent", result, state: "reported", requests: 2, startedAt: 100, endedAt: 1600,
    events: [{ at: 200, endedAt: 450, kind: "tool", text: "list" }, { at: 1600, kind: "result", text: result }],
  })];
  const { act, render, key, state } = hub(agents);
  act("scope", "done");
  key("/");
  key("text", "child");
  key("enter");
  const roster = render();
  expect(roster.p!.selected).toBe("child");
  agentHubEvent(state, agents, { ev: "activate", id: roster.id, item: "child" });
  const page = render();
  expect(agentHubFocus(state)).toBe(page.id);
  expect(JSON.stringify(page.c)).toContain("last line");
  expect(JSON.stringify(page.p!.items)).toContain("250ms");
  expect(act("copy")).toBe("fleet.copy=child");
  act("parent");
  expect(act("thread")).toBe("fleet.thread=parent");
  key("escape");
  expect(act("thread")).toBe("fleet.thread=child");
  act("back");
  expect(agentHubFocus(state)).toBe(roster.id);
  expect(render().p!.query).toBe("child");
  expect(key("escape")).toBeUndefined();
  expect(key("escape")).toBe("close");
});

test("recent activity opens the clicked event when the preview cuts through a timestamp group", () => {
  const events = Array.from({ length: 23 }, (_, i) => ({ at: 1000, kind: "tool" as const, text: `action ${i}` }));
  const agents = [agent("worker", { events })];
  const { state, render } = hub(agents);
  const preview = render().c!.find(node => node.p?.role === "omp.hub.activity")!;
  const row = preview.c![0];
  agentHubEvent(state, agents, { ev: "action", id: row.id, act: "transcript" });
  const page = render();
  const items = page.p!.items as Array<{ id: string; label: string }>;
  expect(items.find(item => item.id === page.p!.selected)?.label).toBe("action 3");
});

test("only verified, addressable children offer follow-up, including on stale button clicks", () => {
  const child = agent("worker", { state: "reported", conversationId: "12345678-1234-1234-1234-123456789abc" });
  const { act, fleet, render, key } = hub([child], child.id);
  fleet.canAddress = true;
  render();
  expect(key("s")).toBe("agent.steer=worker");
  fleet.canAddress = false;
  expect(act("steer")).toBeUndefined();
  fleet.canAddress = true;
  child.state = "running";
  expect(act("steer")).toBeUndefined();
  child.state = "idle";
  child.conversationId = undefined;
  expect(act("steer")).toBeUndefined();
});
