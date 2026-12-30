import type { TodoEntry } from "../acp/todo.ts";
import { type Locale, t } from "../i18n/index.ts";

interface ChecklistItem {
  id: string;
  text: string;
  status: "done" | "active" | "pending";
  note?: { t: string; s: "warning" | "muted" }[];
}

interface ChecklistPhase {
  id: string;
  title?: string;
  items: ChecklistItem[];
}

export function checklistPhases(entries: readonly TodoEntry[], transcript?: { locale: Locale; running: boolean }): ChecklistPhase[] {
  let phase: ChecklistPhase = { id: "plan", items: [] };
  if (entries[0]?.phase !== undefined) phase.title = entries[0].phase;
  const phases = [phase];
  const running = transcript?.running ?? true;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    // Only merge adjacent labels: a later return to a phase must not reorder tasks.
    if (phase.title !== entry.phase) {
      phase = { id: `plan-${phases.length}`, items: [] };
      if (entry.phase !== undefined) phase.title = entry.phase;
      phases.push(phase);
    }
    const item: ChecklistItem = {
      id: `${transcript ? "i" : "p"}${index}`,
      text: entry.content,
      status: entry.status === "completed" ? "done" : running && entry.status === "in_progress" ? "active" : "pending",
    };
    if (transcript && (entry.priority === "high" || entry.priority === "medium")) {
      const high = entry.priority === "high";
      item.note = [{
        t: t(transcript.locale, high ? "transcript.plan.priorityHigh" : "transcript.plan.priorityMedium"),
        s: high ? "warning" : "muted",
      }];
    }
    phase.items.push(item);
  }
  return phases;
}
