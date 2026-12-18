import { closeSync, constants, fstatSync, ftruncateSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { relative } from "node:path";
import { EditorState } from "../editor/state.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";
import type { PlanReviewState } from "./plan-review.ts";
import { canonicalPath, reviewPath } from "./review-path.ts";

export const PLAN_PATH = "layer.planSave.path";

function planRelativePath(cwd: string, filePath: string): string {
  try {
    return relative(canonicalPath(cwd), filePath);
  } catch {
    return relative(cwd, filePath);
  }
}

export function openPlanSave(state: PlanReviewState, cwd: string): void {
  state.approveMenuOpen = false;
  state.statusMessage = undefined;
  state.savePath = new EditorState();
  if (state.filePath) state.savePath.setText(planRelativePath(cwd, state.filePath));
}

/** Only the opened document may be updated. Save-as never replaces another file. */
export function savePlan(state: PlanReviewState, cwd: string, locale: Locale): boolean {
  const path = reviewPath(cwd, state.savePath?.text.trim() ?? "");
  if (!path || !/\.(?:md|markdown|txt)$/i.test(path)) {
    state.statusMessage = t(locale, "planReview.invalidPath");
    return false;
  }
  try {
    if (path === state.filePath) {
      const fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || readFileSync(fd, "utf8") !== (state.savedText ?? state.initialText)) {
          state.statusMessage = t(locale, "planReview.changed");
          return false;
        }
        const bytes = Buffer.from(state.text);
        let pos = 0;
        while (pos < bytes.length) pos += writeSync(fd, bytes, pos, bytes.length - pos, pos);
        ftruncateSync(fd, pos);
      } finally {
        closeSync(fd);
      }
    } else {
      writeFileSync(path, state.text, { flag: "wx", mode: 0o600 });
    }
  } catch (error) {
    state.statusMessage = (error as NodeJS.ErrnoException).code === "EEXIST"
      ? t(locale, "planReview.changed") : t(locale, "planReview.saveFailed", { error: String(error) });
    return false;
  }
  state.filePath = path;
  state.sourceLabel = planRelativePath(cwd, path);
  state.savedText = state.text;
  state.dirtySaved = true;
  state.savePath = undefined;
  state.statusMessage = undefined;
  return true;
}

export function buildPlanSave(input: EditorState, locale: Locale, error?: string, supportsButtonKind?: boolean): TspNode {
  return {
    id: "layer.planSave", k: "overlay", p: { role: "omp.overlay.planSave", anchor: "bottom", size: "sm", modal: true, head: t(locale, "planReview.menuSave") },
    c: [
      { id: PLAN_PATH, k: "input", p: { prompt: t(locale, "planReview.path"), text: input.text, cursor: input.cursor, sendable: false } },
      { id: "layer.planSave.hint", k: "text", p: { spans: [{ s: error ? "warning" : "muted", t: error ?? t(locale, "planReview.invalidPath") }] } },
      { id: "layer.planSave.actions", k: "row", p: { role: "omp.actions", gap: "sm" }, c: [
        buildActionButton({ id: "layer.planSave.cancel", key: "cancel", label: t(locale, "common.cancel"), act: "plan-save-cancel", variant: "default", supportsButtonKind }),
        buildActionButton({ id: "layer.planSave.confirm", key: "confirm", label: t(locale, "planReview.save"), act: "plan-save-confirm", variant: "primary", supportsButtonKind }),
      ] },
    ],
  };
}
