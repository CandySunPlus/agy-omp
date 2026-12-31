import type { ShellJob, ShellJobs } from "../acp/jobs.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspEvent, TspNode, TspNodeProps, TspPropNode } from "../tsp/types.ts";
import { buildActionButton, formatDuration } from "./composer.ts";
import type { ToolBlock, TranscriptContext } from "./transcript.ts";

const panel = "layer.jobs";
const tones = { queued: "muted", running: "pending", completed: "success", failed: "error", cancelled: "muted" };
const tileTones = { queued: "muted", running: "accent", completed: "success", failed: "error", cancelled: "warning" };
const glyphs = { queued: "○", running: "●", completed: "✓", failed: "✕", cancelled: "■" };
const order = { running: 0, queued: 1, failed: 2, cancelled: 3, completed: 4 };

function node(id: string, k: string, p: TspNodeProps, c?: TspNode[]): TspNode {
  p.key = id.slice(id.lastIndexOf(".") + 1);
  return c ? { id, k, p, c } : { id, k, p };
}

function label(job: ShellJob): string {
  return (job.intent || job.command || job.id).slice(0, 200).replace(/\s+/g, " ").trim();
}

function age(job: ShellJob, now: number): number {
  return Math.max(0, (job.endedAt ?? now) - job.startedAt);
}

function elapsed(id: string, job: ShellJob, now: number, role?: string): TspNode {
  const ms = age(job, now);
  return node(`${id}.time`, "elapsed", {
    ...(role ? { role } : {}), age: ms, format: "short", ...(job.endedAt !== undefined ? { stopped: ms } : {}),
  });
}

function jobHover(job: ShellJob, locale: Locale): TspPropNode {
  const c: TspPropNode[] = [{
    k: "text", p: { spans: [
      { t: t(locale, `jobs.${job.status}`), s: tones[job.status] },
      { t: ` · ${job.commandId ?? job.id}`, s: "dim" },
    ] },
  }];
  if (job.command) c.push({ k: "text", p: { spans: [{ t: job.command, s: "mono" }], wrap: "word" } });
  if (job.cwd) c.push({ k: "text", p: { spans: [{ t: job.cwd, s: "path" }], truncate: "end", wrap: "none" } });
  if (job.output) {
    const log = job.output.slice(-900);
    c.push({ k: "text", p: { spans: [{ t: log.split("\n").slice(-5).join("\n"), s: "mono" }], wrap: "word" } });
  }
  return { k: "col", p: { role: "omp.jobs.hovercard", gap: "xs", max: { w: "64ch" } }, c };
}

export function buildJobLines(live: readonly ShellJob[], now: number, working: boolean, locale: Locale): TspNode {
  const rows: TspNode[] = [];
  const hook = (id: string) => working ? [node(`${id}.hook`, "text", { role: "omp.hud.job.hook", spans: [] })] : [];
  const more = Math.max(0, live.length - 2);
  // The two newest calls holding the turn have priority, in launch order.
  let first = live.length - 2, last = live.length - 1;
  if (more) {
    const held = live.findLastIndex(job => job.holds === true);
    if (held >= 0) {
      const earlier = live.findLastIndex((job, i) => i < held && job.holds === true);
      if (earlier >= 0) { first = earlier; last = held; }
      else if (held !== last) first = held;
    }
  }
  for (let i = more; i < live.length; i++) {
    const job = live[i === live.length - 1 ? last : first]!;
    const queued = job.status === "queued";
    const tail = queued ? t(locale, "jobs.queued") : job.tail;
    const id = `dock.jobs.${Bun.hash(job.id).toString(36)}`;
    const name = label(job);
    const click = `jobs.open=${job.id}`;
    rows.push(node(id, "row", {
      role: "omp.hud.job", ref: job.id, status: job.status, gap: "xs", align: "center",
      aria: tail ? `${name}, ${tail}` : name, hovercard: jobHover(job, locale),
      actions: { click, menu: [{ id: click, label: t(locale, "jobs.details") }] },
    }, [
      ...hook(id),
      node(`${id}.dot`, "text", { role: queued ? "omp.hud.job.dot.queued" : "omp.hud.job.dot", spans: [] }),
      node(`${id}.icon`, "text", { role: "omp.hud.job.icon", spans: [{ t: "$", s: "mono" }], title: "bash" }),
      node(`${id}.name`, "text", { role: "omp.hud.job.name", text: name, title: job.command || name, wrap: "none", truncate: "end", shrink: 1 }),
      node(`${id}.tail`, "text", { role: "omp.hud.job.tail", spans: tail ? [{ t: tail, s: "dim" }] : [], wrap: "none", truncate: "end", grow: 1, shrink: 1 }),
      elapsed(id, job, now, "omp.hud.job.time"),
    ]));
  }
  if (more) rows.push(node("dock.jobs.more", "row", {
    role: "omp.hud.job.more", gap: "xs", align: "center", actions: { click: "jobs.open" },
  }, [
    ...hook("dock.jobs.more"),
    node("dock.jobs.more.count", "text", { spans: [{ t: t(locale, "jobs.more", { count: more }), s: "dim" }], wrap: "none" }),
  ]));
  return node("dock.jobs", "col", { role: "omp.hud.jobs" }, rows);
}

function summary(jobs: readonly ShellJob[], locale: Locale) {
  const counts = { running: 0, queued: 0, completed: 0, failed: 0, cancelled: 0 };
  for (const job of jobs) counts[job.status]++;
  const active = counts.running + counts.queued;
  const count = jobs.length;
  const title = t(locale, !active ? "jobs.settled" : active === count ? "jobs.waitAll" : "jobs.waitSome", { count, active });
  const spans = [{ t: title, s: "toolTitle strong" }];
  if (counts.queued) spans.push({ t: ` ${t(locale, "jobs.queuedCount", { count: counts.queued })}`, s: "muted" });
  if (counts.completed) spans.push({ t: ` ${t(locale, "jobs.doneCount", { count: counts.completed })}`, s: "success" });
  if (counts.failed) spans.push({ t: ` ${t(locale, "jobs.failedCount", { count: counts.failed })}`, s: "error" });
  if (counts.cancelled) spans.push({ t: ` ${t(locale, "jobs.cancelledCount", { count: counts.cancelled })}`, s: "warning" });
  return { spans, tone: counts.failed ? "warning" : active ? "info" : "success" };
}

function tiles(base: string, jobs: readonly ShellJob[], now: number, locale: Locale, open?: string): TspNode {
  const sheet = base === panel;
  const id = `${base}.tiles`;
  return node(id, "row", { role: "omp.job.tiles", gap: "none", wrap: true }, jobs.map(job => {
    const key = `${id}.${Bun.hash(job.id).toString(36)}`;
    const head = `${key}.head`;
    const title = label(job);
    const ref = job.commandId ?? job.id;
    const picked = open === job.id;
    const tone = tileTones[job.status];
    const pulse = job.status === "running" && job.endedAt === undefined;
    const children = [node(head, "row", { role: "omp.job.tile.head", gap: "xs", align: "center" }, [
      node(`${head}.dot`, "text", { role: "omp.job.tile.dot", wrap: "none",
        spans: [{ s: tone, t: glyphs[job.status], ...(pulse ? { fx: "pulse" } : {}) }] }),
      node(`${head}.title`, "text", { role: "omp.job.tile.title", spans: [{ t: title }], grow: 1, wrap: "none", truncate: "end" }),
      ...(ref === title ? [] : [node(`${head}.id`, "text", { role: "omp.job.tile.id", spans: [{ s: "dim", t: ref }], wrap: "none" })]),
      elapsed(head, job, now),
    ])];
    const stage = job.status === "queued" ? t(locale, "jobs.queued") : job.tail;
    const spans: { t: string; s?: string }[] = [];
    if (job.exitCode) spans.push({ s: "error", t: t(locale, "jobs.exitLabel", { code: job.exitCode }) });
    if (stage) {
      if (spans.length) spans.push({ s: "dim", t: " · " });
      spans.push({ t: stage.length > 120 ? `${stage.slice(0, 119)}…` : stage });
    }
    if (spans.length) children.push(node(`${key}.lead`, "text", { role: "omp.job.tile.lead", spans, wrap: "word" }));
    return node(key, "col", {
      role: "omp.job.tile", gap: "xs", tone, hovercard: jobHover(job, locale), ...(picked ? { mark: "pick" } : {}),
      title: t(locale, sheet ? "jobs.details" : picked ? "jobs.hideOutput" : "jobs.showOutput"),
      aria: `${title}, ${t(locale, `jobs.${job.status}`)}`,
      actions: { click: `${sheet ? "jobs.select" : "job.output"}=${job.id}` },
    }, children);
  }));
}

export function toggleJobOutput(tool: ToolBlock, id: string): boolean {
  if (!tool.jobWait?.some(job => job.id === id)) return false;
  tool.openJob = tool.openJob === id ? undefined : id;
  return true;
}

type WaitContext = Pick<TranscriptContext, "now" | "toolsExpandedAll" | "supportsAnsiKind" | "supportsCodeKind">;

function consoleBox(base: string, job: ShellJob, ctx: WaitContext, locale: Locale, single: boolean): TspNode {
  const id = `${base}.console-${Bun.hash(job.id).toString(36)}`;
  const children: TspNode[] = [];
  if (!single && job.command) children.push(node(`${id}.input`, ctx.supportsCodeKind ? "code" : "text", {
    role: "omp.wait.command", text: job.command, ...(ctx.supportsCodeKind ? { lang: "bash", wrap: true } : { wrap: "word" }),
  }));
  children.push(job.output ? node(`${id}.output`, ctx.supportsAnsiKind ? "ansi" : "text", {
    role: "omp.wait.output", text: job.output, preview: { lines: 10 }, ...(ctx.supportsAnsiKind ? { follow: true } : { wrap: "word" }),
  }) : node(`${id}.empty`, "text", {
    spans: [{ t: t(locale, job.status === "queued" || job.status === "running" ? "jobs.waiting" : "jobs.noOutput"), s: "muted" }], wrap: "word",
  }));
  if (!single) {
    const status = job.exitCode ? t(locale, "jobs.exitLabel", { code: job.exitCode }) : t(locale, `jobs.${job.status}`);
    children.push(node(`${id}.foot`, "row", { role: "omp.run.foot", gap: "sm", align: "center" }, [
      node(`${id}.foot.state`, "text", { role: "omp.run.state", spans: [{ t: status }], tone: tones[job.status] }),
      elapsed(`${id}.foot`, job, ctx.now, "omp.run.time"),
      node(`${id}.foot.facts`, "text", { role: "omp.run.facts", spans: [{ t: job.commandId ?? job.id, s: "muted" }], wrap: "word" }),
    ]));
  }
  return node(id, "col", { role: "omp.run", gap: "none", ...(job.status === "failed" ? { tone: "error" } : {}) }, children);
}

export function buildJobWait(base: string, tool: ToolBlock, jobs: readonly ShellJob[], ctx: WaitContext, locale: Locale): TspNode {
  const single = jobs.length === 1 ? jobs[0] : undefined;
  const live = tool.status === "in_progress";
  const children: TspNode[] = [];
  const head = single ? undefined : summary(jobs, locale);
  if (single) children.push(consoleBox(base, single, ctx, locale, true));
  else {
    const shown = jobs.toSorted((a, b) => order[a.status] - order[b.status] || age(b, ctx.now) - age(a, ctx.now)).slice(0, 9);
    children.push(tiles(base, shown, ctx.now, locale, tool.openJob));
    const open = shown.find(job => job.id === tool.openJob);
    if (open) children.push(consoleBox(base, open, ctx, locale, false));
    if (jobs.length > shown.length) children.push(node(`${base}.more`, "text", {
      role: "omp.wait.more", spans: [{ t: `${t(locale, "jobs.more", { count: jobs.length - shown.length })} · /jobs`, s: "dim" }],
      actions: { click: "jobs.open" },
    }));
  }
  return { id: base, k: "tool", p: {
    name: "wait", key: `tool:${tool.toolCallId}`, role: "omp.tool.wait", frame: "card",
    title: single ? label(single) : head!.spans,
    ...(single?.exitCode ? { exit: single.exitCode } : {}),
    tone: head?.tone ?? (single?.status === "failed" ? "warning" : single?.status === "completed" ? "success" : "info"),
    status: live ? "running" : "done", at: tool.startedAt, collapsible: true,
    collapsed: !ctx.toolsExpandedAll && (live || !!single), preview: single ? "none" : "children",
    ...(live ? { age: Math.max(0, ctx.now - tool.startedAt) } : tool.endedAt !== undefined ? { took: Math.max(0, tool.endedAt - tool.startedAt) } : {}),
    ...(tool.intent ? { intent: tool.intent } : {}), ...(tool.note ? { note: tool.note } : {}),
    ...(tool.approved ? { approved: tool.approved } : {}),
    tools: [{ id: "copy", label: t(locale, "common.copy") }],
  }, c: children };
}

export interface JobsState {
  jobs: ShellJobs;
  selected?: string;
  kv: boolean;
  ansi: boolean;
  code: boolean;
  icon?: boolean;
  menu?: boolean;
  overview?: boolean;
  table?: boolean;
  held?: ShellJob;
  source?: "out" | "stdout" | "stderr";
  pausedText?: string;
}

function listed(state: JobsState): readonly ShellJob[] {
  const list = state.jobs.list();
  const selected = state.selected && state.jobs.get(state.selected);
  if (selected) state.held = selected;
  else if (state.held && state.held.id === state.selected) return [...list, state.held];
  else if (list.length) select(state, list[0]!);
  return list;
}

function select(state: JobsState, job: ShellJob): "select" {
  if (state.selected !== job.id) {
    state.source = undefined;
    state.pausedText = undefined;
  }
  state.selected = job.id;
  state.held = job;
  return "select";
}

function stopSelected(state: JobsState): "select" | undefined {
  const job = state.selected && state.jobs.get(state.selected);
  if (job && (!state.held || state.held === job) && state.jobs.stop(job)) return "select";
}

export function jobsKey(state: JobsState, name: string): "close" | "select" | undefined {
  if (name === "escape") return "close";
  if (name === "x") return stopSelected(state);
  const delta = name === "left" || name === "up" ? -1 : name === "right" || name === "down" ? 1 : 0;
  if (!delta) return;
  const list = listed(state);
  if (!list.length) return;
  const current = Math.max(0, list.findIndex(job => job.id === state.selected));
  return select(state, list[(current + delta + list.length) % list.length]!);
}

export function jobsEvent(state: JobsState, ev: TspEvent): "close" | "select" | undefined {
  if (ev.id !== panel && !ev.id?.startsWith(`${panel}.`)) return;
  if (ev.ev === "action") {
    if (ev.act === "close" || ev.act === "jobs.close" || ev.act === "escape") return "close";
    if (ev.act === "jobs.prev" || ev.act === "jobs.next") return jobsKey(state, ev.act === "jobs.prev" ? "left" : "right");
    if (ev.act === "jobs.overview") {
      state.overview = !state.overview;
      return "select";
    }
    if (ev.act?.startsWith("jobs.select=")) {
      const selected = state.jobs.get(ev.act.slice("jobs.select=".length));
      if (selected) return select(state, selected);
    }
  }
  if ((ev.id === `${panel}.tabs` || ev.id === `${panel}.processes`) && (ev.ev === "select" || ev.ev === "activate") && ev.item) {
    const selected = state.jobs.get(ev.item);
    if (selected) return select(state, selected);
  }
  const job = state.selected && state.jobs.get(state.selected);
  if (!job || !ev.id?.startsWith(`${detailId(job)}.`)) return;
  if (ev.ev === "action" && ev.act === "jobs.stop" && ev.id === `${detailId(job)}.stop-${job.localRun}`) {
    return stopSelected(state);
  }
  const action = ev.ev === "action" ? ev.act : ev.ev === "select" || ev.ev === "activate" ? ev.item : undefined;
  if (action === "follow") {
    state.source = undefined;
    state.pausedText = undefined;
    return "select";
  }
  if (action?.startsWith("source:")) {
    const source = action.slice(7);
    if (source === "out" || ((source === "stdout" || source === "stderr") && job[source] !== undefined)) {
      state.source = source;
      // A text-only host cannot pause scroll independently of updates.
      state.pausedText = !state.ansi && source === "out" ? job.output : undefined;
      return "select";
    }
  }
}

function detailId(job: ShellJob): string {
  return `${panel}.detail-${Bun.hash(job.id).toString(36)}`;
}

function outputPane(state: JobsState, job: ShellJob, now: number, locale: Locale, buttons?: boolean): TspNode {
  const id = detailId(job);
  const active = job.endedAt === undefined;
  const source = state.source ?? "out";
  const text = source === "out" ? (active ? state.pausedText ?? job.output : job.output) : job[source];
  const label = t(locale, "jobs.output");
  const bar: TspNode[] = [];
  if (job.stdout !== undefined || job.stderr !== undefined) {
    const items = ["out", "stdout", "stderr"].filter(key =>
      key === "out" || (key === "stdout" ? job.stdout : job.stderr) !== undefined
    ).map(key => ({ id: `source:${key}`, label: key === "out" ? label : key, radio: "source", checked: key === source }));
    if (state.menu) bar.push(node(`${id}.sources`, "menu", {
      title: t(locale, "jobs.source"), text: source === "out" ? label : source, trigger: "quiet", align: "start", items,
    }));
    else for (const item of items) bar.push(node(`${id}.${item.id}`, "text", {
      role: "omp.jobs.label", text: item.label, tone: item.checked ? "accent" : "muted", actions: { click: item.id },
    }));
  } else bar.push(node(`${id}.label`, "text", { role: "omp.jobs.label", text: label }));
  if (source !== "out") bar.push(node(`${id}.stream`, "text", {
    role: "omp.jobs.stream", spans: [{ t: job.commandId ?? job.id, s: "mono" }], wrap: "none", truncate: "end",
  }));
  if (job.truncated) bar.push(node(`${id}.truncated`, "text", { text: t(locale, "transcript.truncated"), tone: "warning" }));
  bar.push(node(`${id}.fill`, "spacer", { grow: 1 }));
  if (state.source && active) bar.push(buildActionButton({
    id: `${id}.follow`, key: "follow", act: "follow", variant: "quiet", label: t(locale, "jobs.follow"), supportsButtonKind: buttons,
  }));
  else if (active) bar.push(node(`${id}.follow`, "text", {
    role: "omp.jobs.follow", text: t(locale, "jobs.following"), title: t(locale, "jobs.pause"), wrap: "none",
    actions: { click: "source:out" }, ...(job.outputModified !== undefined && now - job.outputModified < 1500 ? { tone: "pending" } : {}),
  }));
  if (state.jobs.canStop(job)) bar.push(buildActionButton({
    id: `${id}.stop-${job.localRun}`, key: "stop", act: "jobs.stop", keys: ["x"], tone: "danger",
    label: t(locale, "jobs.stop"), supportsButtonKind: buttons,
  }));
  else if (job.stopping) bar.push(node(`${id}.stopping`, "text", { text: t(locale, "jobs.stopping"), tone: "pending" }));
  bar.push(elapsed(id, job, now, "omp.run.time"));
  return node(`${id}.out`, "col", { role: "omp.jobs.out", gap: "sm" }, [
    node(`${id}.source`, "row", { role: "omp.jobs.source", gap: "sm", align: "center" }, bar),
    text ? node(`${id}.output-${source}`, state.ansi ? "ansi" : "text", {
      role: "omp.jobs.output", text, ...(state.ansi ? { follow: active && !state.source, max: { h: "16lines" } } : { wrap: "word" }),
    }) : node(`${id}.empty`, "text", { role: "omp.jobs.nooutput", text: t(locale, active ? "jobs.waiting" : "jobs.noOutput") }),
  ]);
}

function detail(state: JobsState, job: ShellJob, now: number, locale: Locale, buttons?: boolean): TspNode {
  const id = detailId(job);
  const facts = [
    { k: t(locale, "jobs.status"), v: [{ t: t(locale, `jobs.${job.status}`), s: tones[job.status] }] },
    { k: t(locale, job.commandId ? "jobs.id" : "jobs.call"), v: [{ t: job.commandId ?? job.id, s: "mono" }] },
  ];
  if (job.cwd) facts.push({ k: t(locale, "jobs.cwd"), v: [{ t: job.cwd, s: "path" }] });
  if (job.pid !== undefined) facts.push({ k: "PID", v: [{ t: String(job.pid), s: "num" }] });
  if (job.exitCode !== undefined) facts.push({ k: t(locale, "jobs.exit"), v: [{ t: String(job.exitCode), s: job.exitCode ? "error" : "success" }] });
  const run: TspNode[] = [];
  if (job.command) run.push(node(`${id}.command`, state.code ? "code" : "text", {
    role: "omp.jobs.command", text: job.command, ...(state.code ? { lang: "bash", wrap: true } : { wrap: "word" }),
  }));
  run.push(outputPane(state, job, now, locale, buttons));
  return node(id, "col", { role: "omp.jobs.detail", gap: "sm" }, [
    state.kv ? node(`${id}.facts`, "kv", { role: "omp.jobs.facts", layout: "inline", items: facts })
      : node(`${id}.facts`, "text", { text: facts.map(f => `${f.k}: ${f.v[0]!.t}`).join(" · "), wrap: "word" }),
    node(`${id}.run`, "col", { role: "omp.jobs.run" }, run),
  ]);
}

export function buildJobsSheet(state: JobsState, locale: Locale, now: number, tabs?: boolean, buttons?: boolean): TspNode {
  const list = listed(state);
  const job = state.held;
  const title = t(locale, "jobs.title");
  const body: TspNode[] = [];
  const button = (key: "prev" | "next" | "close") => buildActionButton({
    id: `${panel}.${key}`, key, act: `jobs.${key}`, variant: "quiet", supportsButtonKind: buttons,
    label: t(locale, key === "close" ? "common.close" : `jobs.${key}`), ...(key === "close" ? { keys: ["escape"] } : {}),
  });
  if (job) {
    const bar: TspNode[] = [];
    if (state.icon) bar.push(node(`${panel}.prefix`, "icon", { role: "omp.jobs.prefix", name: "jobs", title }));
    if (tabs) bar.push(node(`${panel}.tabs`, "tabs", {
      role: "omp.jobs.tabs", aria: title, active: job.id, grow: 1,
      items: list.map(entry => {
        const name = label(entry);
        const status = t(locale, `jobs.${entry.status}`);
        const badge = formatDuration(age(entry, now));
        return {
          id: entry.id, label: name, icon: "bash", tone: tones[entry.status], badge,
          aria: `${name}, ${status}, ${badge}`, title: `${name}\n${status} · bash · ${entry.commandId ?? entry.id}`,
        };
      }),
    }));
    else bar.push(button("prev"), node(`${panel}.name`, "text", { text: label(job), grow: 1, truncate: "end", wrap: "none" }), button("next"));
    if (list.length > 1) bar.push(buildActionButton({
      id: `${panel}.overview`, key: "overview", act: "jobs.overview", variant: "quiet", supportsButtonKind: buttons,
      label: t(locale, state.overview ? "jobs.compact" : "jobs.overview"),
    }));
    body.push(node(`${panel}.bar`, "row", { role: "omp.jobs.bar", align: "center", gap: "sm" }, bar));
    if (state.overview && list.length > 1) {
      body.push(node(`${panel}.summary`, "text", summary(list, locale)));
      if (state.table && list.length > 4) {
        body.push(node(`${panel}.processes`, "table", {
          role: "omp.tool.proc.table", selected: job.id,
          cols: [
            { id: "name", head: t(locale, "help.col.command"), grow: 1 },
            { id: "status", head: t(locale, "jobs.status") },
            { id: "pid", head: "PID", align: "end", priority: 2 },
            { id: "exit", head: t(locale, "jobs.exit"), align: "end", priority: 3 },
          ],
          rows: list.map(entry => ({ id: entry.id, cells: {
            name: label(entry), status: t(locale, `jobs.${entry.status}`),
            pid: String(entry.pid ?? "—"), exit: String(entry.exitCode ?? "—"),
          } })),
        }));
      } else body.push(tiles(panel, list, now, locale, job.id));
    }
    body.push(detail(state, job, now, locale, buttons));
  } else {
    body.push(node(`${panel}.empty`, "col", { role: "omp.jobs.empty", align: "center" }, [
      ...(state.icon ? [node(`${panel}.empty.icon`, "icon", { name: "jobs" })] : []),
      node(`${panel}.empty.title`, "text", { role: "omp.jobs.empty.title", text: t(locale, "jobs.empty") }),
      node(`${panel}.empty.note`, "text", { role: "omp.jobs.empty.note", text: t(locale, "jobs.note"), wrap: "word" }),
    ]));
  }
  return node(panel, "overlay", {
    role: "omp.overlay.jobs", anchor: "center", size: "lg", aria: title, head: title, modal: true,
    lightDismiss: true, actions: { outside: "jobs.close" }, foot: `${panel}.foot`,
  }, [
    node(`${panel}.body`, "col", { gap: "sm", role: "omp.jobs.sheet" }, body),
    node(`${panel}.foot`, "row", { role: "omp.actions", align: "center", gap: "sm" }, [
      node(`${panel}.updates`, "text", {
        text: t(locale, job?.localRun !== undefined ? "jobs.local" : "jobs.updates"), tone: "muted", grow: 1, wrap: "word",
      }), button("close"),
    ]),
  ]);
}
