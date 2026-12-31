import { afterEach, expect, test } from "bun:test";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDraft } from "../src/tools/draft-files.ts";

const dirs: string[] = [];
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "agy-draft-"));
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

test("rejects unsafe, conflicting and oversized drafts before creating any files", () => {
  const cwd = workspace();
  for (const path of ["", ".", "./a", "a/../b", "a//b", "a/", "/tmp/out", "C:/out", "a\\b", "a\0b", "a/.git/config",
    ".env.local", "a/key.pem", "a/.ssh/id_rsa", "credentials.json"]) {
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
