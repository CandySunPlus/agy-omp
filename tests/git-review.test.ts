import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgyOmpApp } from "../src/app.ts";
import type { EditorState } from "../src/editor/state.ts";
import { getGitFileDiff, getGitSnapshot, runGitCli } from "../src/git/client.ts";
import type { KeyEvent, TspEvent, TspNode } from "../src/tsp/types.ts";
import { buildGitAppOverlay, createInitialGitAppState, type GitAppState } from "../src/ui/git-app.ts";
import { createTextReview, gitReviewEvent, gitReviewKey, openGitReview, REVIEW_INPUT } from "../src/ui/git-review.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function repository() {
  const root = mkdtempSync(join(tmpdir(), "agy-review-"));
  dirs.push(root);
  function git(...args: string[]) {
    const result = runGitCli(args, root);
    if (!result.ok) throw new Error(result.stderr);
    return result.stdout;
  }
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  git("config", "commit.gpgSign", "false");
  git("config", "core.hooksPath", "/dev/null");
  return { root, git };
}
function media(node: TspNode): TspNode[] {
  return node.k === "media" ? [node] : node.c?.flatMap(media) ?? [];
}

test("Git media follows rename on HEAD, index and disk, then deletion; native linked compare degrades to facts", () => {
  const { root, git } = repository();
  const old = join(root, "old.svg"), next = join(root, "new.svg");
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>\n';
  writeFileSync(old, svg);
  const added = getGitFileDiff(root, getGitSnapshot(root).unstaged[0]!);
  expect(added.media?.before).toBeUndefined();
  expect(added.media?.after).toMatchObject({ path: old, bytes: svg.length });
  const comparison = buildGitAppOverlay(createInitialGitAppState(getGitSnapshot(root), added), { supportsMediaKind: true });
  expect(JSON.stringify(comparison)).toContain("Did not exist");
  expect(media(comparison)).toHaveLength(1);
  git("add", "old.svg");
  git("commit", "-qm", "initial");
  renameSync(old, next);
  git("add", "-A");
  writeFileSync(next, svg + "\n");
  const snap = getGitSnapshot(root);
  const staged = getGitFileDiff(root, snap.staged[0]!);
  const work = getGitFileDiff(root, snap.unstaged[0]!);
  expect(staged.media).toMatchObject({ before: { rev: "HEAD", path: old }, after: { rev: ":0", path: next } });
  expect(work.media?.before).toMatchObject({ rev: ":0", path: next, bytes: svg.length });
  expect(work.media?.after).toEqual({ path: next, bytes: svg.length + 1 });
  const state = createInitialGitAppState(snap, staged);
  const native = media(buildGitAppOverlay(state, { supportsMediaKind: true }));
  expect(native.map(n => n.p?.rev)).toEqual(["HEAD", ":0"]);
  expect(native[0]?.p?.link).toBeTruthy();
  expect(native[1]?.p?.link).toBe(native[0]?.p?.link);
  const fallback = buildGitAppOverlay(state, { locale: "zh" });
  expect(media(fallback)).toEqual([]);
  expect(JSON.stringify(fallback)).toContain(`${svg.length} B`);
  git("commit", "-qm", "rename");
  writeFileSync(next, svg);
  const head = getGitFileDiff(root, getGitSnapshot(root).headCommit!.files[0]!);
  expect(head.media).toMatchObject({ before: { path: old, rev: "HEAD^", bytes: svg.length }, after: { path: next, rev: "HEAD" } });
  unlinkSync(next);
  const deleted = getGitFileDiff(root, getGitSnapshot(root).unstaged[0]!);
  expect(deleted.media?.before?.bytes).toBe(svg.length);
  expect(deleted.media?.after).toBeUndefined();
});

test("a nested working directory rejects sibling files, linked files and linked parents even when the target exists", () => {
  const { root } = repository();
  const cwd = join(root, "inside");
  mkdirSync(cwd);
  writeFileSync(join(root, "outside.svg"), "<svg/>");
  symlinkSync("../outside.svg", join(cwd, "linked.svg"));
  symlinkSync("..", join(cwd, "escape"));
  for (const path of ["outside.svg", "inside/linked.svg", "inside/escape/outside.svg"]) {
    const diff = getGitFileDiff(root, { path, area: "unstaged", kind: "untracked", additions: 0, deletions: 0 }, { cwd, includeFileContent: true });
    expect(diff.previewBlocked).toBe(true);
    expect(diff.media).toBeUndefined();
    expect(diff.fileContent).toBeUndefined();
  }
});

test("text review edits the chosen note, restores deleted notes, and only quotes selected text", () => {
  const state = createTextReview("private context\r\nselected line\r\n", "Message");
  const key = (name: string, text?: string) => gitReviewKey(state, { name, text, ctrl: false, alt: false, shift: false, meta: false }, "", "en");
  const event = (ev: TspEvent) => gitReviewEvent(state, ev, "", "en");
  const view = buildGitAppOverlay(state, { rows: 14 });
  expect(view.p?.role).toBe("omp.overlay.annotateText");
  expect(JSON.stringify(view)).not.toContain("omp.review.files");
  key("down"); key("a");
  event({ ev: "edit", id: REVIEW_INPUT, text: "first\nsecond", from: 0, to: 0, len: 0, cursor: 12 });
  key("enter");
  key("A"); key("paste", "whole message"); key("enter");
  key("e");
  expect(state.review?.chooser?.entries.map(n => n.body)).toEqual(["first\nsecond", "whole message"]);
  event({ ev: "action", act: "review-delete" });
  expect(state.review?.notes).toHaveLength(2);
  event({ ev: "activate", id: "layer.git.review.chooser", item: "layer.git.review.chooser.0" });
  key("paste", "!"); key("enter");
  expect(state.review?.notes[0]?.body).toBe("first\nsecond!");
  key("l"); key("delete"); key("u");
  expect(state.review?.notes[0]?.body).toBe("first\nsecond!");
  key("down"); key("space");
  const draft = key("p");
  expect(draft).toContain("> selected line");
  expect(draft).toContain("Message:2 — first\nsecond!");
  expect(draft).not.toContain("private context");
  expect(draft).not.toContain("whole message");
  key("escape");
  expect(state.review?.cursor).toBe(1);
  key("escape");
  expect(state.review?.active).toBe(false);
});

test("review totals and renamed file status remain visible with a whole-file note and no hunks", () => {
  const { root, git } = repository();
  writeFileSync(join(root, "before"), "line\n");
  git("add", "before");
  git("commit", "-qm", "base");
  git("mv", "before", "after");
  const snapshot = getGitSnapshot(root);
  const state = createInitialGitAppState(snapshot, getGitFileDiff(root, snapshot.staged[0]!));
  openGitReview(state);
  const event = (ev: TspEvent) => gitReviewEvent(state, ev, root, "en");
  event({ ev: "action", act: "review-file" });
  event({ ev: "edit", id: REVIEW_INPUT, text: "check name", from: 0, to: 0, len: 0, cursor: 10 });
  event({ ev: "action", act: "review-save" });
  const rendered = JSON.stringify(buildGitAppOverlay(state));
  expect(rendered).toContain("Renamed from before");
  expect(rendered).toContain("1 file");
  expect(rendered).toContain("1 note");
  expect(rendered).toContain("check name");
});

test("review isolates staging, anchors old/new lines, navigates files and only appends checked feedback to the draft", async () => {
  const { root, git } = repository();
  writeFileSync(join(root, "a.txt"), "one\nold\n");
  git("add", "a.txt");
  git("commit", "-qm", "initial");
  writeFileSync(join(root, "a.txt"), "one\nnew\n");
  writeFileSync(join(root, "b.txt"), "another\n");
  const app = new AgyOmpApp({ cwd: root, initialLanguage: "en", splash: false }) as unknown as {
    editor: EditorState; overlay: { type: string; state: GitAppState }; scheduleRender(): void;
    handleTspEvent(ev: TspEvent): void; handleKey(ev: KeyEvent): void;
    tryRunBuiltinCommand(command: string, arg: string): Promise<boolean>;
    queuedPrompts: unknown[];
  };
  app.scheduleRender = () => {};
  app.editor.setText("existing draft");
  await app.tryRunBuiltinCommand("review", "");
  const key = (name: string, text?: string) => app.handleKey({ name, text, ctrl: false, shift: false, alt: false, meta: false });
  const act = (act: string) => app.handleTspEvent({ ev: "action", act });
  key("down"); key("enter");
  key("paste", "keep old"); key("enter");
  app.handleTspEvent({ ev: "activate", id: "layer.git.review.lines", item: "layer.git.review.lines.2" });
  app.handleTspEvent({ ev: "edit", id: REVIEW_INPUT, text: "change new", from: 0, to: 0, len: 0, cursor: 10 });
  act("review-save");
  key("right");
  expect(app.overlay.state.selectedKey).toBe("unstaged:b.txt");
  act("git-stage-all");
  expect(git("diff", "--cached", "--name-only")).toBe("");
  key("f"); key("paste", "ignore this"); key("enter");
  key("l"); key("down"); key("down"); key("space", " ");
  expect(app.editor.text).toBe("existing draft");
  act("review-draft");
  expect(app.editor.text.startsWith("existing draft\n\n")).toBe(true);
  expect(app.editor.text).toContain("unstaged:a.txt:-2 — keep old");
  expect(app.editor.text).toContain("unstaged:a.txt:+2 — change new");
  expect(app.editor.text).not.toContain("ignore this");
  expect(app.overlay.type).toBe("none");
  expect(app.queuedPrompts).toEqual([]);
  app.editor.undo();
  expect(app.editor.text).toBe("existing draft");
});
