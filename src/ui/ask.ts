import { t, type Locale } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";
import type { AskState } from "./ask-state.ts";

export function buildAskOverlay(state: AskState, locale: Locale, supportsButtonKind?: boolean): TspNode {
  const { field, form, draft, prefix, editor, index, deck } = state;
  const id = `layer.ask.${state.id}`;
  const body: TspNode[] = [];
  const actions: TspNode[] = [];
  const text = (key: string, text: string, role = "omp.ask.text", action?: string): TspNode => ({
    id: prefix + key, k: "text", p: {
      key, role, text, wrap: "word", ...(action ? { actions: { click: prefix + action } } : {}),
    },
  });
  function button(action: string, label: string, primary = false) {
    actions.push(buildActionButton({
      id: prefix + "btn." + action, key: action, label, act: prefix + action,
      variant: primary ? "primary" : "default", supportsButtonKind,
    }));
  }
  if (form.intro) body.push(text("intro", form.intro, "omp.ask.legend"));
  if (!field) {
    if (deck) {
      const counts = { yes: 0, no: 0, skip: 0 };
      for (const answer of state.drafts) if (answer.verdict) counts[answer.verdict]++;
      body.push(text("tally", t(locale, "ask.tally", counts), "omp.swipe.done.tally"));
    }
    form.fields.forEach((item, i) => {
      const answer = state.drafts[i];
      const verdict = answer.verdict;
      const value = verdict === "yes" ? item.yes || t(locale, "ask.yes")
        : verdict === "no" ? item.no || t(locale, "ask.no")
        : verdict === "skip" ? t(locale, "ask.skip")
        : item.kind === "choice" ? [...answer.checked].map(row => item.options[row]?.label ?? answer.text.text).join(", ")
        : answer.text.text;
      const notes = [...answer.notes.values()].join(" · ");
      body.push(text(`answer${i}`, `${i + 1}. ${item.question} — ${value || "—"}${notes ? " · " + notes : ""}`, "omp.ask.fold.question", `go:${i}`));
    });
  } else {
    if (field.group) body.push(text("group", field.group, "omp.ask.legend"));
    if (deck) {
      const copy = [text("question", field.question, "omp.swipe.title")];
      if (draft.verdict) copy.push(text("verdict", t(locale, `ask.${draft.verdict}`), "omp.ask.note"));
      body.push({
        id: prefix + "deck", k: "col", p: { key: "deck", role: "omp.swipe.deck" }, c: [{
          id: prefix + "card", k: "col", c: copy,
          p: { key: `k${index}`, role: "omp.swipe.card", gap: "sm",
            ...(!state.note ? { actions: { swipe: { left: prefix + "no", right: prefix + "yes", up: prefix + "note", down: prefix + "back" } } } : {}),
          },
        }],
      });
    } else {
      const limits = [field.min === undefined ? "" : `≥ ${field.min}`, field.max === undefined ? "" : `≤ ${field.max}`].filter(Boolean).join(" · ");
      body.push(text("question", `${field.question}${field.required ? " *" : ""}${limits ? "  " + limits : ""}`, "omp.ask.label"));
    }
    if (field.kind === "choice") {
      const count = field.options.length + Number(field.other);
      const start = Math.max(0, Math.min(draft.row - 3, count - 8));
      for (let row = start; row < Math.min(start + 8, count); row++) {
        const selected = draft.checked.has(row);
        const mark = field.multi ? selected ? "[x]" : "[ ]" : selected ? "(●)" : "( )";
        const label = field.options[row]?.label ?? t(locale, "ask.other");
        const line = text(`o${row}`, `${row === draft.row ? "›" : " "} ${mark} ${label}`, "omp.ask.text", `pick:${row}`);
        if (row === draft.row) line.p!.tone = "accent";
        body.push(line);
      }
      if (count > 8) body.push(text("row", `${draft.row + 1} / ${count}`, "omp.ask.note"));
    }
    const note = draft.notes.get(draft.row);
    if (note && !state.note) body.push(text("note", note, "omp.ask.note"));
    if (editor) body.push({
      id: state.focus!, k: "editor", p: {
        key: "input", role: "omp.ask.note.editor", sendable: false,
        text: editor.text, cursor: editor.cursor, maxLines: state.note || field.kind === "textarea" ? 5 : 1,
        placeholder: state.note ? t(locale, "ask.note") : field.kind === "choice" ? t(locale, "ask.other") : field.placeholder,
      },
    });
  }
  if (state.error) body.push(text("error", t(locale, state.error), "omp.ask.error"));
  const help = !field ? "ask.reviewHelp" : state.note ? "ask.noteHelp" : deck ? "ask.deckHelp" : editor ? "ask.textHelp" : "ask.choiceHelp";
  body.push(text("help", t(locale, help), "omp.ask.summary"));
  if (state.note) {
    button("discard", t(locale, "common.cancel"));
    button("save", t(locale, "ask.save"), true);
  } else {
    if (index > 0) button("back", t(locale, "ask.back"));
    if (field && (deck || field.options[draft.row])) button("note", t(locale, "ask.note"));
    if (field && deck) {
      button("no", field.no || t(locale, "ask.no"));
      button("skip", t(locale, "ask.skip"));
      button("yes", field.yes || t(locale, "ask.yes"), true);
    } else if (field) button("next", t(locale, "ask.next"));
    button("cancel", t(locale, "common.cancel"));
    if (!field || !deck) button("submit", t(locale, "ask.submit"), !field);
  }
  return {
    id, k: "overlay", p: {
      key: "ask", anchor: "center", size: "lg", modal: true, head: t(locale, "ask.title"),
      meta: field ? `${index + 1} / ${form.fields.length}` : t(locale, "ask.review"), foot: id + ".actions",
    }, c: [
      { id: id + ".body", k: "col", p: { key: "body", role: "omp.ask.card.body", gap: "sm" }, c: body },
      { id: id + ".actions", k: "row", p: { key: "actions", role: "omp.actions", gap: "sm", align: "center" }, c: actions },
    ],
  };
}
