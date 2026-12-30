import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTool } from "../src/tools/read.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(content: string | Buffer) {
  const dir = mkdtempSync(join(tmpdir(), "agy-read-"));
  dirs.push(dir);
  const cwd = join(dir, "project");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "notes.md"), content);
  const controller = new AbortController();
  const read = (args: Record<string, unknown> = {}) =>
    readTool.run({ path: "notes.md", ...args }, { cwd, signal: controller.signal });
  return { cwd, read, controller };
}

test("reads inclusive Markdown ranges without fences or line numbers added", async () => {
  const { read } = fixture("# Title\r\n```ts\r\nconst s = '中文';\r\n```\r\n\r\nend\r\n");
  expect(await read({ path: "./notes.md", start: 2, end: 4 })).toEqual({
    text: "```ts\nconst s = '中文';\n```",
    details: { path: "notes.md", start: 2, end: 4, totalLines: 6, truncated: false },
  });
  expect((await read({ start: 5, end: 9 })).text).toBe("\nend");
});

test("counts all lines after the cap and resumes at the first omitted line", async () => {
  const { read } = fixture("a\n".repeat(500) + "last");
  const first = await read();
  expect(first.details).toMatchObject({ end: 500, totalLines: 501, truncated: true });
  expect(await read({ start: 501 })).toEqual({
    text: "last",
    details: { path: "notes.md", start: 501, end: 501, totalLines: 501, truncated: false },
  });
});

test("byte cap preserves complete lines or a valid code point prefix of an oversized line", async () => {
  const prefix = "a".repeat(32 * 1024 - 3);
  const { read } = fixture(`first\n${prefix}𠮷\nthird`);
  const first = await read();
  expect(first.text).toBe("first");
  expect(first.details).toMatchObject({ end: 1, totalLines: 3, truncated: true });
  const second = await read({ start: 2 });
  expect(second.text === prefix).toBe(true);
  expect(second.details).toMatchObject({ end: 2, totalLines: 3, truncated: true });
});

test("distinguishes an empty file from an invalid range", async () => {
  const { read } = fixture("");
  expect((await read()).details).toMatchObject({ end: 0, totalLines: 0, truncated: false });
  for (const args of [{ start: 0 }, { end: 1.5 }, { start: "2" }, { start: 2, end: 1 }, { start: 2 }]) {
    await expect(read(args)).rejects.toThrow();
  }
});

test("returns a normalized workspace path for nested files through a linked workspace root", async () => {
  const { cwd, controller } = fixture("");
  const alias = join(cwd, "..", "workspace-alias");
  symlinkSync(cwd, alias, "dir");
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, "docs", "notes.md"), "text");
  for (const path of ["./docs/./notes.md", join(alias, "docs", "notes.md")]) {
    const result = await readTool.run({ path }, { cwd: alias, signal: controller.signal });
    expect(result.details.path).toBe("docs/notes.md");
    expect(result.text).toBe("text");
  }
});

test("blocks traversal, absolute escapes, symlink aliases and sensitive paths", async () => {
  const { cwd, read } = fixture("local");
  const outside = join(cwd, "..", "outside");
  writeFileSync(outside, "outside");
  writeFileSync(join(cwd, ".env"), "VALUE=1");
  symlinkSync(outside, join(cwd, "escape"));
  symlinkSync("notes.md", join(cwd, "alias"));
  symlinkSync(cwd, join(cwd, "parent-link"), "dir");
  for (const path of ["../outside", outside, "escape", "alias", "parent-link/notes.md", ".env", ".", "sub/../notes.md", `${cwd}/../project/notes.md`]) {
    await expect(read({ path })).rejects.toThrow();
  }
});

test("rejects invalid UTF-8 and binary data even beyond requested lines", async () => {
  for (const byte of [0, 0xff]) {
    const { read } = fixture(Buffer.from([65, 10, byte]));
    await expect(read({ end: 1 })).rejects.toThrow();
  }
});

test("detects credentials before extracting ranges", async () => {
  const { read } = fixture("-----BEGIN PRIVATE KEY-----\nbody\n-----END PRIVATE KEY-----");
  await expect(read({ start: 2, end: 2 })).rejects.toThrow("potential credentials");
});

test("honors cancellation before accessing the workspace", async () => {
  const { read, controller } = fixture("text");
  controller.abort(new Error("cancelled"));
  await expect(read()).rejects.toThrow("cancelled");
});
