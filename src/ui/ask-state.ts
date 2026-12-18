import { type AskField, type AskForm, type AskResult, safeAskText } from "../acp/ask-form.ts";
import { EditorState } from "../editor/state.ts";
import { detectSecretsInText } from "../editor/secrets.ts";
import type { KeyEvent, TspEvent } from "../tsp/types.ts";

type Verdict = "yes" | "no" | "skip";
interface Draft {
  checked: Set<number>;
  text: EditorState;
  notes: Map<number, string>;
  row: number;
  verdict?: Verdict;
}
type Answer = AskResult | null | void;

export class AskState {
  index = 0;
  readonly drafts: Draft[];
  readonly deck: boolean;
  note?: EditorState;
  error?: "ask.required" | "ask.invalid" | "ask.secret" | "ask.limit";

  constructor(readonly form: AskForm, readonly id: string) {
    this.deck = form.fields[0].kind === "card";
    this.drafts = form.fields.map(field => {
      const text = new EditorState();
      if (field.kind !== "choice" && field.kind !== "card") text.setText(field.initial);
      const checked = new Set<number>();
      field.options.forEach((o, index) => {
        if (!o.checked) return;
        if (!field.multi) checked.clear();
        checked.add(index);
      });
      return { checked, text, row: checked.values().next().value ?? 0, notes: new Map() };
    });
  }

  get field(): AskField | undefined { return this.form.fields[this.index]; }
  get draft(): Draft { return this.drafts[this.index]; }
  get editor(): EditorState | undefined {
    if (this.note) return this.note;
    const field = this.field;
    if (!field || field.kind === "card") return;
    if (field.kind === "choice" && this.draft.row !== field.options.length) return;
    return this.draft.text;
  }
  get prefix(): string { return `ask.${this.id}.${this.index}.${this.note ? "note" : "field"}.`; }
  get focus(): string | null { return this.editor ? this.prefix + "input" : null; }

  private open(index: number) {
    this.index = Math.max(0, Math.min(this.drafts.length, index));
    this.error = undefined;
  }

  private pick(index: number) {
    const field = this.field!;
    const { checked } = this.draft;
    if (!field.multi) checked.clear();
    if (field.multi && checked.has(index)) checked.delete(index);
    else checked.add(index);
    this.draft.row = index;
  }

  private edit(text: string, from: number, to: number, cursor: number) {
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
    editor.applyNativeEdit(from, to, clean, cursor, editor.text.length);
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
      if (field.kind === "card") {
        if (!draft.verdict) return fail("ask.required");
        if (draft.verdict !== "skip") data[name] = draft.verdict === "yes";
      } else if (field.kind === "choice") {
        const chosen = field.options.filter((_, i) => draft.checked.has(i)).map(o => o.value);
        if (draft.checked.has(field.options.length) && text.trim()) chosen.push(text);
        if (field.required && !chosen.some(Boolean)) return fail("ask.required");
        if (field.multi) data[name] = chosen;
        else if (chosen.length) data[name] = chosen[0];
      } else {
        if (field.required && !text.trim()) return fail("ask.required");
        if (!text.trim()) continue;
        const value = field.kind === "number" ? Number(text) : text.length;
        if (!Number.isFinite(value) || (field.min !== undefined && value < field.min) ||
          (field.max !== undefined && value > field.max) ||
          (field.kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) ||
          (field.kind === "url" && (!/^https?:\/\//i.test(text) || !URL.canParse(text)))) return fail("ask.invalid");
        data[name] = field.kind === "number" ? value : text;
      }
      for (const [row, note] of draft.notes) {
        if (detectSecretsInText(note).length) return fail("ask.secret");
        const choice = field.options[row];
        const verdict = draft.verdict;
        const option = choice?.label ?? (verdict === "yes" ? field.yes : verdict === "no" ? field.no : undefined) ?? verdict!;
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
    const editor = this.editor;
    if (!editor || ev.id !== this.focus) return;
    if (ev.ev === "undo") {
      editor.undo();
      this.changed();
    } else if (ev.ev === "edit" && ev.len === editor.text.length && typeof ev.text === "string" &&
      typeof ev.from === "number" && typeof ev.to === "number" && typeof ev.cursor === "number" &&
      0 <= ev.from && ev.from <= ev.to && ev.to <= ev.len) {
      this.edit(ev.text, ev.from, ev.to, ev.cursor);
    }
  }

  action(action: string): Answer {
    if (action === "cancel") return null;
    const field = this.field;
    if (this.note) {
      if (action === "save") {
        if (this.note.text.trim()) this.draft.notes.set(this.draft.row, this.note.text);
        else this.draft.notes.delete(this.draft.row);
      }
      if (action === "save" || action === "discard") this.note = undefined;
      return;
    }
    if (action === "submit") return this.submit();
    if (action === "back") return this.open(this.index - 1);
    if (action === "next" && !this.deck) return this.open(this.index + 1);
    if (action.startsWith("go:") && this.form.fields[Number(action.slice(3))]) return this.open(Number(action.slice(3)));
    if (!field) return;
    if (action === "note" && (this.deck || field.options[this.draft.row])) {
      this.note = new EditorState();
      this.note.setText(this.draft.notes.get(this.draft.row) ?? "");
    } else if (this.deck && (action === "yes" || action === "no" || action === "skip")) {
      this.draft.verdict = action;
      const next = this.drafts.findIndex((d, i) => !d.verdict && i > this.index);
      const left = next >= 0 ? next : this.drafts.findIndex(d => !d.verdict);
      this.open(left < 0 ? this.drafts.length : left);
    } else if (action.startsWith("pick:") && field.kind === "choice") {
      const row = Number(action.slice(5));
      if (field.options[row]) this.pick(row);
      else if (field.other && row === field.options.length) this.draft.row = row;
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
      if (name === "backspace") editor.backspace(key.ctrl);
      else if (name === "delete") editor.deleteForward(key.ctrl);
      else if (name === "left") return editor.moveLeft(key.ctrl);
      else if (name === "right") return editor.moveRight(key.ctrl);
      else if (name === "home") return editor.moveHome();
      else if (name === "end") return editor.moveEnd();
      else if (key.ctrl && name === "z") editor.undo();
      else if (key.text && !key.ctrl && !key.alt && !key.meta && name !== "enter" && name !== "tab") {
        return this.edit(key.text, editor.cursor, editor.cursor, editor.cursor + key.text.length);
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
    if (name === "left") return this.action("back");
    if (name === "right") return this.action("next");
    if (name === "up" || name === "down") {
      const delta = name === "up" ? -1 : 1;
      if (field?.kind === "choice") {
        const row = this.draft.row + delta;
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
    if (name === "enter") return field ? this.action("next") : this.submit();
  }
}
