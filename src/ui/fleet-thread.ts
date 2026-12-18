import type { SubagentView } from "../acp/subagents.ts";
import { type Locale, t } from "../i18n/index.ts";
import { lexMarkdown, type Token } from "../omp/markdown/lexer.ts";
import type { TspNode } from "../tsp/types.ts";
import { buildActionButton, formatDuration } from "./composer.ts";
import { fleetAddressable, fleetStatus } from "./fleet.ts";
import type { TranscriptContext, TranscriptItem } from "./transcript.ts";

export interface FleetIndex {
  children: ReadonlyMap<string, readonly SubagentView[]>;
  known: ReadonlyMap<string, SubagentView | null>;
}

// The tracker updates views in place. Index identities once per render, never
// in the reply-figure cache: a name can become ambiguous after a later spawn.
export function fleetIndex(agents: readonly SubagentView[] | undefined): FleetIndex | undefined {
  if (!agents?.length) return;
  const children = new Map<string, SubagentView[]>();
  const known = new Map<string, SubagentView | null>();
  for (const agent of agents) {
    if (agent.parentId) {
      const siblings = children.get(agent.parentId);
      if (siblings) siblings.push(agent);
      else children.set(agent.parentId, [agent]);
    }
    if (agent.conversationId) known.set(`conversation://${agent.conversationId}`, agent);
    for (const name of [agent.id, agent.role]) {
      if (!safeId.test(name)) continue;
      const previous = known.get(name);
      known.set(name, previous === undefined || previous === agent ? agent : null);
    }
  }
  return { children, known };
}

interface Reference { from: number; to: number; name: string; label?: string }
const references = new WeakMap<TspNode, Reference[]>();
const safeId = /^[\w-]+(?:\.[\w-]+)*$/;
const mention = /(?<![\p{L}\p{N}_./:@=\\%#-])agent:\/\/([\w-]+(?:\.[\w-]+)*)(?=$|[\s,;!)*~'"。，！？、；）]|[.?:](?=$|\s))/gu;

// Match only plain text leaves. In particular, link labels are also text
// tokens, but their parent (like code, images and HTML) isn't prose.
function proseReferences(source: string): Reference[] {
  const refs: Reference[] = [];
  function visit(tokens: Token[], raw: string, offset: number) {
    let cursor = 0;
    let html = 0;
    for (const token of tokens) {
      const start = raw.indexOf(token.raw, cursor);
      if (start < 0) return; // transformed container: no trustworthy offsets
      cursor = start + token.raw.length;
      if (token.type === "html" && !token.block) {
        if (/^<\//.test(token.raw)) html = Math.max(0, html - 1);
        else if (/^<[a-z]/i.test(token.raw) && !/\/>$/.test(token.raw)) html++;
      }
      if (html || (!token.raw.includes("agent://") && !token.raw.includes("conversation://"))) continue;
      const from = offset + start;
      switch (token.type) {
        case "link": {
          // agy links a spawned child by conversation UUID. Only plain labels
          // targeting an exact locally verified conversation are eligible.
          const link = /^\[([\p{L}\p{N}_. -]+)\]\((conversation:\/\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\)$/iu.exec(token.raw);
          if (link) refs.push({ from, to: from + token.raw.length, name: link[2]!, label: link[1]! });
          break;
        }
        case "list": visit(token.items, token.raw, from); break;
        case "list_item": case "blockquote": case "paragraph": case "heading":
        case "strong": case "em": case "del": case "text":
          if (token.tokens) visit(token.tokens, token.raw, from);
          else if (token.type === "text") {
            for (const match of token.raw.matchAll(mention)) {
              const pos = from + match.index;
              refs.push({ from: pos, to: pos + match[0].length, name: match[1]! });
            }
          }
      }
    }
  }
  visit(lexMarkdown(source), source, 0);
  return refs;
}

// Tern emits fleet.thread=<id> from the agent:// mark itself. Only shorten
// the displayed source, leaving the original reply and copy actions untouched.
export function markFleetReferences(node: TspNode, known: ReadonlyMap<string, SubagentView | null>): TspNode {
  const text = node.p?.text;
  if (node.k !== "md" || node.p?.stream || typeof text !== "string" ||
    (!text.includes("agent://") && !text.includes("conversation://"))) return node;
  let refs = references.get(node);
  if (!refs) references.set(node, refs = proseReferences(text));
  let shown = "";
  let cursor = 0;
  const marks = [];
  for (const ref of refs) {
    const agent = known.get(ref.name);
    if (!agent || !safeId.test(agent.id)) continue;
    let before = text.slice(cursor, ref.from);
    let label = ref.label ?? ref.name;
    let end = ref.to;
    if (ref.label) {
      // agy often writes **Name** ([Name](conversation://…)). Draw one chip.
      const prefix = `**${label}** (`;
      if (before.endsWith(prefix) && text[end] === ")") {
        before = before.slice(0, -prefix.length);
        end++;
      }
      // Some Tern versions match marks by literal text, not offsets.
      // Two equally named agents must not route to the same conversation.
      if (known.get(label) === null) label = `${label} · ${agent.id}`;
    }
    shown += before;
    marks.push({ t: label, from: shown.length, to: shown.length + label.length,
      href: `agent://${agent.id}`, status: fleetStatus(agent) });
    shown += label;
    cursor = end;
  }
  return cursor ? { ...node, p: { ...node.p, text: shown + text.slice(cursor), marks } } : node;
}

function actions(base: string, agent: SubagentView, ctx: TranscriptContext, locale: Locale, receipt: boolean): TspNode {
  const id = `${base}.acts`;
  const buttons: TspNode[] = [];
  function add(key: string, label: string, act: string, variant?: "primary" | "quiet", keys?: string[]) {
    const button = buildActionButton({ id: `${id}.${key}`, key, label, act: `${act}=${agent.id}`,
      variant, keys, supportsButtonKind: ctx.supportsButtonKind });
    if (button.k === "button") button.p!.size = "sm";
    buttons.push(button);
  }
  if (receipt) add("show", t(locale, "transcript.fleet.show"), "tray.open");
  else add("view", t(locale, "transcript.fleet.view"), "tray.open", "primary");
  // Receipt content is historical; addressability must use the live view.
  const current = receipt ? ctx.subagents?.find(view => view.id === agent.id) : agent;
  if (current && fleetAddressable(ctx.fleet, current)) {
    add("steer", t(locale, "transcript.fleet.follow"), "agent.steer");
  }
  if (!receipt) {
    if (agent.result) add("copy", t(locale, "transcript.fleet.copy"), "fleet.copy");
    add("fold", t(locale, "transcript.fleet.fold"), "agent.fold", "quiet", ["escape"]);
  }
  return { id, k: "row", p: { key: "acts", role: receipt ? "omp.fleet.receipt.acts" : "omp.agent.acts",
    gap: "xs", align: "center" }, c: buttons };
}

export function appendThread(nodes: TspNode[], base: string, agent: SubagentView, ctx: TranscriptContext, locale: Locale) {
  const tail: TspNode[] = [];
  const output: TspNode[] = [];
  const events = agent.events;
  for (let i = (events?.length ?? 0) - 1; events && i >= 0 && (tail.length < 5 || output.length < 4); i--) {
    const event = events[i]!;
    const key = `${event.at}.${i}`;
    if (event.kind === "message" || event.kind === "result") {
      if (output.length === 4 || event.text === agent.result) continue; // already drawn as a rich figure
      const lines = event.text.split("\n");
      for (let j = lines.length - 1; j >= 0 && output.length < 4; j--) {
        const text = lines[j]!.trimEnd();
        if (text) output.unshift({ id: `${base}.out.${key}.${j}`, k: "text",
          p: { key: `${key}.${j}`, text, wrap: "none", truncate: "end" } });
      }
      continue;
    }
    if (tail.length === 5) continue;
    const state = event.kind === "error" || event.state === "failed" || event.state === "stopped" ? "err"
      : event.state === "run" && agent.state === "running" && event.endedAt === undefined ? "run" : "ok";
    const id = `${base}.tail.${key}`;
    const c: TspNode[] = [
      { id: `${id}.tool`, k: "text", p: { key: "tool", text: event.tool ??
        t(locale, event.kind === "error" ? "subagent.failed" : "transcript.tool.generic"), wrap: "none" } },
      { id: `${id}.text`, k: "text", p: { key: "text", text: event.text === event.tool ? "" : event.text,
        wrap: "none", truncate: "end", grow: 1, shrink: 1 } },
    ];
    if (state === "run") c.push({ id: `${id}.age`, k: "elapsed",
      p: { key: "age", age: Math.max(0, ctx.now - event.at), format: "short" } });
    tail.unshift({ id, k: "row", p: { key, role: "omp.agent.ev", state, gap: "xs", align: "center" }, c });
  }
  if (tail.length) nodes.push({ id: `${base}.tail`, k: "col", p: { key: "tail", role: "omp.agent.tail" }, c: tail });
  if (output.length) nodes.push({ id: `${base}.out`, k: "col", p: { key: "out", role: "omp.agent.out" }, c: output });
  nodes.push(actions(base, agent, ctx, locale, false));
}

export function buildFleetSent(item: Extract<TranscriptItem, { kind: "sent" }>, locale: Locale): TspNode {
  const id = `main.${item.id}`;
  const to = t(locale, "transcript.fleet.sent", { name: item.agent.role });
  return {
    id, k: "row",
    p: { key: item.id, at: item.at, role: "omp.fleet.sent", ref: item.agent.id, gap: "xs", align: "baseline" },
    c: [
      { id: `${id}.to`, k: "text", p: { key: "to", role: "omp.fleet.sent.to", spans: [{ s: "dim", t: to }], wrap: "none" } },
      { id: `${id}.text`, k: "text", p: { key: "text", text: item.text, wrap: "word", grow: 1, shrink: 1 } },
    ],
  };
}

export function buildFleetReceipt(item: Extract<TranscriptItem, { kind: "receipt" }>, ctx: TranscriptContext, locale: Locale): TspNode {
  const { agent } = item;
  const id = `main.${item.id}`;
  const status = fleetStatus(agent);
  const glyph = { done: "✓", failed: "▲", stopped: "■", queued: "○", running: "●" }[status];
  const verb = t(locale, `subagent.${agent.state}`);
  const meta = agent.endedAt !== undefined && agent.startedAt !== undefined && agent.endedAt > agent.startedAt
    ? formatDuration(agent.endedAt - agent.startedAt) : "";
  const summary = agent.result?.replace(/\s+/g, " ").trim() ?? "";
  const line = summary.length > 240 ? `${summary.slice(0, 239)}…` : summary;
  const head: TspNode[] = [
    { id: `${id}.glyph`, k: "text", p: { key: "glyph", role: "omp.fleet.receipt.glyph", text: glyph, wrap: "none" } },
    { id: `${id}.name`, k: "text", p: { key: "name", role: "omp.fleet.receipt.name", text: agent.role, wrap: "none" } },
    { id: `${id}.verb`, k: "text", p: { key: "verb", role: "omp.fleet.receipt.verb", text: verb, wrap: "none" } },
  ];
  if (meta) head.push({ id: `${id}.meta`, k: "text", p: { key: "meta", role: "omp.fleet.receipt.meta", spans: [{ s: "dim", t: meta }], wrap: "none" } });
  const c: TspNode[] = [{ id: `${id}.head`, k: "row", p: { key: "head", role: "omp.fleet.receipt.head", gap: "xs", align: "baseline" }, c: head }];
  if (line) c.push({ id: `${id}.line`, k: "text", p: { key: "line", role: "omp.fleet.receipt.line", text: line, wrap: "none" } });
  c.push(actions(id, agent, ctx, locale, true));
  return { id, k: "col", p: { key: item.id, role: "omp.fleet.receipt", at: item.at, ref: agent.id, status, gap: "xs",
    aria: `${glyph} ${agent.role} ${verb}${meta ? ` · ${meta}` : ""}${line ? `, ${line}` : ""}` }, c };
}
