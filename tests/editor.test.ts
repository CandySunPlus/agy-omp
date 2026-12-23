import { describe, expect, test } from "bun:test";
import { EditorState } from "../src/editor/state.ts";

describe("EditorState", () => {
  test("handles Vietnamese text, native edit events, and undo", () => {
    const ed = new EditorState();
    ed.insert("Phần UI trong Tern");
    expect(ed.text).toBe("Phần UI trong Tern");
    expect(ed.cursor).toBe("Phần UI trong Tern".length);

    // Replace "Tern" with "OMP" via native edit event
    const ok = ed.applyNativeEdit(14, 18, "OMP", 17, ed.text.length);
    expect(ok).toBe(true);
    expect(ed.text).toBe("Phần UI trong OMP");
    expect(ed.cursor).toBe(17);

    // Undo restores previous snapshot
    expect(ed.undo()).toBe(true);
    expect(ed.text).toBe("Phần UI trong Tern");
  });

  test("detects slash and @file completion triggers and applies replacements", () => {
    const ed = new EditorState();
    ed.insert("/mod");
    const slash = ed.getCompletionTrigger();
    expect(slash).toEqual({
      kind: "slash",
      triggerStart: 0,
      queryStart: 1,
      queryEnd: 4,
      query: "mod",
    });

    ed.clear();
    ed.insert("inspect @src/app");
    const fileTrig = ed.getCompletionTrigger();
    expect(fileTrig).toEqual({
      kind: "file",
      triggerStart: 8,
      queryStart: 9,
      queryEnd: 16,
      query: "src/app",
    });

    ed.applyCompletion(fileTrig!, "@src/app.ts ");
    expect(ed.text).toBe("inspect @src/app.ts ");
    expect(ed.getDecorations()).toEqual([{ from: 8, to: 19, s: "accent" }]);
  });

  test("handles surrogate pair emoji without splitting", () => {
    const ed = new EditorState();
    ed.insert("hi 🚀");
    expect(ed.cursor).toBe(5);
    ed.backspace();
    expect(ed.text).toBe("hi ");
    expect(ed.cursor).toBe(3);
  });

  test("detects inline /skill: triggers and --flag triggers after slash commands", () => {
    const ed = new EditorState();
    ed.insert("please use /skill:co");
    expect(ed.getCompletionTrigger()).toEqual({
      kind: "slash",
      triggerStart: 11,
      queryStart: 12,
      queryEnd: 20,
      query: "skill:co",
      inline: true,
    });

    ed.clear();
    ed.insert("/ck:cook --t");
    expect(ed.getCompletionTrigger()).toEqual({
      kind: "flag",
      triggerStart: 9,
      queryStart: 9,
      queryEnd: 12,
      query: "--t",
      commandName: "ck:cook",
    });

    ed.applyCompletion(ed.getCompletionTrigger()!, "--tdd ");
    expect(ed.text).toBe("/ck:cook --tdd ");
    expect(ed.getDecorations()).toEqual([
      { from: 0, to: 8, s: "accent" },
      { from: 9, to: 14, s: "accent" },
    ]);
  });

  test("paths use file completion without turning into mentions or commands", () => {
    const ed = new EditorState();
    for (const query of ["src/app", "./src/", "../", "/tmp/a", "~/", "My\\ Files/"]) {
      for (const prefix of ["", "查看 ", "查看 @"]) {
        ed.setText(prefix + query, prefix.length + query.length);
        expect(ed.getCompletionTrigger()).toEqual({
          kind: "file",
          triggerStart: prefix.replace(/@$/, "").length,
          queryStart: prefix.length,
          queryEnd: ed.cursor,
          query,
        });
      }
    }
    for (const text of ["a@b.com", "https://example.com/path", "plain text"]) {
      ed.setText(text, text.length);
      expect(ed.getCompletionTrigger()).toBeNull();
    }
  });

  test("supports redo, kill-line, and yank ring", () => {
    const ed = new EditorState();
    ed.insert("hello world");
    expect(ed.killToLineStart()).toBe(true);
    expect(ed.text).toBe("");
    expect(ed.undo()).toBe(true);
    expect(ed.text).toBe("hello world");
    expect(ed.redo()).toBe(true);
    expect(ed.text).toBe("");

    // Yank restores killed text
    expect(ed.yank()).toBe(true);
    expect(ed.text).toBe("hello world");

    // Kill to end of line + word motion update yank buffer
    ed.moveHome();
    ed.moveRight(true); // moves past "hello "
    expect(ed.killToLineEnd()).toBe(true);
    expect(ed.text).toBe("hello ");
    ed.insert("!");
    expect(ed.yank()).toBe(true);
    expect(ed.text).toBe("hello !world");
  });

  test("marks collapsed paste tokens as atomic editor decorations with plain fallback", () => {
    const ed = new EditorState();
    ed.insert("/ask [Paste #1, +12 lines] @src/app.ts");
    const decors = ed.getDecorations([
      { token: "[Paste #1, +12 lines]", content: "line 1\nline 2" },
    ]);
    expect(decors).toEqual([
      { from: 0, to: 4, s: "accent" },
      {
        from: 5,
        to: 26,
        s: "accent",
        atom: true,
        plain: "line 1\nline 2",
      },
      { from: 27, to: 38, s: "accent" },
    ]);
  });
});
