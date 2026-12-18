import type { SubagentView } from "../acp/subagents.ts";

/** Per-session UI only. References are tool call IDs, never ACP session addresses. */
export interface FleetState {
  peek?: string;
  thread?: string;
  to?: string;
  sending?: string;
  canAddress?: boolean;
  canTape?: boolean;
  reveal: number;
  focus: number;
  dismissed: Set<string>;
  seen: Set<string>;
}

export function createFleet(): FleetState {
  return { reveal: 0, focus: 0, dismissed: new Set(), seen: new Set() };
}

export function fleetLive(agent: SubagentView): boolean {
  return agent.state === "running" || agent.state === "delegated";
}

export function fleetAddressable(fleet: FleetState | undefined, agent: SubagentView): boolean {
  return !!fleet?.canAddress && !fleet.sending && !!agent.conversationId &&
    (agent.state === "idle" || agent.state === "reported");
}

export function fleetStatus(agent: SubagentView) {
  switch (agent.state) {
    case "delegated": return "queued";
    case "reported":
    case "idle": return "done";
    default: return agent.state;
  }
}

const urgency = { failed: 0, running: 1, queued: 2, done: 3, stopped: 4 };

export function fleetOrder(a: SubagentView, b: SubagentView): number {
  return urgency[fleetStatus(a)] - urgency[fleetStatus(b)] || (b.startedAt ?? 0) - (a.startedAt ?? 0);
}
