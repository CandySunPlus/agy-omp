import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { AcpClient, type AcpClientOptions } from "./client.ts";
import type { AcpSessionUpdate, AcpToolKind, AcpToolStatus } from "./types.ts";

export type SideKind = "btw" | "tan";
export interface SideTurn {
  question: string;
  answer: string;
  status: "running" | "done" | "cancelled" | "failed" | "blocked" | "incomplete";
  startedAt: number;
  endedAt?: number;
  denied?: boolean;
  tools: Map<string, { kind: AcpToolKind; status: AcpToolStatus }>;
}
export interface SideThread {
  id: number;
  kind: SideKind;
  turns: SideTurn[];
  folded?: boolean;
  session?: string;
}

type Worker = Pick<AcpClient, "start" | "authenticate" | "newSession" | "loadSession" | "prompt" | "cancel" | "closeSession" | "stop">;
interface Run {
  client: Worker;
  session?: string;
  turn: SideTurn;
}

function publicText(text: string): string {
  const clean = text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
  return redactSecretsInText(clean, detectSecretsInText(clean));
}

/** Never fork the parent: an ACP fork also inherits private tool output and hidden context. */
export class SideTurns {
  readonly threads = new Map<number, SideThread>();
  focused?: number;
  history?: SideKind;
  private next = 0;
  private readonly runs = new Map<number, Run>();

  constructor(
    private readonly options: Pick<AcpClientOptions, "binary" | "cwd" | "sandbox">,
    private readonly changed: () => void,
    private readonly create: (options: AcpClientOptions) => Worker = options => new AcpClient(options),
  ) {}

  start(kind: SideKind, question: string, parent: string): SideThread {
    const thread: SideThread = { id: ++this.next, kind, turns: [] };
    this.threads.set(thread.id, thread);
    this.reply(thread, question, parent);
    return thread;
  }

  reply(thread: SideThread, question: string, parent: string): boolean {
    if (this.threads.get(thread.id) !== thread || this.runs.has(thread.id)) return false;
    const turn: SideTurn = {
      question: publicText(question), answer: "", startedAt: Date.now(), status: "running", tools: new Map(),
    };
    this.history = undefined;
    thread.folded = false;
    thread.turns.push(turn);
    const client = this.create({
      cwd: this.options.cwd, binary: this.options.binary, sandbox: this.options.sandbox,
      disableClientFs: true,
      onPermissionRequest: async params => {
        if (turn.status === "running" && params.sessionId === run.session) {
          turn.denied = true;
          this.changed();
        }
        return { outcome: "cancelled" };
      },
      onSessionUpdate: (sid, update) => {
        if (turn.status === "running" && sid === run.session) this.update(thread, run, update);
      },
    });
    const run: Run = { client, turn };
    this.runs.set(thread.id, run);
    this.changed();
    void this.execute(thread, run, parent);
    return true;
  }

  private update(thread: SideThread, run: Run, update: AcpSessionUpdate): void {
    const turn = run.turn;
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      turn.answer += update.content.text ?? "";
    } else if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      if (thread.kind === "btw") {
        this.cancel(thread, "blocked");
        return;
      }
      // Titles, arguments and results may contain credentials or private reasoning.
      const prior = turn.tools.get(update.toolCallId);
      const kind = update.kind ?? prior?.kind ?? "other";
      if (kind === "think") return;
      turn.tools.set(update.toolCallId, { kind, status: update.status ?? prior?.status ?? "pending" });
    } else return;
    this.changed();
  }

  private async execute(thread: SideThread, run: Run, parent: string): Promise<void> {
    const { turn, client } = run;
    const active = () => this.runs.get(thread.id) === run;
    let status: SideTurn["status"] = "failed";
    try {
      const { agentCapabilities: caps } = await client.start();
      if (!active()) return;
      await client.authenticate();
      if (!active()) return;
      const resume = caps?.loadSession && thread.session !== parent ? thread.session : undefined;
      const { sessionId } = resume
        ? await client.loadSession(resume, this.options.cwd)
        : await client.newSession(this.options.cwd);
      if (!active() || !sessionId || sessionId === parent || (resume && sessionId !== resume)) return;
      for (const other of this.threads.values()) {
        if (other !== thread && other.session === sessionId) return;
      }
      thread.session = run.session = sessionId;
      const instruction = thread.kind === "btw"
        ? "Answer this independent question conversationally. Do not use tools, inspect the workspace or change files."
        : "Work independently on this task. Do not access credentials, request elevated permissions or interfere with other work. Report the result.";
      // On agents without load, carry only the previous public exchange from this thread.
      const previous = !resume && thread.turns.at(-2);
      const context = previous && previous.status === "done"
        ? `\nPrevious side exchange:\n${previous.question.slice(0, 1500)}\n${previous.answer.slice(-3000)}\n` : "";
      const result = await client.prompt(sessionId, [{ type: "text", text: `${instruction}\n${context}\n${turn.question}` }]);
      if (!active()) return;
      status = result.stopReason === "cancelled" ? "cancelled" : result.stopReason === "refusal" ? "blocked"
        : result.stopReason !== "end_turn" ? "incomplete" : turn.answer.trim() ? "done" : "failed";
      const deadline = Promise.withResolvers<void>();
      const timer = setTimeout(() => deadline.resolve(), 1500);
      try {
        await Promise.race([client.closeSession(sessionId), deadline.promise]);
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Do not surface raw transport errors, which may include prompts or account details.
      status = "failed";
    } finally {
      if (active()) this.finish(thread, run, status);
    }
  }

  private finish(thread: SideThread, run: Run, status: SideTurn["status"]): void {
    this.runs.delete(thread.id);
    run.turn.status = status;
    run.turn.endedAt = Date.now();
    run.turn.answer = publicText(run.turn.answer);
    run.client.stop();
    this.changed();
  }

  cancel(thread: SideThread, status: "cancelled" | "blocked" = "cancelled"): void {
    const run = this.runs.get(thread.id);
    if (!run) return;
    if (run.session) {
      run.client.cancel(run.session);
      void run.client.closeSession(run.session);
      thread.session = undefined;
    }
    this.finish(thread, run, status);
  }

  reset(): void {
    for (const thread of this.threads.values()) this.cancel(thread);
    this.threads.clear();
    this.focused = undefined;
    this.history = undefined;
  }
}

export function visibleSideAnswer(turn: SideTurn): string {
  return turn.status === "running" ? publicText(turn.answer) : turn.answer;
}
