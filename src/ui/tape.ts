import type { SubagentView } from "../acp/subagents.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { formatDuration } from "./composer.ts";
import { fleetLive, fleetOrder, fleetStatus } from "./fleet.ts";

/** Tern owns the axis, cursor, inspector and lane selection on tray hosts. */
export function buildTape(agents: readonly SubagentView[], locale: Locale, now: number): TspNode {
  let start = now;
  const lanes = agents.toSorted(fleetOrder).map((agent): TspNode => {
    const id = `layer.tape.${agent.id}`;
    const target = { kind: "agent", value: agent.id };
    const live = fleetLive(agent);
    const end = agent.endedAt ?? (live ? now : undefined);
    if (agent.startedAt !== undefined) start = Math.min(start, agent.startedAt);
    const spans: TspNode[] = [];
    for (const event of agent.events ?? []) {
      const run = event.state === "run" && event.endedAt === undefined && live;
      const failed = event.kind === "error" || event.state === "failed" || event.state === "stopped";
      // A timestamp without a matching end is a point, not a measured duration.
      start = Math.min(start, event.at);
      spans.push({
        id: `${id}.${event.at}.${spans.length}`, k: "row",
        p: {
          role: "omp.tape.span", t0: event.at,
          ...(!run ? { t1: Math.max(event.at, event.endedAt ?? event.at) } : {}),
          state: run ? "run" : failed ? "err" : "ok",
          label: event.text.split("\n", 1)[0]!.slice(0, 180), target,
          ...(event.tool ? { tool: event.tool } : {}),
        },
        ...(event.tool === "run_command" && event.text !== event.tool ? { c: [{
          id: `${id}.cmd.${spans.length}`, k: "row", p: { role: "omp.tape.cmd", t0: event.at,
            ...(!run ? { t1: Math.max(event.at, event.endedAt ?? event.at) } : {}),
            state: run ? "run" : failed ? "err" : "ok", label: event.text.split("\n", 1)[0]!.slice(0, 180),
          },
        }] } : {}),
      });
    }
    if (!spans.length && agent.startedAt !== undefined && end !== undefined) {
      spans.push({
        id: `${id}.life`, k: "row",
        p: {
          role: "omp.tape.span", t0: agent.startedAt, ...(!live ? { t1: end } : {}),
          state: live ? "run" : agent.state === "failed" || agent.state === "stopped" ? "err" : "ok",
          label: t(locale, `subagent.${agent.state}`), target,
        },
      });
    }
    const meta = agent.startedAt !== undefined && end !== undefined && end > agent.startedAt
      ? formatDuration(end - agent.startedAt) : t(locale, `subagent.${agent.state}`);
    return {
      id, k: "col", c: spans,
      p: { role: "omp.tape.lane", ref: agent.id, name: agent.role, kind: "agent", status: fleetStatus(agent), meta },
    };
  });
  return {
    id: "layer.tape", k: "overlay",
    p: { key: "tape", role: "omp.overlay.tape", size: "full", anchor: "center", modal: true },
    c: [{ id: "layer.tape.body", k: "col", p: { role: "omp.tape", start, now, follow: true }, c: lanes }],
  };
}
