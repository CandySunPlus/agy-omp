import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_TOOL_BYTES, toolJSON } from "../src/tools/contract.ts";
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
  expect(first.details).toMatchObject({ end: 500, totalLines: 501, truncated: true, next: { start: 501 } });
  expect(await read(first.details.next)).toEqual({
    text: "last",
    details: { path: "notes.md", start: 501, end: 501, totalLines: 501, truncated: false },
  });
});

test("fits the serialized path, escapes and complete lines while retaining the requested end", async () => {
  const { cwd, read } = fixture("");
  const longName = '中文"'.repeat(30);
  const path = (process.platform === "win32" ? longName.replaceAll('"', "-") : longName) + ".md";
  const lines = Array.from({ length: 100 }, (_, i) => `${i} ${'\\\t"中𠮷'.repeat(20)}`);
  writeFileSync(join(cwd, path), lines.join("\r\n"));
  let start = 3;
  while (start <= 90) {
    const result = await read({ path, start, end: 90 });
    expect(Buffer.byteLength(toolJSON("omp_read", result))).toBeLessThanOrEqual(MAX_TOOL_BYTES);
    const { end, truncated, next } = result.details;
    expect(end).toBeGreaterThanOrEqual(start);
    expect(end).toBeLessThanOrEqual(90);
    expect(result.text).toBe(lines.slice(start - 1, end).join("\n"));
    expect(truncated).toBe(end < 90);
    expect(next).toEqual(truncated ? { start: end + 1 } : undefined);
    start = end + 1;
  }
});

test("resumes an oversized line without splitting a scalar or leaking the column into the next line", async () => {
  const long = '𠮷中"\\\t'.repeat(2100);
  const following = "b".repeat(8700);
  const { read } = fixture(`first\n${long}\n${following}\nnot requested`);
  const args = { start: 1, column: 1, end: 3 };
  const first = await read(args);
  expect(first.text).toBe("first");
  expect(first.details.next).toEqual({ start: 2 });
  Object.assign(args, first.details.next);
  let collected = "";
  while (args.start === 2) {
    const result = await read(args);
    expect(Buffer.byteLength(toolJSON("omp_read", result))).toBeLessThanOrEqual(MAX_TOOL_BYTES);
    expect(result.details).toMatchObject({ start: 2, end: 2, truncated: true, totalLines: 4 });
    expect(result.text).toBeTruthy();
    expect(result.text).not.toMatch(/[\ud800-\udfff]/u);
    collected += result.text;
    const next = result.details.next;
    expect(next).toEqual(collected.length < long.length
      ? { start: 2, column: collected.length + 1 }
      : { start: 3, column: 1 });
    Object.assign(args, next);
  }
  expect(collected).toBe(long);
  expect(await read(args)).toEqual({
    text: following,
    details: { path: "notes.md", start: 3, end: 3, totalLines: 4, truncated: false },
  });
});

test("validates 1-based UTF-16 columns on the first requested line", async () => {
  const { read } = fixture("𠮷x\nok");
  expect((await read({ column: 3 })).text).toBe("x\nok");
  for (const column of [0, 1.5, "3", 2, 4]) {
    await expect(read({ column })).rejects.toThrow(/column/i);
  }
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

test("reads typed token references but rejects credentials outside the requested TypeScript range", async () => {
  const { cwd, read } = fixture("");
  const path = "extension.ts";
  const source = [
    "export interface TokenizerExtension {",
    '  level: "block" | "inline";',
    "  /** The callback used to recognize an extension token when the lexer visits a new input position. */",
    "  tokenizer: TokenizerExtensionFunction;",
    "}",
    "function render(name: string, token: RendererTokenMap[K]) {",
    '  const sessionToken = currentSessionToken ?? ""',
    "  return { token: currentSessionToken };",
    "}",
  ].join("\n");
  writeFileSync(join(cwd, path), source);
  const range = { path, start: 4, end: 4 };
  expect((await read(range)).text).toBe("  tokenizer: TokenizerExtensionFunction;");
  for (const line of [
    "// password=WinterMeadowLantern(prod)",
    "// | apiKey: WinterMeadowLantern | staging |",
    "// token: WinterMeadowLantern [prod]",
    'const options = { token: "currentSessionToken" };',
  ]) {
    writeFileSync(join(cwd, path), `${source}\n${line}`);
    await expect(read(range)).rejects.toThrow("potential credentials");
  }
});

test("allows ordinary TypeScript but blocks credentials anywhere before extracting ranges", async () => {
  const source = [
    "private pendingSecretPaste: PendingSecretPaste | null = null;",
    "this.resumeToken = captureAndScrubResumeToken(process.env);",
    "const secrets = detectSecretsInText(normalized);",
    "const token = formatPasteToken(n, lineCount, charCount);",
  ].join("\n");
  expect((await fixture(source).read({ end: 1 })).text).toBe(source.split("\n")[0]);
  for (const secret of [
    "-----BEGIN PRIVATE KEY-----\nbody\n-----END PRIVATE KEY-----",
    "SERVICE_TOKEN=ABCDEF0123456789",
    'const token = "ABCDEF0123456789";',
    "https://alice:Sup3rSecretPass99@host",
  ]) {
    const { read } = fixture(`${source}\n${secret}`);
    await expect(read({ start: 2, end: 2 })).rejects.toThrow("potential credentials");
  }
});

test("honors cancellation before accessing the workspace", async () => {
  const { read, controller } = fixture("text");
  controller.abort(new Error("cancelled"));
  await expect(read()).rejects.toThrow("cancelled");
});
