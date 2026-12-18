import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { isWebTool, mcpCall, readLocation } from "./tool-input.ts";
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
  find: true,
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
  if (tool.status !== "completed" || tool.subagent || tool.pendingApproval || tool.approved) return;
  if (isWebTool(tool) || mcpCall(tool)) return;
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

interface FileGroup {
  path: string;
  calls: TspNode[];
  selectors: Set<string>;
}

function fileSummary(group: FileGroup, locale: Locale) {
  const selectors = [...group.selectors];
  const ranges = selectors.length > 3 ? `${selectors[0]},${selectors[1]},…,${selectors.at(-1)}` : selectors.join(",");
  return {
    target: ranges ? `${group.path}:${ranges}` : group.path,
    targetKind: "path",
    href: group.calls[0].p?.href,
    meta: [t(locale, "transcript.tool.reads", { count: group.calls.length })],
  };
}

function fileRead(tool: ToolBlock) {
  if (tool.kind === "read" || /^(read|read_file|view_file)$/i.test(tool.name)) return readLocation(tool);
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
  if (!third) {
    const path = fileRead(first)?.path;
    if (!path || path !== fileRead(second)?.path) return;
  }

  // Keep non-read steps in place. A file gets one row at its first occurrence;
  // expanding that row reveals the original calls, including repeated ranges.
  const reads = new Map<string, FileGroup>();
  const rows: (TspNode | FileGroup)[] = [];
  let end = first.endedAt;
  let count = 0;
  let tool: ToolBlock | undefined = first;
  while (tool) {
    const child = render(tool);
    const file = fileRead(tool);
    if (file && typeof child.p?.target === "string") {
      let group = reads.get(file.path);
      if (!group) {
        const target = child.p.target;
        const path = file.selector ? target.slice(0, -file.selector.length - 1) : target;
        group = { path, calls: [], selectors: new Set() };
        reads.set(file.path, group);
        rows.push(group);
      }
      if (file.selector) for (const part of file.selector.split(",")) group.selectors.add(part);
      group.calls.push(child);
    } else {
      rows.push(child);
    }
    end = end !== undefined && tool.endedAt !== undefined ? Math.max(end, tool.endedAt) : undefined;
    count++;
    tool = count === 1 ? second : count === 2 ? third : exploration(items[start + count]);
  }

  // Native Fold work groups top-level tools, not arbitrary layout nodes. Keep
  // the summary in that run and leave the original calls independently expandable.
  const key = `activity:${first.toolCallId}`;
  const sameFile = rows.length === 1 && "calls" in rows[0] ? rows[0] : undefined;
  const head = "calls" in rows[0] ? rows[0].calls[0] : rows[0];
  const firstTarget = head.p?.target ?? first.intent;
  const collapsed = head.p?.collapsed ?? true;
  const summary = sameFile ? fileSummary(sameFile, locale) : {
    ...(firstTarget ? { target: `${firstTarget} …`, targetKind: "text" } : {}),
    ...(reads.size > 1 ? { meta: [t(locale, "transcript.tool.files", { count: reads.size })] } : {}),
  };
  const children = sameFile ? sameFile.calls : rows.map((row): TspNode => {
    if (!("calls" in row)) return row;
    const child = row.calls[0];
    if (row.calls.length === 1) return child;
    return {
      id: `${child.id}.reads`, k: "tool",
      p: {
        key: `reads:${child.id}`, name: "read", role: "omp.tool.read", title: t(locale, "transcript.tool.read"),
        status: "done", access: "read", frame: "inline", collapsible: true, collapsed,
        ...fileSummary(row, locale),
      },
      c: row.calls,
    };
  });
  return {
    count,
    node: {
      id: `main.${key}`,
      k: "tool",
      p: {
        key,
        name: "read",
        role: "omp.tool.read",
        title: t(locale, sameFile ? "transcript.tool.read" : "transcript.activity", { count }),
        ...summary,
        access: "read",
        status: "done",
        frame: "inline",
        collapsible: true,
        collapsed,
        preview: "none",
        at: first.startedAt,
        ...(end !== undefined ? { took: Math.max(0, end - first.startedAt) } : {}),
      },
      c: children,
    },
  };
}
