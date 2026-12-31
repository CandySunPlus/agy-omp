import { randomBytes } from "node:crypto";
import {
  DRAFT_CONTROL, type DraftFile, type DraftKind, MAX_DRAFT_BYTES, MAX_DRAFT_FILES, UNPAIRED_SURROGATE,
} from "../tools/draft-contract.ts";

export interface DraftView {
  kind: DraftKind;
  files: readonly DraftFile[];
  live: boolean;
  /** Set by host preparation, never by the model or history replay. */
  external?: boolean;
  error?: string;
}

const TICKET_BYTES = 6;
const TICKET = `[a-f0-9]{${TICKET_BYTES * 2}}`;
export const DRAFT_TICKET_PATTERN = `^${TICKET}$`;
const VALID_TICKET = new RegExp(DRAFT_TICKET_PATTERN);
const PROMPT_PREFIX = "\n\n[omp-draft:";
// Unticketed markers are ordinary source, e.g. documentation of the wire format.
const RESERVED = new RegExp(`^<<<(?:WRITE|EDIT|WITH|END) ${TICKET}(?:\\s|>|$)`);

export function newDraftTicket(): string {
  return randomBytes(TICKET_BYTES).toString("hex");
}

export function isDraftTicket(value: unknown): value is string {
  return typeof value === "string" && VALID_TICKET.test(value);
}

export function withDraftTicket(text: string, ticket: string): string {
  return `${text}${PROMPT_PREFIX}${ticket}]`;
}

export function stripDraftTicket(text: string): string {
  if (!text.endsWith("]")) return text;
  const start = text.length - 1 - TICKET_BYTES * 2;
  const prefix = start - PROMPT_PREFIX.length;
  if (prefix < 0 || !text.startsWith(PROMPT_PREFIX, prefix) || !isDraftTicket(text.slice(start, -1))) return text;
  return text.slice(0, prefix);
}

export class DraftStream {
  private readonly write: string;
  private readonly edit: string;
  private readonly separator: string;
  private readonly end: string;
  private prose = false;
  private pending = "";
  private kind?: DraftKind;
  private bytes = 0;
  private highSurrogate = false;
  private readonly files: DraftFile[] = [];
  private current?: DraftFile;
  private field: "before" | "after" = "after";
  private hasLine = false;
  private error?: string;
  private finished = false;
  private snapshot?: DraftView;

  constructor(ticket: string) {
    this.write = `<<<WRITE ${ticket} `;
    this.edit = `<<<EDIT ${ticket} `;
    this.separator = `<<<WITH ${ticket}>>>`;
    this.end = `<<<END ${ticket}>>>`;
  }

  push(text: string): string {
    if (!text || this.error) return "";
    if (this.kind) {
      this.consume(text);
      return "";
    }

    // Only a possible ticketed header at column zero can delay ordinary text.
    if (this.pending) {
      text = this.pending + text;
      this.pending = "";
    }
    let start = 0;
    while (start < text.length) {
      if (!this.prose && text[start] === "<") {
        if (text.startsWith(this.write, start)) this.kind = "write";
        else if (text.startsWith(this.edit, start)) this.kind = "edit";
        if (this.kind) {
          this.consume(text.slice(start));
          return text.slice(0, start);
        }
        if (text.length - start < this.write.length) {
          const tail = text.slice(start);
          if (this.write.startsWith(tail) || this.edit.startsWith(tail)) {
            this.pending = tail;
            return text.slice(0, start);
          }
        }
      }
      const newline = text.indexOf("\n", start);
      this.prose = newline < 0;
      if (newline < 0) break;
      start = newline + 1;
    }
    return text;
  }

  flush(): string {
    if (this.kind) return "";
    const tail = this.pending;
    this.pending = "";
    this.prose = false;
    return tail;
  }

  private consume(text: string): void {
    this.snapshot = undefined;
    if (this.finished) {
      this.error = "Unexpected text after draft submission";
      return;
    }
    for (let start = 0; start < text.length && !this.error;) {
      const newline = text.indexOf("\n", start);
      const part = text.slice(start, newline < 0 ? text.length : newline);
      // Two separately encoded surrogate halves cost six bytes, a pair costs four.
      this.bytes += Buffer.byteLength(part) + (newline < 0 ? 0 : 1);
      if (this.highSurrogate && /^[\uDC00-\uDFFF]/.test(part)) this.bytes -= 2;
      this.highSurrogate = newline < 0 && /[\uD800-\uDBFF]$/.test(part);
      if (this.bytes > MAX_DRAFT_BYTES) {
        this.error = `Draft exceeds ${MAX_DRAFT_BYTES / 1024} KiB`;
        return;
      }
      if (DRAFT_CONTROL.test(part)) {
        this.error = "Invalid control character in draft";
        return;
      }
      this.pending += part;
      if (newline < 0) return;
      this.line(this.pending);
      this.pending = "";
      start = newline + 1;
    }
  }

  private line(line: string): void {
    if (UNPAIRED_SURROGATE.test(line)) {
      this.error = "Invalid Unicode in draft";
      return;
    }
    if (!this.current) {
      if (this.files.length && /^[ \t]*$/.test(line)) return;
      const prefix = this.kind === "write" ? this.write : this.edit;
      if (!line.startsWith(prefix) || !line.endsWith(">>>")) {
        this.error = "Expected matching draft header";
        return;
      }
      const path = line.slice(prefix.length, -3);
      if (!path || path !== path.trim() || path.includes("\t") || path.includes(">>>")) {
        this.error = "Invalid draft path";
      } else if (this.files.length >= MAX_DRAFT_FILES) {
        this.error = `Draft exceeds ${MAX_DRAFT_FILES} files`;
      } else if (this.files.some((file) => file.path === path)) {
        this.error = "Duplicate draft path";
      } else {
        this.current = this.kind === "write" ? { path, after: "" } : { path, before: "", after: "" };
        this.field = this.kind === "write" ? "after" : "before";
        this.hasLine = false;
      }
      return;
    }
    if (line === this.separator && this.field === "before" && this.current.before) {
      this.field = "after";
      this.hasLine = false;
    } else if (line === this.end && this.field === "after") {
      this.files.push(this.current);
      this.current = undefined;
    } else if (RESERVED.test(line)) {
      this.error = "Unexpected or malformed draft marker";
    } else {
      // Insert LF between lines, never between the last line and a marker.
      this.current[this.field] = this.hasLine ? this.current[this.field] + "\n" + line : line;
      this.hasLine = true;
    }
  }

  get view(): DraftView | undefined {
    if (!this.kind) return undefined;
    if (this.snapshot) return this.snapshot;
    const files = this.files.slice();
    if (this.current) {
      const file = { ...this.current };
      // Marker candidates are short; never compare or rescan a growing body line.
      if (
        this.pending.length > this.separator.length ||
        !(this.end.startsWith(this.pending) || this.separator.startsWith(this.pending))
      ) {
        file[this.field] = this.hasLine ? file[this.field] + "\n" + this.pending : this.pending;
      }
      files.push(file);
    }
    this.snapshot = { kind: this.kind, files, live: !this.finished && !this.error };
    if (this.error) this.snapshot.error = this.error;
    return this.snapshot;
  }

  finish(kind: DraftKind, paths: readonly string[]): readonly DraftFile[] {
    this.snapshot = undefined;
    if (!this.error && this.kind && this.pending) {
      this.line(this.pending);
      this.pending = "";
    }
    if (!this.error) {
      if (this.current || !this.files.length) this.error = "Incomplete draft";
      else if (kind !== this.kind) this.error = "Draft kind mismatch";
      else if (paths.length !== this.files.length || this.files.some((file, i) => file.path !== paths[i])) {
        this.error = "Draft paths do not match submission";
      }
    }
    if (this.error) throw new Error(this.error);
    this.finished = true;
    return this.files;
  }
}
