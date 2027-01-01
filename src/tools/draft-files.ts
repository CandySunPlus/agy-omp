import type * as FFI from "bun:ffi";
import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import {
  type BigIntStats, closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync,
  readlinkSync, readSync, realpathSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { allowedPath } from "./contract.ts";
import {
  type DraftFile, type DraftKind, INVALID_DRAFT_TEXT, MAX_DRAFT_BYTES, MAX_DRAFT_FILES, MAX_EDIT_BYTES, SOURCE_CONTROL,
} from "./draft-contract.ts";
import { editDraft } from "./draft-edit.ts";

interface Directory {
  path: string;
  name: string;
  parent?: Directory;
  snapshot?: BigIntStats;
  fd?: number;
  handle?: bigint;
}

// Never publish by renaming over a path we just checked. All moves, including
// rollback, must fail if another writer has claimed the destination.
const darwin = {
  fgetattrlist: { args: ["i32", "ptr", "ptr", "usize", "usize"], returns: "i32" },
  openat: { args: ["i32", "ptr", "i32"], returns: "i32" },
  mkdirat: { args: ["i32", "ptr", "u16"], returns: "i32" },
  unlinkat: { args: ["i32", "ptr", "i32"], returns: "i32" },
  renameatx_np: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
} as const;
const linux = {
  renameat2: { args: ["i32", "ptr", "i32", "ptr", "u32"], returns: "i32" },
} as const;
const win32 = {
  CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "i64" },
  CloseHandle: { args: ["i64"], returns: "i32" },
  MoveFileW: { args: ["ptr", "ptr"], returns: "i32" },
} as const;
let library: FFI.Library<typeof darwin> | FFI.Library<typeof linux> | FFI.Library<typeof win32> | undefined;
function ops() {
  if (library) return library.symbols;
  try {
    const { dlopen } = require("bun:ffi") as typeof FFI;
    switch (process.platform) {
      case "darwin": library = dlopen("/usr/lib/libSystem.B.dylib", darwin); break;
      case "linux": library = dlopen("libc.so.6", linux); break;
      case "win32": library = dlopen("kernel32.dll", win32); break;
    }
  } catch { throw new Error("Cannot load safe draft file operations"); }
  if (!library) throw new Error("Safe draft operations unavailable on this platform");
  return library.symbols;
}

const noFollow = process.platform === "darwin" ? 0x20000000 /* O_NOFOLLOW_ANY */ : constants.O_NOFOLLOW;
const wide = (path: string) => Buffer.from(path + "\0", "utf16le");
const cstr = (name: string) => Buffer.from(name + "\0");
const info = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const child = (dir: Directory, name: string) => join(process.platform === "linux" ? `/proc/self/fd/${dir.fd}` : dir.path, name);

// Query the volume of each pinned destination, not the workspace or an
// ancestor on the other side of a mount. Missing directories inherit the
// nearest existing parent's volume. Never probe by creating a temporary file:
// some volumes also change the staged file's timestamps on close.
function checkVolumes(targets: readonly { dir: Directory }[]) {
  if (process.platform !== "darwin") return;
  const api = ops();
  if (!("fgetattrlist" in api)) throw new Error("Cannot load safe draft file operations");
  // struct attrlist: ATTR_BIT_MAP_COUNT, common, ATTR_VOL_INFO | ATTR_VOL_CAPABILITIES, dir, file, fork.
  const attrs = new Uint32Array([5, 0, 0x80020000, 0, 0, 0]);
  // Returned length followed by capabilities[4] and valid[4]; interfaces are slot 1.
  const result = new Uint32Array(9);
  let checked: bigint | undefined;
  for (let { dir } of targets) {
    while (!dir.snapshot) dir = dir.parent!;
    if (dir.snapshot.dev === checked) continue;
    if (api.fgetattrlist(dir.fd!, attrs, result, result.byteLength, 0) !== 0 ||
        result[0] !== result.byteLength || !(result[2]! & result[6]! & 0x80000 /* VOL_CAP_INT_RENAME_EXCL */)) {
      throw new Error("Cannot safely publish drafts: destination volume lacks verified exclusive rename support");
    }
    checked = dir.snapshot.dev;
  }
}

function move(dir: Directory, from: string, to: string) {
  const api = ops();
  const ok = "MoveFileW" in api ? api.MoveFileW(wide(child(dir, from)), wide(child(dir, to))) :
    "renameat2" in api ? api.renameat2(dir.fd!, cstr(from), dir.fd!, cstr(to), 1 /* RENAME_NOREPLACE */) === 0 :
    api.renameatx_np(dir.fd!, cstr(from), dir.fd!, cstr(to), 4 /* RENAME_EXCL */) === 0;
  if (!ok) throw new Error("Draft conflict or file move failed");
}

function remove(dir: Directory, name: string, directory = false) {
  const api = ops();
  if ("unlinkat" in api) {
    if (api.unlinkat(dir.fd!, cstr(name), directory ? 0x80 /* AT_REMOVEDIR */ : 0)) throw new Error("Draft cleanup failed");
  } else if (directory) rmdirSync(child(dir, name));
  else unlinkSync(child(dir, name));
}

function same(a: BigIntStats | undefined, b: BigIntStats, moved = false) {
  // NTFS name tunneling can give a renamed file the previous destination's creation time.
  // Only our immediate post-move check may tolerate this; the volume/file ID must match,
  // and every ordinary snapshot (including directories and approvals) retains birthtime.
  return a?.ino === b.ino && a.dev === b.dev &&
    ((moved && process.platform === "win32") || a.birthtimeNs === b.birthtimeNs);
}

function checkDirectory(dir: Directory) {
  if (!same(info(dir.path), dir.snapshot!)) throw new Error("Draft directory changed");
}

// Reopen the approved tree top-down. Linux addresses children via the held
// descriptor; Darwin refuses symlinks anywhere on open and uses *at for
// mutations. Windows holds every parent without FILE_SHARE_DELETE.
function pin(dir: Directory, undo?: Action[]) {
  const api = ops();
  const { parent, name } = dir;
  const path = parent ? child(parent, name) : dir.path;
  if (!undo && parent && !parent.snapshot) return;
  let stat = info(path);
  if (undo && (dir.snapshot ? !same(stat, dir.snapshot) : stat)) throw new Error("Draft directory changed");
  if (!stat && parent) {
    if (!undo) return;
    if ("mkdirat" in api) {
      if (api.mkdirat(parent.fd!, cstr(name), 0o755)) throw new Error("Cannot create draft directory");
    } else mkdirSync(path);
    stat = info(path);
    undo.push(() => { checkDirectory(dir); release(dir); remove(parent, name, true); });
  }
  if (!stat?.isDirectory()) throw new Error("Expected a draft directory, not a link or file");
  dir.snapshot = stat;
  if ("CreateFileW" in api) {
    // OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT
    const handle = api.CreateFileW(wide(path), 0, 3, null, 3, 0x02200000, null);
    if (handle === -1n) throw new Error("Cannot secure draft directory");
    dir.handle = handle;
  } else {
    dir.fd = openSync(path, constants.O_DIRECTORY | noFollow);
    if (!same(fstatSync(dir.fd, { bigint: true }), stat)) throw new Error("Draft directory changed");
  }
  checkDirectory(dir);
}

function release(dir: Directory) {
  if (dir.fd !== undefined) closeSync(dir.fd);
  if (dir.handle !== undefined) {
    const api = ops();
    if ("CloseHandle" in api) api.CloseHandle(dir.handle);
  }
  dir.fd = dir.handle = undefined;
}

function checkFile(actual: BigIntStats | undefined, expected: BigIntStats, moved = false): BigIntStats {
  // Moving changes ctime, but not the inode, permissions, size or mtime.
  if (!actual?.isFile() || actual.nlink !== 1n || !same(actual, expected, moved) || actual.size !== expected.size ||
      actual.mode !== expected.mode || actual.mtimeNs !== expected.mtimeNs || (!moved && actual.ctimeNs !== expected.ctimeNs)) {
    throw new Error("Draft file changed or was replaced");
  }
  return actual;
}

function readBytes(path: string, stat: BigIntStats) {
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error("Draft edits require regular files without links");
  if (stat.size > MAX_EDIT_BYTES) throw new Error(`Draft source exceeds ${MAX_EDIT_BYTES / (1024 * 1024)} MiB`);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | noFollow);
  try {
    checkFile(fstatSync(fd, { bigint: true }), stat);
    const bytes = Buffer.allocUnsafe(Number(stat.size));
    for (let pos = 0; pos < bytes.length;) {
      const n = readSync(fd, bytes, pos, bytes.length - pos, pos);
      if (!n) throw new Error("Draft file changed while reading");
      pos += n;
    }
    checkFile(fstatSync(fd, { bigint: true }), stat);
    return bytes;
  } finally { closeSync(fd); }
}

interface Change {
  dir: Directory;
  name: string;
  before?: { stat: BigIntStats; digest: Buffer };
  text: string;
  file: DraftFile;
}

function prepareFile(dir: Directory, name: string, kind: DraftKind, file: DraftFile): Change {
  const path = child(dir, name);
  const stat = dir.snapshot && info(path);
  if (kind === "edit") {
    if (!stat) throw new Error("Draft source does not exist");
    if (stat.mode & 0o7000n) throw new Error("Cannot edit a file with special permissions");
    const bytes = readBytes(path, stat);
    if (!isUtf8(bytes)) throw new Error("Draft source must be valid UTF-8");
    const source = bytes.toString("utf8");
    if (SOURCE_CONTROL.test(source)) throw new Error("Draft source is not plain text");
    const before = { stat, digest: createHash("sha256").update(bytes).digest() };
    return { dir, name, before, ...editDraft(source, file) };
  }
  if (stat) throw new Error("Draft destination already exists");
  const { after, eol = "lf" } = file;
  if (file.before !== undefined || INVALID_DRAFT_TEXT.test(after)) throw new Error("Invalid draft text");
  return { dir, name, text: eol === "crlf" ? after.replaceAll("\n", "\r\n") : after,
    file: { path: file.path, after, eol, finalNewline: after.endsWith("\n") } };
}

type Action = () => void;

function stage({ dir, name, before, text }: Change, undo: Action[], discard: Action[], verify: Action[]) {
  // Check rollback candidates through the pinned directory too, even if
  // somebody has replaced the parent path since publication.
  function stat(file: string) {
    const api = ops();
    if (!("openat" in api)) return info(child(dir, file));
    const fd = api.openat(dir.fd!, cstr(file), constants.O_NOFOLLOW | constants.O_NONBLOCK | 0x8000 /* O_EVTONLY */);
    if (fd < 0) throw new Error("Draft file unavailable");
    try { return fstatSync(fd, { bigint: true }); } finally { closeSync(fd); }
  }
  function validate() {
    checkDirectory(dir);
    if (before) checkFile(stat(name), before.stat);
    else if (info(child(dir, name))) throw new Error("Draft destination already exists");
  }
  validate();
  const temp = `.omp-${randomUUID()}`;
  const fd = openSync(child(dir, temp), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
  let staged: BigIntStats;
  try {
    writeFileSync(fd, text);
    if (before) fchmodSync(fd, Number(before.stat.mode & 0o777n));
  } finally {
    try {
      staged = fstatSync(fd, { bigint: true });
      undo.push(() => { checkFile(stat(temp), staged); remove(dir, temp); });
    } finally { closeSync(fd); }
  }

  return () => {
    validate();
    checkFile(stat(temp), staged);
    if (before) {
      // Claim first, then verify what we actually moved. Never overwrite a
      // competing save, even if it appears in the middle of publication.
      const backup = `${temp}.old`;
      move(dir, name, backup);
      let original: BigIntStats | undefined;
      undo.push(() => {
        if (original && !same(stat(backup), original)) throw new Error("Draft backup was replaced");
        move(dir, backup, name);
      });
      original = checkFile(stat(backup), before.stat, true);
      const bytes = readBytes(child(dir, backup), original);
      if (!createHash("sha256").update(bytes).digest().equals(before.digest)) throw new Error("Draft source changed");
      const unchanged = () => checkFile(stat(backup), original!);
      verify.push(unchanged);
      discard.push(() => { unchanged(); remove(dir, backup); });
    }
    move(dir, temp, name);
    let installed: BigIntStats | undefined;
    undo.push(() => {
      checkFile(stat(name), installed ?? staged, !installed);
      move(dir, name, temp);
      try { staged = checkFile(stat(temp), staged, true); }
      catch (error) {
        // Another writer won the race between the check and rollback move.
        move(dir, temp, name);
        throw error;
      }
    });
    installed = checkFile(stat(name), staged, true);
    verify.push(() => checkFile(stat(name), installed!));
  };
}

function finish(actions: Action[], failure: string) {
  let failed = false;
  for (const action of actions) {
    try { action(); } catch { failed = true; }
  }
  if (failed) throw new Error(failure);
}

// Strip only an explicit local volume root. Validate before joining: resolving
// first would erase traversal, dot components and repeated separators.
function draftPath(path: string) {
  const windows = process.platform === "win32";
  if (path.startsWith("~/")) {
    const home = homedir();
    if (windows ? !/^[a-z]:[\\/]/i.test(home) : !home.startsWith("/")) throw new Error("Draft path not permitted");
    path = (home.endsWith(sep) ? home.slice(0, -1) : home) + path.slice(1);
  } else if (path.startsWith("~")) throw new Error("Draft path not permitted");
  let volume = "";
  if (windows && /^[a-z]:[\\/]/i.test(path)) {
    volume = path[0]!.toUpperCase() + ":\\";
    path = path.slice(3).replaceAll("\\", "/");
  } else if (!windows && path.startsWith("/")) {
    volume = "/";
    path = path.slice(1);
  }
  if (!allowedPath(path) || /[\\:\x7f-\x9f\ud800-\udfff]/u.test(path) || (windows && /[~<>"|?*]/.test(path))) {
    throw new Error("Draft path not permitted");
  }
  const parts = path.split("/");
  if (parts.some(part => !part || part === "." || /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³]) *(?:\.|$)/i.test(part))) {
    throw new Error("Draft path not permitted");
  }
  // Darwin can address arbitrary inodes via /.vol, bypassing named ancestors.
  if (process.platform === "darwin" && volume && parts[0]!.toLowerCase() === ".vol") throw new Error("Draft path not permitted");
  // macOS exposes temporary directories through these two system aliases.
  // Accept only their exact system destinations; never realpath a user path.
  if (process.platform === "darwin" && volume && (parts[0] === "var" || parts[0] === "tmp")) {
    const alias = "/" + parts[0];
    if (info(alias)?.isSymbolicLink()) {
      const link = readlinkSync(alias);
      if (link !== "private" + alias && link !== "/private" + alias) throw new Error("Draft path not permitted");
      parts.unshift("private");
    }
  }
  return { volume, parts };
}

// Use folded names only for rejecting conflicts, never to redirect a write.
function conflictKey(path: string) {
  if (process.platform === "darwin") return path.normalize("NFD").toLowerCase();
  return process.platform === "win32" ? path.toLowerCase() : path;
}

/** Approval snapshots only. Commit stages the whole batch, then publishes one
 * file at a time with compensating rollback, not a multi-file atomic rename. */
export function prepareDraft(cwd: string, kind: DraftKind, files: readonly DraftFile[]): {
  files: readonly DraftFile[];
  external: boolean;
  commit(signal: AbortSignal): void;
} {
  if (!files.length || files.length > MAX_DRAFT_FILES) throw new Error(`Expected 1–${MAX_DRAFT_FILES} draft files`);
  const root: Directory = { path: realpathSync(cwd), name: "" };
  const dirs = new Map([[root.path, root]]);
  const directories = new Set([conflictKey(root.path)]);
  const paths = new Set<string>();
  const prefix = root.path.endsWith(sep) ? root.path : root.path + sep;
  let external = false;
  let size = 0;
  const entries = files.map(file => {
    const { path, before, after } = file;
    size += Buffer.byteLength(path) + Buffer.byteLength(before ?? "") + Buffer.byteLength(after);
    if (size > MAX_DRAFT_BYTES) throw new Error(`Draft exceeds ${MAX_DRAFT_BYTES / 1024} KiB`);
    if (path.length > 4096) throw new Error("Draft path not permitted");
    let { volume, parts } = draftPath(path);
    let dir = root;
    if (volume) {
      const target = volume + parts.join(sep);
      if (target.startsWith(prefix)) {
        parts = target.slice(prefix.length).split(sep);
      } else {
        external = true;
        dir = dirs.get(volume) ?? { path: volume, name: "" };
        dirs.set(volume, dir);
      }
    }
    const name = parts.pop()!;
    for (const part of parts) {
      const full = join(dir.path, part);
      const key = conflictKey(full);
      if (paths.has(key)) throw new Error("Conflicting draft paths");
      directories.add(key);
      dir = dirs.get(full) ?? { path: full, name: part, parent: dir };
      dirs.set(full, dir);
    }
    const full = join(dir.path, name);
    const key = conflictKey(full);
    if (directories.has(key) || paths.has(key)) throw new Error("Conflicting draft paths");
    paths.add(key);
    return { dir, name, file: volume && path !== full ? { ...file, path: full } : file };
  });
  let changes: Change[];
  try {
    for (const dir of dirs.values()) pin(dir);
    checkVolumes(entries);
    changes = entries.map(({ dir, name, file }) => prepareFile(dir, name, kind, file));
  } finally { dirs.forEach(release); }

  let used = false;
  return {
    files: changes.map(change => change.file),
    external,
    commit(signal: AbortSignal) {
      if (used) throw new Error("Draft already consumed");
      used = true;
      const undo: Action[] = [], discard: Action[] = [], verify: Action[] = [];
      let committed = false;
      try {
        signal.throwIfAborted();
        if (realpathSync(cwd) !== root.path) throw new Error("Draft workspace changed");
        for (const dir of dirs.values()) pin(dir, undo);
        checkVolumes(changes);
        const publish = changes.map(change => stage(change, undo, discard, verify));
        for (const apply of publish) {
          signal.throwIfAborted();
          apply();
        }
        signal.throwIfAborted();
        dirs.forEach(checkDirectory);
        for (const check of verify) check();
        committed = true;
      } catch (error) {
        finish(undo.reverse(), "Draft rollback incomplete; inspect draft files and .omp- backups");
        throw error;
      } finally {
        try {
          if (committed) finish(discard, "Draft committed but backup cleanup failed; inspect .omp- backups");
        } finally { dirs.forEach(release); }
      }
    },
  };
}
