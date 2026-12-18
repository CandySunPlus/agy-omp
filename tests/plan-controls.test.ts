import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgyOmpApp } from "../src/app.ts";
import type { EditorState } from "../src/editor/state.ts";
import type { KeyEvent, TspEvent } from "../src/tsp/types.ts";
import { planControlEvent } from "../src/ui/plan-controls.ts";
import { buildPlanReviewOverlay, createPlanReviewState, formatPlanReviewPrompt, type PlanReviewState } from "../src/ui/plan-review.ts";
import { openPlanSave, PLAN_PATH, savePlan } from "../src/ui/plan-save.ts";

const dirs: string[] = [];
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "agy-plan-review-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("session plan Save As requires confirmation, preserves edits for feedback, and detects external changes", () => {
  const cwd = workspace();
  const state = createPlanReviewState({ sourceLabel: "reply", markdown: "# Plan" });
  state.text += "\nEdited";
  const event = (ev: TspEvent) => planControlEvent(state, ev, cwd, "en");
  const file = join(cwd, "plan.md");
  event({ ev: "action", act: "plan-save" });
  expect(buildPlanReviewOverlay(state).p?.role).toBe("omp.overlay.planSave");
  event({ ev: "edit", id: PLAN_PATH, text: "plan.md", from: 0, to: 0, cursor: 7, len: 0 });
  expect(existsSync(file)).toBe(false);
  event({ ev: "action", act: "plan-save-cancel" });
  event({ ev: "action", act: "plan-save-confirm" });
  expect(existsSync(file)).toBe(false);
  openPlanSave(state, cwd);
  state.savePath!.setText("plan.md");
  expect(event({ ev: "action", act: "plan-save-confirm" })).toBe("saved");
  expect(readFileSync(file, "utf8")).toBe(state.text);
  expect(formatPlanReviewPrompt(state, "refine")).toContain("Edited");
  state.text = "# 新";
  openPlanSave(state, cwd);
  expect(savePlan(state, cwd, "zh")).toBe(true);
  expect(readFileSync(file, "utf8")).toBe("# 新");
  writeFileSync(file, "user edit");
  openPlanSave(state, cwd);
  expect(savePlan(state, cwd, "zh")).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("user edit");
  expect(state.savePath?.text).toBe("plan.md");
});

test("plan save never overwrites unrelated files, traverses links, escapes the workspace or writes an empty path", () => {
  const parent = workspace(), cwd = join(parent, "workspace");
  mkdirSync(cwd);
  writeFileSync(join(cwd, "other.md"), "do not overwrite");
  symlinkSync(parent, join(cwd, "linked"));
  const state = createPlanReviewState({ sourceLabel: "reply", markdown: "# Plan" });
  openPlanSave(state, cwd);
  for (const path of ["", "other.md", "../outside.md", "linked/outside.md", ".git/config.md", "script.sh"]) {
    state.savePath!.setText(path);
    expect(savePlan(state, cwd, "en")).toBe(false);
  }
  expect(readFileSync(join(cwd, "other.md"), "utf8")).toBe("do not overwrite");
  expect(existsSync(join(parent, "outside.md"))).toBe(false);
});

test("model choice is tentative until drafting; cancel does not switch, and drafting does not submit", async () => {
  const cwd = workspace();
  writeFileSync(join(cwd, "plan.md"), "# Step\nRead the file");
  const app = new AgyOmpApp({ cwd, initialLanguage: "en", splash: false }) as unknown as {
    sessionId: string; editor: EditorState; scheduleRender(): void; queuedPrompts: unknown[];
    legacyModels: { currentModelId: string; availableModels: { modelId: string; name: string }[] };
    overlay: { type: string; state: PlanReviewState };
    selectModel(id: string, persist: boolean): Promise<void>;
    tryRunBuiltinCommand(command: string, arg: string): Promise<boolean>;
    handleTspEvent(ev: TspEvent): void; handleKey(key: KeyEvent): void;
  };
  app.sessionId = "test-session";
  app.scheduleRender = () => {};
  app.legacyModels = { currentModelId: "first", availableModels: [{ modelId: "first", name: "First" }, { modelId: "second", name: "Second" }] };
  const selections: [string, boolean][] = [];
  app.selectModel = async (id, persist) => { selections.push([id, persist]); };
  const key = (name: string) => app.handleKey({ name, ctrl: false, alt: false, shift: false, meta: false });
  app.editor.setText("keep draft");
  await app.tryRunBuiltinCommand("plan-review", "plan.md");
  key("right");
  expect(app.overlay.state.modelIndex).toBe(1);
  key("escape");
  expect(selections).toEqual([]);
  await app.tryRunBuiltinCommand("plan-review", "plan.md");
  app.handleTspEvent({ ev: "action", act: "plan-model:1" });
  expect(selections).toEqual([]);
  key("enter");
  await Promise.resolve();
  expect(selections).toEqual([["second", false]]);
  expect(app.overlay.type).toBe("none");
  expect(app.editor.text.startsWith("keep draft\n\n")).toBe(true);
  expect(app.editor.text).toContain("Read the file");
  expect(app.queuedPrompts).toEqual([]);
});
