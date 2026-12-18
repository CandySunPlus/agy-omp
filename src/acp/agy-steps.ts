import type { AcpPlanEntry } from "./types.ts";

/** agy sends full plan snapshots as update_steps input, including on session/load. */
export function readAgySteps(input: unknown): AcpPlanEntry[] | undefined {
  if (!input || typeof input !== "object" || !("steps" in input) || !Array.isArray(input.steps)) {
    return undefined;
  }
  const entries: AcpPlanEntry[] = [];
  for (const step of input.steps) {
    if (!step || typeof step.title !== "string" || !step.title.trim()) return undefined;
    const status = step.status === "done" ? "completed" : step.status;
    if (status !== "pending" && status !== "in_progress" && status !== "completed") return undefined;
    entries.push({ content: step.title, status, priority: "low" });
  }
  return entries;
}
