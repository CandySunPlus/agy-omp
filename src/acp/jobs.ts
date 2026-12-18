import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { shellText } from "../ui/shell.ts";
import { record } from "../ui/tool-input.ts";
import type { ToolBlock } from "../ui/transcript.ts";

export interface ShellJob {
  /** Stable ACP call reference; a command/task handle may arrive later. */
  id: string;
  commandId?: string;
  command?: string;
  intent?: string;
  cwd?: string;
  pid?: number;
  status: "running" | "completed" | "failed" | "cancelled";
  startedAt: number;
  endedAt?: number;
  exitCode?: number;
  output: string;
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

function resultText(tool: ToolBlock, raw: Record<string, unknown> | undefined): string {
  const output = raw?.output ?? raw?.Output ?? raw?.stdout ?? (typeof tool.rawOutput === "string" ? tool.rawOutput : undefined);
  if (typeof output === "string") return output;
  const parts: string[] = [];
  for (const part of tool.content) {
    if (part.type === "content" && part.content.type === "text" && part.content.text) parts.push(part.content.text);
  }
  return parts.join("\n");
}

// Only parse agent envelopes at the beginning, never status-like lines printed by a program.
const exited = /^(?:Duration: [^\r\n]+\r?\n)?Command exited with code (-?\d+)\.\r?\n\r?\nCommand output:\r?\n/;
const launched = /^(?:Background command ID|Command ID):\s*([^\s]+)(?:\r?\n|$)/i;
const progress = /^(?:Command status|Status):\s*(RUNNING|IN_PROGRESS|DONE|COMPLETED|FAILED|CANCELLED|TERMINATED)\.?\s*(?:\r?\n|$)/i;

/** Session-local, passive observer. The agy ACP server has no per-command cancel or polling RPC. */
export class ShellJobs {
  readonly live: ShellJob[] = [];
  private readonly recent: ShellJob[] = [];
  private readonly byCall = new Map<string, ShellJob>();
  private readonly byCommand = new Map<string, ShellJob>();
  private readonly pending = new Map<string, NodeJS.Timeout>();

  constructor(private readonly render: () => void) {}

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

  observe(tool: ToolBlock, now: number, liveTurn: boolean): void {
    const start = tool.name === "run_command";
    if (!start && tool.name !== "command_status" && tool.name !== "send_command_input" && tool.name !== "manage_task") return;
    const call = tool.toolCallId;
    const input = record(tool.rawInput);
    const raw = record(tool.rawOutput);
    const target = handle(input);
    let job = start ? this.byCall.get(call) : target ? this.byCommand.get(target) : undefined;
    if (job && job.status !== "running") return;
    if (!start && (!job || tool.status === "failed" || tool.status === "cancelled" || tool.status === "pending")) return;
    const timer = this.pending.get(call);
    if (timer) {
      clearTimeout(timer);
      this.pending.delete(call);
    }
    if (tool.status === "pending" || (!job && !liveTurn && !timer)) return;
    if (start && !job && input?.WaitMsBeforeAsync === undefined && input?.Blocking !== false &&
        !handle(raw) && (tool.status !== "completed" || raw?.exit_code != null)) return;
    const text = resultText(tool, raw);
    const final = exited.exec(text);
    const launch = start && !final ? launched.exec(text) : null;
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
        if (tool.status !== "in_progress" && !final) return;
      }
      job = {
        id: call, status: "running", startedAt: tool.startedAt, output: "", tail: "",
        command: clean(input?.CommandLine ?? input?.command), intent: clean(tool.intent ?? input?.toolSummary),
        cwd: clean(input?.Cwd ?? input?.cwd ?? raw?.cwd),
      };
      this.byCall.set(call, job);
      const before = this.live.findIndex(entry => entry.startedAt > tool.startedAt);
      if (before < 0) this.live.push(job);
      else this.live.splice(before, 0, job);
    }
    if (start && commandId && !job.commandId) {
      if (this.byCommand.has(commandId)) return;
      job.commandId = commandId;
      this.byCommand.set(commandId, job);
    } else if (start && job.commandId && !final) {
      // A replayed launch acknowledgement must not overwrite a later poll.
      return;
    }
    if (typeof raw?.pid === "number") job.pid = raw.pid;
    const update = !start && !final ? progress.exec(text) : null;
    let output = text.slice(final?.[0].length ?? launch?.[0].length ?? update?.[0].length ?? 0).trimEnd();
    if (launch || update) output = output.replace(/^(?:Command output|Output):\r?\n/, "");
    if (typeof raw?.stderr === "string") {
      const stderr = raw.stderr.trimEnd();
      if (!output.endsWith(stderr)) output = output ? `${output}\n${stderr}` : stderr;
    }
    if (output) {
      // ACP sends a replacement snapshot, including when both content and rawOutput are present.
      const display = clean(output)?.trimEnd() ?? "";
      job.output = display.length > 24000 ? `…\n${display.slice(-24000).replace(/^[\udc00-\udfff]/, "")}` : display;
      job.tail = job.output.slice(job.output.lastIndexOf("\n") + 1).trim().slice(0, 240);
    }
    // A successful launch acknowledges dispatch, not process exit. Similarly,
    // returning from a status query or sending input does not finish the job.
    if (start && !final && tool.status !== "failed" && tool.status !== "cancelled" &&
        (job.commandId || tool.status !== "completed")) return;
    const state = String(raw?.command_status ?? raw?.task_status ?? raw?.status ?? raw?.Status ?? update?.[1] ?? "").toLowerCase();
    if (!final && (state === "running" || state === "in_progress")) return;
    const code = final ? Number(final[1]) : raw?.exit_code ?? raw?.exitCode ?? raw?.ExitCode;
    if (typeof code === "number" && Number.isInteger(code)) job.exitCode = code;
    if (state === "cancelled" || state === "canceled" || state === "terminated" || tool.status === "cancelled") job.status = "cancelled";
    else if (job.exitCode !== undefined) job.status = job.exitCode === 0 ? "completed" : "failed";
    else if (state === "failed" || tool.status === "failed") job.status = "failed";
    else if (state === "done" || state === "completed" || state === "exited") job.status = "completed";
    else return;
    job.endedAt = now;
    this.live.splice(this.live.indexOf(job), 1);
    this.recent.unshift(job);
    if (this.recent.length > 32) {
      const removed = this.recent.pop()!;
      this.byCall.delete(removed.id);
      if (removed.commandId) this.byCommand.delete(removed.commandId);
    }
  }
}
