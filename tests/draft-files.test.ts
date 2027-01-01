import { afterEach, expect, test } from "bun:test";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDraft } from "../src/tools/draft-files.ts";

// Windows TEMP can contain an 8.3 alias, which draft submissions intentionally reject.
const tempRoot = await realpath(tmpdir());
const dirs: string[] = [];
function workspace() {
  const dir = mkdtempSync(join(tempRoot, "agy-draft-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const signal = new AbortController().signal;
const first = { path: "a", after: "first" };
const second = { path: "b", after: "second" };
const edits = [{ ...first, before: "old" }, { ...second, before: "old" }];

// Interleave a real competing save or cancel at a cancellation checkpoint.
// No timers, filesystem mocks, or dependency on a particular call count.
function duringCommit(when: () => boolean, run: (controller: AbortController) => void) {
  const controller = new AbortController();
  const check = controller.signal.throwIfAborted.bind(controller.signal);
  let done = false;
  controller.signal.throwIfAborted = () => {
    if (!done && when()) {
      done = true;
      run(controller);
    }
    check();
  };
  return controller.signal;
}

test("prepare is side-effect free; a single commit creates only the approved paths and exact bytes", () => {
  const cwd = workspace();
  const input = { path: "src/lib/a", after: "\t中文  \n\nnext", eol: "crlf" } as const;
  const empty = { path: "src/b", after: "" };
  const batch = [input, empty, { path: "src/c", after: "end\n\n" }];
  const draft = prepareDraft(cwd, "write", batch);
  expect(readdirSync(cwd)).toEqual([]);
  expect(draft.files[0]).toEqual({ ...input, finalNewline: false });
  empty.path = "other";
  draft.commit(signal);
  expect(readFileSync(join(cwd, "src/lib/a"), "utf8")).toBe("\t中文  \r\n\r\nnext");
  expect(readFileSync(join(cwd, "src/b"), "utf8")).toBe("");
  expect(readFileSync(join(cwd, "src/c"), "utf8")).toBe("end\n\n");
  expect(readdirSync(cwd)).toEqual(["src"]);
  expect(() => draft.commit(signal)).toThrow();
});

test("edits expose only the matched lines and preserve BOM, CRLF, EOF and executable permissions", () => {
  const cwd = workspace(), a = join(cwd, "a"), b = join(cwd, "b");
  writeFileSync(a, "\ufeffunrelated\r\nold\r\n");
  writeFileSync(b, "old");
  if (process.platform !== "win32") chmodSync(a, 0o751);
  const draft = prepareDraft(cwd, "edit", edits);
  expect(draft.files[0]).toEqual({ ...edits[0], line: 2, eol: "crlf", finalNewline: true });
  expect(readFileSync(a, "utf8")).toBe("\ufeffunrelated\r\nold\r\n");
  draft.commit(signal);
  expect(readFileSync(a, "utf8")).toBe("\ufeffunrelated\r\nfirst\r\n");
  expect(readFileSync(b, "utf8")).toBe("second");
  if (process.platform !== "win32") expect(statSync(a).mode & 0o777).toBe(0o751);
  expect(readdirSync(cwd).sort()).toEqual(["a", "b"]);
});

test("mixed writes preview resolved external targets without creating directories, then edit both files", () => {
  const cwd = workspace(), outside = workspace();
  const path = join(outside, "new", "sub", "b");
  const target = join(realpathSync(outside), "new", "sub", "b");
  const draft = prepareDraft(cwd, "write", [first, { ...second, path }]);
  expect(draft.external).toBe(true);
  expect(draft.files.map(file => file.path)).toEqual(["a", target]);
  expect(readdirSync(outside)).toEqual([]);
  draft.commit(signal);
  expect(readFileSync(path, "utf8")).toBe("second");

  const edit = prepareDraft(cwd, "edit", [
    { path, before: "second", after: "changed" },
    { path: "a", before: "first", after: "updated" },
  ]);
  expect(edit.external).toBe(true);
  expect(edit.files[0]?.path).toBe(target);
  edit.commit(signal);
  expect(readFileSync(path, "utf8")).toBe("changed");
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("updated");
});

test("absolute workspace paths remain internal and cannot alias another target or directory", () => {
  const cwd = workspace();
  const absolute = { ...second, path: join(cwd, "a") };
  expect(prepareDraft(cwd, "write", [absolute]).external).toBe(false);
  for (const batch of [[first, absolute], [absolute, { ...first, path: "a/b" }], [{ ...first, path: "a/b" }, absolute]]) {
    expect(() => prepareDraft(cwd, "write", batch)).toThrow(/conflicting/i);
  }
});

test("home expansion displays the resolved destination and detects absolute aliases without writing", () => {
  const cwd = workspace();
  const name = `agy-draft-${crypto.randomUUID()}`;
  const home = { ...first, path: `~/${name}/a` };
  const absolute = join(homedir(), name, "a");
  const draft = prepareDraft(cwd, "write", [home]);
  expect(draft.external).toBe(true);
  expect(draft.files[0]?.path).toBe(join(realpathSync(homedir()), name, "a"));
  expect(() => prepareDraft(cwd, "write", [home, { ...second, path: absolute }])).toThrow(/conflicting/i);
  expect(existsSync(join(homedir(), name))).toBe(false);
});

test.skipIf(process.platform !== "darwin")("system temp aliases share a single resolved external destination", () => {
  const cwd = workspace();
  for (const base of ["/var/tmp", "/tmp"]) {
    const path = join(base, `agy-draft-${crypto.randomUUID()}`);
    const target = "/private" + path;
    const file = { ...first, path };
    expect(prepareDraft(cwd, "write", [file]).files[0]?.path).toBe(target);
    expect(() => prepareDraft(cwd, "write", [file, { ...second, path: target }])).toThrow(/conflicting/i);
  }
});

test.skipIf(process.platform !== "win32")("local drive spellings cannot alias targets in one batch", () => {
  const cwd = workspace(), outside = workspace();
  const path = join(outside, "file.txt");
  const alias = path.replaceAll("\\", "/").toUpperCase();
  expect(() => prepareDraft(cwd, "write", [{ ...first, path }, { ...second, path: alias }])).toThrow(/conflicting/i);
});

test("rejects unsafe, conflicting and oversized drafts before creating any files", () => {
  const cwd = workspace();
  for (const path of ["", ".", "./a", "a/../b", "a//b", "a/", "a\\b", "a\0b", "a/.git/config",
    ".env.local", "a/key.pem", "a/.ssh/id_rsa", "credentials.json", "/", "~", "~/", "~user/a", "~/../a",
    "~/.env", "~/a/./b", "~/a//b", "~/nul.txt", "~/a:b", "//server/share/a", "\\\\server\\share\\a",
    "\\\\?\\C:\\a", "\\\\.\\NUL", "C:out", `${cwd}/../out`, `${cwd}/.git/config`, `${cwd}/a.key`,
    ...(process.platform === "darwin" ? ["/.vol/123/456/x"] : []),
    ...(process.platform === "win32" ? ["/tmp/out", "C:/a/../out", "C:\\a\\CON", "C:\\Users\\RUNNER~1\\out"] : ["C:/out", "C:\\out"])]) {
    expect(() => prepareDraft(cwd, "write", [{ path, after: "x" }])).toThrow();
  }
  for (const after of ["x\0", "\ud800", "\r\n", "\x1b[0m", "好".repeat(180_000)]) {
    expect(() => prepareDraft(cwd, "write", [{ path: "a", after }])).toThrow();
  }
  for (const files of [[], [first, first], [first, { ...second, path: "a/b" }],
    Array.from({ length: 17 }, (_, i) => ({ ...first, path: String(i) }))]) {
    expect(() => prepareDraft(cwd, "write", files)).toThrow();
  }
  expect(readdirSync(cwd)).toEqual([]);
});

test("refuses invalid UTF-8, binary, oversized, linked and non-regular edit sources", () => {
  const cwd = workspace(), a = join(cwd, "a");
  const edit = () => prepareDraft(cwd, "edit", [edits[0]!]);
  expect(edit).toThrow();
  for (const data of [Buffer.from([0xff, 10, 111, 108, 100]), "\0\nold", "old\n" + "x".repeat(2 * 1024 * 1024)]) {
    writeFileSync(a, data);
    expect(edit).toThrow();
  }
  writeFileSync(a, "old");
  linkSync(a, join(cwd, "other"));
  expect(edit).toThrow();
  mkdirSync(join(cwd, "b"));
  expect(() => prepareDraft(cwd, "edit", [edits[1]!])).toThrow();
});

test("existing or newly occupied second path leaves all other destinations untouched", () => {
  const cwd = workspace(), b = join(cwd, "b");
  const files = [{ ...first, path: "nested/dir/a" }, second];
  const draft = prepareDraft(cwd, "write", files);
  writeFileSync(b, "user");
  expect(() => prepareDraft(cwd, "write", files)).toThrow();
  expect(() => draft.commit(signal)).toThrow();
  expect(readFileSync(b, "utf8")).toBe("user");
  expect(readdirSync(cwd)).toEqual(["b"]);
});

test("rejects a replacement even with identical content after approval", () => {
  const cwd = workspace(), a = join(cwd, "a"), b = join(cwd, "b");
  writeFileSync(a, "old");
  writeFileSync(b, "old");
  const draft = prepareDraft(cwd, "edit", edits);
  renameSync(b, join(cwd, "original"));
  writeFileSync(b, "old");
  expect(() => draft.commit(signal)).toThrow();
  expect(readFileSync(a, "utf8")).toBe("old");
  expect(readFileSync(b, "utf8")).toBe("old");
  expect(readdirSync(cwd).sort()).toEqual(["a", "b", "original"]);
});

test("rejects symlink ancestors, including a parent replaced after approval", () => {
  const cwd = workspace(), outside = workspace(), sub = join(cwd, "sub");
  mkdirSync(sub);
  const files = [{ ...first, path: "sub/nested/a" }];
  const draft = prepareDraft(cwd, "write", files);
  renameSync(sub, join(cwd, "original"));
  symlinkSync(outside, sub, process.platform === "win32" ? "junction" : "dir");
  expect(() => draft.commit(signal)).toThrow();
  expect(() => prepareDraft(cwd, "write", files)).toThrow();
  expect(readdirSync(outside)).toEqual([]);
});

test("external ancestors must not be links, replaced directories or newly occupied after approval", () => {
  const cwd = workspace(), outside = workspace(), other = workspace();
  const sub = join(outside, "sub");
  const files = [first, { ...second, path: join(sub, "new", "b") }];
  const missing = prepareDraft(cwd, "write", files);
  mkdirSync(sub);
  expect(() => missing.commit(signal)).toThrow();
  const existing = prepareDraft(cwd, "write", files);
  renameSync(sub, join(outside, "original"));
  symlinkSync(other, sub, process.platform === "win32" ? "junction" : "dir");
  expect(() => existing.commit(signal)).toThrow();
  expect(() => prepareDraft(cwd, "write", files)).toThrow();
  expect(readdirSync(other)).toEqual([]);
  expect(readdirSync(cwd)).toEqual([]);
});

test.skipIf(process.platform !== "darwin")("preflights only destination volumes, including missing parents in mixed drafts", () => {
  // Darwin devfs lacks exclusive rename. Never attempt a commit targeting it.
  const cwd = workspace();
  const local = { ...first, path: join(cwd, "new", "a") };
  const unsupported = { ...second, path: "/dev/missing/sub/b" };
  expect(() => prepareDraft(cwd, "write", [local, unsupported])).toThrow(/exclusive rename/i);
  expect(() => prepareDraft(cwd, "edit", [edits[0]!, { ...edits[1]!, path: "/dev/null" }])).toThrow(/exclusive rename/i);
  expect(readdirSync(cwd)).toEqual([]);

  // An unsupported workspace must not block an approved local-only destination.
  prepareDraft("/dev", "write", [local]).commit(signal);
  expect(readFileSync(local.path, "utf8")).toBe("first");
});

test("mixed rollback removes external directories and preserves the competing internal save", () => {
  const cwd = workspace(), outside = workspace();
  const a = join(outside, "new", "dir", "a"), b = join(cwd, "b");
  const draft = prepareDraft(cwd, "write", [{ ...first, path: a }, second]);
  const race = duringCommit(() => existsSync(a), () => writeFileSync(b, "user"));
  expect(() => draft.commit(race)).toThrow(/exists/);
  expect(readFileSync(b, "utf8")).toBe("user");
  expect(readdirSync(outside)).toEqual([]);
});

test("mixed edit rollback restores the external original if a competing internal save wins", () => {
  const cwd = workspace(), outside = workspace();
  const a = join(outside, "a"), b = join(cwd, "b");
  writeFileSync(a, "old");
  writeFileSync(b, "old");
  const inode = statSync(a).ino;
  const draft = prepareDraft(cwd, "edit", [{ ...edits[0]!, path: a }, edits[1]!]);
  const race = duringCommit(() => readFileSync(a, "utf8") === "first", () => writeFileSync(b, "user"));
  expect(() => draft.commit(race)).toThrow();
  expect(statSync(a).ino).toBe(inode);
  expect(readFileSync(a, "utf8")).toBe("old");
  expect(readFileSync(b, "utf8")).toBe("user");
  expect(readdirSync(outside)).toEqual(["a"]);
});

test.skipIf(process.platform === "win32")("a parent swap during publication cannot redirect the next save or rollback", () => {
  const cwd = workspace(), outside = workspace(), sub = join(cwd, "sub"), original = join(cwd, "original");
  mkdirSync(sub);
  const draft = prepareDraft(cwd, "write", [{ ...first, path: "sub/a" }, { ...second, path: "sub/b" }]);
  const race = duringCommit(() => existsSync(join(sub, "a")), () => {
    renameSync(sub, original);
    symlinkSync(outside, sub);
  });
  expect(() => draft.commit(race)).toThrow();
  expect(readdirSync(outside)).toEqual([]);
  expect(readdirSync(original)).toEqual([]);
});

test.skipIf(process.platform === "win32")("refuses live and dangling leaf symlinks for both operations", () => {
  const cwd = workspace(), outside = workspace();
  writeFileSync(join(outside, "a"), "old");
  for (const file of edits) {
    symlinkSync(join(outside, file.path), join(cwd, file.path));
    expect(() => prepareDraft(cwd, "edit", [file])).toThrow();
    expect(() => prepareDraft(cwd, "write", [{ path: file.path, after: "x" }])).toThrow();
    const path = join(cwd, file.path);
    expect(() => prepareDraft(outside, "edit", [{ ...file, path }])).toThrow();
    expect(() => prepareDraft(outside, "write", [{ path, after: "x" }])).toThrow();
  }
  expect(readFileSync(join(outside, "a"), "utf8")).toBe("old");
});

test("cancellation before or during publication removes staged files and only newly created directories", () => {
  const cwd = workspace(), a = join(cwd, "existing/sub/a");
  mkdirSync(join(cwd, "existing"));
  const files = [{ ...first, path: "existing/sub/a" }, second];
  for (const stop of [AbortSignal.abort(), duringCommit(() => existsSync(a), c => c.abort())]) {
    const draft = prepareDraft(cwd, "write", files);
    expect(() => draft.commit(stop)).toThrow();
    expect(stop.aborted).toBe(true);
    expect(readdirSync(cwd)).toEqual(["existing"]);
    expect(readdirSync(join(cwd, "existing"))).toEqual([]);
  }
});

test("a competing second edit after publication restores the first original inode and preserves the competing edit", () => {
  const cwd = workspace(), a = join(cwd, "a"), b = join(cwd, "b");
  writeFileSync(a, "old");
  writeFileSync(b, "old");
  const inode = statSync(a).ino;
  const draft = prepareDraft(cwd, "edit", edits);
  const race = duringCommit(() => readFileSync(a, "utf8") === "first", () => writeFileSync(b, "user"));
  expect(() => draft.commit(race)).toThrow();
  expect(statSync(a).ino).toBe(inode);
  expect(readFileSync(a, "utf8")).toBe("old");
  expect(readFileSync(b, "utf8")).toBe("user");
  expect(readdirSync(cwd).sort()).toEqual(["a", "b"]);
});

test("a late creation of the second destination rolls back the first without clobbering the new file", () => {
  const cwd = workspace(), a = join(cwd, "a"), b = join(cwd, "b");
  const draft = prepareDraft(cwd, "write", [first, second]);
  const race = duringCommit(() => existsSync(a), () => writeFileSync(b, "competing save"));
  expect(() => draft.commit(race)).toThrow(/exists/);
  expect(readFileSync(b, "utf8")).toBe("competing save");
  expect(readdirSync(cwd)).toEqual(["b"]);
});

test("rollback reports concurrent changes to a published file instead of deleting them", () => {
  const cwd = workspace(), a = join(cwd, "a"), b = join(cwd, "b");
  const draft = prepareDraft(cwd, "write", [first, second]);
  const race = duringCommit(() => existsSync(a), () => {
    writeFileSync(a, "user edit");
    writeFileSync(b, "user creation");
  });
  expect(() => draft.commit(race)).toThrow(/rollback incomplete/i);
  expect(readFileSync(a, "utf8")).toBe("user edit");
  expect(readFileSync(b, "utf8")).toBe("user creation");
  expect(readdirSync(cwd).sort()).toEqual(["a", "b"]);
});
