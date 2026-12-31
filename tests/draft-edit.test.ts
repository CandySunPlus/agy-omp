import { describe, expect, test } from "bun:test";
import { editDraft } from "../src/tools/draft-edit.ts";

const path = "src/example.ts";
function edit(source: string, before: string, after: string) {
  return editDraft(source, { path, before, after });
}

describe("editDraft", () => {
  test("matches only whole lines and preserves literal replacement tokens and whitespace", () => {
    const before = "\t中文.*[a-z]+  \n\n  ${old}";
    const after = "\t$& $1 $$ $` $' ${new} \\n  \n\n尾行\t";
    const prefix = `prefix${before}\n${before}suffix\n`;
    expect(edit(`${prefix}${before}\nend`, before, after)).toEqual({
      text: `${prefix}${after}\nend`,
      file: { path, before, after, line: 7, eol: "lf", finalNewline: false },
    });
  });

  test("keeps the BOM outside the first block and does not trim blank lines", () => {
    const before = "one\n";
    const after = "\n  \nthree\n";
    expect(edit("\ufeffone\r\n\r\ntwo\r\n", before, after)).toEqual({
      text: "\ufeff\r\n  \r\nthree\r\n\r\ntwo\r\n",
      file: { path, before, after, line: 1, eol: "crlf", finalNewline: true },
    });
    expect(edit("\ufeffone\r\ntwo", "two", "二\n三").text).toBe("\ufeffone\r\n二\r\n三");
  });

  test("distinguishes a blank line from the final separator", () => {
    expect(() => edit("one\n", "one\n", "x")).toThrow(/no matching/i);
    expect(edit("one\n\n", "one\n", "x").text).toBe("x\n");
    expect(edit("a\n \nb", " ", "\t").text).toBe("a\n\t\nb");
  });

  for (const eol of ["\n", "\r\n"]) {
    for (const tail of ["", eol]) {
      test(`deletes whole blocks with EOL ${JSON.stringify(eol)}, final newline ${!!tail}`, () => {
        const source = `a${eol}b${eol}c${eol}d${tail}`;
        expect(edit(source, "a", "").text).toBe(`b${eol}c${eol}d${tail}`);
        expect(edit(source, "b\nc", "").text).toBe(`a${eol}d${tail}`);
        expect(edit(source, "c\nd", "").text).toBe(`a${eol}b${tail}`);
        expect(edit(source, "a\nb\nc\nd", "").text).toBe("");
      });
    }
  }

  test("deleting the only line retains a BOM but leaves no phantom newline", () => {
    const result = edit("\ufeffonly\n", "only", "");
    expect(result.text).toBe("\ufeff");
    expect(result.file.finalNewline).toBe(false);
  });

  test("rejects overlapping matches as well as adjacent and separated duplicates", () => {
    expect(() => edit("a\na\na", "a\na", "b")).toThrow(/multiple/i);
    expect(() => edit("a\r\na\r\n", "a", "")).toThrow(/multiple/i);
    expect(() => edit("a\nb\na", "a", "b")).toThrow(/multiple/i);
  });

  test("rejects missing blocks, invalid snippets and no-op edits", () => {
    for (const source of ["", "\ufeff", " old", "old ", "older"]) {
      expect(() => edit(source, "old", "new")).toThrow(/no matching/i);
    }
    expect(() => editDraft("old", { path, after: "new" })).toThrow(/nonempty/i);
    expect(() => edit("old", "", "new")).toThrow(/nonempty/i);
    expect(() => edit("old", "old", "old")).toThrow(/no change/i);
    for (const invalid of ["a\r\nb", "\0", "\x1b[31m", "\ud800"]) {
      expect(() => edit("old", "old", invalid)).toThrow(/invalid/i);
      expect(() => edit("old", invalid, "new")).toThrow(/invalid/i);
    }
  });

  test("rejects mixed and bare CR endings even outside the matched block", () => {
    for (const source of ["old\na\r\n", "old\r\na\n", "old\na\rb", "old\r"]) {
      expect(() => edit(source, "old", "new")).toThrow(/line endings/i);
    }
    expect(() => edit("old\n\0", "old", "new")).toThrow(/binary/i);
  });
});
