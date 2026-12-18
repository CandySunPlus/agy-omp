import type { ShellJob, ShellJobs } from "../acp/jobs.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspEvent, TspNode, TspNodeProps } from "../tsp/types.ts";
import { buildActionButton, formatDuration } from "./composer.ts";

const panel = "layer.jobs";
const tones = { running: "pending", completed: "success", failed: "error", cancelled: "muted" };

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

function elapsed(id: string, job: ShellJob, now: number): TspNode {
  const ms = age(job, now);
  return node(`${id}.time`, "elapsed", {
    role: "omp.hud.job.time", age: ms, format: "short", ...(job.endedAt !== undefined ? { stopped: ms } : {}),
  });
}

export function buildJobLines(live: readonly ShellJob[], now: number, working: boolean, locale: Locale): TspNode {
  const rows: TspNode[] = [];
  const hook = (id: string) => working ? [node(`${id}.hook`, "text", { role: "omp.hud.job.hook", spans: [] })] : [];
  const more = Math.max(0, live.length - 2);
  for (let i = more; i < live.length; i++) {
    const job = live[i]!;
    const id = `dock.jobs.${Bun.hash(job.id).toString(36)}`;
    const name = label(job);
    const click = `jobs.open=${job.id}`;
    rows.push(node(id, "row", {
      role: "omp.hud.job", ref: job.id, status: job.status, gap: "xs", align: "center",
      aria: job.tail ? `${name}, ${job.tail}` : name,
      actions: { click, menu: [{ id: click, label: t(locale, "jobs.details") }] },
    }, [
      ...hook(id),
      node(`${id}.dot`, "text", { role: "omp.hud.job.dot", spans: [] }),
      node(`${id}.name`, "text", { role: "omp.hud.job.name", text: name, title: job.command || name, wrap: "none", truncate: "end", shrink: 1 }),
      node(`${id}.tail`, "text", { role: "omp.hud.job.tail", spans: job.tail ? [{ t: job.tail, s: "dim" }] : [], wrap: "none", truncate: "end", grow: 1, shrink: 1 }),
      elapsed(id, job, now),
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

export interface JobsState {
  jobs: ShellJobs;
  selected?: string;
  kv: boolean;
  ansi: boolean;
  code: boolean;
}

export function jobsKey(state: JobsState, name: string): "close" | "select" | undefined {
  if (name === "escape") return "close";
  const delta = name === "left" || name === "up" ? -1 : name === "right" || name === "down" ? 1 : 0;
  if (!delta) return;
  const list = state.jobs.list();
  if (!list.length) return;
  const current = Math.max(0, list.findIndex(job => job.id === state.selected));
  state.selected = list[(current + delta + list.length) % list.length]!.id;
  return "select";
}

export function jobsEvent(state: JobsState, ev: TspEvent): "close" | "select" | undefined {
  if (ev.id !== panel && !ev.id?.startsWith(`${panel}.`)) return;
  if (ev.ev === "action") {
    if (ev.act === "close" || ev.act === "jobs.close" || ev.act === "escape") return "close";
    if (ev.act === "jobs.prev" || ev.act === "jobs.next") return jobsKey(state, ev.act === "jobs.prev" ? "left" : "right");
  }
  if (ev.id === `${panel}.tabs` && (ev.ev === "select" || ev.ev === "activate") && ev.item && state.jobs.get(ev.item)) {
    state.selected = ev.item;
    return "select";
  }
}

function detail(state: JobsState, job: ShellJob, now: number, locale: Locale): TspNode {
  const id = `${panel}.detail-${Bun.hash(job.id).toString(36)}`;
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
  const running = job.status === "running";
  run.push(node(`${id}.out`, "col", { role: "omp.jobs.out", gap: "sm" }, [
    node(`${id}.source`, "row", { role: "omp.jobs.source", gap: "sm", align: "center" }, [
      node(`${id}.label`, "text", { role: "omp.jobs.label", text: t(locale, "jobs.output") }),
      node(`${id}.fill`, "spacer", { grow: 1 }), elapsed(id, job, now),
    ]),
    job.output ? node(`${id}.output`, state.ansi ? "ansi" : "text", {
      role: "omp.jobs.output", text: job.output, ...(state.ansi ? { follow: running, max: { h: "16lines" } } : { wrap: "word" }),
    }) : node(`${id}.empty`, "text", { role: "omp.jobs.nooutput", text: t(locale, running ? "jobs.waiting" : "jobs.noOutput") }),
  ]));
  return node(id, "col", { role: "omp.jobs.detail", gap: "sm" }, [
    state.kv ? node(`${id}.facts`, "kv", { role: "omp.jobs.facts", layout: "inline", items: facts })
      : node(`${id}.facts`, "text", { text: facts.map(f => `${f.k}: ${f.v[0]!.t}`).join(" · "), wrap: "word" }),
    node(`${id}.run`, "col", { role: "omp.jobs.run" }, run),
  ]);
}

export function buildJobsSheet(state: JobsState, locale: Locale, now: number, tabs?: boolean, buttons?: boolean): TspNode {
  const list = state.jobs.list();
  const job = (state.selected && state.jobs.get(state.selected)) || list[0];
  const title = t(locale, "jobs.title");
  const body: TspNode[] = [];
  const button = (key: "prev" | "next" | "close") => buildActionButton({
    id: `${panel}.${key}`, key, act: `jobs.${key}`, variant: "quiet", supportsButtonKind: buttons,
    label: t(locale, key === "close" ? "common.close" : `jobs.${key}`), ...(key === "close" ? { keys: ["escape"] } : {}),
  });
  if (job) {
    const bar = tabs ? [node(`${panel}.tabs`, "tabs", {
      role: "omp.jobs.tabs", aria: title, active: job.id,
      items: list.map(entry => ({
        id: entry.id, label: label(entry), icon: "bash", tone: tones[entry.status], badge: formatDuration(age(entry, now)),
        title: `${label(entry)} · ${t(locale, `jobs.${entry.status}`)} · ${entry.id}`,
      })),
    })] : [button("prev"), node(`${panel}.name`, "text", { text: label(job), grow: 1, truncate: "end", wrap: "none" }), button("next")];
    body.push(node(`${panel}.bar`, "row", { role: "omp.jobs.bar", align: "center", gap: "sm" }, bar), detail(state, job, now, locale));
  } else {
    body.push(node(`${panel}.empty`, "col", { role: "omp.jobs.empty", align: "center" }, [
      node(`${panel}.empty.title`, "text", { role: "omp.jobs.empty.title", text: t(locale, "jobs.empty") }),
      node(`${panel}.empty.note`, "text", { role: "omp.jobs.empty.note", text: t(locale, "jobs.note"), wrap: "word" }),
    ]));
  }
  return node(panel, "overlay", {
    role: "omp.overlay.jobs", anchor: "center", size: "lg", aria: title, head: title, modal: true,
    lightDismiss: true, actions: { outside: "jobs.close" }, foot: `${panel}.foot`,
  }, [
    node(`${panel}.body`, "col", { gap: "sm" }, body),
    node(`${panel}.foot`, "row", { role: "omp.actions", align: "center", gap: "sm" }, [
      node(`${panel}.updates`, "text", { text: t(locale, "jobs.updates"), tone: "muted", grow: 1, wrap: "word" }), button("close"),
    ]),
  ]);
}
