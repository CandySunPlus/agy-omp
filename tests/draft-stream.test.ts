import { describe, expect, test } from "bun:test";
import { DraftStream, stripDraftTicket, withDraftTicket } from "../src/acp/draft-stream.ts";

const ticket = "abc123def456";
const other = "fed654cba321";
const write = `<<<WRITE ${ticket} a>>>`;
const edit = `<<<EDIT ${ticket} a>>>`;
const separator = `<<<WITH ${ticket}>>>`;
const end = `<<<END ${ticket}>>>`;

test("replay strips only a complete ticket suffix and preserves quoted examples and whitespace", () => {
  const prompt = `Example:\n\n[omp-draft:${other}]\nKeep this line.  \n`;
  const tagged = withDraftTicket(prompt, ticket);
  let text = "";
  for (const chunk of [tagged.slice(0, -4), tagged.slice(-4)]) text = stripDraftTicket(text + chunk);
  expect(text).toBe(prompt);
  for (const literal of [`${tagged}\n`, `${prompt}\n\n[omp-draft:abc123def45g]`, `Example:\n[omp-draft:${ticket}]`]) {
    expect(stripDraftTicket(literal)).toBe(literal);
  }
});

describe("DraftStream", () => {
  test("returns prose immediately, holding only a possible matching header at line start", () => {
    const stream = new DraftStream(ticket);
    for (const chunk of ["hi", " <", write, "\n", "  " + edit, "\n", "<<<WRONG", "\n"]) {
      expect(stream.push(chunk)).toBe(chunk);
    }
    expect(stream.push("progress\n<<<W")).toBe("progress\n");
    expect(stream.push("RITE f")).toBe("<<<WRITE f");
    expect(stream.push("oo\n<<")).toBe("oo\n");
    expect(stream.flush()).toBe("<<");
    expect(stream.flush()).toBe("");
    expect(stream.push(write.slice(2))).toBe(write.slice(2));
    expect(stream.view).toBeUndefined();
  });

  test("every split preserves nested Markdown, whitespace, Unicode and ordered write frames", () => {
    const prose = "Creating files.\n";
    const body = "\n````md\n```ts\n\tconst s = `你好𠮷`;  \n```\n<<<END>>>\n<<<FILE extra.md>>>\n````\n\t \n";
    const input = `${prose}${write}\n${body}\n${end}\n\n<<<WRITE ${ticket} b c.md>>>\n${end}`;
    for (let split = 0; split <= input.length; split++) {
      const stream = new DraftStream(ticket);
      expect(stream.push(input.slice(0, split)) + stream.push(input.slice(split)) + stream.flush()).toBe(prose);
      expect(stream.finish("write", ["a", "b c.md"])).toEqual([
        { path: "a", after: body },
        { path: "b c.md", after: "" },
      ]);
      expect(stream.view?.live).toBe(false);
    }
  });

  test("every split preserves both edit sections and a zero-line deletion", () => {
    const before = "\t \n\nline  ";
    const after = "\n\tnew\n";
    const input = `${edit}\n${before}\n${separator}\n${after}\n${end}\n<<<EDIT ${ticket} b>>>\n \t\n${separator}\n${end}\n`;
    for (let split = 0; split <= input.length; split++) {
      const stream = new DraftStream(ticket);
      expect(stream.push(input.slice(0, split)) + stream.push(input.slice(split))).toBe("");
      expect(stream.finish("edit", ["a", "b"])).toEqual([
        { path: "a", before, after },
        { path: "b", before: " \t", after: "" },
      ]);
    }
  });

  test("mid-line previews grow without exposing partial markers or changing prior snapshots", () => {
    const stream = new DraftStream(ticket);
    for (const char of `${edit}\nold\n<<<WI`) expect(stream.push(char)).toBe("");
    const old = stream.view;
    stream.push(`TH ${ticket}>>>\nnew\n\tpar`);
    expect(stream.view?.files).toEqual([{ path: "a", before: "old", after: "new\n\tpar" }]);
    stream.push("tial\n<<<EN");
    expect(stream.view?.files[0]?.after).toBe("new\n\tpartial");
    expect(old).toEqual({ kind: "edit", files: [{ path: "a", before: "old", after: "" }], live: true });
    stream.push(`D ${ticket}>>>`);
    expect(stream.flush()).toBe("");
    expect(stream.finish("edit", ["a"])[0]?.after).toBe("new\n\tpartial");
  });

  test("tickets isolate batches and a stale frame is ordinary text", () => {
    const stale = `${write}\nold\n${end}\n`;
    const stream = new DraftStream(other);
    let prose = "";
    for (const char of stale) prose += stream.push(char);
    expect(prose).toBe(stale);
    expect(stream.view).toBeUndefined();
    stream.push(`<<<WRITE ${other} a>>>\nnew\n<<<END ${other}>>>`);
    expect(stream.finish("write", ["a"])).toEqual([{ path: "a", after: "new" }]);
    expect(() => new DraftStream(other).finish("write", ["a"])).toThrow();
  });

  test("rejects forged, reordered, missing and additional paths or the wrong action", () => {
    const batch = `${write}\none\n${end}\n<<<WRITE ${ticket} b>>>\ntwo\n${end}`;
    for (const paths of [["a", "../b"], ["b", "a"], ["a"], ["a", "b", "c"], ["a", "a"]]) {
      const stream = new DraftStream(ticket);
      stream.push(batch);
      expect(() => stream.finish("write", paths)).toThrow();
      expect(stream.view?.error).toBeTruthy();
    }
    const stream = new DraftStream(ticket);
    stream.push(batch);
    expect(() => stream.finish("edit", ["a", "b"])).toThrow();
  });

  test("invalid frames fail closed even if followed by a valid terminator", () => {
    for (const input of [
      `${write}\r\nx\r\n${end}`,
      `${write}\nx\ry\n${end}`,
      `${write}\nx\0y\n${end}`,
      `${write}\n\x1b[2J\n${end}`,
      `${write}\n\x9b31m\n${end}`,
      `${write}\n\ud800\n${end}`,
      `<<<WRITE ${ticket} >>>\n${end}`,
      `${write}\n${separator}\n${end}`,
      `${write}\n<<<END ${other}>>>\n${end}`,
      `${write}\n${write}\n${end}`,
      `${write}\n${end}\n${write}\n${end}`,
      `${write}\n${end}\n<<<WRITE ${other} b>>>\n${end}`,
      `${write}\n${end}\n<<<EDIT ${ticket} b>>>\nx\n${separator}\n${end}`,
      `${write}\n${end}\nunrelated`,
      `${edit}\n${separator}\nnew\n${end}`,
      `${edit}\nold\n${end}`,
      `${edit}\nold\n${separator}\n${separator}\n${end}`,
      `${edit}\nold\n<<<WITH ${other}>>>\n${separator}\n${end}`,
    ]) {
      const stream = new DraftStream(ticket);
      for (const char of input) expect(stream.push(char)).toBe("");
      expect(() => stream.finish(input.startsWith(edit) ? "edit" : "write", ["a"])).toThrow();
      expect(stream.view?.error).toBeTruthy();
    }
  });

  test("a partial final frame invalidates the entire batch", () => {
    for (const tail of ["<<<", `<<<WRITE ${ticket} b>>>`, `<<<WRITE ${ticket} b>>>\nx\n<<<END`]) {
      const stream = new DraftStream(ticket);
      stream.push(`${write}\na\n${end}\n${tail}`);
      expect(stream.flush()).toBe("");
      expect(() => stream.finish("write", ["a"])).toThrow();
      expect(stream.view?.error).toBeTruthy();
    }
  });

  test("limits the complete batch to 16 paths", () => {
    const paths = Array.from({ length: 16 }, (_, i) => String(i));
    const batch = paths.map((path) => `<<<WRITE ${ticket} ${path}>>>\nx\n${end}\n`).join("");
    const valid = new DraftStream(ticket);
    valid.push(batch);
    expect(valid.finish("write", paths).map((file) => file.path)).toEqual(paths);
    const invalid = new DraftStream(ticket);
    invalid.push(batch + `${write}\nx\n${end}`);
    expect(invalid.view?.error).toBeTruthy();
    expect(() => invalid.finish("write", [...paths, "a"])).toThrow();
  });

  test("counts UTF-8 bytes across split surrogate pairs, excluding progress text", () => {
    const padding = "x".repeat(512 * 1024 - Buffer.byteLength(`${write}\n𠮷\n${end}`));
    for (const extra of ["", "x"]) {
      const stream = new DraftStream(ticket);
      stream.push(`Progress\n${write}\n${padding}\ud842`);
      stream.push(`\udfb7${extra}\n${end}`);
      if (extra) {
        expect(stream.view?.error).toBeTruthy();
        expect(() => stream.finish("write", ["a"])).toThrow();
      } else {
        expect(stream.finish("write", ["a"])[0]?.after).toBe(padding + "𠮷");
      }
    }
  });
});
