export type DraftKind = "write" | "edit";
export interface DraftFile {
  path: string;
  before?: string;
  after: string;
  line?: number;
  eol?: "lf" | "crlf";
  finalNewline?: boolean;
}

export const MAX_DRAFT_FILES = 16;
export const MAX_DRAFT_BYTES = 512 * 1024;
export const MAX_EDIT_BYTES = 2 * 1024 * 1024;

// Existing files may use CRLF. Draft content uses LF, with CRLF restored on disk.
export const SOURCE_CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
export const DRAFT_CONTROL = new RegExp(`${SOURCE_CONTROL.source}|\\r`);
// Only check complete text: a stream chunk may end halfway through a pair.
export const UNPAIRED_SURROGATE = /[\ud800-\udfff]/u;
export const INVALID_DRAFT_TEXT = new RegExp(`${DRAFT_CONTROL.source}|${UNPAIRED_SURROGATE.source}`, "u");
