import type { DraftFile } from "./draft-files.ts";

const invalidSnippet = /[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u;

export function editDraft(source: string, file: DraftFile): { text: string; file: DraftFile } {
  const { path, before, after } = file;
  if (!before) throw new Error(`Expected a nonempty old block in ${path}`);
  if (invalidSnippet.test(before) || invalidSnippet.test(after)) throw new Error(`Invalid edit text in ${path}`);
  if (before === after) throw new Error(`Edit makes no change in ${path}`);
  if (source.includes("\0")) throw new Error(`Cannot edit binary file ${path}`);
  const crlf = source.includes("\r");
  if (crlf && /\r(?!\n)|(?<!\r)\n/.test(source)) throw new Error(`Mixed or unsupported line endings in ${path}`);

  const eol = crlf ? "\r\n" : "\n";
  const bom = source.startsWith("\ufeff") ? "\ufeff" : "";
  const body = source.slice(bom.length);
  const old = crlf ? before.replaceAll("\n", eol) : before;
  // Pad both boundaries so even the first and unterminated last lines match literally.
  // The leading separators cancel in the index, which is relative to body.
  const lines = eol + body + (body.endsWith(eol) ? "" : eol);
  const block = eol + old + eol;
  const start = lines.indexOf(block);
  if (start < 0) throw new Error(`No matching whole-line block in ${path}`);
  if (lines.indexOf(block, start + 1) >= 0) throw new Error(`Multiple matches in ${path}; include more context`);

  let line = 1;
  for (let i = 0; i < start; i++) if (body[i] === "\n") line++;
  const end = start + old.length;
  let result: string;
  if (after) {
    const replacement = crlf ? after.replaceAll("\n", eol) : after;
    result = body.slice(0, start) + replacement + body.slice(end);
  } else if (end < body.length) {
    result = body.slice(0, start) + body.slice(end + eol.length);
  } else {
    // Deleting an unterminated tail also removes the preceding separator.
    result = body.slice(0, Math.max(0, start - eol.length));
  }
  return { text: bom + result, file: { path, before, after, line, eol: crlf ? "crlf" : "lf", finalNewline: result.endsWith("\n") } };
}
