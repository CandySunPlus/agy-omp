import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import type { ToolBlock, TranscriptItem } from "./transcript.ts";

export function extractToolExitCode(tool: ToolBlock): number | undefined {
  if (typeof tool.exitCode === "number" && Number.isFinite(tool.exitCode)) {
    return tool.exitCode;
  }
  if (tool.rawOutput && typeof tool.rawOutput === "object" && !Array.isArray(tool.rawOutput)) {
    const out = tool.rawOutput as Record<string, unknown>;
    for (const key of ["exitCode", "exit_code", "exitStatus", "code"]) {
      const val = out[key];
      if (typeof val === "number" && Number.isFinite(val)) return val;
    }
  }
  return undefined;
}

// ACP has no exploration kind. Only accept known read-only names for `other`;
// a title, intent or shell command mentioning a read isn't evidence of one.
const EXPLORATION_NAMES: Record<string, true> = {
  explore: true,
  find_by_name: true,
  glob: true,
  grep: true,
  grep_search: true,
  list_dir: true,
  list_directory: true,
  read: true,
  read_file: true,
  search: true,
  view_file: true,
  view_file_outline: true,
};

function exploration(item: TranscriptItem | undefined): ToolBlock | undefined {
  if (item?.kind !== "tool") return;
  const tool = item.data;
  if (tool.status !== "completed" || tool.subagent || tool.pendingApproval || tool.approved === "denied") return;
  if (tool.kind !== "read" && tool.kind !== "search") {
    if (tool.kind !== "other" || !Object.hasOwn(EXPLORATION_NAMES, tool.name.toLowerCase())) return;
  }
  if (extractToolExitCode(tool) || tool.content.some((part) => part.type !== "content")) return;
  const output = tool.rawOutput;
  if (output && typeof output === "object") {
    if (("isError" in output && output.isError) || ("error" in output && output.error)) return;
  }
  return tool;
}

export function buildActivity(
  items: readonly TranscriptItem[],
  start: number,
  locale: Locale,
  render: (tool: ToolBlock) => TspNode,
): { node: TspNode; count: number } | undefined {
  const first = exploration(items[start]);
  if (!first) return;
  const second = exploration(items[start + 1]);
  if (!second) return;
  const third = exploration(items[start + 2]);
  if (!third) return;

  const children = [render(first), render(second), render(third)];
  let end = first.endedAt !== undefined && second.endedAt !== undefined && third.endedAt !== undefined
    ? Math.max(first.endedAt, second.endedAt, third.endedAt)
    : undefined;
  for (let i = start + children.length; i < items.length; i++) {
    const tool = exploration(items[i]);
    if (!tool) break;
    children.push(render(tool));
    end = end !== undefined && tool.endedAt !== undefined ? Math.max(end, tool.endedAt) : undefined;
  }

  // Native Fold work groups top-level tools, not arbitrary layout nodes. Keep
  // the summary in that run and leave the original calls independently expandable.
  const key = `activity:${first.toolCallId}`;
  const count = children.length;
  const target = children[0].p?.target ?? first.intent;
  return {
    count,
    node: {
      id: `main.${key}`,
      k: "tool",
      p: {
        key,
        name: "read",
        role: "omp.tool.read",
        title: t(locale, "transcript.activity", { count }),
        ...(target ? { target: `${target} …`, targetKind: "text" } : {}),
        access: "read",
        status: "done",
        frame: "inline",
        collapsible: true,
        collapsed: children[0].p?.collapsed ?? true,
        preview: "none",
        at: first.startedAt,
        ...(end !== undefined ? { took: Math.max(0, end - first.startedAt) } : {}),
      },
      c: children,
    },
  };
}
