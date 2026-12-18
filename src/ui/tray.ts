import type { SubagentEvent, SubagentView } from "../acp/subagents.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode, TspNodeProps } from "../tsp/types.ts";
import { formatCompact, formatDuration } from "./composer.ts";
import { taskBrief, taskModel } from "./task-brief.ts";
import { type FleetState, fleetAddressable, fleetLive, fleetOrder, fleetStatus } from "./fleet.ts";

type Status = keyof typeof GLYPHS;
type TrayContext = { now: number; busy: boolean; fleet?: FleetState };
const GLYPHS = { failed: "▲", queued: "○", running: "●", done: "✓", stopped: "■" };
const TONES = { failed: "error", queued: "muted", running: "accent", done: "success", stopped: "muted" };
const QUIET_LIMIT = 48;
const DONE_LIMIT = 50;
const TAIL_LIMIT = 5;

function node(id: string, k: string, p: TspNodeProps, c?: TspNode[]): TspNode {
  p.key = id.slice(id.lastIndexOf(".") + 1);
  return c ? { id, k, p, c } : { id, k, p };
}

function agentCount(locale: Locale, count: number): string {
  return t(locale, count === 1 ? "tray.agent" : "tray.agents", { count });
}

export function buildPills(agents: readonly SubagentView[], locale: Locale): TspNode {
  let running = 0;
  for (const agent of agents) if (fleetLive(agent)) running++;
  const aria = running ? t(locale, "tray.running", { agents: agentCount(locale, running) })
    : t(locale, "tray.idle", { count: agents.length });
  const id = "dock.pills.running.agents";
  const children = [node(`${id}.icon`, "icon", { name: "users", tone: running ? "accent" : "muted" })];
  if (running) children.push(node(`${id}.count`, "text", { spans: [{ t: String(running), s: "num" }], wrap: "none" }));
  return node("dock.pills", "row", { role: "omp.hud", chatPart: "hud", justify: "end" }, [
    node("dock.pills.running", "row", { role: "omp.hud.pill", align: "center" }, [
      node(id, "row", {
        role: "omp.hud.seg", gap: "xs", align: "center", aria, title: `${aria}  Ctrl+S`, actions: { click: "agents.open" },
        hovercard: { k: "col", p: { role: "omp.hud.subagents", gap: "xs" },
          c: agents.slice(-8).map(a => ({ k: "row", p: { gap: "sm", align: "center" }, c: [
            { k: "text", p: { text: a.role, grow: 1, truncate: "end" } },
            { k: "text", p: { text: t(locale, `subagent.${a.state}`), tone: fleetLive(a) ? "accent" : "muted" } },
          ] })) },
      }, children),
    ]),
  ]);
}

function line(text: string): string {
  return text.slice(0, 240).replace(/\s+/g, " ").trim();
}

function dot(parent: string, status: Status): TspNode {
  return node(`${parent}.dot`, "text", {
    role: "omp.tray.dot", wrap: "none",
    spans: [{ t: GLYPHS[status], s: TONES[status], ...(status === "running" ? { fx: "pulse" } : {}) }],
  });
}

function name(parent: string, text: string, grow: boolean): TspNode {
  return node(`${parent}.name`, "text", {
    role: "omp.tray.name", text, wrap: "none", truncate: "end", ...(grow ? { grow: 1 } : { shrink: 1 }),
  });
}

function clock(head: TspNode[], id: string, agent: SubagentView, now: number): void {
  const live = fleetLive(agent);
  const end = live ? now : agent.endedAt;
  if (agent.startedAt === undefined || end === undefined) return;
  const age = Math.max(0, Math.round(end - agent.startedAt));
  head.push(node(`${id}.time`, "elapsed", { role: "omp.tray.time", age, format: "short", ...(!live ? { stopped: age } : {}) }));
}

function toolsText(locale: Locale, count?: number): string {
  return count === undefined ? "" : t(locale, count === 1 ? "tray.tool" : "tray.tools", { count });
}

function stats(agent: SubagentView, locale: Locale): string {
  const total = agent.inputTokens + agent.outputTokens;
  return total > 0 ? t(locale, "tray.tokens", { count: formatCompact(total) }) : "";
}

function agentCard(agent: SubagentView, ctx: TrayContext, locale: Locale): TspNode {
  const status = fleetStatus(agent);
  const id = `dock.tray.${Bun.hash(`agent:${agent.id}`).toString(36)}`;
  const h = `${id}.head`;
  const head = [dot(h, status), name(h, agent.role, true)];
  const seen = ctx.fleet?.seen.has(agent.id) || ctx.fleet?.peek === agent.id;
  if (!seen && !fleetLive(agent) && (agent.result || status === "failed")) {
    head.push(node(`${h}.unread`, "badge", { role: "omp.tray.unread", text: "1", tone: "warning" }));
  }
  clock(head, h, agent, ctx.now);
  if (agent.toolCount !== undefined) {
    head.push(node(`${h}.tools`, "row", { role: "omp.tray.tools", align: "center" }, [
      node(`${h}.tools.count`, "text", { spans: [{ t: "/", s: "dim" }, { t: String(agent.toolCount) }], wrap: "none" }),
      node(`${h}.tools.icon`, "icon", { name: "gear", tone: "muted" }),
    ]));
  }
  const last = agent.events?.at(-1);
  const call = last?.kind === "tool" && status !== "done" ? last : undefined;
  const label = t(locale, `subagent.${agent.state}`);
  const text = line(status === "done" ? agent.result || label : call?.text || agent.activities.at(-1) || label);
  const detail = call?.tool && text.startsWith(call.tool) ? text.slice(call.tool.length).trim() : text;
  const spans = call?.tool ? [{ t: call.tool, s: "strong" }, ...(detail ? [{ t: ` ${detail}` }] : [])] : [{ t: text }];
  const doing = [node(`${id}.doing.call`, "text", {
    role: "omp.tray.call", spans, wrap: "none", truncate: "end", grow: 1, shrink: 1,
  })];
  if (call?.state === "failed") doing.push(node(`${id}.doing.outcome`, "text", {
    role: "omp.tray.outcome", spans: [{ t: t(locale, "subagent.failed"), s: "error" }], wrap: "none", shrink: 0,
  }));
  const meta: TspNode[] = [];
  const model = taskModel(agent.model);
  if (model) meta.push(node(`${id}.meta.model`, "text", {
    role: "omp.tray.model", text: model, wrap: "none", truncate: "end", grow: 1, shrink: 1,
  }));
  const tokens = stats(agent, locale);
  if (tokens) meta.push(node(`${id}.meta.stats`, "text", { role: "omp.tray.stats", text: tokens, wrap: "none" }));
  const children = [
    node(h, "row", { role: "omp.tray.head", gap: "xs", align: "center" }, head),
    node(`${id}.doing`, "row", {
      role: "omp.tray.doing", gap: "sm", align: "center", ...(status === "failed" ? { tone: "error" } : {}),
    }, doing),
    node(`${id}.meta`, "row", { role: "omp.tray.meta", gap: "sm", align: "center" }, meta),
  ];
  const why = status === "failed" ? line(agent.result || (last?.kind === "error" ? last.text : "")) : "";
  if (why) children.push(node(`${id}.why`, "text", {
    role: "omp.tray.why", text: why, wrap: "none", truncate: "end", tone: "error",
  }));
  if (status === "failed" || status === "done") {
    children.push(node(`${id}.acts`, "row", { role: "omp.tray.acts", gap: "xs", align: "center" }, [
      node(`${id}.acts.thread`, "button", {
        text: t(locale, status === "failed" ? "tray.log" : "subagent.result"), size: "sm", variant: "default",
        actions: { click: `tray.thread=${agent.id}` },
      }),
    ]));
  }
  const acted = (!fleetLive(agent) ? agent.endedAt : undefined) ?? last?.at ?? agent.startedAt ?? 0;
  return node(id, "col", {
    role: "omp.tray.card", item: "agent", ref: agent.id, status, tone: TONES[status], acted,
    aria: [agent.role, agent.typeName, label, text, why, toolsText(locale, agent.toolCount)].filter(Boolean).join(", "),
  }, children);
}

function doneCard(done: SubagentView[], title: string): TspNode {
  const id = `dock.tray.${Bun.hash("done").toString(36)}`;
  const names = done.slice(0, 3).map(agent => agent.role).join(", ") + (done.length > 3 ? ` +${done.length - 3}` : "");
  return node(id, "col", {
    role: "omp.tray.card", item: "done", ref: "done", status: "done", tone: "success", count: done.length, aria: `${title}, ${names}`,
  }, [
    node(`${id}.head`, "row", { role: "omp.tray.head", gap: "xs", align: "center" }, [dot(`${id}.head`, "done"), name(`${id}.head`, title, true)]),
    node(`${id}.doing`, "text", { role: "omp.tray.doing", spans: [{ t: names }], wrap: "none", truncate: "end" }),
  ]);
}

function doneEntry(agent: SubagentView, locale: Locale): TspNode {
  const id = `dock.tray.peek.done.${Bun.hash(agent.id).toString(36)}`;
  const status = fleetStatus(agent);
  const duration = agent.endedAt !== undefined && agent.startedAt !== undefined ? formatDuration(agent.endedAt - agent.startedAt) : "";
  const meta = [taskModel(agent.model), duration, toolsText(locale, agent.toolCount)].filter(Boolean).join(" · ");
  const result = line(agent.result || agent.activities.at(-1) || "");
  const children = [dot(id, status), name(id, agent.role, false)];
  if (meta) children.push(node(`${id}.meta`, "text", { role: "omp.tray.meta", spans: [{ t: meta, s: "dim" }], wrap: "none" }));
  if (result) children.push(node(`${id}.line`, "text", {
    role: "omp.tray.line", text: result, wrap: "none", truncate: "end", grow: 1, shrink: 1,
  }));
  return node(id, "row", {
    role: "omp.tray.done.item", ref: agent.id, status, gap: "xs", align: "center", actions: { click: `tray.open=${agent.id}` },
    aria: [agent.role, t(locale, `subagent.${agent.state}`), meta, result].filter(Boolean).join(", "),
  }, children);
}

function eventRow(event: SubagentEvent, index: number, now: number, locale: Locale): TspNode {
  const id = `dock.tray.peek.tail.${index}`;
  const state = event.state === "run" ? "run" : event.state === "failed" || event.kind === "error" ? "err"
    : event.state === "done" || event.kind === "message" || event.kind === "result" ? "ok" : undefined;
  const tool = event.tool || (event.kind === "result" ? t(locale, "subagent.result") : event.kind === "error"
    ? t(locale, "subagent.failed") : event.kind === "message" ? t(locale, "tray.message") : event.text);
  const children = [
    node(`${id}.tool`, "text", { role: "omp.tray.ev.tool", text: tool, wrap: "none" }),
    node(`${id}.text`, "text", { role: "omp.tray.ev.text", text: tool === event.text ? "" : line(event.text), wrap: "none", truncate: "end", grow: 1 }),
  ];
  const age = now - event.at;
  if (state === "run" && age > 5000) children.push(node(`${id}.time`, "elapsed", { role: "omp.tray.time", age: Math.round(age), format: "short" }));
  return node(id, "row", { role: "omp.tray.ev", ...(state ? { state } : {}), gap: "xs", align: "center" }, children);
}

function peek(agent: SubagentView | undefined, done: SubagentView[], doneTitle: string, ctx: TrayContext, locale: Locale): TspNode {
  const { now, fleet } = ctx;
  const id = "dock.tray.peek";
  const h = `${id}.head`;
  const head = [dot(h, agent ? fleetStatus(agent) : "done"), name(h, agent?.role ?? doneTitle, false)];
  const body = [node(h, "row", { role: "omp.tray.peek.head", gap: "xs", align: "center" }, head)];
  if (agent) {
    const meta = [agent.typeName, taskModel(agent.model), toolsText(locale, agent.toolCount), stats(agent, locale)].filter(Boolean).join(" · ");
    if (meta) head.push(node(`${h}.meta`, "text", {
      role: "omp.tray.peek.meta", text: meta, wrap: "none", truncate: "end", grow: 1, shrink: 1,
    }));
    clock(head, h, agent, now);
    head.push(node(`${h}.open`, "button", {
      text: t(locale, "tray.open"), size: "sm", actions: { click: `tray.open=${agent.id}` }, keys: ["enter"],
    }));
    if (fleetAddressable(fleet, agent)) head.push(node(`${h}.steer`, "button", {
      text: t(locale, "tray.followUp"), size: "sm", actions: { click: `agent.steer=${agent.id}` },
    }));
    if (fleet?.sending === agent.id) head.push(node(`${h}.stop`, "button", {
      text: t(locale, "common.stop"), tone: "error", size: "sm", actions: { click: `tray.stop=${agent.id}` },
    }));
    else if (!fleetLive(agent)) head.push(node(`${h}.dismiss`, "button", {
      text: t(locale, "tray.dismiss"), size: "sm", actions: { click: `tray.dismiss=${agent.id}` },
    }));
    const task = taskBrief(agent);
    if (task) body.push(node(`${id}.task`, "text", { role: "omp.tray.peek.task", text: task, wrap: "none", truncate: "end" }));
    if (agent.events?.length) body.push(node(`${id}.tail`, "col", { role: "omp.tray.tail" },
      agent.events.slice(-TAIL_LIMIT).map((event, i) => eventRow(event, i, now, locale))));
  } else {
    const entries = done.slice(0, DONE_LIMIT).map(entry => doneEntry(entry, locale));
    if (done.length > DONE_LIMIT) entries.push(node(`${id}.done.more`, "text", {
      role: "omp.tray.done.more", text: t(locale, "tray.earlier", { count: done.length - DONE_LIMIT }), wrap: "none",
    }));
    body.push(node(`${id}.done`, "col", { role: "omp.tray.done" }, entries));
  }
  const close = t(locale, "common.close");
  head.push(node(`${h}.close`, "button", {
    text: "", size: "sm", icon: "x", aria: close, title: close, actions: { click: "tray.peek=" },
  }));
  return node(id, "col", { role: "omp.tray.peek", ref: agent?.id ?? "done" }, body);
}

/** ACP has no job consumption signal: an unseen report retains its face until read or dismissed. */
export function buildTray(agents: readonly SubagentView[], ctx: TrayContext, locale: Locale): { node: TspNode; caption?: TspNode } {
  const { fleet } = ctx;
  const cards: SubagentView[] = [];
  const done: SubagentView[] = [];
  let running = 0;
  let failed = false;
  for (const agent of agents) {
    if (fleetLive(agent)) running++;
    else if (fleet?.dismissed.has(agent.id)) {
      done.push(agent);
      continue;
    } else if (agent.state === "failed") failed = true;
    cards.push(agent);
  }
  const quiet = !running && !failed;
  const newest = (a: SubagentView, b: SubagentView) => (b.startedAt ?? 0) - (a.startedAt ?? 0);
  if (quiet && cards.length > QUIET_LIMIT) {
    cards.sort(newest);
    done.push(...cards.splice(QUIET_LIMIT));
  } else if (!quiet && fleet?.seen.size) {
    let keep = 0;
    for (const agent of cards) {
      if (!fleetLive(agent) && agent.state !== "failed" && fleet.seen.has(agent.id) && fleet.peek !== agent.id) done.push(agent);
      else cards[keep++] = agent;
    }
    cards.length = keep;
  }
  const children = cards.sort(fleetOrder).map(agent => agentCard(agent, ctx, locale));
  const selected = fleet?.peek && cards.find(agent => agent.id === fleet.peek);
  let doneTitle = "";
  if (done.length) {
    done.sort(newest);
    doneTitle = t(locale, quiet ? "tray.more" : "tray.done", { count: done.length });
    children.push(doneCard(done, doneTitle));
  }
  const ref = selected ? selected.id : fleet?.peek === "done" && done.length ? "done" : undefined;
  if (ref) children.push(peek(selected || undefined, done, doneTitle, ctx, locale));
  const tray = node("dock.tray", "col", {
    role: "omp.tray", hub: true, main: ctx.busy ? "working" : "idle", ...(quiet ? { quiet: true } : {}),
    focus: fleet?.focus ?? 0, ...(ref ? { peek: ref } : {}),
  }, children);
  if (ctx.busy || quiet) return { node: tray };
  return { node: tray, caption: node("dock.activity.caption", "text", {
    role: "omp.tray.caption", wrap: "none", truncate: "end",
    text: t(locale, running ? "tray.background" : "tray.finished", { agents: agentCount(locale, running || cards.length) }),
  }) };
}
