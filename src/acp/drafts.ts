import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type DraftFile, type DraftKind, MAX_DRAFT_FILES } from "../tools/draft-contract.ts";
import { prepareDraft } from "../tools/draft-files.ts";
import type { ToolBlock } from "../ui/transcript.ts";
import { DRAFT_TICKET_PATTERN, DraftStream, type DraftView, isDraftTicket, newDraftTicket } from "./draft-stream.ts";

export interface DraftHost {
  approve(tool: ToolBlock, signal: AbortSignal): Promise<boolean>;
  dismiss?(id: string): void;
  discardPreview?(remainingText: string): void;
}

export function draftKind(name: string): DraftKind | undefined {
  if (name === "mcp_omp_omp_write") return "write";
  if (name === "mcp_omp_omp_edit") return "edit";
}

export function draftDefinition(kind: DraftKind) {
  const paths = { type: "array", items: { type: "string", minLength: 1 }, maxItems: MAX_DRAFT_FILES, uniqueItems: true };
  const operation = kind === "write"
    ? "Create new files from streamed WRITE frames; never overwrite."
    : "Stream one EDIT frame per existing file. Copy a minimal unique whole-line block literally. Only EDIT takes a path, never WITH or END. On failure stop and report; no retries or replanning.";
  return {
    name: `omp_${kind}` as const,
    description: `${operation} Submit the current ticket and ordered paths for one batch approval (automatic in YOLO). Outside the workspace use local absolute or ~/ paths.`,
    inputSchema: {
      type: "object", required: ["ticket", "paths"], additionalProperties: false,
      properties: {
        ticket: { type: "string", pattern: DRAFT_TICKET_PATTERN },
        paths: { ...paths, minItems: 1, description: "Exact frame paths in order: workspace-relative, local absolute or ~/ paths." },
        ...(kind === "write" ? {
          crlf: { ...paths, description: "Subset of paths to save with CRLF line endings." },
          noFinalNewline: { ...paths, description: "Subset of paths for which no final newline should be appended." },
        } : {}),
      },
    },
  };
}

function pathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_DRAFT_FILES && new Set(value).size === value.length &&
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
  if (!isDraftTicket(ticket) || !pathList(paths) || !paths.length ||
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

const guard = ". Do not retry via another tool.";
const editGuard = ". Ticket spent. Stop and report; do not retry, replan or switch tools.";
const stale = "Draft ticket is invalid, expired or already used" + guard;
const missing = "No active draft for this submission" + guard;
const changed = "Draft call or arguments changed" + guard;
const interrupted = "Another tool interrupted the draft" + guard;
const cancelled = "Draft cancelled" + guard;
const denied = "File changes not approved" + guard;
const disabled = "Draft tool disabled" + guard;
const ended = "Draft tool call already ended" + guard;
const duplicate = "Draft approval already requested" + guard;

function malformed(raw: unknown): string {
  return raw && typeof raw === "object" && "ticket" in raw && isDraftTicket(raw.ticket)
    ? "Invalid draft arguments or path list" + guard : stale;
}

// Only fixed diagnostics may cross the workspace boundary. In particular,
// edit errors include the submitted path, which can itself contain a ticket.
function failure(error: unknown): string {
  const message = error instanceof Error && !("code" in error) ? error.message : "";
  if (message.startsWith("No matching whole-line block in ")) return "No matching whole-line block for the old text" + editGuard;
  if (message.startsWith("Multiple matches in ")) return "Multiple matches for the old text" + editGuard;
  if (message.startsWith("Edit makes no change in ")) return "Edit makes no change" + guard;
  if (message.startsWith("Mixed or unsupported line endings in ")) return "Mixed or unsupported line endings" + guard;
  if (message.startsWith("Draft source exceeds ")) return "Draft source exceeds the size limit" + guard;
  switch (message) {
    case "Draft path not permitted":
    case "Conflicting draft paths":
    case "Draft source does not exist":
    case "Draft destination already exists":
    case "Draft edits require regular files without links":
    case "Cannot edit a file with special permissions":
    case "Draft source must be valid UTF-8":
    case "Draft source is not plain text":
    case "Cannot load safe draft file operations":
    case "Safe draft operations unavailable on this platform":
    case "Cannot safely publish drafts: destination volume lacks verified exclusive rename support":
    case "Expected a draft directory, not a link or file":
    case "Cannot create draft directory":
    case "Cannot secure draft directory":
    case "Draft file unavailable":
    case "Draft directory changed":
    case "Draft workspace changed":
    case "Draft file changed or was replaced":
    case "Draft file changed while reading":
    case "Draft source changed":
    case "Draft conflict or file move failed":
    case "Draft rollback incomplete; inspect draft files and .omp- backups":
    case "Draft committed but backup cleanup failed; inspect .omp- backups":
      return message + guard;
    default:
      return "Unable to access draft files" + guard;
  }
}

// Only one stream OR one prepared invocation can own the turn's ticket. A failed
// binding consumes the batch too: it must never fall through to local approval.
export class DraftSession {
  private batch?: { ticket: string; stream: DraftStream };
  private pending?: Pending;
  // Diagnostic only: never retain a failed stream, prepared transaction or permission.
  private rejected?: { ticket: string; kind?: DraftKind; request?: Request; reason: string };

  constructor(private readonly cwd: string, private readonly host: DraftHost,
    private readonly enabled: (kind: DraftKind) => boolean) {}

  beginTurn(): string {
    this.cancelTurn();
    this.rejected = undefined;
    const ticket = newDraftTicket();
    this.batch = { ticket, stream: new DraftStream(ticket) };
    return ticket;
  }

  cancelTurn(): void {
    this.revoke(cancelled);
  }

  revokeDisabled(): void {
    const kind = this.pending?.view.kind ?? this.view?.kind;
    if (kind && !this.enabled(kind)) this.revoke(disabled);
  }

  // Unrelated calls before the first frame leave the turn's ticket usable.
  interrupt(): void {
    if (this.pending || this.view) this.revoke(interrupted);
  }

  interruptForTodo(): void {
    if (this.pending) this.revoke(interrupted);
  }

  private revoke(reason: string): void {
    const batch = this.batch;
    const pending = this.pending;
    this.batch = undefined;
    this.pending = undefined;
    if (batch) {
      const { ticket, stream } = batch;
      const tail = stream.flush();
      const kind = stream.view?.kind;
      this.rejected = { ticket, kind, reason };
      if (tail || kind) this.host.discardPreview?.(tail);
    }
    if (pending) {
      const { request, view } = pending;
      this.rejected = { ticket: request.ticket, kind: view.kind, request, reason };
      pending.tool.draft = { ...view, error: reason };
      pending.calling?.abort(reason);
      if (pending.permission) this.host.dismiss?.(pending.id);
    }
  }

  push(text: string): string {
    if (this.pending && text) this.revoke("Unexpected text after draft submission" + guard);
    return this.batch?.stream.push(text) ?? text;
  }

  flush(): string { return this.batch?.stream.flush() ?? ""; }
  get view(): DraftView | undefined { return this.batch?.stream.view; }

  private inactive(kind: DraftKind, request: Request, observed = false): string {
    const rejected = this.rejected;
    const ticket = this.batch?.ticket ?? rejected?.ticket;
    if (ticket && request.ticket !== ticket) return stale;
    if (!rejected) return missing;
    if ((rejected.kind && kind !== rejected.kind) || (rejected.request && !isDeepStrictEqual(request, rejected.request))) {
      return changed;
    }
    // An interruption can precede ACP. Once observed, only that submission matches.
    if (observed && !rejected.request) {
      rejected.kind = kind;
      rejected.request = structuredClone(request);
    }
    return rejected.reason;
  }

  private toolFailure(tool: ToolBlock, kind: DraftKind): string | undefined {
    if (tool.approved === "denied") return denied;
    if (tool.status !== "pending" && tool.status !== "in_progress") return ended;
    if (!tool.toolCallId) return changed;
    if (!this.enabled(kind)) return disabled;
  }

  private invalid(entry: Pending): string | undefined {
    const { tool, id, view, request } = entry;
    if (this.pending !== entry) return entry.calling?.signal.reason ?? cancelled;
    if (tool.toolCallId !== id || tool.draft !== view || draftKind(tool.name) !== view.kind ||
        !isDeepStrictEqual(request, input(view.kind, tool.rawInput))) return changed;
    return this.toolFailure(tool, view.kind);
  }

  observe(tool: ToolBlock, start: boolean): void {
    const kind = draftKind(tool.name);
    const live = tool.status === "pending" || tool.status === "in_progress";
    if (!start) {
      const entry = this.pending;
      if (!entry || (tool !== entry.tool && tool.toolCallId !== entry.id && !live)) return;
      const reason = tool !== entry.tool ? interrupted : this.invalid(entry);
      if (reason) this.revoke(reason);
      return;
    }
    if (!kind) return this.interrupt();

    const batch = this.batch;
    this.batch = undefined;
    const request = input(kind, tool.rawInput);
    if (!batch) {
      if (this.pending) this.revoke(interrupted);
      const error = request ? this.inactive(kind, request, true) : malformed(tool.rawInput);
      tool.draft = { kind, live: false, files: [], error };
      return;
    }
    if (!request || request.ticket !== batch.ticket) {
      const error = request ? stale : malformed(tool.rawInput);
      this.rejected = { ticket: batch.ticket, kind, reason: missing };
      tool.draft = { kind, live: false, files: [], error };
      return;
    }
    // ACP upserts the same mutable ToolBlock. Keep an independent request for either outcome.
    const snapshot = structuredClone(request);
    const error = tool.draft ? changed : this.toolFailure(tool, kind);
    if (error) {
      this.rejected = { ticket: batch.ticket, kind, request: snapshot, reason: error };
      tool.draft = { kind, live: false, files: [], error };
      return;
    }
    try {
      const files = finish(batch.stream, kind, request);
      const prepared = prepareDraft(this.cwd, kind, files);
      for (const file of prepared.files) Object.freeze(file);
      const view = Object.freeze({ kind, files: Object.freeze(prepared.files), live: false, external: prepared.external });
      tool.draft = view;
      this.pending = { tool, id: tool.toolCallId, view, prepared, request: snapshot };
    } catch (cause) {
      const view = batch.stream.view;
      const reason = !view ? missing : view.error ? view.error + (kind === "edit" ? editGuard : guard) : failure(cause);
      // Keep preparation diagnostics local: a failed external edit must not
      // tell the model whether a file exists or a guessed line matched.
      const privateTarget = request.paths.some(path => isAbsolute(path) || path.startsWith("~/"));
      this.rejected = { ticket: batch.ticket, kind, request: snapshot, reason: privateTarget ? denied : reason };
      tool.draft = { kind, live: false, files: view?.files ?? [], error: reason };
    }
  }

  permission(id: string, rawInput: unknown): { allowed?: boolean } | undefined {
    const entry = this.pending;
    if (!entry) {
      if (this.batch) this.revoke(missing);
      return;
    }
    const reason = this.invalid(entry) ?? (entry.permission || entry.calling ? duplicate :
      entry.id !== id || !isDeepStrictEqual(entry.request, input(entry.view.kind, rawInput)) ? changed : undefined);
    if (reason) {
      this.revoke(reason);
      return;
    }
    return entry.permission = {};
  }

  async call(kind: DraftKind, args: Record<string, unknown>, signal: AbortSignal): Promise<{
    paths: string[];
    resolvedPaths?: string[];
    nextTicket: string;
  }> {
    const entry = this.pending;
    const request = input(kind, args);
    if (!entry) {
      const reason = request ? this.inactive(kind, request) : malformed(args);
      if (this.view) this.revoke(reason);
      throw new Error(reason);
    }
    const mismatch = this.invalid(entry) ?? (args.ticket !== entry.request.ticket ? stale :
      kind !== entry.view.kind || !isDeepStrictEqual(entry.request, request) ? changed : undefined);
    if (mismatch) {
      this.revoke(mismatch);
      throw new Error(mismatch);
    }
    if (entry.calling) throw new Error("Draft call already in progress" + guard);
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
    const reason = this.invalid(entry) ?? (stop.aborted ? cancelled : approved !== true ? denied :
      entry.tool.status !== "in_progress" || entry.tool.pendingApproval ? "Draft approval still pending" + guard :
      !isDeepStrictEqual(entry.request, input(kind, args)) ? changed : undefined);
    if (reason) {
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
    const { paths } = entry.request;
    const { files } = entry.view;
    const nextTicket = this.beginTurn();
    for (let i = 0; i < files.length; i++) {
      if (files[i]!.path !== paths[i]) return { paths, resolvedPaths: files.map(file => file.path), nextTicket };
    }
    return { paths, nextTicket };
  }
}
