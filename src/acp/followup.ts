import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import type { AcpClient } from "./client.ts";
import type { SubagentView } from "./subagents.ts";
import type { AcpContentBlock, AcpSessionUpdate } from "./types.ts";

/** One prompt to an idle, verified child. Loading a session also replays its history;
 * none of that replay belongs in the parent's transcript or the new answer. */
export class ChildTurn {
  readonly startedAt = Date.now();
  readonly toolIds = new Set<string>();
  private answer = "";
  private active = false;
  private cancelled = false;

  constructor(
    readonly agent: SubagentView,
    readonly sessionId: string,
    private readonly client: AcpClient,
  ) {}

  observe(update: AcpSessionUpdate): void {
    if (!this.active) return;
    if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
      this.answer += update.content.text;
    }
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    if (this.active) this.client.cancel(this.sessionId);
  }

  async run(cwd: string, blocks: AcpContentBlock[], onStart: () => void): Promise<SubagentView> {
    const agent = this.agent;
    const prior = agent.result;
    let state: SubagentView["state"] = "stopped";
    let result: string | undefined;
    const loaded = await this.client.loadSession(this.sessionId, cwd);
    if (loaded.sessionId !== this.sessionId) throw new Error("ACP loaded a different session");
    try {
      if (!this.cancelled) {
        this.active = true;
        const prompt = this.client.prompt(this.sessionId, blocks);
        onStart();
        const response = await prompt;
        const text = this.answer.trim();
        result = agent.result !== prior ? agent.result : text ? redactSecretsInText(text, detectSecretsInText(text)) : undefined;
        state = response.stopReason === "cancelled" ? "stopped"
          : response.stopReason !== "end_turn" ? "failed" : result ? "reported" : "idle";
      }
    } finally {
      this.active = false;
      await this.client.closeSession(this.sessionId);
    }
    return { ...agent, startedAt: this.startedAt, endedAt: Date.now(), state, result };
  }
}
