import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { isOmpBash, type ShellResult, shellResult, shellText } from "../ui/shell.ts";
import { record } from "../ui/tool-input.ts";
import type { ToolBlock } from "../ui/transcript.ts";

export interface ShellJob {
  /** Stable ACP call reference; a command/task handle may arrive later. */
  id: string;
  commandId?: string;
  /** Distinguishes local launches even if a later session reuses the ACP call id. */
  localRun?: number;
  stopping?: boolean;
  truncated?: boolean;
  command?: string;
  intent?: string;
  cwd?: string;
  pid?: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  /** The launching tool call is still open, rather than merely reporting a dispatch. */
  holds?: boolean;
  startedAt: number;
  endedAt?: number;
  exitCode?: number;
  output: string;
  outputModified?: number;
  stdout?: string;
  stderr?: string;
  tail: string;
}

function clean(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  const text = shellText(value);
  return redactSecretsInText(text, detectSecretsInText(text));
}

function handle(data: Record<string, unknown> | undefined): string | undefined {
  const id = data?.CommandId ?? data?.command_id ?? data?.commandId ?? data?.TaskId ?? data?.task_id ?? data?.taskId;
  if (typeof id === "string" && id && !/[\s\x00-\x1f]/.test(id)) return id;
}

// Only parse agent envelopes at the beginning, never status-like lines printed by a program.
const launched = /^(?:Background command ID|Command ID):\s*([^\s]+)(?:\r?\n|$)/i;
const progress = /^(?:Command status|Status):[ \t]*(QUEUED|RUNNING|IN_PROGRESS|DONE|COMPLETED|FAILED|CANCELLED|TERMINATED)\.?[ \t]*(?:\r?\n|$)/i;

function logText(value: string): string {
  const display = clean(value)?.trimEnd() ?? "";
  return display.length > 24000 ? `…\n${display.slice(-24000).replace(/^[\udc00-\udfff]/, "")}` : display;
}

function setOutput(job: ShellJob, output: string, now: number): void {
  const display = logText(output);
  if (display === job.output) return;
  job.outputModified = now;
  job.output = display;
  job.tail = display.slice(display.lastIndexOf("\n") + 1).trim().slice(0, 240);
}

function waitSnapshot(job: ShellJob, tool: ToolBlock, now: number): ShellJob {
  if (tool.status === "in_progress" || job.endedAt !== undefined) return job;
  // A later poll must not change an earlier wait's result or restart its clock.
  return { ...job, endedAt: tool.endedAt ?? now };
}

/** Native ACP commands are passive observations. Only local launches can be stopped. */
export class ShellJobs {
  readonly live: ShellJob[] = [];
  private readonly recent: ShellJob[] = [];
  private readonly byCall = new Map<string, ShellJob>();
  private readonly byCommand = new Map<string, ShellJob>();
  private readonly pending = new Map<string, NodeJS.Timeout>();

  private nextRun = 0;

  constructor(private readonly render: () => void, private readonly stopLocal?: (id: string) => void) {}

  canStop(job: ShellJob): boolean {
    return !!this.stopLocal && job.localRun !== undefined && job.status === "running" &&
      !job.stopping && this.byCall.get(job.id) === job;
  }

  stop(job: ShellJob): boolean {
    if (!this.canStop(job)) return false;
    // Only the runtime can confirm how the process actually ended.
    job.stopping = true;
    this.stopLocal!(job.id);
    return true;
  }

  get(id: string): ShellJob | undefined {
    return this.byCall.get(id);
  }

  list(): readonly ShellJob[] {
    return this.live.length && this.recent.length ? this.live.concat(this.recent) : this.live.length ? this.live : this.recent;
  }

  reset(): void {
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    this.byCall.clear();
    this.byCommand.clear();
    this.live.length = this.recent.length = 0;
  }

  private register(job: ShellJob): void {
    this.byCall.set(job.id, job);
    const before = this.live.findIndex(entry => entry.startedAt > job.startedAt);
    if (before < 0) this.live.push(job);
    else this.live.splice(before, 0, job);
  }

  private observeLocal(tool: ToolBlock, now: number, liveTurn: boolean): void {
    // Only direct process snapshots, never a page or a replayed text receipt, own controls.
    if (tool.pendingApproval || tool.approved === "denied") return;
    const snapshot = shellResult(tool).bash;
    if (!snapshot || snapshot !== tool.rawOutput) return;
    const id = tool.toolCallId;
    let job = this.byCall.get(id);
    if (!job) {
      const input = record(tool.rawInput);
      if (!liveTurn || (input?.background !== true && !snapshot.jobId)) return;
      job = {
        id, localRun: ++this.nextRun, status: "running", startedAt: now - snapshot.elapsedMs, output: "", tail: "",
        command: clean(input?.command), intent: clean(tool.intent ?? input?.toolSummary),
      };
      this.register(job);
    } else if (job.localRun === undefined || job.endedAt !== undefined) return;
    // The MCP job id is a display label, never an ACP poll/terminate handle.
    job.commandId ??= snapshot.jobId;
    job.pid ??= snapshot.pid;
    job.truncated = snapshot.truncated;
    setOutput(job, snapshot.output, now);
    if (snapshot.status === "running") return;
    job.status = snapshot.status === "completed" && snapshot.exitCode ? "failed" : snapshot.status;
    job.exitCode = snapshot.exitCode;
    delete job.stopping;
    this.finish(job, job.startedAt + snapshot.elapsedMs);
  }

  observe(tool: ToolBlock, now: number, liveTurn: boolean): void {
    if (isOmpBash(tool)) return this.observeLocal(tool, now, liveTurn);
    const start = tool.name === "run_command";
    if (!start && tool.name !== "command_status" && tool.name !== "send_command_input" && tool.name !== "manage_task") return;
    const call = tool.toolCallId;
    const input = record(tool.rawInput);
    const raw = record(tool.rawOutput);
    const target = handle(input);
    const wait = tool.name === "command_status" || (tool.name === "manage_task" &&
      /^(status|wait|list)$/i.test(String(input?.Action ?? input?.action)));
    if (tool.jobWait) delete tool.jobWait;
    if (!start && (tool.status === "failed" || tool.status === "cancelled" || tool.status === "pending")) return;
    // A batch report is a wait only when every entry names an observed command.
    // Never replace an unrelated task result with this session's jobs.
    const batch = raw?.jobs ?? raw?.tasks;
    if (wait && Array.isArray(batch) && batch.length) {
      const entries = new Map<ShellJob, Record<string, unknown>>();
      for (const item of batch) {
        const data = record(item);
        const key = handle(data);
        const entry = key && this.byCommand.get(key);
        if (!data || !entry || entries.has(entry)) return;
        entries.set(entry, data);
      }
      const snapshots: ShellJob[] = [];
      for (const [entry, data] of entries) {
        if (entry.endedAt === undefined) this.update(entry, tool, now, false, data, shellResult(undefined, data));
        snapshots.push(waitSnapshot(entry, tool, now));
      }
      tool.jobWait = snapshots;
      return;
    }
    let job = start ? this.byCall.get(call) : target ? this.byCommand.get(target) : undefined;
    if (job?.localRun !== undefined || (!start && !job)) return;
    if (job?.endedAt !== undefined) {
      if (wait && (!handle(raw) || handle(raw) === target)) tool.jobWait = [job];
      return;
    }
    const timer = this.pending.get(call);
    if (timer) {
      clearTimeout(timer);
      this.pending.delete(call);
    }
    if (tool.status === "pending" || (!job && !liveTurn && !timer)) return;
    if (start && !job && input?.WaitMsBeforeAsync === undefined && input?.Blocking !== false &&
        !handle(raw) && (tool.status !== "completed" || raw?.exit_code != null)) return;
    const result = shellResult(tool, raw);
    const launch = start && !result.exited ? launched.exec(result.text) : null;
    const commandId = handle(raw) ?? launch?.[1];
    if (!start && commandId && target !== commandId) return;
    if (!job) {
      if (!start || tool.status === "failed" || tool.status === "cancelled") return;
      if (commandId && this.byCommand.has(commandId)) return;
      // Current agy keeps the original ACP call open while its async task runs;
      // no TaskId is exposed. Never associate an unrelated manage_task by order.
      if (!commandId) {
        const wait = input?.WaitMsBeforeAsync;
        if (input?.Blocking === true || (typeof wait !== "number" && input?.Blocking !== false)) return;
        const delay = typeof wait === "number" ? wait : 0;
        const remaining = tool.startedAt + delay - now;
        if (remaining > 0) {
          if (tool.status !== "in_progress" || remaining > 2_147_483_647) return;
          this.pending.set(call, setTimeout(() => {
            this.pending.delete(call);
            if (tool.status !== "in_progress") return;
            this.observe(tool, Date.now(), true);
            this.render();
          }, remaining));
          return;
        }
        if (tool.status !== "in_progress" && !result.exited) return;
      }
      job = {
        id: call, status: "running", startedAt: tool.startedAt, output: "", tail: "",
        command: clean(input?.CommandLine ?? input?.command), intent: clean(tool.intent ?? input?.toolSummary),
        cwd: clean(input?.Cwd ?? input?.cwd ?? raw?.cwd),
      };
      this.register(job);
    }
    const held = job.holds;
    if (start) job.holds = tool.status === "in_progress";
    if (start && commandId && !job.commandId) {
      if (this.byCommand.has(commandId)) return;
      job.commandId = commandId;
      this.byCommand.set(commandId, job);
    } else if (start && job.commandId && !held && !result.exited && tool.status === "completed") {
      // A replayed launch acknowledgement must not overwrite a later poll.
      return;
    }
    this.update(job, tool, now, start, raw, result, launch);
    if (wait) tool.jobWait = [waitSnapshot(job, tool, now)];
  }

  private update(job: ShellJob, tool: ToolBlock, now: number, start: boolean,
    raw: Record<string, unknown> | undefined, result: ShellResult, launch?: RegExpExecArray | null): void {
    if (typeof raw?.pid === "number") job.pid = raw.pid;
    const update = !start && !result.exited ? progress.exec(result.text) : null;
    let output = result.text.slice(launch?.[0].length ?? update?.[0].length ?? 0).trimEnd();
    if (launch || update) output = output.replace(/^(?:Command output|Output):\r?\n/, "");
    if (typeof raw?.stdout === "string") job.stdout = logText(raw.stdout);
    if (typeof raw?.stderr === "string") {
      job.stderr = logText(raw.stderr);
      const stderr = raw.stderr.trimEnd();
      if (stderr && !output.endsWith(stderr)) output = output ? `${output}\n${stderr}` : stderr;
    }
    if (output) setOutput(job, output, now);
    // A successful launch acknowledges dispatch, not process exit. Similarly,
    // returning from a status query or sending input does not finish the job.
    const state = String(raw?.command_status ?? raw?.task_status ?? raw?.status ?? raw?.Status ?? update?.[1] ?? "").toLowerCase();
    if (!result.exited && tool.status !== "failed" && tool.status !== "cancelled") {
      if (state === "queued" || raw?.queued === true) {
        job.status = "queued";
        return;
      }
      if (state === "running" || state === "in_progress") {
        job.status = "running";
        return;
      }
      if (!state && raw?.queued === false) job.status = "running";
      if (start && !state && (job.commandId || tool.status !== "completed")) return;
    }
    if (result.exitCode !== undefined) job.exitCode = result.exitCode;
    if (state === "cancelled" || state === "canceled" || state === "terminated" || tool.status === "cancelled") job.status = "cancelled";
    else if (state === "failed" || tool.status === "failed") job.status = "failed";
    else if (job.exitCode !== undefined) job.status = job.exitCode === 0 ? "completed" : "failed";
    else if (state === "done" || state === "completed" || state === "exited") job.status = "completed";
    else return;
    this.finish(job, now);
  }

  private finish(job: ShellJob, now: number): void {
    job.endedAt = now;
    this.live.splice(this.live.indexOf(job), 1);
    this.recent.unshift(job);
    if (this.recent.length > 32) {
      const removed = this.recent.pop()!;
      this.byCall.delete(removed.id);
      if (removed.commandId && removed.localRun === undefined) this.byCommand.delete(removed.commandId);
    }
  }
}
