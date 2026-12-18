import type { SubagentView } from "../acp/subagents.ts";
import { fleetLive } from "./fleet.ts";
import { taskBatchEnd } from "./task-batch.ts";
import type { TranscriptItem } from "./transcript.ts";

type Receipt = Extract<TranscriptItem, { kind: "receipt" }>;

/** Display-only records. Never append these to the ACP prompt or split streamed Markdown. */
export class FleetHistory {
  private readonly replay = new Set<string>();
  private readonly receipts = new Map<string, Receipt>();

  replaying(id: string): void {
    this.replay.add(id);
  }

  update(items: TranscriptItem[], agents: readonly SubagentView[], nextId: () => string): void {
    for (const agent of agents) {
      if (fleetLive(agent)) continue;
      const previous = this.receipts.get(agent.id);
      if (previous) {
        // A report may land just after the idle summary. Keep one receipt.
        if (previous.agent.state === "idle" && agent.state === "reported") {
          previous.agent = { ...agent };
        }
        continue;
      }
      let root = agent;
      while (root.parentId) {
        const parent = agents.find(a => a.id === root.parentId);
        if (!parent) break;
        root = parent;
      }
      const receipt: Receipt = {
        id: nextId(), kind: "receipt", at: agent.endedAt ?? Date.now(), agent: { ...agent },
      };
      this.receipts.set(agent.id, receipt);
      let index = items.length;
      if (this.replay.has(root.id)) {
        // ACP replays all the prompts before the asynchronous local records arrive.
        const call = items.findIndex(item => item.kind === "tool" && item.data.toolCallId === root.id);
        if (call !== -1) {
          // Keep the same task batch intact when receipts arrive out of order.
          index = taskBatchEnd(items, call);
          while (items[index]?.kind === "receipt" && items[index]!.at <= receipt.at) index++;
        }
      } else {
        const last = items.at(-1);
        if ((last?.kind === "reply" && last.live) || (last?.kind === "thought" && last.data.live)) index--;
      }
      items.splice(index, 0, receipt);
    }
  }
}
