import { type SideKind, type SideThread, type SideTurns, visibleSideAnswer } from "../acp/side-turns.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";

export function sideCommand(arg: string): { action: "history" | "exit" } | { action: "start"; text: string } |
  { action: string; id: number; text?: string } {
  if (!arg || arg === "history" || arg === "list") return { action: "history" } as const;
  if (arg === "exit") return { action: "exit" } as const;
  const op = /^(focus|cancel|draft|main|copy|hide|open|retry|reply)\s+#?(\d+)(?:\s+([\s\S]+))?$/.exec(arg);
  if (op && (op[1] === "reply" || !op[3])) return { action: op[1], id: Number(op[2]), text: op[3] };
  return { action: "start", text: arg.replace(/^--\s+/, "") } as const;
}

export function sideAction(act: string, value: unknown) {
  const op = /^(btw|tan)\.(focus|exit|cancel|draft|main|copy|hide|open|retry)(?:=(\d+))?$/.exec(act);
  if (!op) return;
  const id = op[3] ?? value;
  if ((typeof id !== "string" && typeof id !== "number") || !/^\d+$/.test(String(id))) return;
  return { kind: op[1] === "btw" ? "btw" : "tan", arg: op[2] === "exit" ? "exit" : `${op[2]} ${id}`, id: Number(id) } as const;
}

interface SideDisplay {
  locale: Locale;
  now: number;
  supportsButtonKind: boolean;
  supportsMdKind: boolean;
  supportsElapsed: boolean;
}

function sideCard(thread: SideThread, focused: boolean, display: SideDisplay): TspNode {
  const { locale, now, supportsButtonKind, supportsMdKind, supportsElapsed } = display;
  const id = `main.side.${thread.id}`;
  const tag = `${thread.kind} #${thread.id}`;
  const role = `omp.${thread.kind}.note`;
  const ref = (action: string) => `${thread.kind}.${action}=${thread.id}`;
  const last = thread.turns.at(-1)!;
  const running = last.status === "running";
  const age = Math.max(0, (last.endedAt ?? now) - last.startedAt);
  const text = (key: string, content: string, tone = "muted"): TspNode => ({
    id: `${id}.${key}`, k: "text", p: { key, wrap: "word", spans: [{ t: content, s: tone }] },
  });
  const head: TspNode[] = [text("tag", tag, "accent"), text("status", t(locale, `side.${last.status}`),
    last.status === "done" ? "success" : running ? "accent" : "warning")];
  if (supportsElapsed) head.push({ id: `${id}.clock`, k: "elapsed", p: {
    key: "clock", age, format: "short", ...(!running ? { stopped: age } : {}),
  } });
  else head.push(text("age", `${Math.floor(age / 1000)}s`));
  const children: TspNode[] = [{ id: `${id}.head`, k: "row", p: {
    key: "head", role: `${role}.head`, gap: "sm", align: "center", actions: { click: ref(thread.folded ? "open" : "focus") },
  }, c: head }];
  if (thread.folded) {
    head.push(text("topic", last.question.split("\n", 1)[0].slice(0, 80)));
  } else {
    for (const [i, turn] of thread.turns.entries()) {
      const base = `turn${i}`;
      const body: TspNode[] = [text(`${base}.question`, turn.question, "accent")];
      if (turn !== last) body.push(text(`${base}.status`, t(locale, `side.${turn.status}`)));
      if (turn.tools.size) {
        const tools = Array.from(turn.tools.values()).slice(-4).map(tool => `${tool.kind} · ${t(locale, `side.tool.${tool.status}`)}`);
        body.push(text(`${base}.tools`, `${t(locale, "side.tools", { count: turn.tools.size })}  ${tools.join("   ")}`));
      }
      if (turn.denied) body.push(text(`${base}.denied`, t(locale, "side.denied"), "warning"));
      const answer = visibleSideAnswer(turn);
      if (answer) body.push({ id: `${id}.${base}.answer`, k: supportsMdKind ? "md" : "text", p: {
        key: "answer", role: thread.kind === "tan" ? "omp.tan.note.report" : "omp.btw.aside.answer", text: answer,
        ...(supportsMdKind && turn.status === "running" ? { stream: true } : {}),
      } });
      children.push({ id: `${id}.${base}`, k: "col", p: { key: base, gap: "xs" }, c: body });
    }
    const actions: TspNode[] = [];
    const button = (key: string, label: string) => actions.push(buildActionButton({
      id: `${id}.acts.${key}`, key, label, act: ref(key), supportsButtonKind,
    }));
    if (focused) button("exit", t(locale, "side.exit"));
    else button("focus", t(locale, "side.focus"));
    if (running) button("cancel", t(locale, "common.cancel"));
    else {
      if (last.answer) button("copy", t(locale, "common.copy"));
      if (last.status !== "done") button("retry", t(locale, "side.retry"));
      button("draft", t(locale, "side.draft"));
      button("main", t(locale, "side.main"));
    }
    button("hide", t(locale, "side.hide"));
    children.push({ id: `${id}.acts`, k: "row", p: { key: "acts", role: `${role}.acts`, gap: "xs", wrap: true }, c: actions });
  }
  return { id, k: "col", p: { key: id, role: thread.folded ? `${role}.folded` : focused ? `${role}.active` : role, gap: "sm" }, c: children };
}

export function appendSideTurns(main: TspNode, dock: TspNode, sides: SideTurns, display: SideDisplay): void {
  if (!sides.threads.size) return;
  const focused = sides.focused && sides.threads.get(sides.focused);
  const cards = main.c ??= [];
  let count = 0;
  for (const thread of sides.threads.values()) {
    if (thread.turns.at(-1)?.status === "running") count++;
    if (focused !== thread) cards.push(sideCard(thread, false, display));
  }
  if (focused) cards.push(sideCard(focused, true, display));
  if (sides.history) {
    const kind = sides.history;
    const rows: TspNode[] = [];
    for (const thread of sides.threads.values()) {
      if (thread.kind !== kind) continue;
      const last = thread.turns.at(-1)!;
      const key = `entry${thread.id}`;
      rows.push(buildActionButton({
        id: `main.side.history.${key}`, key, supportsButtonKind: display.supportsButtonKind,
        act: `${kind}.focus=${thread.id}`,
        label: `#${thread.id} · ${t(display.locale, `side.${last.status}`)} · ${thread.turns[0].question.split("\n", 1)[0].slice(0, 68)}`,
      }));
    }
    rows.push({ id: "main.side.history.help", k: "text", p: {
      key: "help", text: sideHistoryHint(display.locale, kind), wrap: "word", tone: "muted",
    } });
    cards.push({ id: "main.side.history", k: "col", p: { key: "history", role: `omp.${kind}.history`, gap: "xs" }, c: rows });
  }
  if (focused || count) {
    const p = focused ? {
      text: t(display.locale, "side.target", { tag: `${focused.kind} #${focused.id}` }),
      actions: { click: `${focused.kind}.exit=${focused.id}` },
    } : { text: t(display.locale, "side.active", { count }) };
    (dock.c ??= []).unshift({ id: "dock.side", k: "text", p: { ...p, key: "side", tone: "accent", wrap: "word" } });
  }
}

export function sideHistoryHint(locale: Locale, kind: SideKind): string {
  return t(locale, "side.help", { kind });
}
