import { EditorState } from "../editor/state.ts";
import { getGitFileDiff, type GitChangedFile, type GitFileDiff } from "../git/client.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent, TspEvent, TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";
import { buildGitFileKey, createInitialGitAppState, type GitAppCapabilities, type GitAppState, orderedGitFiles } from "./git-app.ts";
import { gitMediaBody } from "./git-media.ts";
import { reviewInputEvent, reviewInputKey } from "./review-input.ts";

const FILES = "layer.git.review.files";
const LINES = "layer.git.review.lines";
const NOTES = "layer.git.review.notes";
const CHOOSER = "layer.git.review.chooser";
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
  undo: { index: number; previous?: Note; removed: boolean }[];
  textSource?: { title: string; text: string };
  chooser?: { entries: Note[]; selected: number };
  sourceCursor?: number;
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
  state.review = {
    active: true, lines: sourceLines(state.currentDiff), focus: "lines", cursor: 0,
    notes: state.review?.notes ?? [], undo: state.review?.undo ?? [],
  };
}

export function createTextReview(text: string, title: string): GitAppState {
  const state = createInitialGitAppState({
    isRepo: false, root: "", branch: "", ahead: 0, behind: 0, detached: false,
    staged: [], unstaged: [], headCommit: null,
  }, null);
  const lines = text ? text.split(/\r\n?|\n/) : [];
  if (lines.at(-1) === "") lines.pop();
  state.selectedKey = title;
  state.review = {
    active: true, lines: lines.map((text, i) => ({ text, next: i + 1 })), focus: "lines", cursor: 0,
    textSource: { title, text }, notes: [], undo: [],
  };
  return state;
}

function address(note: Note, text = false): string {
  const line = note.line;
  if (text && line) return `${note.file}:${line.next}`;
  return line ? `${note.file}:${line.next === undefined ? `-${line.old}` : `+${line.next}`}` : note.file;
}

function feedback(review: GitReview, locale: Locale): string | undefined {
  const chosen = review.notes.filter(n => n.selected);
  if (!chosen.length) return;
  if (review.textSource) {
    const whole = chosen.some(n => !n.line);
    const result = [t(locale, "git.review.textFeedback")];
    if (whole) result.push(review.textSource.text.replace(/^/gm, "> "));
    for (const note of chosen) {
      if (!whole && note.line) result.push(`> ${note.line.text}`);
      result.push(`- ${address(note, true)} — ${note.body}`);
    }
    return result.join("\n");
  }
  return [t(locale, "git.review.feedback"), ...chosen.map(n => `- ${address(n)} — ${n.body}`)].join("\n");
}

function annotate(state: GitAppState, review: GitReview, fileOnly = false): void {
  if (!state.selectedKey && review.focus !== "notes") return;
  const line = !fileOnly && review.focus === "lines" ? review.lines[review.cursor] : undefined;
  const note = review.focus === "notes" ? review.notes[review.cursor]
    : { file: state.selectedKey!, line, body: "", selected: true };
  if (note) editNote(review, note);
}

function editNote(review: GitReview, note: Note): void {
  review.chooser = undefined;
  const input = new EditorState();
  input.setText(note.body, note.body.length, false);
  review.edit = { note, input };
}

function candidates(state: GitAppState, review: GitReview): Note[] {
  const line = review.focus === "lines" ? review.lines[review.cursor] : undefined;
  const matching: Note[] = [], whole: Note[] = [];
  for (const note of review.notes) {
    if (note.file !== state.selectedKey) continue;
    if (!note.line) whole.push(note);
    else if (line && note.line.next === line.next && note.line.old === line.old && note.line.text === line.text) matching.push(note);
  }
  return matching.concat(whole);
}

function changeNote(review: GitReview, index: number, next?: Note): void {
  const previous = review.notes[index];
  review.undo.push({ index, previous, removed: !next });
  if (next) review.notes[index] = next;
  else review.notes.splice(index, 1);
  if (review.focus === "notes") review.cursor = Math.max(0, Math.min(review.cursor, review.notes.length - 1));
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
  if (review.chooser) {
    const chooser = review.chooser;
    if (action === "review-cancel") review.chooser = undefined;
    if (ev.id === CHOOSER && (ev.ev === "select" || ev.ev === "activate")) {
      const index = Number(ev.item?.split(".").at(-1));
      if (!chooser.entries[index]) return;
      chooser.selected = index;
    }
    if (action === "review-choose" || (ev.id === CHOOSER && ev.ev === "activate")) {
      editNote(review, chooser.entries[chooser.selected]!);
    }
    return;
  }
  if (review.edit) {
    const { input, note } = review.edit;
    if (ev.id === REVIEW_INPUT) reviewInputEvent(input, ev, true);
    if (action === "review-cancel") review.edit = undefined;
    if (action === "review-save") {
      const body = input.text.trim();
      const index = review.notes.indexOf(note);
      if (body && body !== note.body) changeNote(review, index < 0 ? review.notes.length : index, { ...note, body });
      else if (!body && index >= 0) changeNote(review, index);
      review.edit = undefined;
    }
    return;
  }
  if ((ev.ev === "select" || ev.ev === "activate") && ev.item) {
    const index = Number(ev.item.split(".").at(-1));
    if (!Number.isInteger(index) || index < 0) return;
    if (ev.id === FILES && !review.textSource && review.focus !== "notes") {
      selectFile(state, review, index, cwd);
      review.focus = ev.ev === "activate" ? "lines" : "files";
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
      if (review.focus === "notes") { review.focus = "lines"; review.cursor = review.sourceCursor ?? 0; }
      else review.active = false;
      break;
    case "review-comment": annotate(state, review); break;
    case "review-file": annotate(state, review, true); break;
    case "review-list":
      if (review.focus !== "notes") review.sourceCursor = review.cursor;
      review.focus = "notes";
      review.cursor = 0;
      break;
    case "review-edit": {
      const entries = candidates(state, review);
      if (entries.length === 1) editNote(review, entries[0]!);
      else if (entries.length) review.chooser = { entries, selected: 0 };
      break;
    }
    case "review-undo": {
      const previous = review.undo.pop();
      if (!previous) break;
      if (!previous.previous) review.notes.splice(previous.index, 1);
      else if (previous.removed) review.notes.splice(previous.index, 0, previous.previous);
      else review.notes[previous.index] = previous.previous;
      if (review.focus === "notes") review.cursor = Math.max(0, Math.min(review.cursor, review.notes.length - 1));
      break;
    }
    case "review-toggle": if (review.focus === "notes" && current) current.selected = !current.selected; break;
    case "review-delete":
      if (review.focus === "notes" && current) changeNote(review, review.cursor);
      break;
    case "review-draft": if (review.focus === "notes") return feedback(review, locale); break;
  }
}

export function gitReviewKey(state: GitAppState, key: KeyEvent, cwd: string, locale: Locale): string | undefined {
  const review = state.review;
  if (!review?.active) return;
  const act = (name: string) => gitReviewEvent(state, { ev: "action", act: `review-${name}` }, cwd, locale);
  if (review.chooser) {
    const chooser = review.chooser;
    if (key.name === "escape") return act("cancel");
    if (key.name === "enter") return act("choose");
    if (key.name === "up" || key.text === "k") chooser.selected = Math.max(0, chooser.selected - 1);
    if (key.name === "down" || key.text === "j") chooser.selected = Math.min(chooser.entries.length - 1, chooser.selected + 1);
    return;
  }
  if (review.edit) {
    if (key.name === "escape") return act("cancel");
    if (key.name === "enter") {
      if (!key.shift && !key.alt && key.text !== "\n") return act("save");
      review.edit.input.insert("\n");
      return;
    }
    reviewInputKey(review.edit.input, key, true);
    return;
  }
  if (key.ctrl || key.alt || key.meta) return;
  const k = key.text || key.name;
  const listing = review.focus === "notes";
  if (key.name === "escape" || k === "q") return act("back");
  if (k === "l") return act(listing ? "back" : "list");
  if (k === "a" || (listing && k === "e")) return act("comment");
  if (k === "e" && !listing) return act("edit");
  if (k === "u") return act("undo");
  if ((k === "f" || k === "A") && !listing) return act("file");
  if (listing && k === "p") return act("draft");
  if (listing && key.name === "delete") return act("delete");
  if (listing && (k === " " || key.name === "space" || key.name === "enter")) return act("toggle");
  if (!listing && key.name === "tab") {
    if (review.textSource) return act("list");
    review.focus = review.focus === "files" ? "lines" : "files";
    return;
  }
  if (!listing && key.name === "enter") {
    if (review.focus === "files") review.focus = "lines";
    else return act("comment");
    return;
  }
  const length = listing ? review.notes.length : review.lines.length;
  if (key.name === "home" || k === "g") { review.cursor = 0; return; }
  if (key.name === "end" || k === "G") { review.cursor = Math.max(0, length - 1); return; }
  const horizontal = key.name === "left" || key.name === "right" || k === "[" || k === "]";
  if (horizontal && review.textSource) return;
  const delta = key.name === "pageup" ? -20 : key.name === "pagedown" ? 20
    : key.name === "down" || k === "j" || key.name === "right" || k === "]" ? 1
    : key.name === "up" || k === "k" || key.name === "left" || k === "[" ? -1 : 0;
  if (!delta) return;
  if (!listing && (review.focus === "files" || horizontal)) {
    const files = orderedGitFiles(state.snapshot);
    const i = files.findIndex(f => buildGitFileKey(f.area, f.path) === state.selectedKey);
    if (files.length) selectFile(state, review, (i + delta % files.length + files.length) % files.length, cwd);
  } else {
    review.cursor = Math.max(0, Math.min(length - 1, review.cursor + delta));
  }
}

const actions = { click: "select", dblclick: "activate" };

function stats(added: number, removed: number) {
  return [{ s: "toolDiffAdded mono", t: `+${added}` }, { t: " " }, { s: "toolDiffRemoved mono", t: `−${removed}` }];
}

function status(file: GitChangedFile, locale: Locale) {
  switch (file.kind) {
    case "added":
    case "untracked": return { icon: "file-plus", tone: "success", label: t(locale, "git.review.added") };
    case "deleted": return { icon: "trash", tone: "error", label: t(locale, "git.deleted") };
    case "renamed": return { icon: "forward", tone: "info", label: t(locale, "git.review.renamed", { path: file.origPath ?? file.path }) };
    default: return { icon: "file", tone: undefined, label: file.binary ? t(locale, "git.review.binary") : undefined };
  }
}

function countNode(id: string, count: number, locale: Locale): TspNode {
  return { id, k: "text", p: { role: "omp.review.count", wrap: "none",
    spans: [{ t: t(locale, count === 1 ? "git.review.oneNote" : "git.review.notes", { count }) }] } };
}

function fileRail(files: GitChangedFile[], active: number, review: GitReview, counts: Map<string, number>, locale: Locale): TspNode {
  let added = 0, removed = 0;
  const items = files.map((f, i) => {
    added += f.additions;
    removed += f.deletions;
    const count = counts.get(buildGitFileKey(f.area, f.path));
    const slash = f.path.lastIndexOf("/");
    const area = f.area === "head" ? "HEAD" : t(locale, f.area === "staged" ? "git.section.staged" : "git.section.unstaged");
    const { icon, tone } = status(f, locale);
    return { id: `${FILES}.${i}`, k: "item", p: {
      icon: f.binary ? "binary" : icon, tone, label: [{ t: f.path.slice(slash + 1) }],
      detail: [{ t: slash < 0 ? area : `${f.path.slice(0, slash)} · ${area}` }],
      value: [
        ...(count ? [{ s: "warning", t: `✎ ${count} ` }] : []),
        ...(f.binary ? [{ s: "muted", t: "bin" }] : stats(f.additions, f.deletions)),
      ],
    } };
  });
  return { id: "layer.git.review.rail", k: "col", p: { role: "omp.review.rail", grow: 1, basis: 0 }, c: [
    { id: `${FILES}.total`, k: "row", p: { role: "omp.review.total", align: "center", gap: "sm" }, c: [
      { id: `${FILES}.count`, k: "text", p: { grow: 1, wrap: "none",
        spans: [{ t: t(locale, files.length === 1 ? "git.review.oneFile" : "git.review.files", { count: files.length }) }] } },
      ...(review.notes.length ? [countNode(`${FILES}.notes`, review.notes.length, locale)] : []),
      { id: `${FILES}.stats`, k: "text", p: { spans: stats(added, removed), wrap: "none" } },
    ] },
    { id: FILES, k: "list", p: { role: "omp.review.files", actions, grow: 1,
      tone: review.focus === "files" && !review.edit && !review.chooser ? "accent" : undefined,
      selected: active < 0 ? null : `${FILES}.${active}`, empty: t(locale, "git.review.noFiles") }, c: items },
  ] };
}

function reviewHead(review: GitReview, file: GitChangedFile | undefined, count: number, locale: Locale): TspNode {
  const id = "layer.git.review.head";
  const total = review.lines.length;
  const label = review.textSource
    ? t(locale, total === 1 ? "git.review.oneLine" : "git.review.lines", { count: total })
    : file?.path ?? t(locale, "git.review.noFiles");
  const what = file && status(file, locale);
  return { id, k: "row", p: { role: "omp.review.head", gap: "sm", align: "center" }, c: [
    { id: `${id}.name`, k: "text", p: { grow: 1, truncate: "middle", min: { w: 0 },
      spans: [{ t: label, s: file ? "path" : undefined }] } },
    ...(what?.label ? [{ id: `${id}.status`, k: "text", p: { role: "omp.review.status",
      tone: what.tone, truncate: "end", spans: [{ t: what.label }] } }] : []),
    ...(count ? [countNode(`${id}.count`, count, locale)] : []),
    ...(file && !file.binary ? [{ id: `${id}.stats`, k: "text", p: { wrap: "none", spans: stats(file.additions, file.deletions) } }] : []),
  ] };
}

function reviewRows(review: GitReview, key: string | null, locale: Locale): TspNode[] {
  const rows: TspNode[] = [];
  const text = !!review.textSource;
  const notes = new Map<number, number[]>();
  const pushNote = (index: number) => {
    const note = review.notes[index]!;
    rows.push({ id: `${LINES}.n${index}`, k: "item", p: {
      role: "omp.review.note", icon: "pen", disabled: true, tone: "warning",
      label: [{ t: note.body }], value: note.line ? undefined : t(locale, text ? "git.review.whole" : "git.review.file"),
    } });
  };
  review.notes.forEach((note, i) => {
    if (note.file !== key) return;
    if (!note.line) return pushNote(i);
    const number = note.line.next ?? -note.line.old!;
    const group = notes.get(number);
    if (group) group.push(i);
    else notes.set(number, [i]);
  });
  // Bound the native list even when a generated diff or selected message is very long.
  const start = Math.max(0, review.cursor - 80);
  const width = String(review.lines.length).length;
  for (let i = start; i < Math.min(review.lines.length, start + 161); i++) {
    const line = review.lines[i]!;
    if (line.header) rows.push({
      id: `${LINES}.h${i}`, k: "item", p: { disabled: true, tone: "info", label: [{ s: "muted mono", t: line.header }] },
    });
    const content = (line.text.length > 2000 ? `${line.text.slice(0, 2000)}…` : line.text)
      .replaceAll("\t", "    ").replace(/[\u0000-\u001f\u007f]/g, "");
    const added = line.old === undefined, removed = line.next === undefined;
    rows.push({ id: `${LINES}.${i}`, k: "item", p: text ? {
      label: [{ t: content }], value: [{ s: "mono", t: String(i + 1).padStart(width) }],
    } : {
      tone: added ? "success" : removed ? "error" : undefined,
      label: [
        { s: added ? "toolDiffAdded mono" : removed ? "toolDiffRemoved mono" : "toolDiffContext mono", t: added ? "+ " : removed ? "- " : "  " },
        { s: "mono", t: content.slice(1) },
      ],
      value: [{ s: "mono", t: `${String(line.old ?? "").padStart(width)} ${String(line.next ?? "").padStart(width)}` }],
    } });
    for (const index of notes.get(line.next ?? -line.old!) ?? []) {
      if (review.notes[index]!.line?.text === line.text) pushNote(index);
    }
  }
  return rows;
}

function reviewComposer(review: GitReview, locale: Locale, caps: GitAppCapabilities): TspNode | undefined {
  const id = "layer.git.review.composer";
  const { chooser, edit } = review;
  const text = !!review.textSource;
  if (chooser) return {
    id, k: "col", p: { role: "omp.review.composer" }, c: [
      { id: `${id}.caption`, k: "text", p: { spans: [{ s: "strong", t: t(locale, "git.review.choose") }] } },
      { id: CHOOSER, k: "list", p: { actions, tone: "accent", selected: `${CHOOSER}.${chooser.selected}` },
        c: chooser.entries.map((note, i) => ({ id: `${CHOOSER}.${i}`, k: "item", p: {
          label: note.body.split("\n", 1)[0], value: address(note, text), icon: "pen",
        } })) },
    ],
  };
  if (!edit) return;
  const { input, note } = edit;
  return { id, k: "col", p: { role: "omp.review.composer" }, c: [
    { id: `${id}.caption`, k: "text", p: { truncate: "end",
      text: t(locale, note.body ? "git.review.editOn" : "git.review.noteOn", { location: address(note, text) }) } },
    { id: `${id}.field`, k: "col", p: { role: "omp.field" }, c: [
      { id: REVIEW_INPUT, k: "editor", p: { text: input.text, cursor: input.cursor, sendable: false,
        maxLines: Math.max(1, Math.min(6, (caps.rows ?? 18) - 12)), placeholder: t(locale, "git.review.notePlaceholder") } },
    ] },
  ] };
}

export function buildGitReview(state: GitAppState, review: GitReview, locale: Locale, caps: GitAppCapabilities): TspNode {
  const { notes, textSource } = review;
  const text = !!textSource;
  const listing = review.focus === "notes";
  const counts = new Map<string, number>();
  let selected = 0;
  for (const note of notes) {
    counts.set(note.file, (counts.get(note.file) ?? 0) + 1);
    if (note.selected) selected++;
  }
  const files = listing || text ? [] : orderedGitFiles(state.snapshot);
  const active = files.findIndex(f => buildGitFileKey(f.area, f.path) === state.selectedKey);
  const media = !listing && !review.lines.length && state.currentDiff
    ? gitMediaBody(state.currentDiff, locale, caps.supportsMediaKind) : undefined;
  const composer = reviewComposer(review, locale, caps);
  const body: TspNode = listing ? {
    id: NOTES, k: "list", p: { role: "omp.review.diff", actions, selected: notes.length ? `${NOTES}.${review.cursor}` : null,
      empty: t(locale, "git.review.noNotes"), grow: 1 },
    c: notes.map((n, i) => ({ id: `${NOTES}.${i}`, k: "item", p: {
      label: `${n.selected ? "[x]" : "[ ]"} ${address(n, text)}`, detail: n.body, role: "omp.review.note",
    } })),
  } : media ?? {
    id: LINES, k: "list", p: { role: text ? "omp.review.text" : "omp.review.diff", actions, grow: 1,
      selected: review.lines.length ? `${LINES}.${review.cursor}` : null,
      tone: review.focus === "lines" && !composer ? "accent" : undefined,
      empty: t(locale, text ? "git.review.emptyText" : state.snapshot.isRepo ? "git.review.noLines" : "git.notRepo") },
    c: reviewRows(review, state.selectedKey, locale),
  };
  const btn = (action: string, label: string, primary = false) => buildActionButton({ id: `layer.git.review.${action}`, key: action,
    act: `review-${action}`, label, variant: primary ? "primary" : "default", supportsButtonKind: caps.supportsButtonKind });
  const dock: TspNode[] = [];
  const title = textSource?.title ?? t(locale, "git.review.title");
  if (composer) {
    dock.push(btn("cancel", t(locale, "common.cancel")), review.chooser
      ? btn("choose", t(locale, "common.edit"), true) : btn("save", t(locale, "git.review.save"), true));
  } else {
    dock.push(btn("back", listing ? title : text ? t(locale, "common.close") : "Git"));
    if (listing) {
      if (notes.length) dock.push(btn("toggle", t(locale, "git.review.toggle")), btn("comment", t(locale, "common.edit")), btn("delete", t(locale, "common.delete")));
      if (selected) dock.push(btn("draft", t(locale, "git.review.draft"), true));
    } else {
      if (state.selectedKey) dock.push(btn("file", t(locale, text ? "git.review.whole" : "git.review.file")));
      if (review.lines.length && review.focus === "lines") dock.push(btn("comment", t(locale, "git.review.line")));
      if (candidates(state, review).length) dock.push(btn("edit", t(locale, "common.edit")));
      dock.push(btn("list", t(locale, "git.review.list"), true));
    }
  }
  const pane: TspNode = { id: "layer.git.review.pane", k: "col", p: { role: "omp.review.pane", grow: 3, basis: 0, min: { w: 0 } }, c: [
    ...(!listing ? [reviewHead(review, files[active], counts.get(state.selectedKey ?? "") ?? 0, locale)] : []),
    ...(media ? notes.flatMap((n, i) => n.file === state.selectedKey && !n.line ? [{
      id: `layer.git.review.fileNote.${i}`, k: "text", p: { role: "omp.review.note", text: `✎ ${n.body}` },
    }] : []) : []),
    body,
    ...(composer ? [composer] : [{ id: "layer.git.review.hint", k: "text", p: { truncate: "end",
      spans: [{ s: "muted", t: t(locale, listing ? "git.review.listHint" : text ? "git.review.textHint" : "git.review.hint") }] } }]),
  ] };
  return {
    id: "layer.git.review", k: "overlay", p: {
      role: text ? "omp.overlay.annotateText" : "omp.overlay.codeReview", size: "full", anchor: "center", modal: true,
      head: title, meta: t(locale, text ? "git.review.textSummary" : "git.review.summary",
        { files: counts.size, total: notes.length, selected }), foot: "layer.git.review.actions",
    },
    c: [
      text || listing ? pane : { id: "layer.git.review.split", k: "row", p: { role: "omp.review.split", grow: 1, gap: "sm" },
        c: [fileRail(files, active, review, counts, locale), pane] },
      { id: "layer.git.review.actions", k: "row", p: { role: "omp.actions", align: "center", gap: "sm" }, c: dock },
    ],
  };
}
