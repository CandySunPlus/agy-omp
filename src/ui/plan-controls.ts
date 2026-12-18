import type { Locale } from "../i18n/index.ts";
import type { KeyEvent, TspEvent } from "../tsp/types.ts";
import type { PlanReviewState } from "./plan-review.ts";
import { openPlanSave, PLAN_PATH, savePlan } from "./plan-save.ts";
import { reviewInputEvent, reviewInputKey } from "./review-input.ts";

export function planControlKey(state: PlanReviewState, key: KeyEvent): string | undefined {
  if (state.savePath) {
    if (key.name === "escape" || (key.ctrl && key.name === "g")) return "plan-save-cancel";
    if (key.name === "enter") return "plan-save-confirm";
    reviewInputKey(state.savePath, key);
    return "plan-save-edit";
  }
  if (state.editing || state.approveMenuOpen || key.alt || key.meta) return;
  if (key.name === "s") return "plan-save";
  if (key.ctrl) return;
  if (key.name === "left") return "plan-model-prev";
  if (key.name === "right") return "plan-model-next";
  if (key.name === "enter") return state.text !== state.initialText || state.comments.length ? "plan-refine" : "plan-approve";
}

export function planControlEvent(state: PlanReviewState, ev: TspEvent, cwd: string, locale: Locale): "saved" | "handled" | undefined {
  const act = ev.ev === "action" ? ev.act : undefined;
  if (state.savePath) {
    if (act === "plan-save-confirm") return savePlan(state, cwd, locale) ? "saved" : "handled";
    if (act === "plan-save-cancel") state.savePath = undefined;
    else if (ev.id === PLAN_PATH) reviewInputEvent(state.savePath, ev);
    state.statusMessage = undefined;
    return "handled";
  }
  if (act === "plan-save") {
    openPlanSave(state, cwd);
    return "handled";
  }
  const models = state.models;
  if (!act?.startsWith("plan-model") || !models?.length) return;
  const current = state.modelIndex ?? -1;
  const next = act === "plan-model-next" ? (current + 1) % models.length
    : act === "plan-model-prev" ? (Math.max(0, current) + models.length - 1) % models.length
    : Number(act.slice("plan-model:".length));
  if (Number.isInteger(next) && models[next]) state.modelIndex = next;
  return "handled";
}
