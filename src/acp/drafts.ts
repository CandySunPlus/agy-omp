import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { prepareDraft, type DraftFile, type DraftKind } from "../tools/draft-files.ts";
import type { ToolBlock } from "../ui/transcript.ts";
import { DraftStream, type DraftView } from "./draft-stream.ts";

export interface DraftHost {
  approve(tool: ToolBlock, signal: AbortSignal): Promise<boolean>;
  dismiss?(id: string): void;
}

export function draftKind(name: string): DraftKind | undefined {
  if (name === "mcp_omp_omp_write") return "write";
  if (name === "mcp_omp_omp_edit") return "edit";
}

export function draftDefinition(kind: DraftKind) {
  const paths = { type: "array", items: { type: "string", minLength: 1 }, maxItems: 16, uniqueItems: true };
  const operation = kind === "write"
    ? "Create new workspace files only. Stream <<<WRITE TICKET path>>> then literal lines then <<<END TICKET>>>. Nonempty files end in LF by default."
    : "Edit existing workspace files. Stream <<<EDIT TICKET path>>> then unique whole old lines, <<<WITH TICKET>>>, replacement lines, and <<<END TICKET>>>. Empty replacement deletes.";
  return {
    name: `omp_${kind}` as const,
    description: `${operation} Use the current ticket. Put markers on separate lines in assistant text without fences. Stream one frame per path, then immediately call this tool once with paths in order, never the body. Requires approval unless YOLO is active. Use nextTicket for another batch. Never retry a denial or failure via another tool.`,
    inputSchema: {
      type: "object", required: ["ticket", "paths"], additionalProperties: false,
      properties: {
        ticket: { type: "string", pattern: "^[a-f0-9]{12}$" },
        paths: { ...paths, minItems: 1, description: "Exact workspace-relative paths in frame order." },
        ...(kind === "write" ? {
          crlf: { ...paths, description: "Subset of paths to save with CRLF line endings." },
          noFinalNewline: { ...paths, description: "Subset of paths for which no final newline should be appended." },
        } : {}),
      },
    },
  };
}

function pathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 16 && new Set(value).size === value.length &&
    value.every(path => typeof path === "string" && path.length > 0);
}

interface Request {
  ticket: string;
  paths: string[];
  crlf?: string[];
  noFinalNewline?: string[];
}

function input(kind: DraftKind, value: unknown): Request | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { ticket, paths, crlf, noFinalNewline, toolSummary } = value as Record<string, unknown>;
  if (typeof ticket !== "string" || !/^[a-f0-9]{12}$/.test(ticket) || !pathList(paths) || !paths.length ||
      (toolSummary !== undefined && typeof toolSummary !== "string")) return;
  for (const key of Object.keys(value)) {
    if (key !== "ticket" && key !== "paths" && key !== "toolSummary" &&
        !(kind === "write" && (key === "crlf" || key === "noFinalNewline"))) return;
  }
  if (crlf !== undefined && (!pathList(crlf) || !crlf.every(path => paths.includes(path)))) return;
  if (noFinalNewline !== undefined && (!pathList(noFinalNewline) || !noFinalNewline.every(path => paths.includes(path)))) return;
  // agy can add a summary to ACP without forwarding it to MCP. It never selects an operation.
  return { ticket, paths, crlf, noFinalNewline };
}

function finish(stream: DraftStream, kind: DraftKind, request: Request): readonly DraftFile[] {
  const files = stream.finish(kind, request.paths);
  if (kind === "edit") return files;
  return files.map(({ path, after }) => {
    if (after && !request.noFinalNewline?.includes(path)) after += "\n";
    return { path, after, eol: request.crlf?.includes(path) ? "crlf" : "lf", finalNewline: after.endsWith("\n") };
  });
}

// History is display-only: neither consult today's filesystem nor touch a live session.
export function replayDraft(tool: ToolBlock, text: string): string {
  const kind = draftKind(tool.name);
  if (!kind) return text;
  const request = input(kind, tool.rawInput);
  if (!request) return text;
  try {
    const stream = new DraftStream(request.ticket);
    const prose = stream.push(text);
    tool.draft = { kind, live: false, files: finish(stream, kind, request) };
    return prose;
  } catch {
    return text;
  }
}

interface Pending {
  id: string;
  tool: ToolBlock;
  view: DraftView;
  request: Request;
  prepared: { commit(signal: AbortSignal): void };
  permission?: { allowed?: boolean };
  calling?: AbortController;
}

const invalid = "Draft call changed or is no longer active. Do not retry via another tool.";
const denied = "Workspace changes not approved. Do not retry via another tool.";

function failure(error: unknown): string {
  return error instanceof Error && !("code" in error) ? error.message : "Unable to access workspace files.";
}

// Only one stream OR one prepared invocation can own the turn's ticket. A failed
// binding consumes the batch too: it must never fall through to local approval.
export class DraftSession {
  private batch?: { ticket: string; stream: DraftStream };
  private pending?: Pending;

  constructor(private readonly cwd: string, private readonly host: DraftHost,
    private readonly enabled: (kind: DraftKind) => boolean) {}

  beginTurn(): string {
    this.cancelTurn();
    const ticket = randomBytes(6).toString("hex");
    this.batch = { ticket, stream: new DraftStream(ticket) };
    return ticket;
  }

  cancelTurn(): void {
    this.revoke("Draft cancelled.");
  }

  private revoke(error: string): void {
    const pending = this.pending;
    this.batch = undefined;
    this.pending = undefined;
    if (pending) {
      pending.tool.draft = { ...pending.view, error };
      pending.calling?.abort();
      if (pending.permission) this.host.dismiss?.(pending.id);
    }
  }

  push(text: string): string {
    if (this.pending && text) this.revoke(invalid);
    return this.batch?.stream.push(text) ?? text;
  }

  flush(): string { return this.batch?.stream.flush() ?? ""; }
  get view(): DraftView | undefined { return this.batch?.stream.view; }
  get activeKind(): DraftKind | undefined { return this.pending?.view.kind ?? this.view?.kind; }

  private active(entry: Pending): boolean {
    const { tool, id, view, request } = entry;
    return this.pending === entry && tool.toolCallId === id && tool.draft === view && draftKind(tool.name) === view.kind &&
      (tool.status === "pending" || tool.status === "in_progress") && tool.approved !== "denied" &&
      this.enabled(view.kind) && isDeepStrictEqual(request, input(view.kind, tool.rawInput));
  }

  observe(tool: ToolBlock, start: boolean): void {
    const kind = draftKind(tool.name);
    const live = tool.status === "pending" || tool.status === "in_progress";
    if (!start) {
      const entry = this.pending;
      if (!entry || (tool !== entry.tool && tool.toolCallId !== entry.id && !live)) return;
      if (tool !== entry.tool || !this.active(entry)) this.revoke(invalid);
      return;
    }
    if (!kind) {
      if (this.pending || this.view) this.revoke("Another tool interrupted the draft.");
      return;
    }

    const batch = this.batch;
    this.batch = undefined;
    const request = input(kind, tool.rawInput);
    if (!batch || !live || !tool.toolCallId || tool.draft || tool.approved === "denied" ||
        !this.enabled(kind) || !request || request.ticket !== batch.ticket) {
      this.revoke(invalid);
      tool.draft = { kind, live: false, files: [], error: invalid };
      return;
    }
    try {
      const files = finish(batch.stream, kind, request);
      const prepared = prepareDraft(this.cwd, kind, files);
      for (const file of prepared.files) Object.freeze(file);
      const view = Object.freeze({ kind, files: Object.freeze(prepared.files), live: false });
      tool.draft = view;
      // ACP upserts the same mutable ToolBlock; snapshot its lists before asking the user.
      this.pending = { tool, id: tool.toolCallId, view, prepared, request: structuredClone(request) };
    } catch (error) {
      tool.draft = { kind, live: false, files: batch.stream.view?.files ?? [], error: failure(error) };
    }
  }

  permission(id: string, rawInput: unknown): { allowed?: boolean } | undefined {
    const entry = this.pending;
    if (!entry || entry.id !== id || entry.permission || entry.calling || !this.active(entry) ||
        !isDeepStrictEqual(entry.request, input(entry.view.kind, rawInput))) {
      this.revoke(invalid);
      return;
    }
    return entry.permission = {};
  }

  async call(kind: DraftKind, args: Record<string, unknown>, signal: AbortSignal): Promise<{ paths: string[]; nextTicket: string }> {
    const entry = this.pending;
    if (!entry || kind !== entry.view.kind || !this.active(entry) || !isDeepStrictEqual(entry.request, input(kind, args))) {
      if (entry || this.view) this.revoke(invalid);
      throw new Error(invalid);
    }
    if (entry.calling) throw new Error(invalid);
    entry.calling = new AbortController();
    const stop = AbortSignal.any([signal, entry.calling.signal]);
    let approved = entry.permission?.allowed;
    if (!entry.permission && !stop.aborted) {
      try {
        approved = await this.host.approve(entry.tool, stop);
      } catch {
        approved = false;
      }
    }
    if (approved !== true || stop.aborted || !this.active(entry) || entry.tool.status !== "in_progress" ||
        entry.tool.pendingApproval || !isDeepStrictEqual(entry.request, input(kind, args))) {
      const reason = approved === true ? invalid : denied;
      // An old dialog can resolve after a new turn has already started.
      if (this.pending === entry) this.revoke(reason);
      throw new Error(reason);
    }
    try {
      entry.prepared.commit(stop);
    } catch (error) {
      const reason = failure(error);
      this.revoke(reason);
      throw new Error(reason);
    }
    this.pending = undefined;
    return { paths: entry.request.paths, nextTicket: this.beginTurn() };
  }
}
