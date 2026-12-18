import { type SideKind, type SideThread, type SideTurn, type SideTurns, visibleSideAnswer } from "../acp/side-turns.ts";
import { type Locale, type MessageKey, t } from "../i18n/index.ts";
import type { KeyEvent, TspNode, TspNodeProps, TspScrollBy } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";

export function sideCommand(arg: string): { action: "history" | "exit" } | { action: "start"; text: string } |
  { action: string; id: number; text?: string } {
  if (!arg || arg === "history" || arg === "list") return { action: "history" };
  if (arg === "exit") return { action: "exit" };
  const op = /^(focus|cancel|draft|main|copy|hide|open|retry|reply|pick|inject)\s+#?(\d+)(?:\s+([\s\S]+))?$/.exec(arg);
  if (op && (op[1] === "reply" || !op[3])) return { action: op[1], id: Number(op[2]), text: op[3] };
  return { action: "start", text: arg.replace(/^--\s+/, "") };
}

const noteCommands: Record<string, string> = { blur: "exit", fold: "hide", expand: "open", stop: "cancel", reply: "focus" };

export function sideAction(act: string, value: unknown) {
  const op = /^(btw|tan)\.(focus|exit|cancel|draft|main|copy|hide|open|retry|blur|fold|expand|stop|reply|pick|history|inject)(?:=(\d+))?$/.exec(act);
  if (!op) return;
  const id = op[3] ?? value;
  if ((typeof id !== "string" && typeof id !== "number") || !/^\d+$/.test(String(id))) return;
  const action = noteCommands[op[2]] ?? op[2];
  return { kind: op[1] === "btw" ? "btw" : "tan", arg: action === "exit" || action === "history" ? action : `${action} ${id}`, id: Number(id) } as const;
}

// An unfinished request may be previewed, never sent. Ambiguous blocks stay plain answer text.
function injectParts(answer: string, streaming: boolean) {
  const start = answer.indexOf("<inject>");
  if (start < 0 || answer.indexOf("<inject>", start + 8) >= 0) return;
  const end = answer.indexOf("</inject>");
  if (end < 0 ? !streaming : end < start || answer.indexOf("</inject>", end + 9) >= 0) return;
  const text = answer.slice(start + 8, end < 0 ? undefined : end).trim();
  if (text) return { before: answer.slice(0, start).trim(), text, after: end < 0 ? "" : answer.slice(end + 9).trim() };
}

export function sideInjectText(thread: SideThread): string | undefined {
  const last = thread.turns.at(-1)!;
  if (thread.kind === "btw" && last.status === "done" && !last.injected) return injectParts(last.answer, false)?.text;
}

const scrollKeys: Record<string, TspScrollBy> = {
  up: "line-up", down: "line-down", pageup: "page-up", pagedown: "page-down", home: "start", end: "end",
};
const page = 8;

/** Navigation is local. Commands still go through the application's draft and session guards. */
export function sideHistoryKey(sides: SideTurns, key: KeyEvent): string | undefined {
  const thread = sides.records[sides.selected];
  if (key.name === "escape") return "exit";
  if (!thread || key.meta) return;
  if (key.alt) return !key.ctrl && key.name === "i" && sideInjectText(thread) ? `inject ${thread.id}` : undefined;
  if (key.ctrl && !["/", "_"].includes(key.name)) return;
  const turn = thread.turns.at(-1)!;
  switch (key.name) {
    case "enter": case "f": return turn.status !== "running" ? `focus ${thread.id}` : undefined;
    case "c": return turn.answer && turn.status !== "running" ? `copy ${thread.id}` : undefined;
    case "x": return turn.status === "running" ? `cancel ${thread.id}` : undefined;
    case "right": sides.navigate(true); return;
    case "left": sides.navigate(false); return;
    case "tab": sides.navigate(!sides.reading); return;
    case "/": case "_": if (key.ctrl) sides.navigate(!sides.reading); return;
  }
  const by = scrollKeys[key.name];
  if (!by) return;
  if (sides.reading) { sides.navigate(by); return; }
  const end = sides.records.length - 1;
  const index = by === "start" ? 0 : by === "end" ? end : sides.selected +
    (by === "line-up" ? -1 : by === "line-down" ? 1 : by === "page-up" ? -page : page);
  sides.pick(sides.records[Math.max(0, Math.min(end, index))].id);
}

interface SideDisplay {
  locale: Locale;
  now: number;
  supportsButtonKind: boolean;
  supportsMdKind: boolean;
  supportsElapsed: boolean;
  supportsListKind?: boolean;
  supportsIconKind?: boolean;
  supportsSpinnerKind?: boolean;
  supportsCardKind?: boolean;
}

function node(id: string, k: string, props: TspNodeProps, c?: TspNode[]): TspNode {
  return { id, k, p: { key: id.slice(id.lastIndexOf(".") + 1), ...props }, ...(c ? { c } : {}) };
}

function markdown(d: SideDisplay, id: string, text: string, role?: string, stream = false) {
  return node(id, d.supportsMdKind ? "md" : "text", {
    text, ...(role ? { role } : {}), ...(d.supportsMdKind ? stream ? { stream } : {} : { wrap: "word" }),
  });
}

function topic(text: string) {
  const parts = text.replace(/\s+/g, " ").split("`");
  return parts.length % 2 ? parts.flatMap((t, i) => !t ? [] : [i % 2 ? { t, s: "mono" } : { t }]) : [{ t: parts.join("`") }];
}

const pulse = { s: "accent", t: "●", fx: "pulse" };
const line = { wrap: "none", truncate: "end", grow: 1, shrink: 1 };
const row = { align: "center", gap: "sm" };

function status(d: SideDisplay, turn: SideTurn) {
  if (turn.status === "running") return [pulse, { s: "accent", t: ` ${t(d.locale, "side.answering")}` }];
  return [{ s: turn.status === "done" ? "success" : turn.status === "failed" ? "error" : "warning", t: t(d.locale, `side.${turn.status}`) }];
}

function clock(d: SideDisplay, id: string, age: number) {
  return d.supportsElapsed ? node(id, "elapsed", { age, format: "short" }) : node(id, "text", { text: `${Math.floor(age / 1000)}s` });
}

function action(d: SideDisplay, thread: SideThread, base: string, key: string, label: string, icon?: string, keys?: string[]) {
  const id = `${base}.${key}`;
  const act = `${thread.kind}.${key}=${thread.id}`;
  if (icon && d.supportsIconKind) return node(id, "icon", {
    role: `omp.${thread.kind}.note.tool`, name: icon, title: label, actions: { click: act },
  });
  const button = buildActionButton({ id, key, label, act, keys, supportsButtonKind: d.supportsButtonKind,
    variant: key === "retry" || key === "reply" ? "primary" : "default" });
  if (d.supportsButtonKind) button.p!.size = "sm";
  return button;
}

function actions(d: SideDisplay, thread: SideThread, base: string, mode: "history" | "focus" | "note") {
  const last = thread.turns.at(-1)!;
  const id = `${base}.acts`;
  const history = mode === "history";
  const tan = thread.kind === "tan";
  const children: TspNode[] = [];
  const add = (key: string, label: MessageKey, keys?: string[]) => children.push(action(d, thread, id, key, t(d.locale, label), undefined, history ? keys : undefined));
  if (last.status === "running") {
    if (history) add("stop", "side.stop", ["x"]);
  } else {
    if (mode === "note" && tan) add("focus", "side.focus");
    if (sideInjectText(thread)) add("inject", "side.inject", ["alt", "i"]);
    if (last.answer && (history || tan)) add("copy", last.copied ? "side.copyAgain" : "common.copy", ["c"]);
    if (last.status !== "done") add("retry", "side.retry");
    add("draft", "side.draft");
    add("main", "side.main");
  }
  if (history) {
    add("exit", "common.close", ["esc"]);
    if (last.status !== "running") add("reply", "tray.followUp", ["f"]);
  } else {
    if (mode === "focus") add("exit", "side.exit");
    add("history", "side.history");
  }
  return node(id, "row", { role: history ? "omp.actions" : `omp.${thread.kind}.note.acts`, align: "center", gap: history ? "sm" : "xs", wrap: true }, children);
}

function answerBody(d: SideDisplay, kind: SideKind, turn: SideTurn, base: string) {
  const stream = turn.status === "running";
  const answer = visibleSideAnswer(turn).trim();
  if (!answer) return node(`${base}.pending`, "text", { role: "omp.btw.pending", spans: [{ s: "dim",
    t: stream ? `${t(d.locale, "common.thinking")}…` : t(d.locale, "side.noAnswer") }] });
  const block = kind === "btw" && injectParts(answer, stream);
  if (!block) return markdown(d, `${base}.prose`, answer, kind === "tan" ? "omp.tan.note.report" : "omp.btw.aside.answer", stream);
  const c: TspNode[] = [];
  if (block.before) c.push(markdown(d, `${base}.before`, block.before, undefined, stream));
  const lines = block.text.split("\n").map((text, i) => node(`${base}.request.${i}`, "text", { text, wrap: "word" }));
  lines.push(node(`${base}.request.label`, "text", { spans: [{ s: turn.injected ? "success" : "customMessageLabel",
    t: t(d.locale, turn.injected ? "side.injected" : "side.inject") }] }));
  c.push(node(`${base}.request`, d.supportsCardKind ? "card" : "col", { role: "omp.btw.inject", tone: turn.injected ? "success" : "user" }, lines));
  if (block.after) c.push(markdown(d, `${base}.after`, block.after, undefined, stream));
  return node(`${base}.split`, "col", { gap: "sm" }, c);
}

function tools(d: SideDisplay, turn: SideTurn, base: string, c: TspNode[]) {
  if (turn.tools.size) {
    const recent: string[] = [];
    let skip = turn.tools.size - 4;
    for (const tool of turn.tools.values()) if (skip-- <= 0) recent.push(`${tool.kind} · ${t(d.locale, `side.tool.${tool.status}`)}`);
    c.push(node(`${base}.tools`, "text", { tone: "muted", wrap: "word", text: `${t(d.locale, "side.tools", { count: turn.tools.size })}  ${recent.join("   ")}` }));
  }
  if (turn.denied) c.push(node(`${base}.denied`, "text", { tone: "warning", text: t(d.locale, "side.denied"), wrap: "word" }));
}

// A streaming answer repaints the reader frequently. Reuse the locale formatters across all records.
const historyFormats = new Map<Locale, {
  time: Intl.DateTimeFormat; dateTime: Intl.DateTimeFormat; day: Intl.DateTimeFormat; date: Intl.DateTimeFormat;
}>();

function stamps(locale: Locale) {
  let formats = historyFormats.get(locale);
  if (!formats) {
    formats = {
      time: new Intl.DateTimeFormat(locale, { timeStyle: "short", hourCycle: "h23" }),
      dateTime: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }),
      day: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }),
      date: new Intl.DateTimeFormat(locale, { dateStyle: "medium" }),
    };
    historyFormats.set(locale, formats);
  }
  return formats;
}

function turnNodes(d: SideDisplay, thread: SideThread, base: string, reader: boolean) {
  return thread.turns.map((turn, index) => {
    const id = `${base}.turn-${index}`;
    const c: TspNode[] = [];
    if (reader || index) c.push(markdown(d, `${id}.question`, turn.question, index ? "omp.btw.followup" : "omp.btw.question"));
    if (reader) {
      const date = new Date(turn.startedAt);
      const timeOnly = index && date.toDateString() === new Date(thread.turns[0].startedAt).toDateString();
      const stamp = stamps(d.locale)[timeOnly ? "time" : "dateTime"].format(date);
      const spans = [{ t: `${index ? `${t(d.locale, "tray.followUp")} · ` : ""}${stamp}` }];
      if (turn.status !== "done") spans.push({ t: "  ·  " }, ...status(d, turn));
      c.push(node(`${id}.meta`, "text", { role: "omp.btw.meta", spans, lines: 1, truncate: "end" }));
    }
    tools(d, turn, id, c);
    const body = answerBody(d, thread.kind, turn, id);
    c.push(reader ? node(`${id}.answer`, "col", { role: "omp.btw.answer" }, [body]) : body);
    if (!reader && turn.status !== "done" && turn !== thread.turns.at(-1)) c.push(node(`${id}.status`, "text", { role: "omp.btw.note.status", spans: status(d, turn) }));
    return node(id, "col", { role: reader ? "omp.btw.turn" : "omp.btw.note.turn", gap: "sm" }, c);
  });
}

function activeTool(turn: SideTurn) {
  let active;
  for (const tool of turn.tools.values()) if (tool.status === "pending" || tool.status === "in_progress") active = tool;
  return active;
}

function tangentBody(d: SideDisplay, turn: SideTurn, id: string, c: TspNode[]) {
  tools(d, turn, id, c);
  if (turn.status !== "running") {
    if (turn.status === "failed") c.push(node(`${id}.error`, "text", { role: "omp.tan.note.error", wrap: "word", spans: [{ s: "error", t: turn.answer || t(d.locale, "side.failed") }] }));
    else if (turn.answer) c.push(markdown(d, `${id}.report`, turn.answer, "omp.tan.note.report"));
    return;
  }
  const tool = activeTool(turn);
  const live = `${id}.live`;
  const parts = [node(`${live}.pulse`, "text", { role: "omp.tan.note.pulse", spans: [pulse], wrap: "none" })];
  if (tool || !turn.answer) {
    if (tool) parts.push(node(`${live}.tool`, "text", { role: "omp.tan.note.call.tool", text: tool.kind, wrap: "none" }));
    parts.push(node(`${live}.detail`, "text", { role: "omp.tan.note.call.detail", ...line,
      spans: [{ s: "dim", t: t(d.locale, tool ? `side.tool.${tool.status}` : "side.running") }] }));
    if (tool && d.now - tool.startedAt >= 5000) parts.push(clock(d, `${live}.age`, d.now - tool.startedAt));
    c.push(node(live, "row", { role: "omp.tan.note.call", ...row }, parts));
  } else {
    parts.push(node(`${live}.label`, "text", { text: t(d.locale, "side.writing"), wrap: "none" }));
    const tail = visibleSideAnswer(turn).slice(-600).split("\n").slice(-4).join("\n");
    c.push(node(live, "col", { role: "omp.tan.note.stream", gap: "xs" }, [
      node(`${live}.phase`, "row", { role: "omp.tan.note.phase", ...row }, parts),
      node(`${live}.window`, "col", { role: "omp.tan.note.window" }, [node(`${live}.tail`, "text", { role: "omp.tan.note.tail", text: tail, wrap: "word" })]),
    ]));
  }
}

function sideCard(thread: SideThread, focused: boolean, d: SideDisplay): TspNode {
  const { kind } = thread;
  const tan = kind === "tan";
  const id = `main.side.${thread.id}`;
  const role = `omp.${kind}.note`;
  const last = thread.turns.at(-1)!;
  const running = last.status === "running";
  const age = Math.max(0, (last.endedAt ?? d.now) - last.startedAt);
  const ref = (verb: string) => `${kind}.${verb}=${thread.id}`;
  const tag = [{ s: "accent", t: kind }, { t: "  " }, { s: "strong", t: `#${thread.id}` }];
  const state = tan ? { status: last.status === "cancelled" ? "stopped" : running || last.status === "done" ? last.status : "failed" } : {};
  const menu = [{ id: ref(focused ? "exit" : "focus"), label: t(d.locale, focused ? "side.exit" : "side.focus") },
    { id: ref("history"), label: t(d.locale, "side.history") }];
  if (running) menu.push({ id: ref("stop"), label: t(d.locale, "side.stop") });
  else if (last.answer) menu.push({ id: ref("copy"), label: t(d.locale, "common.copy") });
  if (sideInjectText(thread)) menu.push({ id: ref("inject"), label: t(d.locale, "side.inject") });
  if (thread.folded && !focused) {
    const tool = tan && running && activeTool(last);
    const folded = !tan ? topic(thread.turns[0].question) : running ? [{ s: "dim", t: tool ? tool.kind : t(d.locale, last.answer ? "side.writing" : "side.running") }]
      : [...status(d, last), { s: "dim", t: ` ${last.answer.split("\n", 1)[0].slice(0, 120)}` }];
    const c = [d.supportsIconKind ? node(`${id}.chev`, "icon", { name: "chev-r" }) : node(`${id}.chev`, "text", { text: "›" }),
      node(`${id}.line`, "text", { role: `${role}.${tan ? "line" : "topic"}`, lines: 1, truncate: "end", spans: [...tag, { t: "  " }, ...folded] })];
    if (running) c.push(d.supportsSpinnerKind ? node(`${id}.spinner`, "spinner", {}) : node(`${id}.spinner`, "text", { spans: [pulse] }));
    return node(id, "row", { role: `${role}.folded`, ...row, ...state, title: t(d.locale, "side.expand"), actions: { click: ref("expand"), menu, hold: menu } }, c);
  }
  menu.push({ id: ref("fold"), label: t(d.locale, "side.hide") });
  const headId = `${id}.head`;
  const head = [node(`${headId}.tag`, "text", { role: `${role}.${tan ? "name" : "tag"}`, spans: tag, wrap: "none" })];
  if (!tan) head.push(markdown(d, `${headId}.question`, thread.turns[0].question, "omp.btw.note.question"));
  else if (running) head.push(node(`${headId}.work`, "text", { role: "omp.tan.note.work", ...line, spans: [{ s: "dim", t: last.question.replace(/\s+/g, " ") }] }));
  else head.push(node(`${headId}.facts`, "text", { role: "omp.tan.note.facts", ...line, spans: [...status(d, last), { s: "dim", t: ` · ${Math.floor(age / 1000)}s` }] }));
  if (running) head.push(clock(d, `${headId}.clock`, age));
  const controls: TspNode[] = [];
  const tool = (key: string, label: MessageKey, icon: string) => controls.push(action(d, thread, `${headId}.tools`, key, t(d.locale, label), icon));
  if (!focused && tan && running) tool("focus", "side.focus", "open");
  if (!focused && !tan && !running) tool("reply", "tray.followUp", "corner-down-right");
  if (!running && !tan && last.answer) tool("copy", "common.copy", "copy");
  if (running) tool("stop", "side.stop", "stop");
  tool("fold", "side.hide", "x");
  head.push(node(`${headId}.tools`, "row", { role: `${role}.tools`, align: "center", gap: "xs" }, controls));
  const c = [node(headId, "row", { role: `${role}.head`, align: tan ? "center" : "start", gap: "sm", title: t(d.locale, focused ? "side.exit" : "side.focus"), actions: { click: ref(focused ? "blur" : "focus") } }, head)];
  if (tan && !focused) tangentBody(d, last, id, c);
  else {
    c.push(...turnNodes(d, thread, id, tan));
    if (!tan && last.status !== "done") c.push(node(`${id}.status`, "text", { role: "omp.btw.note.status", spans: status(d, last) }));
  }
  c.push(actions(d, thread, id, focused ? "focus" : "note"));
  return node(id, "col", { role: focused ? `${role}.active` : role, ...state, gap: "sm", actions: { menu, hold: menu, ...(focused ? { outside: ref("blur") } : {}) } }, c);
}

function historySheet(sides: SideTurns, d: SideDisplay) {
  const id = "main.side.history";
  const thread = sides.records[sides.selected];
  const body: TspNode[] = [];
  if (sides.records.length > 1) {
    const now = new Date(d.now);
    const entries = sides.records.map(record => {
      const key = String(record.id);
      const first = record.turns[0];
      const last = record.turns.at(-1)!;
      const date = new Date(first.startedAt);
      const stamp = stamps(d.locale)[date.toDateString() === now.toDateString() ? "time"
        : date.getFullYear() === now.getFullYear() ? "day" : "date"].format(date);
      const detail = [{ s: "mono", t: stamp }];
      if (record.turns.length > 1) detail.push({ s: "muted", t: ` · ${t(d.locale, "side.followUps", { count: record.turns.length - 1 })}` });
      if (d.supportsListKind) return node(key, "item", { label: topic(first.question), detail, ...(last.status !== "done" ? { value: status(d, last) } : {}) });
      return action(d, record, `${id}.${key}`, "pick", `${thread === record ? "› " : ""}${stamp} · ${first.question.split("\n", 1)[0].slice(0, 64)}`);
    });
    const list = node(`${id}.records`, d.supportsListKind ? "list" : "col", {
      role: sides.reading ? "omp.btw.list.idle" : "omp.btw.list",
      ...(d.supportsListKind ? { selected: String(thread.id), max: { lines: page * 2 } } : {}),
    }, entries);
    body.push(node(`${id}.list`, "col", { role: "omp.btw.history", shrink: 0 }, [list]));
  }
  body.push(node(`${id}.reader`, "col", { role: "omp.btw.reader", grow: 1, basis: 0, min: { w: 0 }, ...(sides.scroll ? { scroll: sides.scroll } : {}) }, [
    node(`${id}.thread`, "col", { role: "omp.btw.thread" }, turnNodes(d, thread, `${id}.${thread.id}`, true)),
  ]));
  return node(id, "col", { role: "omp.btw.sheet", gap: "none" }, [
    node(`${id}.body`, "row", { role: "omp.btw.body" }, body), actions(d, thread, id, "history"),
  ]);
}

export function appendSideTurns(main: TspNode, sides: SideTurns, display: SideDisplay) {
  if (!sides.threads.size) return;
  const focused = sides.focused ? sides.threads.get(sides.focused) : undefined;
  const cards = main.c ??= [];
  let tangents: TspNode[] | undefined;
  let count = 0;
  for (const thread of sides.threads.values()) {
    const running = thread.turns.at(-1)?.status === "running";
    if (running) count++;
    if (focused || sides.history) continue;
    const target = running && thread.kind === "tan" ? (tangents ??= []) : cards;
    target.push(sideCard(thread, false, display));
  }
  if (sides.history && sides.records.length) cards.push(historySheet(sides, display));
  else if (focused) cards.push(sideCard(focused, true, display));
  else if (tangents) cards.push(node("main.side.tangents", "col", { role: "omp.tan.notes", gap: "sm" }, tangents));
  if (focused || count) return { focused, count };
}

export function sideHistoryHint(locale: Locale, kind: SideKind): string {
  return t(locale, "side.help", { kind });
}
