import { type AskField, type AskForm, type AskResult, safeAskText } from "../acp/ask-form.ts";
import { EditorState, type EditorDecor } from "../editor/state.ts";
import { formatPasteToken, shouldCollapseLargePaste } from "../editor/clipboard.ts";
import { detectSecretsInText } from "../editor/secrets.ts";
import type { KeyEvent, TspEvent } from "../tsp/types.ts";

type Verdict = "yes" | "no" | "skip";

// Keep raw text authoritative for limits, secrets, undo and ACP. Only actual paste
// events own a chip. A lookalike token typed by the user can never expand on send.
interface Paste {
  from: number;
  to: number;
  token: string;
}
class AskInput extends EditorState {
  private pastes: Paste[] = [];
  private serial = 0;

  get view(): { text: string; cursor: number; decor?: EditorDecor[] } {
    if (!this.pastes.length) return { text: this.text, cursor: this.cursor };
    let text = "";
    let start = 0;
    let cursor = this.cursor;
    const decor: EditorDecor[] = [];
    for (const chip of this.pastes) {
      text += this.text.slice(start, chip.from);
      const from = text.length;
      const plain = this.text.slice(chip.from, chip.to);
      text += chip.token;
      decor.push({ from, to: text.length, plain, atom: true, s: "accent" });
      if (this.cursor >= chip.to) cursor += chip.token.length - plain.length;
      start = chip.to;
    }
    return { text: text + this.text.slice(start), cursor, decor };
  }

  // Native offsets address the display; never split a chip on a stale edit.
  offset(pos: number): number | undefined {
    for (const chip of this.pastes) {
      if (pos <= chip.from) break;
      if (pos < chip.from + chip.token.length) return;
      pos += chip.to - chip.from - chip.token.length;
    }
    return pos;
  }

  replace(from: number, to: number, clean: string, cursor: number, paste: boolean) {
    const delta = clean.length - (to - from);
    if (this.pastes.length) {
      this.pastes = this.pastes.filter(chip => chip.to <= from || chip.from >= to);
      for (const chip of this.pastes) {
        if (chip.from < to) continue;
        chip.from += delta;
        chip.to += delta;
      }
    }
    if (paste && shouldCollapseLargePaste(clean)) {
      this.pastes.push({ from, to: from + clean.length, token: formatPasteToken(++this.serial, clean.split("\\n").length, clean.length) });
      this.pastes.sort((a, b) => a.from - b.from);
    }
    this.applyNativeEdit(from, to, clean, cursor, this.text.length);
    this.revealCursor();
  }

  revealCursor() {
    const index = this.pastes.findIndex(p => p.from < this.cursor && this.cursor < p.to);
    if (index >= 0) this.pastes.splice(index, 1);
  }

  override undo() {
    const changed = super.undo();
    if (changed) this.pastes.length = 0;
    return changed;
  }

  erase(backward: boolean, word: boolean) {
    const chip = this.pastes.find(p => (backward ? p.to : p.from) === this.cursor);
    if (chip) return this.replace(chip.from, chip.to, "", chip.from, false);
    const before = this.cursor;
    const length = this.text.length;
    if (backward) this.backspace(word);
    else this.deleteForward(word);
    const removed = length - this.text.length;
    if (!removed || !this.pastes.length) return;
    const start = Math.min(before, this.cursor);
    this.pastes = this.pastes.filter(p => p.to <= start || p.from >= start + removed);
    for (const p of this.pastes) {
      if (p.from < start) continue;
      p.from -= removed;
      p.to -= removed;
    }
  }
}

interface Draft {
  checked: Set<number>;
  text: AskInput;
  notes: Map<number, string>;
  row: number;
  verdict?: Verdict;
}
type Answer = AskResult | null | void;

export class AskState {
  index = 0;
  reveal = 0;
  leaving?: { index: number; verdict: Verdict };
  private revision = 0;
  readonly drafts: Draft[];
  readonly deck: boolean;
  note?: AskInput;
  error?: "ask.required" | "ask.invalid" | "ask.secret" | "ask.limit";

  constructor(readonly form: AskForm, readonly id: string) {
    this.deck = form.fields[0].kind === "card";
    this.drafts = form.fields.map(field => {
      const text = new AskInput();
      if (field.kind !== "choice" && field.kind !== "card") text.setText(field.initial);
      const checked = new Set<number>();
      field.options.forEach((o, index) => {
        if (!o.checked) return;
        if (!field.multi) checked.clear();
        checked.add(index);
      });
      const row = checked.values().next().value ?? Math.max(0, field.options.findIndex(o => !o.disabled));
      if (field.dropdown) checked.add(row);
      return { checked, text, row, notes: new Map() };
    });
  }

  get field(): AskField | undefined { return this.form.fields[this.index]; }
  get draft(): Draft { return this.drafts[this.index]; }
  get editor(): AskInput | undefined {
    if (this.note) return this.note;
    const field = this.field;
    if (!field || field.kind === "card") return;
    if (field.kind === "choice" && this.draft.row !== field.options.length) return;
    return this.draft.text;
  }
  get prefix(): string { return `ask.${this.id}.${this.index}.${this.revision}.${this.note ? "note" : "field"}.`; }
  get listId(): string { return this.prefix + "options"; }
  get focus(): string | null { return this.editor ? this.prefix + "input" : null; }

  get nextCard(): number {
    for (let step = 1; step < this.drafts.length; step++) {
      const at = (this.index + step) % this.drafts.length;
      if (!this.drafts[at].verdict) return at;
    }
    return this.drafts.length;
  }

  private open(index: number) {
    const next = Math.max(0, Math.min(this.drafts.length, index));
    if (next === this.index) return;
    this.index = next;
    this.revision++;
    this.reveal++;
    this.leaving = undefined;
    this.error = undefined;
  }

  private pick(row: number, index = this.index) {
    const field = this.form.fields[index];
    if (!field?.options[row] || field.options[row].disabled) return;
    const draft = this.drafts[index];
    if (!field.multi) draft.checked.clear();
    if (field.multi && draft.checked.has(row)) draft.checked.delete(row);
    else draft.checked.add(row);
    draft.row = row;
    if (index === this.index) this.error = undefined;
  }

  validation(index: number): AskState["error"] {
    const field = this.form.fields[index];
    const draft = this.drafts[index];
    if (field.kind === "card") return field.required && !draft.verdict ? "ask.required" : undefined;
    if (field.kind === "choice") {
      if (field.required && ![...draft.checked].some(row =>
        row === field.options.length ? draft.text.text.trim() : field.options[row]?.value)) return "ask.required";
      return;
    }
    const text = draft.text.text;
    if (!text.trim()) return field.required ? "ask.required" : undefined;
    const value = field.kind === "number" ? Number(text) : text.length;
    if (!Number.isFinite(value) || (field.min !== undefined && value < field.min) ||
      (field.max !== undefined && value > field.max) ||
      (field.kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) ||
      (field.kind === "url" && (!/^https?:\/\//i.test(text) || !URL.canParse(text)))) return "ask.invalid";
  }

  private closeNote(save: boolean) {
    if (save && this.note) {
      if (this.note.text.trim()) this.draft.notes.set(this.draft.row, this.note.text);
      else this.draft.notes.delete(this.draft.row);
    }
    this.note = undefined;
    this.revision++;
    this.error = undefined;
  }

  private edit(text: string, from: number, to: number, cursor: number, paste = false) {
    const editor = this.editor!;
    let clean = safeAskText(text);
    if (!this.note && this.field?.kind !== "textarea") clean = clean.replace(/\n/g, " ");
    if (editor.text.length + clean.length - (to - from) > 4096) {
      this.error = "ask.limit";
      return;
    }
    if (detectSecretsInText(editor.text.slice(0, from) + clean + editor.text.slice(to)).length) {
      this.error = "ask.secret";
      return;
    }
    editor.replace(from, to, clean, cursor + clean.length - text.length, paste);
    this.changed();
  }

  private changed() {
    this.error = undefined;
    if (!this.note && this.field?.kind === "choice") {
      if (this.draft.text.text.trim()) {
        if (!this.field.multi) this.draft.checked.clear();
        this.draft.checked.add(this.field.options.length);
      } else this.draft.checked.delete(this.field.options.length);
    }
  }

  private submit(): Answer {
    const data: AskResult["data"] = Object.create(null);
    const notes: NonNullable<AskResult["notes"]> = [];
    for (const [index, field] of this.form.fields.entries()) {
      const draft = this.drafts[index];
      const { name, question } = field;
      const text = draft.text.text;
      const fail = (error: AskState["error"]) => {
        this.open(index);
        this.error = error;
        return undefined;
      };
      if (detectSecretsInText(text).length) return fail("ask.secret");
      const error = this.validation(index);
      if (error) return fail(error);
      if (field.kind === "card") {
        if (draft.verdict && draft.verdict !== "skip") data[name] = draft.verdict === "yes";
      } else if (field.kind === "choice") {
        const chosen = field.options.filter((_, i) => draft.checked.has(i)).map(o => o.value);
        if (draft.checked.has(field.options.length) && text.trim()) chosen.push(text);
        if (field.multi) data[name] = chosen;
        else if (chosen.length) data[name] = chosen[0];
      } else {
        if (!text.trim()) continue;
        data[name] = field.kind === "number" ? Number(text) : text;
      }
      for (const [row, note] of draft.notes) {
        if (detectSecretsInText(note).length) return fail("ask.secret");
        const choice = field.options[row];
        const verdict = draft.verdict ?? "skip";
        const option = choice?.label ?? (verdict === "yes" ? field.yes : verdict === "no" ? field.no : undefined) ?? verdict;
        const value = choice?.value ?? (verdict === "skip" ? undefined : verdict === "yes");
        notes.push({ name, question, option, ...(value === undefined ? {} : { value }), text: note });
      }
    }
    return notes.length ? { data, notes } : { data };
  }

  event(ev: TspEvent): Answer {
    if (ev.ev === "action" && ev.id === `layer.ask.${this.id}` && (ev.act === "close" || ev.act === "escape")) {
      return this.action(this.note ? "discard" : "cancel");
    }
    if (ev.ev === "action" && typeof ev.act === "string" && ev.act.startsWith(this.prefix)) {
      return this.action(ev.act.slice(this.prefix.length));
    }
    if ((ev.ev === "select" || ev.ev === "activate") && ev.id === this.listId && !this.note && this.field?.kind === "choice") {
      const item = ev.item?.startsWith(this.listId + ".") ? ev.item.slice(this.listId.length + 1) : ev.item;
      if (item === "other" && this.field.other) {
        this.draft.row = this.field.options.length;
        if (!this.field.multi && this.draft.text.text.trim()) this.changed();
      } else if (item && /^o\d+$/.test(item) && (!this.field.multi || ev.ev === "select")) {
        this.pick(Number(item.slice(1)));
      }
      return;
    }
    const editor = this.editor;
    if (!editor || ev.id !== this.focus) return;
    if (ev.ev === "submit") return this.key({ name: "enter", ctrl: false, alt: false, meta: false, shift: false });
    if (ev.ev === "undo") {
      editor.undo();
      this.changed();
    } else if (ev.ev === "edit" && ev.len === editor.view.text.length && typeof ev.text === "string" &&
      typeof ev.from === "number" && typeof ev.to === "number" && typeof ev.cursor === "number" &&
      0 <= ev.from && ev.from <= ev.to && ev.to <= ev.len) {
      const from = editor.offset(ev.from);
      const to = editor.offset(ev.to);
      if (from === undefined || to === undefined) return;
      const end = ev.from + ev.text.length;
      if (ev.cursor > end) {
        const after = editor.offset(ev.to + ev.cursor - end);
        if (after !== undefined) this.edit(ev.text, from, to, after + from - to + ev.text.length);
      } else {
        const cursor = ev.cursor < ev.from ? editor.offset(ev.cursor) : from + ev.cursor - ev.from;
        if (cursor !== undefined) this.edit(ev.text, from, to, cursor);
      }
    }
  }

  action(action: string): Answer {
    if (action === "cancel") return null;
    const field = this.field;
    const go = /^go:(\d+)$/.exec(action);
    const decision = /^(throw:)?(yes|no|skip)$/.exec(action);
    const back = action === "back" || action === "undo";
    if (this.note) {
      if (action === "save" || action === "discard") return this.closeNote(action === "save");
      if (!this.deck || !(decision || back || go)) return;
      this.closeNote(true);
    }
    if (action === "submit") return this.submit();
    if (back) return this.open(this.index - 1);
    if (action === "next" && !this.deck) return this.open(this.index + 1);
    if (go && this.form.fields[Number(go[1])]) return this.open(Number(go[1]));
    const pill = /^pick:(\d+):(\d+)$/.exec(action);
    if (pill) return this.pick(Number(pill[2]), Number(pill[1]));
    if (!field) return;
    const menu = /^note:(\d+)$/.exec(action);
    if (menu) {
      const row = Number(menu[1]);
      if (!field.options[row] || field.options[row].disabled) return;
      this.draft.row = row;
    }
    if ((menu || action === "note") && (this.deck || field.options[this.draft.row])) {
      this.note = new AskInput();
      this.note.setText(this.draft.notes.get(this.draft.row) ?? "");
      this.error = undefined;
    } else if (this.deck && decision) {
      const index = this.index;
      const verdict = decision[2] as Verdict;
      this.draft.verdict = verdict;
      this.open(this.nextCard);
      if (!decision[1]) this.leaving = { index, verdict };
    } else if (/^pick:\d+$/.test(action) && field.kind === "choice") {
      const row = Number(action.slice(5));
      if (field.other && row === field.options.length) this.draft.row = row;
      else this.pick(row);
    }
  }

  key(key: KeyEvent): Answer {
    const { name } = key;
    if (key.ctrl && name === "c") return null;
    if (name === "escape") return this.action(this.note ? "discard" : "cancel");
    const editor = this.editor;
    if (editor) {
      if (name === "enter" && key.shift && (this.note || this.field?.kind === "textarea")) {
        return this.edit("\n", editor.cursor, editor.cursor, editor.cursor + 1);
      }
      if (name === "enter" && this.note) return this.action("save");
      if (name === "backspace" || name === "delete") editor.erase(name === "backspace", key.ctrl);
      else if (name === "left" || name === "right" || name === "home" || name === "end") {
        if (name === "left") editor.moveLeft(key.ctrl);
        else if (name === "right") editor.moveRight(key.ctrl);
        else if (name === "home") editor.moveHome();
        else editor.moveEnd();
        return editor.revealCursor();
      } else if (key.ctrl && name === "z") editor.undo();
      else if (key.text && !key.ctrl && !key.alt && !key.meta && name !== "enter" && name !== "tab") {
        return this.edit(key.text, editor.cursor, editor.cursor, editor.cursor + key.text.length, name === "paste");
      } else if (this.note) return;
      else if (name === "enter" && this.field?.kind === "choice" && this.draft.text.text.trim()) this.changed();
      if (name === "backspace" || name === "delete" || (key.ctrl && name === "z")) return this.changed();
    }
    if (key.ctrl || key.alt || key.meta) return;
    if (this.deck) {
      if (["down", "j", "u", "backspace"].includes(name) || (!this.field && name === "up")) return this.action("back");
      if (name === "up" || name === "k") return this.action("note");
      if (["right", "y", "l"].includes(name)) return this.action("yes");
      if (["left", "n", "h"].includes(name)) return this.action("no");
      if (name === "s") return this.action("skip");
      if (name === "enter" && this.drafts.every(d => d.verdict)) return this.submit();
      return;
    }
    const field = this.field;
    if (name === "tab") return this.open((this.index + (key.shift ? this.drafts.length : 1)) % (this.drafts.length + 1));
    if (field?.dropdown && !editor) {
      const options = field.options;
      if (name === "left" || name === "right") {
        const delta = name === "left" ? -1 : 1;
        let at = this.draft.row + delta;
        while (options[at]?.disabled) at += delta;
        return this.pick(at);
      }
      if (key.text?.length === 1 && name !== "space" && name !== "n") {
        for (let i = 1; i <= options.length; i++) {
          const row = (this.draft.row + i) % options.length;
          if (!options[row].disabled && options[row].label.toLowerCase().startsWith(key.text.toLowerCase())) return this.pick(row);
        }
        return;
      }
    }
    if (name === "left") return this.action("back");
    if (name === "right") return this.action("next");
    if (name === "up" || name === "down") {
      const delta = name === "up" ? -1 : 1;
      if (field?.kind === "choice") {
        let row = this.draft.row + delta;
        while (field.options[row]?.disabled) row += delta;
        if (row >= 0 && row < field.options.length + Number(field.other)) {
          this.draft.row = row;
          return;
        }
      }
      return this.open(this.index + delta);
    }
    if (field?.kind === "choice" && !editor) {
      if (name === "n") return this.action("note");
      if (name === "space" || key.text === " ") return this.pick(this.draft.row);
      if (name === "enter" && (!field.multi || !this.draft.checked.size)) this.pick(this.draft.row);
    }
    if (name === "enter") return field && this.drafts.length > 1 ? this.action("next") : this.submit();
  }
}
