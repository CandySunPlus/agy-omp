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
  labels: ReadonlyMap<string, string>;
  display: readonly SubagentView[];
}

const uuid = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i;
const safeId = /^[\w-]+(?:\.[\w-]+)*$/;
const safeRole = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}_. #+-]*$/u;

function displayRole(agent: SubagentView, fallback: string): string {
  const role = agent.role.replace(/\s+/g, " ").trim();
  // A role becomes Markdown source, not just the text of a Tern mark.
  if (role === agent.id || uuid.test(role) || !safeRole.test(role) || /\bwww\./i.test(role)) return fallback;
  return role;
}

// The tracker updates views in place. Index identities once per render, never
// in the reply-figure cache: a name can become ambiguous after a later spawn.
export function fleetIndex(agents: readonly SubagentView[] | undefined): FleetIndex | undefined {
  if (!agents?.length) return;
  const children = new Map<string, SubagentView[]>();
  const known = new Map<string, SubagentView | null>();
  const labels = new Map<string, string>();
  const ordinals = new Map<string, number>();
  function register(key: string, agent: SubagentView) {
    const previous = known.get(key);
    known.set(key, previous === undefined || previous === agent ? agent : null);
  }
  for (const agent of agents) {
    if (agent.parentId) {
      const siblings = children.get(agent.parentId);
      if (siblings) siblings.push(agent);
      else children.set(agent.parentId, [agent]);
    }
    if (agent.conversationId) {
      const key = agent.conversationId.toLowerCase();
      register(`conversation://${key}`, agent);
      register(key, agent);
    }
    if (safeId.test(agent.id)) register(agent.id, agent);
    if (safeRole.test(agent.role)) register(agent.role, agent);
    const role = displayRole(agent, `Agent ${labels.size + 1}`);
    labels.set(agent.id, role);
    ordinals.set(role, ordinals.has(role) ? 1 : 0);
  }
  // Some Tern versions match by literal label. Reserve even user-supplied
  // names such as "Reviewer #1" before numbering siblings in spawn order.
  for (const [id, role] of labels) {
    let next = ordinals.get(role)!;
    if (!next) continue;
    while (ordinals.has(`${role} #${next}`)) next++;
    labels.set(id, `${role} #${next}`);
    ordinals.set(role, next + 1);
  }
  // Only project views whose public labels differ. Actions and the tracker
  // continue to use the original records and opaque call IDs.
  let display: SubagentView[] | undefined;
  for (const [i, agent] of agents.entries()) {
    const role = labels.get(agent.id)!;
    if (agent.role !== role) (display ??= agents.slice())[i] = { ...agent, role };
  }
  return { children, known, labels, display: display ?? agents };
}

interface Reference { from: number; to: number; name: string }
const references = new WeakMap<TspNode, Reference[]>();
const proseMention = new RegExp(String.raw`agent://([\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)*)|(?:conversation://)?${uuid.source}`, "igu");
const inlineId = new RegExp("^`(" + uuid.source + ")`$", "i");
const conversationLink = new RegExp(String.raw`^\[[\p{L}\p{M}\p{N}_. #+-]+\]\((conversation://${uuid.source})\)$`, "iu");

function standalone(text: string, from: number, to: number): boolean {
  if (from && !/[\s(*~'“"‘（：，、；「]/.test(text[from - 1]!)) return false;
  if (to === text.length || /[\s,;!)*~'”"’。，！？、；）：」]/.test(text[to]!)) return true;
  return /[.?:]/.test(text[to]!) && (to + 1 === text.length || /\s/.test(text[to + 1]!));
}

// Do not descend into link labels, images, code or HTML. agy also emits
// standalone conversation IDs as a single inline code span.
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
      if (html) continue;
      const from = offset + start;
      switch (token.type) {
        case "link": {
          // agy links a spawned child by conversation UUID. Only plain labels
          // targeting an exact locally verified conversation are eligible.
          const link = conversationLink.exec(token.raw);
          if (link) refs.push({ from, to: from + token.raw.length, name: link[1]!.toLowerCase() });
          break;
        }
        case "codespan": {
          const to = from + token.raw.length;
          const code = inlineId.exec(token.raw);
          if (code && standalone(source, from, to)) {
            refs.push({ from, to, name: `conversation://${code[1]!.toLowerCase()}` });
          }
          break;
        }
        case "list": visit(token.items, token.raw, from); break;
        case "list_item": case "blockquote": case "paragraph": case "heading":
        case "strong": case "em": case "del": case "text":
          if (token.tokens) visit(token.tokens, token.raw, from);
          else if (token.type === "text") {
            for (const match of token.raw.matchAll(proseMention)) {
              const pos = from + match.index;
              const to = pos + match[0].length;
              if (standalone(source, pos, to)) {
                refs.push({ from: pos, to, name: match[1] ?? `conversation://${match[0].slice(-36).toLowerCase()}` });
              }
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
export function markFleetReferences(node: TspNode, index: FleetIndex): TspNode {
  const text = node.p?.text;
  if (node.k !== "md" || typeof text !== "string") return node;
  // A completed conversation link can be displayed before the paragraph
  // ends. Don't resolve a growing agent:// prefix to a different sibling.
  if (node.p?.stream && !uuid.test(text)) return node;
  let refs = references.get(node);
  if (!refs) {
    refs = text.includes("agent://") || uuid.test(text) ? proseReferences(text) : [];
    references.set(node, refs);
  }
  if (!refs.length) return node;
  let shown = "";
  let cursor = 0;
  const marks = [];
  for (const ref of refs) {
    if (node.p?.stream && !ref.name.startsWith("conversation://") && !uuid.test(ref.name)) continue;
    const agent = index.known.get(ref.name);
    if (!agent || !safeId.test(agent.id)) continue;
    let before = text.slice(cursor, ref.from);
    const label = index.labels.get(agent.id)!;
    let end = ref.to;
    // Collapse agy's **Role** (link) and **子代理 1 - Role**：`uuid`
    // only when the heading agrees with this verified child.
    // agy may put the file being examined between a bold name and its
    // conversation link. Tern marks every matching label, even inside bold
    // text. Place the chip at the name and keep the file link after it.
    let after = "";
    const title = /\*\*(?:(?:子代理|Subagent)\s*\d+\s*[-–—]\s*)?([^*\n]+)\*\*[ \t]*([（(:：])([^*\n]*)$/i.exec(before);
    if (title && (title[1] === agent.role || title[1] === label)) {
      const close = title[2] === "(" ? ")" : title[2] === "（" ? "）" : "";
      const context = title[3]!.trim();
      if (!context && (!close || text[end] === close)) {
        before = before.slice(0, title.index);
        end += close.length;
      } else if (close && context.includes("](file://")) {
        if (context.endsWith(`${close}：`) || context.endsWith(`${close}:`)) {
          after = title[2] + context.slice(0, -1);
        } else if (text[end] === close && context.endsWith("·")) {
          after = title[2] + context.slice(0, -1).trimEnd();
        }
        if (after) before = before.slice(0, title.index);
      }
    }
    shown += before;
    marks.push({ t: label, from: shown.length, to: shown.length + label.length,
      href: `agent://${agent.id}`, status: fleetStatus(agent) });
    shown += label + after;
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

export function buildFleetSent(item: Extract<TranscriptItem, { kind: "sent" }>, locale: Locale, index?: FleetIndex): TspNode {
  const id = `main.${item.id}`;
  const name = index?.labels.get(item.agent.id) ?? displayRole(item.agent, "Agent");
  const to = t(locale, "transcript.fleet.sent", { name });
  return {
    id, k: "row",
    p: { key: item.id, at: item.at, role: "omp.fleet.sent", ref: item.agent.id, gap: "xs", align: "baseline" },
    c: [
      { id: `${id}.to`, k: "text", p: { key: "to", role: "omp.fleet.sent.to", spans: [{ s: "dim", t: to }], wrap: "none" } },
      { id: `${id}.text`, k: "text", p: { key: "text", text: item.text, wrap: "word", grow: 1, shrink: 1 } },
    ],
  };
}

export function buildFleetReceipt(item: Extract<TranscriptItem, { kind: "receipt" }>, ctx: TranscriptContext, locale: Locale, index?: FleetIndex): TspNode {
  const { agent } = item;
  const name = index?.labels.get(agent.id) ?? displayRole(agent, "Agent");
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
    { id: `${id}.name`, k: "text", p: { key: "name", role: "omp.fleet.receipt.name", text: name, wrap: "none" } },
    { id: `${id}.verb`, k: "text", p: { key: "verb", role: "omp.fleet.receipt.verb", text: verb, wrap: "none" } },
  ];
  if (meta) head.push({ id: `${id}.meta`, k: "text", p: { key: "meta", role: "omp.fleet.receipt.meta", spans: [{ s: "dim", t: meta }], wrap: "none" } });
  const c: TspNode[] = [{ id: `${id}.head`, k: "row", p: { key: "head", role: "omp.fleet.receipt.head", gap: "xs", align: "baseline" }, c: head }];
  if (line) c.push({ id: `${id}.line`, k: "text", p: { key: "line", role: "omp.fleet.receipt.line", text: line, wrap: "none" } });
  c.push(actions(id, agent, ctx, locale, true));
  return { id, k: "col", p: { key: item.id, role: "omp.fleet.receipt", at: item.at, ref: agent.id, status, gap: "xs",
    aria: `${glyph} ${name} ${verb}${meta ? ` · ${meta}` : ""}${line ? `, ${line}` : ""}` }, c };
}
