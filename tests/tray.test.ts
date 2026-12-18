import { describe, expect, test } from "bun:test";
import type { SubagentView } from "../src/acp/subagents.ts";
import type { TspNode } from "../src/tsp/types.ts";
import { buildDockRegion, type ComposerContext } from "../src/ui/composer.ts";
import { createFleet } from "../src/ui/fleet.ts";

function child(id: string, state: SubagentView["state"], fields?: Partial<SubagentView>): SubagentView {
  return { id, role: id.toUpperCase(), state, startedAt: 1000, activities: [], inputTokens: 0, outputTokens: 0, ...fields };
}

function dock(subagents: SubagentView[], overrides?: Partial<ComposerContext>): TspNode {
  return buildDockRegion({
    draftText: "", cursor: 0, decor: [], busy: false, connecting: false, workingLabel: "Working", turnStartedAt: null,
    queuedPrompts: [], hasPendingPermission: false, hasModalOverlay: false, modelLabel: "Neon", modeLabel: "Default",
    effortLevel: null, hasModeOption: false, hasEffortOption: false, usage: null, tokensPerSec: 0, locale: "en", now: 10000,
    settings: { diffMode: "auto", foldThinking: false, toolPreviewLines: 6, showRate: true, showUsage: true },
    supportsTray: true, supportsButtonKind: true, subagents, ...overrides,
  });
}

test("viewing a nested thread links to each ancestor without addressing a follow-up", () => {
  const fleet = createFleet();
  fleet.thread = "leaf";
  const main = dock([child("leaf", "idle", { parentId: "middle" }), child("root", "running"), child("middle", "running", { parentId: "root" })], { fleet });
  expect(clicks(byRole(main, "omp.composer.focus")!)).toEqual(["fleet.thread=root", "fleet.thread=middle", "tray.open=leaf", "agent.fold=leaf"]);
  expect(fleet.to).toBeUndefined();
});

function byRole(root: TspNode, role: string): TspNode | undefined {
  if (root.p?.role === role) return root;
  for (const child of root.c ?? []) {
    const match = byRole(child, role);
    if (match) return match;
  }
}

function clicks(root: TspNode): string[] {
  const actions = root.p?.actions;
  const children = root.c?.flatMap(clicks) ?? [];
  if (actions && typeof actions === "object" && "click" in actions && typeof actions.click === "string") children.push(actions.click);
  return children;
}

describe("native fleet dock", () => {
  test("moving a child between urgency groups keeps its identity and stops its elapsed clock", () => {
    const fleet = createFleet();
    fleet.focus = 2;
    const agent = child("review=a", "running", { inputTokens: 1990, outputTokens: 10, model: "Neon", toolCount: 2 });
    const agents = [child("done1", "reported"), child("interrupt", "stopped"), child("new", "delegated"), agent,
      child("bad", "failed", { result: "Permission denied" })];
    const first = dock(agents, { fleet });
    const tray = byRole(first, "omp.tray")!;
    expect(tray.p).toMatchObject({ hub: true, main: "idle", focus: 2 });
    expect(tray.c?.map(card => card.p?.status)).toEqual(["failed", "running", "queued", "done", "stopped"]);
    expect(byRole(first, "omp.tray.caption")?.p?.text).toBe("2 agents in the background");
    expect(byRole(first, "omp.hud")).toBeUndefined();
    expect(byRole(tray, "omp.tray.why")?.p?.text).toBe("Permission denied");
    expect(clicks(tray.c![0]!)).toEqual(["tray.thread=bad"]);
    expect(clicks(first)).toContain("agents.open");
    expect(clicks(first)).toContain("fleet.tape");
    const live = tray.c![1]!;
    expect(live.p).toMatchObject({ key: Bun.hash("agent:review=a").toString(36), ref: agent.id, acted: 1000 });
    expect(byRole(live, "omp.tray.time")?.p?.age).toBe(9000);
    expect(byRole(live, "omp.tray.stats")?.p?.text).toBe("2k tok");
    expect(byRole(live, "omp.tray.tools")?.c?.[0]?.p?.spans).toEqual([{ t: "/", s: "dim" }, { t: "2" }]);
    agent.state = "reported";
    agent.endedAt = 6000;
    agent.result = "All clear";
    const next = dock(agents, { fleet, busy: true, turnStartedAt: 1000 });
    expect(byRole(next, "omp.tray.caption")).toBeUndefined();
    expect(byRole(next, "omp.tray")?.p?.main).toBe("working");
    const settled = byRole(next, "omp.tray")!.c!.find(n => n.id === live.id)!;
    expect(settled.p).toMatchObject({ status: "done", acted: 6000 });
    expect(byRole(settled, "omp.tray.time")?.p).toMatchObject({ age: 5000, stopped: 5000 });
    expect(byRole(settled, "omp.tray.unread")?.p?.text).toBe("1");
    expect(clicks(settled)).toEqual(["tray.thread=review=a"]);
  });

  test("peek shows only recent events and does not offer unsupported operations", () => {
    const fleet = createFleet();
    fleet.peek = "scan";
    const agent = child("scan", "running", {
      prompt: "Review changes", events: [
        ...Array.from({ length: 5 }, (_, i) => ({ kind: "tool" as const, tool: `read${i}`, text: "", at: 1000 + i, state: "done" as const })),
        { kind: "tool", at: 2000, tool: "check", text: "", state: "run" },
      ],
    });
    const first = dock([agent], { fleet });
    const peek = byRole(first, "omp.tray.peek")!;
    expect(peek.p?.ref).toBe("scan");
    expect(byRole(peek, "omp.tray.peek.task")?.p?.text).toBe("Review changes");
    const tail = byRole(peek, "omp.tray.tail")!;
    expect(tail.c?.map(n => n.p?.state)).toEqual(["ok", "ok", "ok", "ok", "run"]);
    expect(byRole(tail, "omp.tray.ev.tool")?.p?.text).toBe("read1");
    expect(byRole(tail, "omp.tray.time")?.p?.age).toBe(8000);
    expect(clicks(peek)).toEqual(["tray.open=scan", "tray.peek="]);
    expect(byRole(peek, "omp.tray.peek.head")?.c?.find(n => n.p?.key === "open")?.p?.keys).toEqual(["enter"]);
    agent.state = "failed";
    expect(clicks(byRole(dock([agent], { fleet }), "omp.tray.peek")!)).toEqual(["tray.open=scan", "tray.dismiss=scan", "tray.peek="]);
    fleet.dismissed.add(agent.id);
    const dismissed = dock([agent], { fleet });
    expect(byRole(dismissed, "omp.tray")?.p?.peek).toBeUndefined();
    expect(byRole(dismissed, "omp.tray.peek")).toBeUndefined();
    fleet.peek = "done";
    const history = byRole(dock([agent], { fleet }), "omp.tray.done.item")!;
    expect(history.p).toMatchObject({ status: "failed", ref: "scan", actions: { click: "tray.open=scan" } });
  });

  test("quiet trays retain an activity seat and bound both faces and earlier entries", () => {
    const agents = Array.from({ length: 100 }, (_, i) => child(`child${i}`, "reported", { startedAt: i, endedAt: 100 + i }));
    const fleet = createFleet();
    fleet.peek = "done";
    const idle = dock(agents, { fleet });
    expect(byRole(idle, "omp.hud.activity")?.c).toEqual([]);
    const tray = byRole(idle, "omp.tray")!;
    expect(tray.p).toMatchObject({ quiet: true, peek: "done" });
    expect(tray.c?.filter(n => n.p?.item === "agent")).toHaveLength(48);
    expect(tray.c?.find(n => n.p?.item === "done")?.p?.count).toBe(52);
    const history = byRole(tray, "omp.tray.done")!;
    expect(history.c?.[0]?.p?.ref).toBe("child51");
    expect(byRole(history, "omp.tray.done.more")?.p?.text).toBe("+2 earlier");
    fleet.seen.add("child99");
    const active = dock([agents[99]!, child("other", "running")], { fleet });
    expect(byRole(active, "omp.tray")?.p?.quiet).toBeUndefined();
    expect(byRole(active, "omp.tray.done.item")?.p?.ref).toBe("child99");
    const fallback = dock(agents, { fleet, supportsTray: false });
    expect(byRole(fallback, "omp.tray")).toBeUndefined();
    expect(byRole(fallback, "omp.hud.seg")?.p?.aria).toBe("No agents running · 100 in this session");
    expect(clicks(byRole(fallback, "omp.hud")!)).toEqual(["agents.open"]);
    expect(clicks(fallback)).not.toContain("fleet.tape");
  });

  test("only verified, addressable children can take a follow-up; stop targets the ongoing child turn", () => {
    const agent = child("worker", "reported");
    const fleet = createFleet();
    fleet.peek = agent.id;
    fleet.canAddress = true;
    expect(clicks(dock([agent], { fleet }))).not.toContain("agent.steer=worker");
    agent.conversationId = "a8331c9f-e749-41fe-9c77-d876d6ba7781";
    expect(clicks(byRole(dock([agent], { fleet }), "omp.tray.peek")!)).toContain("agent.steer=worker");
    fleet.to = agent.id;
    const address = byRole(dock([agent], { fleet }), "omp.composer.to")!;
    expect(address.p).toMatchObject({ ref: agent.id, status: "done" });
    expect(address.c?.at(-1)?.p).toMatchObject({ actions: { click: "agent.unaddress" }, keys: ["escape"] });
    fleet.sending = agent.id;
    const sending = dock([agent], { fleet });
    expect(clicks(byRole(sending, "omp.composer.to")!)).toEqual(["tray.stop=worker"]);
    expect(clicks(sending)).not.toContain("agent.steer=worker");
    expect(JSON.stringify(sending)).not.toContain(agent.conversationId);
  });
});
