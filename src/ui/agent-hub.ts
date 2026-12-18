import type { SubagentEvent, SubagentView } from "../acp/subagents.ts";
import { EditorState } from "../editor/state.ts";
import { type Locale, type MessageKey, t } from "../i18n/index.ts";
import type { KeyEvent, TspEvent, TspNode } from "../tsp/types.ts";
import { formatCompact, formatDuration } from "./composer.ts";
import { fleetAddressable, fleetLive, fleetOrder, fleetStatus, type FleetState } from "./fleet.ts";
import { findSubstringHits } from "./log-viewer.ts";
import { taskBrief, taskModel } from "./task-brief.ts";

const HUB = "layer.agents";
const CHILD = "layer.agents.child";
const statuses = ["all", "running", "queued", "done", "failed", "stopped"] as const;
const kinds = ["all", "errors", "responses", "tools"] as const;
const ranges = ["all", "agent", "subtree"] as const;
const labels = {
  all: "common.all", running: "subagent.running", queued: "hub.queued", done: "hub.done",
  failed: "subagent.failed", stopped: "subagent.stopped", errors: "hub.errors",
  responses: "hub.responses", tools: "context.kv.tools", message: "hub.message",
  result: "subagent.result", tool: "hub.tool", error: "hub.error", assignment: "subagent.assignment",
} satisfies Record<string, MessageKey>;
const tones = { running: "pending", queued: "muted", done: "success", failed: "error", stopped: "warning" };

type Agents = readonly SubagentView[];
interface ChildPage { id: string; selected?: string; search: EditorState; conversation?: boolean }
const PAGE_SIZE = 24;
export interface AgentHubState {
  tab: "agents" | "activity";
  tree: boolean;
  status: typeof statuses[number];
  kind: typeof kinds[number];
  range: typeof ranges[number];
  follow: boolean;
  agent?: string;
  event?: string;
  search: Record<AgentHubState["tab"], EditorState>;
  editing: boolean;
  pages: ChildPage[];
  fleet?: FleetState;
}

export function createAgentHub(agents: Agents, id?: string): AgentHubState {
  const child = id && agents.some(a => a.id === id) ? id : undefined;
  return {
    tab: "agents", tree: false, status: "all", kind: "all", range: "all", follow: true,
    agent: child, pages: child ? [{ id: child, search: new EditorState() }] : [], editing: false,
    search: { agents: new EditorState(), activity: new EditorState() },
  };
}

export function agentHubFocus(state: AgentHubState): string {
  return state.pages.length ? CHILD : HUB;
}

interface Row {
  id: string;
  agent: SubagentView;
  depth?: number;
  entry?: Omit<SubagentEvent, "kind" | "at"> & { kind: SubagentEvent["kind"] | "assignment"; at?: number };
}

// Use the same order for rendering, pointer selection and keyboard traversal.
function roster(state: AgentHubState, agents: Agents): Row[] {
  const query = state.search.agents.text.trim().toLowerCase();
  const rows: Row[] = [];
  const sorted = agents.toSorted(fleetOrder);
  const children = new Map<string, SubagentView[]>();
  if (state.tree) {
    for (const agent of sorted) {
      if (!agent.parentId) continue;
      const siblings = children.get(agent.parentId);
      if (siblings) siblings.push(agent);
      else children.set(agent.parentId, [agent]);
    }
  }
  function visit(agent: SubagentView, depth: number) {
    const match = (state.status === "all" || fleetStatus(agent) === state.status) &&
      (!query || [agent.role, agent.id, agent.typeName, agent.model, agent.prompt, agent.result]
        .some(value => value?.toLowerCase().includes(query)));
    if (match) rows.push({ id: agent.id, agent, depth });
    for (const child of children.get(agent.id) ?? []) visit(child, match ? depth + 1 : depth);
  }
  const ids = state.tree ? new Set(agents.map(a => a.id)) : undefined;
  for (const agent of sorted) if (!agent.parentId || !ids?.has(agent.parentId)) visit(agent, 0);
  return rows;
}

// The same recorded event must be addressable in Activity and the child timeline.
function entries(agent: SubagentView, transcript: boolean, limit = Infinity): Row[] {
  const rows: Row[] = [];
  const prefix = `${agent.id}:`;
  if (transcript && agent.prompt) rows.push({ id: prefix + "prompt", agent,
    entry: { kind: "assignment", text: agent.prompt, at: agent.startedAt } });
  let events = agent.events ?? [];
  if (transcript && agent.earlierTools?.length) events = [...agent.earlierTools, ...events].sort((a, b) => a.at - b.at);
  let hasReport = false;
  let ordinal = 0;
  const start = Math.max(0, events.length - limit);
  // Events with identical timestamps still need consistent IDs in the recent preview.
  for (let i = start - 1; i >= 0 && events[i].at === events[start].at; i--) ordinal++;
  for (let i = start; i < events.length; i++) {
    const entry = events[i];
    if (i !== start) ordinal = events[i - 1].at === entry.at ? ordinal + 1 : 0;
    if (entry.text === agent.result && (entry.kind === "result" || entry.kind === "error")) hasReport = true;
    rows.push({ id: `${prefix}${entry.at}:${ordinal}`, agent, entry });
  }
  if (transcript && agent.followUps?.length) {
    agent.followUps.forEach((followUp, i) => rows.push({
      id: `${prefix}follow:${i}`, agent, entry: { kind: "assignment", ...followUp },
    }));
    rows.sort((a, b) => (a.entry!.at ?? 0) - (b.entry!.at ?? 0));
  }
  if (transcript && !events.length) {
    const legacy = agent.timeline?.split("\n") ?? agent.activities;
    legacy.forEach((text, i) => rows.push({ id: `${prefix}step:${i}`, agent, entry: { kind: "tool", text } }));
  }
  if (agent.result && !hasReport && !start && (transcript || agent.endedAt != null)) {
    if (rows.length === limit) rows.shift();
    rows.push({ id: prefix + "report", agent, entry: {
      kind: agent.state === "failed" ? "error" : "result", text: agent.result, at: agent.endedAt,
    } });
  }
  return rows;
}

/** Public entries only, including earlier tool summaries and follow-ups. */
export function agentConversation(agent: SubagentView, locale: Locale, markdown: boolean, now: number): TspNode[] {
  const rows = entries(agent, true);
  const nodes: TspNode[] = [{ id: "main.agent.title", k: "row", p: {
    role: "omp.hub.title", align: "center", gap: "sm", actions: { click: `tray.open=${agent.id}` },
  }, c: [
    { id: "main.agent.role", k: "text", p: { text: agent.role, grow: 1, truncate: "end" } },
    { id: "main.agent.status", k: "text", p: { text: t(locale, `subagent.${agent.state}`), tone: "muted" } },
  ] }];
  for (const { id: ref, entry } of rows) {
    if (!entry) continue;
    const id = `main.agent.${ref}`;
    const at = entry.at;
    if (entry.kind === "tool") {
      const active = fleetLive(agent) && entry.state === "run" && !entry.endedAt;
      const error = entry.state === "failed" || entry.state === "stopped";
      nodes.push({ id, k: "tool", p: {
        key: ref, role: "omp.tool.task", name: "task", frame: "inline", at, title: entry.tool ?? entry.text,
        ...(entry.tool && entry.tool !== entry.text ? { target: entry.text } : {}),
        status: active ? "running" : error ? "error" : "done",
        ...(active && at !== undefined ? { age: Math.max(0, now - at) } : {}),
        ...(at !== undefined && entry.endedAt !== undefined ? { took: Math.max(0, entry.endedAt - at) } : {}),
      } });
    } else {
      const prompt = entry.kind === "assignment";
      const error = entry.kind === "error";
      nodes.push({ id, k: "col", p: {
        key: ref, role: prompt ? "omp.user" : "omp.assistant", chatPart: prompt ? "prompt" : "reply", at,
      }, c: [{ id: `${id}.body`, k: markdown && !prompt && !error ? "md" : "text", p: {
        key: "body", text: entry.text, wrap: "word", ...(error ? { tone: "error" } : {}),
      } }] });
    }
  }
  return nodes;
}

function activity(state: AgentHubState, agents: Agents): Row[] {
  const query = state.search.activity.text.trim().toLowerCase();
  const members = new Set([state.agent]);
  if (state.range === "subtree") {
    // The roster may arrive in any order, including grandchildren before their parents.
    const parents = new Map(agents.map(a => [a.id, a.parentId]));
    for (const agent of agents) {
      let id = agent.parentId;
      while (id && !members.has(id)) id = parents.get(id);
      if (id) members.add(agent.id);
    }
  }
  const rows: Row[] = [];
  for (const agent of agents) {
    if (state.range !== "all" && !members.has(agent.id)) continue;
    for (const row of entries(agent, false)) {
      const e = row.entry!;
      if (state.kind === "tools" && e.kind !== "tool") continue;
      if (state.kind === "errors" && e.kind !== "error" && e.state !== "failed") continue;
      if (state.kind === "responses" && e.kind !== "result" && e.kind !== "message") continue;
      if (query && ![e.text, e.tool, agent.id, agent.role].some(s => s?.toLowerCase().includes(query))) continue;
      rows.push(row);
    }
  }
  return rows.sort((a, b) => a.entry!.at! - b.entry!.at!);
}

function selection(state: AgentHubState, agents: Agents) {
  const page = state.pages.at(-1);
  if (page) {
    const agent = agents.find(a => a.id === page.id);
    const all = agent ? entries(agent, true) : [];
    const query = page.search.text.trim().toLowerCase();
    const rows = query ? all.filter(row => row.entry!.text.toLowerCase().includes(query)) : all;
    const latest = rows.at(-1);
    if (!query) for (const child of agents) if (child.parentId === page.id) rows.push({ id: `child:${child.id}`, agent: child });
    const selected = rows.find(r => r.id === page.selected) ?? latest ?? rows[0];
    // A child row is a navigation target; the page's actions always belong
    // to its owner, even when it has no activity and the child is selected.
    return { rows, selected, agent };
  }
  if (state.tab === "agents" || (state.range !== "all" && !state.agent)) {
    const rows = roster(state, agents);
    const selected = rows.find(r => r.id === state.agent) ?? rows[0];
    state.agent = selected?.id;
    if (state.tab === "agents") return { rows, selected, agent: selected?.agent };
  }
  const rows = activity(state, agents);
  const selected = (!state.follow ? rows.find(r => r.id === state.event) : undefined) ?? rows.at(-1);
  state.event = selected?.id;
  return { rows, selected, agent: selected?.agent };
}

function select(state: AgentHubState, row: Row) {
  const page = state.pages.at(-1);
  if (page) page.selected = row.id;
  else if (state.tab === "agents") state.agent = row.id;
  else {
    state.event = row.id;
    state.follow = false;
  }
}

function openPage(state: AgentHubState, agent: SubagentView, selected?: string) {
  state.editing = false;
  state.pages.push({ id: agent.id, selected, search: new EditorState() });
}

function back(state: AgentHubState): string | undefined {
  const page = state.pages.at(-1);
  const editor = page?.search ?? state.search[state.tab];
  if (page && !state.editing && !editor.text) {
    if (page.conversation) page.conversation = false;
    else state.pages.pop();
    return;
  }
  if (state.editing || editor.text) {
    state.editing = false;
    editor.clear();
    return;
  }
  return "close";
}

function cycle<T>(options: readonly T[], current: T): T {
  return options[(options.indexOf(current) + 1) % options.length]!;
}

export function agentHubEvent(state: AgentHubState, agents: Agents, ev: TspEvent): string | undefined {
  const page = state.pages.at(-1);
  if (ev.ev === "action" && ev.act === "transcript" && !page && state.tab === "agents") {
    const agent = agents.find(a => a.id === state.agent);
    if (!agent || !ev.id?.startsWith(`${HUB}.recent.`)) return;
    const selected = ev.id.slice(`${HUB}.recent.`.length);
    if (entries(agent, false).some(row => row.id === selected)) openPage(state, agent, selected);
    return;
  }
  if (ev.id && ev.id !== agentHubFocus(state)) return;
  const editor = page?.search ?? state.search[state.tab];
  if (ev.ev === "select" || ev.ev === "activate") {
    const row = selection(state, agents).rows.find(r => r.id === ev.item);
    if (!row) return;
    select(state, row);
    if (ev.ev === "activate" && (!page || !row.entry)) openPage(state, row.agent, row.entry && row.id);
    return;
  }
  if (ev.ev === "search" || ev.ev === "change") {
    const text = ev.text ?? ev.value;
    if (typeof text === "string") editor.setText(text, ev.cursor);
    return;
  }
  if (ev.ev !== "action") return;
  const { act, value } = ev;
  if (act === "close") return "close";
  if (act === "back") return back(state);
  if (act === "tape") return "fleet.tape";
  if (page) {
    if (act === "filter") { state.editing = true; return; }
    if (act === "clear") { editor.clear(); return; }
    if (act === "conversation") { page.conversation = !page.conversation; return; }
    if (act === "earlier" || act === "later") {
      const { rows, selected } = selection(state, agents);
      if (!selected) return;
      const next = rows.indexOf(selected) + (act === "earlier" ? -PAGE_SIZE : PAGE_SIZE);
      select(state, rows[Math.max(0, Math.min(rows.length - 1, next))]!);
      return;
    }
  }
  if (!page) {
    if (act === "tab" && (value === "agents" || value === "activity")) {
      state.tab = value;
      state.editing = false;
      return;
    }
    if (act === "filter") { state.editing = true; return; }
    if (act === "clear") { editor.clear(); return; }
    if (act === "scope") {
      if (state.tab === "agents") state.status = statuses.find(s => s === value) ?? state.status;
      else state.kind = kinds.find(k => k === value) ?? state.kind;
      return;
    }
    if (state.tab === "agents" && act === "view") { state.tree = !state.tree; return; }
    if (state.tab === "activity" && act === "agents") { state.range = cycle(ranges, state.range); return; }
    if (state.tab === "activity" && act === "follow") {
      if (state.follow) selection(state, agents);
      state.follow = !state.follow;
      return;
    }
  }
  const { agent, selected } = selection(state, agents);
  if (!agent) return;
  if (act === "open" && selected && (!page || !selected.entry)) openPage(state, selected.agent, selected.entry && selected.id);
  if (act === "parent" && agent.parentId && agent.parentId !== page?.id) {
    const parent = agents.find(a => a.id === agent.parentId);
    if (parent) openPage(state, parent);
  }
  if (act === "steer" && page?.id === agent.id && fleetAddressable(state.fleet, agent)) return `agent.steer=${agent.id}`;
  if (act === "thread") return `fleet.thread=${agent.id}`;
  if (act === "copy" && agent.result) return `fleet.copy=${agent.id}`;
}

export function agentHubKey(state: AgentHubState, agents: Agents, key: KeyEvent): string | undefined {
  const name = key.name;
  if (key.ctrl && name === "s") return "close";
  if (name === "escape") return back(state);
  const editor = state.pages.at(-1)?.search ?? state.search[state.tab];
  if (state.editing) {
    if (name === "enter") state.editing = false;
    else if (name === "left") editor.moveLeft(key.ctrl);
    else if (name === "right") editor.moveRight(key.ctrl);
    else if (name === "home") editor.moveHome();
    else if (name === "end") editor.moveEnd();
    else if (name === "backspace") editor.backspace(key.ctrl);
    else if (name === "delete") editor.deleteForward(key.ctrl);
    else if (key.ctrl && name === "u") editor.clear();
    else if (key.text) editor.insert(key.text.replace(/[\r\n]+/g, " "));
    return;
  }
  const action = (act: string, value?: string) => agentHubEvent(state, agents, { ev: "action", act, value });
  if (key.ctrl && name === "c") return action("copy");
  if (key.ctrl || key.meta || key.alt) return;
  const page = state.pages.at(-1);
  const events = state.tab === "activity";
  if (name === "enter" || name === "right") return action("open");
  if (name === "p") return action("parent");
  if (page && name === "s") return action("steer");
  if (page && name === "v") return action("conversation");
  if (page && (name === "/" || key.text === "/")) return action("filter");
  if (page && (name === "[" || name === "]")) return action(name === "[" ? "earlier" : "later");
  if (name === "@" || key.text === "@") return action("thread");
  if (name === "a") return action("tape");
  if (name === "left" || name === "backspace") return !page && events ? action("tab", "agents") : back(state);
  if (!page) {
    if (name === "1" || name === "2" || name === "tab") return action("tab", name === "1" || (name === "tab" && events) ? "agents" : "activity");
    if (name === "/" || key.text === "/") return action("filter");
    if (name === "f") return action("scope", events ? cycle(kinds, state.kind) : cycle(statuses, state.status));
    if (events && name === "s") return action("agents");
    if (events && (name === "space" || key.text === " ")) return action("follow");
    if (!events && name === "t") return action("view");
  }
  const moves: Record<string, number> = { j: 1, k: -1, up: -1, down: 1, pageup: -10, pagedown: 10, home: -Infinity, end: Infinity };
  if (!Object.hasOwn(moves, name)) return;
  const { selected, rows } = selection(state, agents);
  if (selected) select(state, rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(selected) + moves[name]))]!);
}

function elapsed(agent: SubagentView, now: number): number | undefined {
  const end = agent.endedAt ?? (fleetLive(agent) ? now : undefined);
  if (agent.startedAt != null && end != null) return Math.max(0, end - agent.startedAt);
}

function summary(agents: Agents, locale: Locale, now: number) {
  let requests = 0, tools = 0, tokens = 0, duration = 0;
  for (const a of agents) {
    requests += a.requests ?? 0;
    tools += a.toolCount ?? a.activities.length;
    tokens += a.inputTokens + a.outputTokens;
    duration += elapsed(a, now) ?? 0;
  }
  return [duration && formatDuration(duration), requests && `${t(locale, "hub.requests")} ${requests}`,
    tools && `${t(locale, "context.kv.tools")} ${tools}`, tokens && `${t(locale, "hub.tokens")} ${formatCompact(tokens)}`]
    .filter(Boolean).join(" · ");
}

function oneLine(text: string) {
  return text.slice(0, 180).replace(/\s+/g, " ").trim();
}

function eventTime(e: NonNullable<Row["entry"]>, now: number) {
  if (e.at == null) return "";
  const time = new Date(e.at).toTimeString().slice(0, 8);
  const end = e.endedAt ?? (e.state === "run" ? now : undefined);
  return end == null ? time : `${time} · ${formatDuration(end - e.at)}`;
}

function item(row: Row, locale: Locale, now: number, query: string) {
  const { agent, id, entry } = row;
  if (entry) {
    const label = oneLine(entry.text) || entry.tool || t(locale, labels[entry.kind]);
    const failed = entry.kind === "error" || entry.state === "failed";
    return {
      id, label, hits: findSubstringHits(label, query), node: entry.kind === "tool" ? "tool" : entry.kind === "assignment" ? "user" : "assistant",
      icon: failed ? "x-circle" : entry.kind === "tool" ? "wrench" : "message",
      tone: failed ? "error" : entry.state === "stopped" ? "warning" : undefined,
      dot: entry.state === "run" ? "pending" : undefined,
      facts: { agent: agent.role, at: eventTime(entry, now) },
    };
  }
  const duration = elapsed(agent, now);
  return {
    id, label: agent.role, depth: row.depth, node: "marker",
    hits: findSubstringHits(agent.role, query), dot: tones[fleetStatus(agent)],
    detail: taskBrief(agent) ?? agent.typeName ?? taskModel(agent.model) ?? "",
    badges: [{ text: t(locale, `subagent.${agent.state}`), tone: tones[fleetStatus(agent)] }],
    facts: { time: duration == null ? "" : formatDuration(duration), req: agent.requests ?? "",
      tools: agent.toolCount ?? agent.activities.length, tok: agent.inputTokens + agent.outputTokens },
  };
}

function preview(agent: SubagentView, agents: Agents, locale: Locale, now: number, page?: ChildPage, selected?: Row): TspNode[] {
  const base = page ? CHILD : HUB;
  const parent = agent.parentId && agents.find(a => a.id === agent.parentId);
  const items = [{ k: t(locale, "hub.reference"), v: `#${agents.indexOf(agent) + 1}` }];
  if (agent.model) items.push({ k: t(locale, "context.kv.model"), v: agent.model });
  if (parent) items.push({ k: t(locale, "hub.parent"), v: parent.role });
  const nodes: TspNode[] = [
    { id: `${base}.title`, k: "row", p: { role: "omp.hub.title", gap: "sm", align: "center" }, c: [
      { id: `${base}.name`, k: "text", p: { role: "omp.picker.title", text: agent.role, truncate: "end" } },
      { id: `${base}.status`, k: "badge", p: { text: t(locale, `subagent.${agent.state}`), tone: tones[fleetStatus(agent)] } },
    ] },
    { id: `${base}.facts`, k: "kv", p: { role: "omp.hub.kv", layout: "grid", items } },
  ];
  function section(key: string, head: string, text: string) {
    const id = `${base}.${key}`;
    nodes.push({ id, k: "section", p: { head }, c: [{ id: `${id}.body`, k: "text", p: { text, wrap: "word" } }] });
  }
  if (page && selected?.entry) {
    const e = selected.entry;
    section("entry", [t(locale, labels[e.kind]), eventTime(e, now)].filter(Boolean).join(" · "), e.text);
  } else if (agent.prompt) section("assignment", t(locale, "subagent.assignment"), agent.prompt);
  if (!page) {
    const recent = entries(agent, false, 20);
    if (recent.length) nodes.push({
      id: `${base}.recent`, k: "section", p: { head: t(locale, "hub.recent"), role: "omp.hub.activity" },
      c: recent.map(row => {
        const id = `${base}.recent.${row.id}`;
        const e = row.entry!;
        const failed = e.state === "failed" || e.kind === "error";
        const title = e.tool ?? t(locale, labels[e.kind]);
        const detail = e.tool && e.text.startsWith(e.tool) ? e.text.slice(e.tool.length).trim() : e.text;
        // Tern styles the four slots of this role by position; only the last may shrink.
        return {
          id, k: "row", p: { role: "omp.hub.activity.row", gap: "sm", align: "baseline",
            actions: { click: "transcript" }, title: t(locale, "hub.open") },
          c: [
            { id: `${id}.time`, k: "text", p: { spans: [{ t: eventTime(e, now).slice(0, 8), s: "mono dim" }] } },
            { id: `${id}.glyph`, k: "text", p: { spans: [{
              t: failed ? "×" : e.state === "done" ? "✓" : "·",
              s: failed ? "error" : e.state === "done" ? "success" : "muted",
            }] } },
            { id: `${id}.title`, k: "text", p: { spans: [{ t: title, s: "mono muted" }], wrap: "none" } },
            { id: `${id}.detail`, k: "text", p: { text: oneLine(detail), truncate: "end", grow: 1 } },
          ],
        };
      }),
    });
    else if (agent.timeline) section("timeline", t(locale, "hub.recent"), agent.timeline);
  }
  if (agent.result && selected?.entry?.text !== agent.result) section("report", t(locale, "subagent.result"), agent.result);
  return nodes;
}

export function buildAgentHub(state: AgentHubState, agents: Agents, locale: Locale, now: number, fleet?: FleetState): TspNode {
  state.fleet = fleet;
  const { rows, selected, agent } = selection(state, agents);
  const page = state.pages.at(-1);
  const events = !page && state.tab === "activity";
  const editor = page?.search ?? state.search[state.tab];
  const query = editor.text.trim().toLowerCase();
  const first = page && selected ? Math.floor(rows.indexOf(selected) / PAGE_SIZE) * PAGE_SIZE : 0;
  const visible = page ? rows.slice(first, first + PAGE_SIZE) : rows;
  const anchor = agents.find(a => a.id === state.agent);
  const rangeLabel = !anchor || state.range === "all" ? t(locale, "hub.allAgents") : state.range === "agent"
    ? anchor.role : t(locale, "hub.subtree", { agent: anchor.role });
  const actions: Array<Record<string, unknown>> = [];
  if (selected && (!page || !selected.entry)) actions.push({ id: "open", label: t(locale, "hub.open"), keys: ["enter"], primary: true });
  if (events) {
    actions.push({ id: "follow", label: t(locale, "hub.follow"), keys: ["space"], on: state.follow });
    if (anchor) actions.push({ id: "agents", label: rangeLabel, keys: ["s"] });
  } else if (!page) actions.push({ id: "view", label: t(locale, "hub.tree"), keys: ["t"], on: state.tree });
  if (page) {
    actions.push({ id: "conversation", label: t(locale, "hub.conversation"), keys: ["v"], on: !!page.conversation });
    if (first) actions.push({ id: "earlier", label: t(locale, "hub.earlier"), keys: ["["] });
    if (first + PAGE_SIZE < rows.length) actions.push({ id: "later", label: t(locale, "hub.later"), keys: ["]"] });
  }
  actions.push({ id: "filter", label: t(locale, "transcript.tool.search"), keys: ["/"] });
  if (agent?.parentId && agent.parentId !== page?.id && agents.some(a => a.id === agent.parentId)) {
    actions.push({ id: "parent", label: t(locale, "hub.parent"), keys: ["p"] });
  }
  if (agent && page?.id === agent.id && fleetAddressable(fleet, agent)) {
    actions.push({ id: "steer", label: t(locale, "hub.steer"), keys: ["s"], primary: true });
  }
  if (agent?.result) actions.push({ id: "copy", label: t(locale, "hub.copy"), keys: ["ctrl", "c"] });
  if (agent) actions.push({ id: "thread", label: t(locale, "hub.thread"), keys: ["@"] });
  if (fleet?.canTape) actions.push({ id: "tape", label: t(locale, "hub.tape"), keys: ["a"] });
  actions.push({ id: page ? "back" : "close", label: t(locale, page ? "hub.back" : "common.close"), keys: ["esc"], end: true });
  const counts = { all: agents.length, running: 0, queued: 0, done: 0, failed: 0, stopped: 0 };
  if (!page && !events) for (const a of agents) counts[fleetStatus(a)]++;
  const scopes = page ? undefined : events
    ? kinds.map(id => ({ id, label: t(locale, labels[id]) }))
    : statuses.map(id => ({ id, label: t(locale, labels[id]), count: counts[id] }));
  const owner = page ? agents.find(a => a.id === page.id) : undefined;
  return {
    id: agentHubFocus(state), k: "picker",
    p: {
      key: page ? "child" : "agents", role: "omp.hub", icon: page ? "message" : "users", size: "lg", focus: "list",
      title: page ? `${owner?.role ?? t(locale, "transcript.tool.agent")} · ${t(locale, "hub.readOnly")}` : t(locale, "hub.title"),
      subtitle: summary(owner ? [owner] : agents, locale, now),
      noun: t(locale, events || page ? "hub.events" : "hub.title"),
      tabs: page ? undefined : [{ id: "agents", label: t(locale, "hub.title") }, { id: "activity", label: t(locale, "hub.activity") }],
      tab: page ? undefined : state.tab, scopes, scope: page ? undefined : events ? state.kind : state.status,
      query: state.editing || editor.text ? editor.text : null, cursor: editor.cursor,
      placeholder: t(locale, events || page ? "hub.search" : "hub.filter"),
      layout: page ? "timeline" : !events && state.tree ? "tree" : "rows", preview: !events && agent ? "side" : "none",
      columns: page || events ? [
        ...(!page ? [{ id: "agent", head: t(locale, "transcript.tool.agent"), format: "text", priority: 2 }] : []),
        { id: "at", head: t(locale, "logs.col.time"), format: "dim", priority: 1 },
      ] : [
        { id: "time", head: t(locale, "logs.col.time"), format: "dim", priority: 5 },
        { id: "req", head: t(locale, "hub.requests"), format: "num", priority: 2 },
        { id: "tools", head: t(locale, "context.kv.tools"), format: "num", priority: 1 },
        { id: "tok", head: t(locale, "hub.tokens"), format: "num", priority: 3 },
      ],
      items: visible.map(row => item(row, locale, now, query)), selected: selected?.id ?? null,
      total: events || page ? undefined : agents.length,
      empty: t(locale, query || (events ? state.kind !== "all" : !page && state.status !== "all") ? "hub.noMatches" : events || page ? "hub.noEvents" : "hub.empty"),
      actions,
    },
    c: page?.conversation ? [{
      id: `${CHILD}.transcript`, k: "col", p: { role: "omp.hub.transcript", gap: "sm" },
      c: visible.flatMap(row => {
        const e = row.entry;
        if (!e) return [];
        const id = `${CHILD}.transcript.${row.id}`;
        const title = [e.tool ?? t(locale, labels[e.kind]), eventTime(e, now)].filter(Boolean).join(" · ");
        return [{
          id, k: "col", p: { key: row.id, gap: "xs" }, c: [
            { id: `${id}.title`, k: "text", p: { spans: [{ t: title, s: row === selected ? "accent strong" : "dim" }] } },
            { id: `${id}.body`, k: "text", p: { text: e.text, wrap: "word", ...(e.kind === "error" ? { tone: "error" } : {}) } },
          ],
        }];
      }),
    }] : !events && agent ? preview(agent, agents, locale, now, page, selected) : [],
  };
}
