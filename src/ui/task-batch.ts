import type { SubagentView } from "../acp/subagents.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import type { ToolBlock, TranscriptItem } from "./transcript.ts";

// A successful ACP call only acknowledges dispatch, not the child's result.
export function taskState(agent: SubagentView, tool?: ToolBlock) {
  if (tool?.status === "failed" || tool?.approved === "denied") return "failed";
  return tool?.status === "cancelled" ? "stopped" : agent.state;
}

function member(item?: TranscriptItem) {
  if (item?.kind !== "tool") return;
  const tool = item.data;
  if (tool.subagent && !tool.subagent.parentId && !tool.pendingApproval && !tool.approved && !tool.media?.length) {
    return tool;
  }
}

// agy emits a separate call per sibling, without a batch identifier. Keep
// only uninterrupted dispatches together. A permission row owns its controls.
export function taskBatchEnd(items: readonly TranscriptItem[], start: number): number {
  let end = start + 1;
  if (member(items[start])) while (member(items[end])) end++;
  return end;
}

export function buildTaskBatch(
  items: readonly TranscriptItem[], start: number, end: number,
  locale: Locale, now: number, render: (tool: ToolBlock) => TspNode,
): TspNode {
  const rows: TspNode[] = [];
  let done = 0, failed = 0, stopped = 0, requests = 0;
  let first = Infinity, last = 0;
  let timed = true;
  let reveal = false;
  for (let i = start; i < end; i++) {
    const tool = member(items[i])!;
    const agent = tool.subagent!;
    const state = taskState(agent, tool);
    const row = render(tool);
    rows.push(row);
    if (row.p?.open) reveal = true;
    // Replay dispatch timestamps can be much later than the actual run.
    first = Math.min(first, agent.startedAt ?? tool.startedAt);
    if (state === "running" || state === "delegated") continue;
    if (state === "failed") failed++;
    else if (state === "stopped") stopped++;
    else done++;
    requests += agent.requests ?? 0;
    const ended = agent.endedAt ?? (tool.status === "failed" || tool.status === "cancelled" ? tool.endedAt : undefined);
    if (ended === undefined) timed = false;
    else last = Math.max(last, ended);
  }
  // OMP orders finished results by runtime; live siblings retain dispatch order.
  if (done + failed + stopped) rows.sort((a, b) => runtime(a) - runtime(b));
  const live = rows.length - done - failed - stopped;
  const meta: string[] = [];
  if (done) meta.push(t(locale, "task.done", { count: done }));
  if (failed) meta.push(t(locale, "task.failed", { count: failed }));
  if (stopped) meta.push(t(locale, "task.stopped", { count: stopped }));
  if (requests) meta.push(t(locale, "task.requests", { count: requests }));
  const id = `main.tasks:${items[start]!.id}`;
  // Top-level tools become a single line in Tern's automatic work run.
  // Keep the native card inside a reply so its agent disclosures stay visible.
  const card: TspNode = {
    id: `${id}.card`, k: "tool", p: {
      key: "card", name: "task", role: "omp.tool.task", frame: "card", title: t(locale, "task.title"),
      targetKind: "text", target: t(locale, "task.count", { count: rows.length }),
      status: live ? "running" : failed ? "error" : stopped ? "cancelled" : "done",
      ...(meta.length ? { meta: [meta.join(" · ")] } : {}),
      at: first, ...(live ? { age: Math.max(0, now - first) } : timed && last >= first ? { took: last - first } : {}),
      collapsible: true, collapsed: false, preview: "none", ...(reveal ? { open: true } : {}),
    }, c: rows,
  };
  return { id, k: "col", p: { key: id, chatPart: "reply" }, c: [card] };
}

function runtime(row: TspNode): number {
  if (row.p?.status === "running" || row.p?.status === "pending") return Infinity;
  const stats = row.p?.stats as { took?: number } | undefined;
  return stats?.took ?? Number.MAX_SAFE_INTEGER;
}
