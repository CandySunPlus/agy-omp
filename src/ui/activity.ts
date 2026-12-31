import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { isOmpBash, shellResult, structuredExitCode } from "./shell.ts";
import { isWebTool, mcpCall, readLocation, record } from "./tool-input.ts";
import type { ToolBlock, TranscriptItem } from "./transcript.ts";

// Dispatch and outcome detection must agree about which result fields are native.
export function toolAction(tool: ToolBlock) {
  if (isOmpBash(tool)) return "bash";
  const mcp = mcpCall(tool);
  if (mcp) return mcp;
  if (isWebTool(tool)) return "web";
  if (tool.kind === "execute" || /command|bash|shell/i.test(tool.name)) return "bash";
  if (tool.kind === "delete" || tool.kind === "move") return "edit";
  if (/write|create/i.test(tool.name)) return "write";
  if (tool.kind === "edit" || /edit|replace|^apply_patch$/i.test(tool.name)) return "edit";
}

export function extractToolExitCode(tool: ToolBlock): number | undefined {
  if (toolAction(tool) === "bash") return shellResult(tool).exitCode;
  return structuredExitCode(tool, record(tool.rawOutput));
}

export function editRejection(tool: ToolBlock, out = record(tool.rawOutput)): string | undefined {
  if (!out) return;
  const direct = typeof out.rejected === "string" && out.rejected.trim();
  const nested = !direct && record(out.details)?.rejected;
  const reason = direct || (typeof nested === "string" && nested.trim());
  if (reason && toolAction(tool) === "edit") return reason;
}

export function toolDenied(tool: ToolBlock): boolean {
  if (tool.approved === "denied") return true;
  const out = record(tool.rawOutput);
  return typeof out?.status === "string" && /^(?:denied|rejected|permission[_ -]denied)$/i.test(out.status);
}

export function toolCancelled(tool: ToolBlock): boolean {
  if (tool.status === "cancelled") return true;
  const out = record(tool.rawOutput);
  return typeof out?.status === "string" && /^(?:cancelled|canceled|aborted)$/i.test(out.status);
}

function failedOutput(out: Record<string, unknown> | undefined): boolean {
  if (!out) return false;
  return out.isError === true || out.is_error === true || out.ok === false || out.success === false ||
    out.timedOut === true || out.timed_out === true || Boolean(out.error) ||
    (typeof out.status === "string" && /^(?:failed|failure|error|errored|timed[_ -]?out)$/i.test(out.status));
}

export function toolFailed(tool: ToolBlock, exitCode = extractToolExitCode(tool)): boolean {
  if (tool.status === "failed" || toolDenied(tool) || exitCode) return true;
  const out = record(tool.rawOutput);
  return failedOutput(out) || !!editRejection(tool, out) ||
    (out?.result != null && !!mcpCall(tool) && failedOutput(record(out.result)));
}

export type ToolOutcome = "stopped" | "failed" | "completed";

// Denials and cancellations can carry failure metadata too. Callers counting
// live work still distinguish pending calls from successful completion.
export function toolOutcome(tool: ToolBlock): ToolOutcome {
  if (isOmpBash(tool) && !toolDenied(tool)) {
    const bash = shellResult(tool).bash;
    if (bash) return bash.status === "cancelled" ? "stopped" : bash.status === "failed" || bash.exitCode ? "failed" : "completed";
  }
  if (toolDenied(tool) || toolCancelled(tool)) return "stopped";
  return toolFailed(tool) ? "failed" : "completed";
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
  if (toolOutcome(tool) !== "completed" || tool.content.some((part) => part.type !== "content")) return;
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
