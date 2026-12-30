import { MAX_TOOL_BYTES } from "../tools/contract.ts";
import type { AcpPlanEntry } from "./types.ts";

export type TodoEntry = AcpPlanEntry & { phase?: string };

const labelSchema = { type: "string", minLength: 1 };
const itemsSchema = { type: "array", items: labelSchema, minItems: 1, uniqueItems: true };
export const todoDefinition = {
  name: "omp_todo",
  description: "Track session tasks. init replaces the plan with items (task strings) or list (ordered {phase,items} groups). Use unique, short, single-line task names. The first unfinished task starts automatically when none is active. start selects or reopens one task. done completes and rm removes a task or batch; use exact task names. Mark each task done immediately. append adds items to the last phase or the named phase (created if new). view returns the plan; drop clears it. Every call returns the full plan.",
  inputSchema: {
    type: "object", required: ["op"], additionalProperties: false,
    properties: {
      op: { type: "string", enum: ["init", "start", "done", "append", "rm", "view", "drop"] },
      task: { anyOf: [labelSchema, itemsSchema] },
      items: itemsSchema,
      phase: labelSchema,
      list: {
        type: "array", minItems: 1,
        items: {
          type: "object", required: ["phase", "items"], additionalProperties: false,
          properties: { phase: labelSchema, items: itemsSchema },
        },
      },
    },
  },
} as const;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unexpected(args: Record<string, unknown>, ...keys: string[]) {
  return Object.keys(args).find(key => !keys.includes(key));
}

function only(args: Record<string, unknown>, ...keys: string[]) {
  const key = unexpected(args, ...keys);
  if (key !== undefined) throw new Error(`Unexpected todo field: ${key}`);
}

function isLabel(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value);
}

function label(value: unknown, field: string): string {
  if (!isLabel(value)) {
    throw new Error(`${field} must be a non-empty, single-line string`);
  }
  return value.trim();
}

function batch(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value) || !value.length) throw new Error(`${field} must be a non-empty array`);
  return value;
}

function tooLarge(): never {
  throw new Error(`Todo snapshot exceeds ${MAX_TOOL_BYTES} bytes; use fewer or shorter tasks and phases`);
}

function add(entries: TodoEntry[], args: Record<string, unknown>): TodoEntry[] {
  const names = new Set(entries.map(entry => entry.content));
  // Bound phase expansion before serializing: one large label can repeat on every task.
  let size = 0;
  function insert(items: unknown, phase?: string, index = entries.length) {
    for (const item of batch(items, "items")) {
      const content = label(item, "task");
      if (names.has(content)) throw new Error(`Duplicate task: ${content}`);
      names.add(content);
      size += content.length + (phase?.length ?? 0);
      if (size > MAX_TOOL_BYTES) tooLarge();
      const entry: TodoEntry = { content, priority: "low", status: "pending" };
      if (phase !== undefined) entry.phase = phase;
      entries.splice(index++, 0, entry);
    }
  }
  if (args.op === "append") {
    only(args, "op", "items", "phase");
    const phase = args.phase === undefined ? entries.at(-1)?.phase : label(args.phase, "phase");
    const last = entries.findLastIndex(entry => entry.phase === phase);
    insert(args.items, phase, last < 0 ? entries.length : last + 1);
  } else if (args.list !== undefined) {
    only(args, "op", "list");
    const phases = new Set<string>();
    for (const group of batch(args.list, "list")) {
      if (!record(group)) throw new Error("Each phase requires {phase,items}");
      only(group, "phase", "items");
      const phase = label(group.phase, "phase");
      if (phases.has(phase)) throw new Error(`Duplicate phase: ${phase}`);
      phases.add(phase);
      insert(group.items, phase);
    }
  } else {
    only(args, "op", "items");
    insert(args.items);
  }
  return entries;
}

export function applyTodo(entries: readonly TodoEntry[], args: Record<string, unknown>): TodoEntry[] {
  let next: TodoEntry[];
  switch (args.op) {
    case "drop":
    case "view":
      only(args, "op");
      return args.op === "drop" ? [] : entries.slice();
    case "init":
    case "append":
      next = add(args.op === "init" ? [] : entries.slice(), args);
      break;
    case "start":
    case "done":
    case "rm": {
      only(args, "op", "task");
      const tasks = Array.isArray(args.task) && args.op !== "start" ? batch(args.task, "task") : [args.task];
      const remaining = new Set<string>();
      for (const task of tasks) {
        const name = label(task, "task");
        if (remaining.has(name)) throw new Error(`Duplicate task: ${name}`);
        remaining.add(name);
      }
      next = [];
      for (const entry of entries) {
        if (remaining.delete(entry.content)) {
          if (args.op !== "rm") next.push({ ...entry, status: args.op === "start" ? "in_progress" : "completed" });
        } else if (args.op === "start" && entry.status === "in_progress") {
          next.push({ ...entry, status: "pending" });
        } else next.push(entry);
      }
      for (const name of remaining) throw new Error(`Unknown task: ${name}. Use view to check exact task names.`);
      break;
    }
    default:
      throw new Error("Expected todo op: init, start, done, append, rm, view or drop");
  }
  if (!next.some(entry => entry.status === "in_progress")) {
    const index = next.findIndex(entry => entry.status === "pending");
    if (index >= 0) next[index] = { ...next[index]!, status: "in_progress" };
  }
  return next;
}

export function encodeTodo(entries: readonly TodoEntry[]): string {
  const text = JSON.stringify({ tool: todoDefinition.name, entries });
  if (Buffer.byteLength(text) > MAX_TOOL_BYTES) tooLarge();
  return text;
}

// The MCP envelope parser has already parsed the JSON. Accept only states
// reachable by the tool, including an empty list (a successful drop).
export function decodeTodo(snapshot: unknown): TodoEntry[] | undefined {
  if (!record(snapshot) || snapshot.tool !== todoDefinition.name || !Array.isArray(snapshot.entries)) return;
  if (unexpected(snapshot, "tool", "entries") !== undefined) return;
  const names = new Set<string>();
  const phases = new Set<string>();
  let phase: string | undefined;
  let active = false, pending = false;
  let size = 0;
  for (const entry of snapshot.entries) {
    if (!record(entry) || entry.priority !== "low") return;
    if (unexpected(entry, "content", "priority", "status", "phase") !== undefined) return;
    const name = entry.content;
    if (!isLabel(name) || name !== name.trim() || names.has(name)) return;
    names.add(name);
    if (entry.phase !== phase) {
      if (!isLabel(entry.phase) || entry.phase !== entry.phase.trim() || phases.has(entry.phase)) return;
      phase = entry.phase;
      phases.add(phase);
    }
    size += name.length + (phase?.length ?? 0);
    if (size > MAX_TOOL_BYTES) return;
    if (entry.status === "in_progress") {
      if (active) return;
      active = true;
    } else if (entry.status === "pending") pending = true;
    else if (entry.status !== "completed") return;
  }
  if (pending && !active) return;
  if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_TOOL_BYTES) return;
  return snapshot.entries;
}
