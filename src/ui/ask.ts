import type { AskBlock, AskField } from "../acp/ask-form.ts";
import { t, type Locale } from "../i18n/index.ts";
import type { TspNode, TspNodeProps, TspPropNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";
import type { AskState } from "./ask-state.ts";

interface AskHost {
  supportsTableKind?: boolean;
  supportsCodeKind?: boolean;
  supportsImageKind?: boolean;
  sendBlob?: (mime: string, data: Uint8Array) => string;
}
type Span = { t: string; s?: string };
const tones = { yes: "success", no: "error", skip: "muted" } as const;
const verdicts = ["yes", "no", "skip"] as const;
const images = new WeakMap<AskBlock, string>();

function node(id: string, k: string, role: string, props: TspNodeProps, c?: TspNode[]): TspNode {
  return { id, k, p: { key: id.slice(id.lastIndexOf(".") + 1), role, ...props }, ...(c ? { c } : {}) };
}
function text(id: string, role: string, value: string | Span[], props?: TspNodeProps): TspNode {
  return node(id, "text", role, { wrap: "word", ...(typeof value === "string" ? { text: value } : { spans: value }), ...props });
}

function block(id: string, content: AskBlock, host: AskHost, title = false): TspNode {
  const motionKey = id;
  switch (content.kind) {
    case "text":
      return text(id, title ? "omp.swipe.title" : content.legend ? "omp.ask.legend" : content.heading ? "omp.ask.heading" : "omp.ask.text", content.spans, { motionKey });
    case "list":
      return node(id, "col", "omp.ask.bullets", { motionKey, gap: "xs" }, content.items.map((item, i) =>
        text(`${id}.${i}`, "omp.ask.text", [{ s: "muted", t: content.ordered ? `${i + 1}.` : "•" }, { t: " " }, ...item])));
    case "pre":
      return host.supportsCodeKind ? node(id, "code", "omp.ask.pre", { motionKey, text: content.text })
        : text(id, "omp.ask.pre", [{ s: "code", t: content.text }], { motionKey });
    case "table": {
      const { rows, header } = content;
      if (!host.supportsTableKind) return node(id, "col", "omp.ask.table", { motionKey, gap: "xs" }, rows.map((row, i) =>
        text(`${id}.${i}`, "omp.ask.text", row.flatMap<Span>((cell, j) => j ? [{ s: "dim", t: " │ " }, ...cell] : cell))));
      const width = Math.max(...rows.map(row => row.length));
      return node(id, "table", "omp.ask.table", {
        motionKey, cols: Array.from({ length: width }, (_, j) => ({ id: `c${j}`, head: header ? rows[0][j] ?? [] : [] })),
        rows: (header ? rows.slice(1) : rows).map((row, i) => ({ id: `r${i}`, cells: Object.fromEntries(row.map((cell, j) => [`c${j}`, cell])) })),
      });
    }
    case "image": {
      const { media, alt } = content;
      if (media && host.supportsImageKind && host.sendBlob) {
        let blob = images.get(content);
        if (!blob) {
          blob = host.sendBlob(media.mime, media.bytes);
          images.set(content, blob);
        }
        return node(id, "image", "omp.ask.figure", { motionKey, alt, blob, w: media.w, h: media.h, max: { h: "12lines" } });
      }
      return text(id, "omp.ask.figure", [{ s: "muted", t: alt }], { motionKey });
    }
  }
}

function fieldInput(state: AskState, locale: Locale): TspNode {
  const { editor, field, note, draft, prefix } = state;
  const other = !note && field?.kind === "choice";
  const multi = note || other || field?.kind === "textarea";
  const input: TspNode = { id: state.focus!, k: multi ? "editor" : "input", p: {
    key: "input", sendable: false, ...editor!.view,
    ...(multi ? { maxLines: state.deck ? 3 : 4 } : {}),
    ...(note ? { role: "omp.ask.note.editor", title: field?.options[draft.row]?.label, actions: state.deck ? undefined : { outside: prefix + "save" } } : {}),
    ...(other ? { prompt: [{ s: "muted", t: t(locale, "ask.otherPrompt") }] } : {}),
    placeholder: note ? t(locale, "ask.note") : other ? t(locale, "ask.other") : field?.placeholder,
  } };
  return multi && !other ? node(prefix + "box", "col", "omp.field", {}, [input]) : input;
}

function options(state: AskState, locale: Locale, field: AskField): TspNode {
  const { draft, listId, prefix, note } = state;
  const items: TspNode[] = [];
  const count = field.options.length + Number(field.other);
  const typed = field.other ? draft.text.view.text.trim() : "";
  for (let row = 0; row < count; row++) {
    const option = field.options[row];
    const key = option ? `o${row}` : "other";
    const checked = draft.checked.has(row);
    const editing = row === draft.row && !!note;
    const saved = !editing && draft.notes.get(row);
    const detail: Span[] = [];
    if (option?.detail) detail.push({ t: option.detail });
    if (saved) detail.push({ s: "dim", t: detail.length ? "  ✎ " : "✎ " }, { s: "em", t: saved });
    const label = option ? option.spans?.length ? option.spans : [{ t: option.label }]
      : typed ? [{ s: "muted", t: t(locale, "ask.otherPrompt") }, { t: typed }] : [{ t: t(locale, "ask.other") }];
    const role = option ? field.multi ? "omp.ask.check" : "omp.ask.option" : field.multi ? "omp.ask.other.check" : "omp.ask.other";
    items.push(node(`${listId}.${key}`, "item", role, {
      label, disabled: option?.disabled || undefined, detail: detail.length ? detail : undefined,
      value: option?.recommended ? [{ t: t(locale, "ask.recommended") }] : undefined,
      tone: checked ? "accent" : undefined, icon: checked && field.multi ? "check" : undefined,
      actions: option && !option.disabled && !note ? { menu: [{ id: prefix + `note:${row}`, label: t(locale, "ask.note") }] } : undefined,
    }, !option && row === draft.row ? [fieldInput(state, locale)] : undefined));
    if (editing) items.push(fieldInput(state, locale));
  }
  const selected = draft.row === field.options.length ? "other" : `o${draft.row}`;
  return node(listId, "list", "omp.ask.options", { key: `f${state.index}`, selected: `${listId}.${selected}` }, items);
}

function fold(state: AskState, index: number, id: string, locale: Locale, supportsButtonKind: boolean | undefined,
  answered: boolean, error: AskState["error"]): TspNode {
  const field = state.form.fields[index];
  const draft = state.drafts[index];
  const open = state.prefix + `go:${index}`;
  const mark = error ? { s: "error", t: "!" } : answered ? { s: "success", t: "✓" } : { s: "muted", t: "○" };
  const children = [node(id + ".head", "row", "omp.ask.fold.head", { align: "baseline", gap: "sm" }, [
    text(id + ".mark", "omp.ask.fold.mark", [mark]), text(id + ".question", "omp.ask.fold.question", field.question),
  ])];
  const summary = id + ".summary";
  const single = { lines: 1, truncate: "end", motionKey: summary };
  if (field.kind !== "choice") {
    const view = draft.text.view;
    const value = view.text.trim().replace(/\s+/g, " ");
    const spans: Span[] = [];
    let at = 0;
    if (view.decor) {
      for (const { from, to } of view.decor) {
        if (at < from) spans.push({ s: "muted", t: view.text.slice(at, from).replace(/\s+/g, " ") });
        spans.push({ s: "accent", t: view.text.slice(from, to) });
        at = to;
      }
      if (at < view.text.length) spans.push({ s: "muted", t: view.text.slice(at).replace(/\s+/g, " ") });
    } else spans.push({ s: value ? "muted" : "dim", t: value || field.placeholder || t(locale, "ask.type") });
    children.push(text(summary, value ? "omp.ask.fold.answer" : "omp.ask.fold.well", spans, single));
  } else {
    const pills: TspNode[] = [];
    let room = Math.max(0, 4 - draft.checked.size);
    let total = 0;
    for (let row = 0; row <= field.options.length; row++) {
      const choice = field.options[row];
      const chosen = draft.checked.has(row);
      if (!chosen && (!choice || choice.disabled)) continue;
      total++;
      if (pills.length >= 4 || (!chosen && room-- <= 0)) continue;
      const label = (choice?.label ?? t(locale, "ask.otherPrompt") + draft.text.view.text).replace(/\s+/g, " ");
      let cut = label;
      if (Bun.stringWidth(label) > 20) {
        cut = "";
        let width = 0;
        for (const char of label) {
          width += Bun.stringWidth(char);
          if (width > 19) break;
          cut += char;
        }
        cut = cut.trimEnd() + "…";
      }
      const click = choice ? state.prefix + `pick:${index}:${row}` : open;
      pills.push(node(`${summary}.p${row}`, supportsButtonKind ? "button" : "text", "omp.ask.pill", {
        text: !supportsButtonKind && chosen ? `✓ ${cut}` : cut, size: "sm", on: chosen || undefined,
        icon: chosen && supportsButtonKind ? "check" : undefined, title: cut !== label ? label : undefined, actions: { click },
      }));
    }
    if (total > pills.length) pills.push(node(summary + ".more", supportsButtonKind ? "button" : "text", "omp.ask.pill.more", {
      size: "sm", text: `+${total - pills.length}`, actions: { click: open }, title: t(locale, "ask.more"),
    }));
    for (const [row, saved] of draft.notes) {
      pills.push(text(`${summary}.note${row}`, "omp.ask.fold.note", [
        { s: "dim", t: `✎ ${field.options[row].label}: ` }, { s: "em", t: saved.replace(/\s+/g, " ") },
      ], { lines: 1, truncate: "end" }));
    }
    children.push(node(summary, "row", "omp.ask.pills", { motionKey: summary, gap: "xs", align: "center", wrap: true }, pills));
  }
  if (error) children.push(text(id + ".error", "omp.ask.error", [{ s: "error", t: t(locale, error) }]));
  return node(id, "col", "omp.ask.fold", { motionKey: id, gap: "xs", actions: { click: open }, title: field.question }, children);
}

function formBody(state: AskState, locale: Locale, host: AskHost, id: string, supportsButtonKind?: boolean) {
  const { form, index, draft } = state;
  let answered = 0;
  const groups: TspNode[] = [];
  for (let start = 0; start < form.fields.length;) {
    const first = form.fields[start];
    const group = `${id}.g${start}`;
    let end = start + 1;
    while (first.groupId !== undefined && form.fields[end]?.groupId === first.groupId) end++;
    const active = start <= index && index < end;
    const parts = active ? first.blocks?.map((b, i) => block(`${group}.c${i}`, b, host)) ?? [] : [];
    for (let i = start; i < end; i++) {
      const field = form.fields[i];
      const answer = state.drafts[i];
      const key = `${group}.q${i}`;
      const invalid = state.validation(i);
      const filled = !invalid && (field.kind === "choice" ? answer.checked.size > 0 : !!answer.text.text.trim());
      if (filled) answered++;
      const error = i === index ? state.error : invalid === "ask.required" && index <= i ? undefined : invalid;
      if (i !== index) {
        parts.push(fold(state, i, key, locale, supportsButtonKind, filled, error));
        continue;
      }
      const controls: TspNode[] = [];
      const grouped = field.groupId !== undefined && field.kind === "choice" && !field.group && field.blocks?.length;
      const spans: Span[] = field.label?.length ? [...field.label] : grouped ? [] : [{ t: field.question }];
      if (field.required) spans.push({ s: "error", t: " *" });
      if (field.min !== undefined) spans.push({ s: "muted", t: `  ≥ ${field.min}` });
      if (field.max !== undefined) spans.push({ s: "muted", t: `  ≤ ${field.max}` });
      if (spans.length) controls.push(text(key + ".label", "omp.ask.label", spans));
      if (field.kind === "choice") {
        controls.push(options(state, locale, field));
        const preview = field.options[draft.row]?.preview;
        if (preview) controls.push(text(key + ".preview", "omp.ask.preview", preview));
      } else controls.push(fieldInput(state, locale));
      if (error) controls.push(text(key + ".error", "omp.ask.error", [{ s: "error", t: t(locale, error) }]));
      parts.push(node(key, "col", "omp.ask.field", { motionKey: key, gap: "xs" }, controls));
    }
    if (!active && parts.length === 1) groups.push(parts[0]);
    else groups.push(node(group, "col", active ? "omp.ask.open" : "omp.ask.group", {
      gap: active ? "sm" : "md", motionKey: group, reveal: active ? { at: "start", n: state.reveal } : undefined,
    }, parts));
    start = end;
  }
  return { groups, answered };
}

function deckBody(state: AskState, locale: Locale, host: AskHost, id: string, supportsButtonKind?: boolean): TspNode[] {
  const { field, form, drafts, index, prefix, leaving } = state;
  const stack: TspNode[] = [];
  const pips: TspNode[] = [];
  const counts = { yes: 0, no: 0, skip: 0 };
  function label(at: number, verdict: keyof typeof tones) {
    return (verdict !== "skip" && form.fields[at][verdict]) || t(locale, `ask.${verdict}`);
  }
  function answer(at: number): Span[] {
    const verdict = drafts[at].verdict;
    return verdict ? [{ s: "muted", t: t(locale, "ask.answered") + " " }, { s: tones[verdict], t: label(at, verdict) }]
      : [{ s: "dim", t: t(locale, "ask.unanswered") }];
  }
  function card(at: number, role: "next" | "card" | "gone") {
    const current = form.fields[at];
    const key = `${id}.${role === "gone" ? "g" : "k"}${at}`;
    // Tern paints both faces through its translucent deck. Keep the backing
    // card's identity for promotion, but place its preview below the stack.
    if (role === "next") {
      stack.push(node(key, "col", "omp.swipe.next", {}));
      return;
    }
    const copy: TspNode[] = [];
    const media: TspNode[] = [];
    const title = current.blocks?.findIndex(b => b.kind === "text") ?? -1;
    if (title < 0) copy.push(text(key + ".title", "omp.swipe.title", current.question));
    current.blocks?.forEach((b, i) => (b.kind === "image" ? media : copy).push(block(`${key}.c${i}`, b, host, title === i)));
    if (role === "card" && drafts[at].verdict) copy.push(text(key + ".verdict", "omp.ask.note", answer(at)));
    const note = drafts[at].notes.get(0);
    if (note) copy.push(text(key + ".note", "omp.ask.note", [{ s: "em", t: `✎ ${note}` }]));
    stack.push(node(key, "col", `omp.swipe.${role}`, {
      tone: role === "gone" ? tones[leaving!.verdict] : undefined,
      actions: role === "card" ? { swipe: { left: prefix + "throw:no", right: prefix + "throw:yes", up: prefix + "throw:skip" } } : undefined,
    }, [
      ...(media.length ? [node(key + ".media", "col", "omp.swipe.media", { gap: "sm" }, media)] : []),
      node(key + ".copy", "col", "omp.swipe.copy", { gap: "xs" }, copy),
      ...verdicts.map(v => text(`${key}.${v}`, "omp.swipe.stamp", label(at, v), { tone: tones[v] })),
    ]));
  }
  form.fields.forEach((item, at) => {
    const { verdict, notes } = drafts[at];
    if (verdict) counts[verdict]++;
    const preview: TspPropNode[] = [
      { k: "text", p: { wrap: "word", spans: [{ s: "strong", t: item.question }] } },
      { k: "text", p: { wrap: "word", spans: answer(at) } },
    ];
    if (notes.has(0)) preview.push({ k: "text", p: { wrap: "word", spans: [{ s: "em", t: `✎ ${notes.get(0)}` }] } });
    pips.push(text(`${id}.p${at}`, "omp.swipe.pips", [{ s: at === index ? "accent" : verdict ? tones[verdict] : "dim", t: "●" }], {
      title: `${at + 1}. ${item.question}`, hovercard: { k: "col", p: { gap: "xs" }, c: preview },
      actions: at === index ? undefined : { click: prefix + `go:${at}` },
    }));
  });
  const next = field ? state.nextCard : drafts.length;
  if (field) {
    if (next < drafts.length) card(next, "next");
    card(index, "card");
  } else {
    const tally: Span[] = [];
    for (const v of verdicts) {
      if (!counts[v]) continue;
      if (tally.length) tally.push({ s: "muted", t: " · " });
      const name = form.fields.every((_, at) => label(at, v) === label(0, v)) ? label(0, v) : t(locale, `ask.${v}`);
      tally.push({ s: tones[v], t: `${counts[v]} ${name}` });
    }
    stack.push(node(id + ".done", "col", "omp.swipe.done", { gap: "sm", align: "center" }, [
      text(id + ".done.title", "omp.swipe.done.title", t(locale, "ask.done")),
      text(id + ".done.tally", "omp.swipe.done.tally", tally),
      node(id + ".done.keys", "col", "omp.swipe.done.keys", { align: "center" }, [
        text(id + ".done.help", "omp.ask.text", [{ s: "muted", t: t(locale, "ask.doneHelp") }]),
      ]),
    ]));
  }
  if (leaving) card(leaving.index, "gone");
  const buttons: TspNode[] = [];
  for (const [act, symbol, tone, title, shortcut] of [
    ["undo", "↺", "warning", t(locale, "ask.back"), "↓"], ["no", "✕", "error", field?.no || t(locale, "ask.no"), "←"],
    ["note", "✎", "accent", t(locale, "ask.note"), "↑"], ["yes", "♥", "success", field?.yes || t(locale, "ask.yes"), "→"],
    ["skip", "", "info", t(locale, "ask.skip"), "S"],
  ] as const) {
    const button = buildActionButton({ id: `${id}.buttons.${act}`, key: act, act: prefix + act, label: supportsButtonKind ? symbol : title,
      icon: act === "skip" ? "frame-next" : undefined, tone, title: `${title}  ${shortcut}`, supportsButtonKind });
    button.p!.tone = tone;
    if (act === "undo" ? !index : !field || (act === "note" && state.note)) {
      button.p!.disabled = true;
      delete button.p!.actions;
    }
    buttons.push(button);
  }
  const body = [node(id + ".deck", "col", "omp.swipe.deck", {}, stack),
    { id: id + ".pips", k: "col", p: { key: "pips", align: "center" }, c: [
      { id: id + ".dots", k: "row", p: { align: "center", gap: "sm", wrap: true }, c: pips },
    ] }, node(id + ".buttons", "row", "omp.swipe.buttons", { gap: "md", align: "center" }, buttons)];
  if (next < drafts.length) body.push(text(id + ".preview", "omp.ask.note", [
    { s: "dim", t: `${t(locale, "ask.next")} · ${form.fields[next]!.question}` },
  ], { lines: 1, truncate: "end" }));
  if (state.note) body.push(fieldInput(state, locale));
  if (state.error) body.push(text(id + ".error", "omp.ask.error", [{ s: "error", t: t(locale, state.error) }]));
  return body;
}

export function buildAskOverlay(state: AskState, locale: Locale, supportsButtonKind?: boolean, host: AskHost = {}): TspNode {
  const { field, form, prefix, editor, index, deck, note } = state;
  const id = `layer.ask.${state.id}`;
  const total = form.fields.length;
  const body: TspNode[] = [];
  const actions: TspNode[] = [];
  const intro = form.blocks?.map((b, i) => block(`${id}.intro.c${i}`, b, host));
  if (intro?.length) body.push(node(id + ".intro", "col", "omp.ask.intro", { gap: "md", motionKey: "intro" }, intro));
  else if (!intro && form.intro) body.push(text(id + ".intro", "omp.ask.legend", form.intro));
  let progress: string | undefined;
  if (deck) {
    progress = t(locale, "ask.deckProgress", { current: Math.min(index + 1, total), total });
    body.push(...deckBody(state, locale, host, id, supportsButtonKind));
  } else {
    const { groups, answered } = formBody(state, locale, host, id, supportsButtonKind);
    if (total > 1) progress = t(locale, "ask.progress", { answered, total });
    body.push(...groups);
  }
  const head = [text(id + ".tag", "omp.ask.card.tag", [{ s: "accent", t: "ask" }])];
  if (progress) head.push(text(id + ".progress", "omp.ask.card.progress", [{ s: "muted", t: progress }]));
  const help = note ? "ask.noteHelp" : deck ? "ask.deckHelp" : !field ? "ask.reviewHelp"
    : total === 1 ? editor ? "ask.soleTextHelp" : "ask.soleChoiceHelp" : editor ? "ask.textHelp" : "ask.choiceHelp";
  if (!deck || field) body.push(text(id + ".help", "omp.ask.summary", [{ s: "muted", t: t(locale, help) }]));
  function button(action: string, label: string, primary = false, keys?: string[], title?: string) {
    actions.push(buildActionButton({ id: `${id}.btn.${action}`, key: action, label, act: prefix + action,
      tone: primary ? "accent" : undefined, title: title ?? label, keys, supportsButtonKind }));
  }
  if (note) actions.push(text(id + ".blank", "omp.ask.note", t(locale, "ask.noteBlank")));
  actions.push({ id: id + ".space", k: "spacer", p: { grow: 1 } });
  if (note) {
    button("discard", t(locale, "common.cancel"), false, ["esc"]);
    button("save", t(locale, "ask.save"), true, ["enter"]);
  } else {
    if (!deck) {
      if (index > 0) button("back", t(locale, "ask.back"));
      if (field?.options[state.draft.row]) button("note", t(locale, "ask.note"), false, ["n"]);
      if (field && total > 1) button("next", t(locale, "ask.next"), false, ["tab"]);
    }
    button("cancel", t(locale, "common.cancel"));
    const finished = deck ? state.drafts.every(draft => draft.verdict) : !field || total === 1;
    button("submit", t(locale, "ask.submit"), !deck || finished, finished ? ["enter"] : undefined,
      deck && !finished ? t(locale, "ask.partial") : undefined);
  }
  return { id, k: "overlay", p: {
    key: "ask", anchor: "center", size: "lg", modal: true, head: t(locale, "ask.title"),
    meta: !deck && !field ? t(locale, "ask.review") : undefined, foot: id + ".actions",
  }, c: [node(id + ".card", "col", "omp.ask.card", { gap: "md", reveal: "start", transition: deck ? undefined : "layout" }, [
    node(id + ".head", "row", "omp.ask.card.head", { motionKey: "head", align: "baseline", gap: "sm", justify: "between" }, head),
    node(id + ".body", "col", "omp.ask.card.body", { gap: "lg" }, body),
    node(id + ".actions", "row", "omp.actions", { motionKey: "actions", gap: "sm", align: "center" }, actions),
  ])] };
}
