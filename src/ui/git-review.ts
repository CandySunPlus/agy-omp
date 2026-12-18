import { EditorState } from "../editor/state.ts";
import { getGitFileDiff, type GitFileDiff } from "../git/client.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent, TspEvent, TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";
import { buildGitFileKey, type GitAppCapabilities, type GitAppState, orderedGitFiles } from "./git-app.ts";
import { gitMediaBody } from "./git-media.ts";
import { reviewInputEvent, reviewInputKey } from "./review-input.ts";

const FILES = "layer.git.review.files";
const LINES = "layer.git.review.lines";
const NOTES = "layer.git.review.notes";
export const REVIEW_INPUT = "layer.git.review.input";

interface Line {
  header?: string;
  old?: number;
  next?: number;
  text: string;
}
interface Note {
  file: string;
  line?: Line;
  body: string;
  selected: boolean;
}
export interface GitReview {
  active: boolean;
  lines: Line[];
  focus: "files" | "lines" | "notes";
  cursor: number;
  notes: Note[];
  edit?: { input: EditorState; note: Note };
}

function sourceLines(diff: GitFileDiff | null): Line[] {
  const rows: Line[] = [];
  for (const hunk of diff?.hunks ?? []) {
    let old = hunk.oldStart, next = hunk.newStart;
    let first = true;
    for (const text of hunk.lines) {
      rows.push({
        ...(first ? { header: hunk.header } : {}),
        old: text.startsWith("+") ? undefined : old++,
        next: text.startsWith("-") ? undefined : next++,
        text,
      });
      first = false;
    }
  }
  return rows;
}

export function openGitReview(state: GitAppState): void {
  state.editingField = null;
  state.confirmDiscardKey = null;
  state.review = { active: true, lines: sourceLines(state.currentDiff), focus: "lines", cursor: 0, notes: state.review?.notes ?? [] };
}

function address(note: Note): string {
  const line = note.line;
  return line ? `${note.file}:${line.next === undefined ? `-${line.old}` : `+${line.next}`}` : note.file;
}

function feedback(notes: Note[], locale: Locale): string | undefined {
  const chosen = notes.filter(n => n.selected);
  if (!chosen.length) return;
  return [t(locale, "git.review.feedback"), ...chosen.map(n => `- ${address(n)} — ${n.body}`)].join("\n");
}

function annotate(state: GitAppState, review: GitReview, fileOnly = false): void {
  if (!state.selectedKey && review.focus !== "notes") return;
  const line = !fileOnly && review.focus === "lines" ? review.lines[review.cursor] : undefined;
  const note = review.focus === "notes" ? review.notes[review.cursor]
    : { file: state.selectedKey!, line, body: "", selected: true };
  if (!note) return;
  const input = new EditorState();
  input.setText(note.body, note.body.length, false);
  review.edit = { note, input };
}

function selectFile(state: GitAppState, review: GitReview, index: number, cwd: string): void {
  const file = orderedGitFiles(state.snapshot)[index];
  if (!file) return;
  const key = buildGitFileKey(file.area, file.path);
  if (state.selectedKey !== key) {
    state.selectedKey = key;
    state.currentDiff = getGitFileDiff(state.snapshot.root, file, {
      cwd, ignoreWhitespace: state.ignoreWhitespace, includeFileContent: state.viewMode === "file",
    });
    state.hunkCursor = 0;
    review.lines = sourceLines(state.currentDiff);
  }
  review.cursor = 0;
}

/** Review is read-only with respect to Git. Never forward an action to the staging toolbar. */
export function gitReviewEvent(state: GitAppState, ev: TspEvent, cwd: string, locale: Locale): string | undefined {
  const review = state.review;
  if (!review?.active) return;
  const action = ev.ev === "action" ? ev.act : undefined;
  if (review.edit) {
    const { input, note } = review.edit;
    if (ev.id === REVIEW_INPUT) reviewInputEvent(input, ev);
    if (action === "review-cancel") review.edit = undefined;
    if (action === "review-save" && input.text.trim()) {
      note.body = input.text.trim();
      if (!review.notes.includes(note)) review.notes.push(note);
      review.edit = undefined;
    }
    return;
  }
  if ((ev.ev === "select" || ev.ev === "activate") && ev.item) {
    const index = Number(ev.item.split(".").at(-1));
    if (!Number.isInteger(index) || index < 0) return;
    if (ev.id === FILES) {
      selectFile(state, review, index, cwd);
      review.focus = "lines";
    } else if (ev.id === LINES && review.lines[index] && review.focus !== "notes") {
      review.focus = "lines";
      review.cursor = index;
      if (ev.ev === "activate") annotate(state, review);
    } else if (ev.id === NOTES && review.focus === "notes" && review.notes[index]) {
      review.cursor = index;
      if (ev.ev === "activate") review.notes[index].selected = !review.notes[index].selected;
    }
    return;
  }
  const current = review.notes[review.cursor];
  switch (action) {
    case "review-back":
      if (review.focus === "notes") { review.focus = "lines"; review.cursor = 0; }
      else review.active = false;
      break;
    case "review-comment": annotate(state, review); break;
    case "review-file": annotate(state, review, true); break;
    case "review-list": review.focus = "notes"; review.cursor = 0; break;
    case "review-toggle": if (review.focus === "notes" && current) current.selected = !current.selected; break;
    case "review-delete":
      if (review.focus === "notes" && current) {
        review.notes.splice(review.cursor, 1);
        review.cursor = Math.max(0, Math.min(review.cursor, review.notes.length - 1));
      }
      break;
    case "review-draft": if (review.focus === "notes") return feedback(review.notes, locale); break;
  }
}

export function gitReviewKey(state: GitAppState, key: KeyEvent, cwd: string, locale: Locale): string | undefined {
  const review = state.review;
  if (!review?.active) return;
  const act = (name: string) => gitReviewEvent(state, { ev: "action", act: `review-${name}` }, cwd, locale);
  if (review.edit) {
    if (key.name === "escape") return act("cancel");
    if (key.name === "enter") return act("save");
    reviewInputKey(review.edit.input, key);
    return;
  }
  if (key.ctrl || key.alt || key.meta) return;
  const k = key.text || key.name;
  const listing = review.focus === "notes";
  if (key.name === "escape" || k === "q") return act("back");
  if (k === "l") return act(listing ? "back" : "list");
  if (k === "a" || (listing && k === "e")) return act("comment");
  if (k === "f" && !listing) return act("file");
  if (listing && k === "p") return act("draft");
  if (listing && key.name === "delete") return act("delete");
  if (listing && (k === " " || key.name === "space" || key.name === "enter")) return act("toggle");
  if (!listing && key.name === "tab") { review.focus = review.focus === "files" ? "lines" : "files"; return; }
  if (!listing && key.name === "enter") {
    if (review.focus === "files") review.focus = "lines";
    else return act("comment");
    return;
  }
  const horizontal = key.name === "left" || key.name === "right";
  const delta = key.name === "pageup" ? -20 : key.name === "pagedown" ? 20
    : key.name === "down" || k === "j" || key.name === "right" ? 1
    : key.name === "up" || k === "k" || key.name === "left" ? -1 : 0;
  if (!delta) return;
  if (!listing && (review.focus === "files" || horizontal)) {
    const files = orderedGitFiles(state.snapshot);
    const i = files.findIndex(f => buildGitFileKey(f.area, f.path) === state.selectedKey);
    if (files.length) selectFile(state, review, (i + delta % files.length + files.length) % files.length, cwd);
  } else {
    const length = listing ? review.notes.length : review.lines.length;
    review.cursor = Math.max(0, Math.min(length - 1, review.cursor + delta));
  }
}

export function buildGitReview(state: GitAppState, review: GitReview, locale: Locale, caps: GitAppCapabilities): TspNode {
  const files = orderedGitFiles(state.snapshot);
  const notes = review.notes;
  const listing = review.focus === "notes";
  const selected = notes.filter(n => n.selected).length;
  const counts = new Map<string, number>();
  for (const n of notes) counts.set(n.file, (counts.get(n.file) ?? 0) + 1);
  const actions = { click: "select", dblclick: "activate" };
  const rail: TspNode = {
    id: FILES, k: "list", p: { role: "omp.review.files", actions, tone: review.focus === "files" ? "accent" : undefined,
      selected: `${FILES}.${files.findIndex(f => buildGitFileKey(f.area, f.path) === state.selectedKey)}` },
    c: files.map((f, i) => {
      const key = buildGitFileKey(f.area, f.path);
      return { id: `${FILES}.${i}`, k: "item", p: { label: f.path, detail: f.area === "head" ? "HEAD" : t(locale, f.area === "staged" ? "git.section.staged" : "git.section.unstaged"),
        value: `+${f.additions} −${f.deletions}${counts.has(key) ? ` · ✎${counts.get(key)}` : ""}` } };
    }),
  };
  const media = !review.lines.length && state.currentDiff ? gitMediaBody(state.currentDiff, locale, caps.supportsMediaKind) : undefined;
  const byLine = new Map<string, Note[]>();
  for (const note of notes) {
    if (note.file !== state.selectedKey) continue;
    const key = address(note);
    const group = byLine.get(key);
    if (group) group.push(note);
    else byLine.set(key, [note]);
  }
  // Keep the native list bounded even for generated or minified diffs.
  const rows: TspNode[] = [];
  const start = Math.max(0, review.cursor - 80);
  if (!listing && !media) {
    for (let i = start; i < Math.min(review.lines.length, start + 161); i++) {
      const line = review.lines[i]!;
      if (line.header) rows.push({
        id: `${LINES}.h${i}`, k: "item", p: { disabled: true, tone: "info", label: [{ s: "muted mono", t: line.header }] },
      });
      const key = `${state.selectedKey}:${line.next === undefined ? `-${line.old}` : `+${line.next}`}`;
      const details = byLine.get(key)?.filter(n => n.line?.text === line.text).map(n => `✎ ${n.body}`).join(" · ");
      rows.push({ id: `${LINES}.${i}`, k: "item", p: {
        label: [{ s: "muted mono", t: `${String(line.old ?? "").padStart(5)} ${String(line.next ?? "").padStart(5)} ` },
          { s: line.old === undefined ? "toolDiffAdded mono" : line.next === undefined ? "toolDiffRemoved mono" : "mono",
            t: line.text.length > 2000 ? `${line.text.slice(0, 2000)}…` : line.text }],
        ...(details ? { detail: details } : {}),
      } });
    }
  }
  const body: TspNode = listing ? {
    id: NOTES, k: "list", p: { role: "omp.review.diff", actions, selected: `${NOTES}.${review.cursor}`, empty: t(locale, "git.review.noNotes"), grow: 1 },
    c: notes.map((n, i) => ({ id: `${NOTES}.${i}`, k: "item", p: { label: `${n.selected ? "[x]" : "[ ]"} ${address(n)}`, detail: n.body, role: "omp.review.note" } })),
  } : media ?? {
    id: LINES, k: "list", p: { role: "omp.review.diff", actions, grow: 1, selected: `${LINES}.${review.cursor}`,
      empty: state.snapshot.isRepo ? t(locale, "git.review.noLines") : t(locale, "git.notRepo") },
    c: rows,
  };
  const btn = (action: string, label: string, primary = false) => buildActionButton({ id: `layer.git.review.${action}`, key: action,
    act: `review-${action}`, label, variant: primary ? "primary" : "default", supportsButtonKind: caps.supportsButtonKind });
  const dock: TspNode[] = [];
  if (review.edit) {
    const { note, input } = review.edit;
    dock.push({ id: REVIEW_INPUT, k: "input", p: { prompt: `${address(note)} › `, text: input.text, cursor: input.cursor, sendable: false, grow: 1 } },
      btn("cancel", t(locale, "common.cancel")), btn("save", t(locale, "git.review.save"), true));
  } else {
    dock.push(btn("back", listing ? t(locale, "git.review.title") : "Git"));
    if (listing) {
      if (notes.length) dock.push(btn("toggle", t(locale, "git.review.toggle")), btn("comment", t(locale, "common.edit")), btn("delete", t(locale, "common.delete")));
      if (selected) dock.push(btn("draft", t(locale, "git.review.draft"), true));
    } else {
      if (state.selectedKey) dock.push(btn("file", t(locale, "git.review.file")));
      if (review.lines.length) dock.push(btn("comment", t(locale, "git.review.line")));
      dock.push(btn("list", t(locale, "git.review.list"), true));
    }
  }
  return {
    id: "layer.git.review", k: "overlay", p: { role: "omp.overlay.codeReview", size: "full", anchor: "center", modal: true,
      head: t(locale, "git.review.title"), meta: t(locale, "git.review.summary", { files: counts.size, total: notes.length, selected }), foot: "layer.git.review.actions" },
    c: [
      { id: "layer.git.review.split", k: "row", p: { role: "omp.review.split", grow: 1, gap: "sm" }, c: [
        ...(!listing ? [{ id: "layer.git.review.rail", k: "col", p: { role: "omp.review.rail", grow: 1, basis: 0 }, c: [rail] }] : []),
        { id: "layer.git.review.pane", k: "col", p: { role: "omp.review.pane", grow: 3, basis: 0 }, c: [
          { id: "layer.git.review.head", k: "text", p: { role: "omp.review.head", text: listing ? t(locale, "git.review.listHint") : `${state.selectedKey ?? ""} · ${t(locale, "git.review.hint")}` } },
          ...(!listing ? byLine.get(state.selectedKey ?? "")?.map((n, i) => ({
            id: `layer.git.review.fileNote.${i}`, k: "text", p: { role: "omp.review.note", text: `✎ ${n.body}` },
          })) ?? [] : []),
          body,
        ] },
      ] },
      { id: "layer.git.review.actions", k: "row", p: { role: "omp.actions", align: "center", gap: "sm" }, c: dock },
    ],
  };
}
