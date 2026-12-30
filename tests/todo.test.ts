import { expect, test } from "bun:test";
import { applyTodo, decodeTodo, encodeTodo } from "../src/acp/todo.ts";
import { MAX_TOOL_BYTES } from "../src/tools/contract.ts";

test("append groups tasks by phase and progress advances across phases", () => {
  const initial = applyTodo([], { op: "init", list: [
    { phase: "Build", items: ["Read", "Edit"] },
    { phase: "Check", items: ["Test"] },
  ] });
  let plan = applyTodo(initial, { op: "append", phase: "Build", items: ["Review", "Revise"] });
  plan = applyTodo(plan, { op: "append", items: ["Lint"] });
  plan = applyTodo(plan, { op: "append", phase: "Ship", items: ["Publish"] });
  plan = applyTodo(plan, { op: "done", task: ["Revise", "Read", "Review", "Edit"] });
  expect(plan.map(entry => [entry.phase, entry.content, entry.status])).toEqual([
    ["Build", "Read", "completed"], ["Build", "Edit", "completed"],
    ["Build", "Review", "completed"], ["Build", "Revise", "completed"],
    ["Check", "Test", "in_progress"], ["Check", "Lint", "pending"], ["Ship", "Publish", "pending"],
  ]);
  expect(initial.map(entry => entry.status)).toEqual(["in_progress", "pending", "pending"]);
  expect(decodeTodo(JSON.parse(encodeTodo(plan)))).toEqual(plan);
});

test("start switches focus; removing the active task resumes the first unfinished task", () => {
  let plan = applyTodo([], { op: "init", items: ["A", "B", "C", "D"] });
  plan = applyTodo(plan, { op: "start", task: "C" });
  plan = applyTodo(plan, { op: "done", task: "D" });
  expect(plan.map(entry => entry.status)).toEqual(["pending", "pending", "in_progress", "completed"]);
  plan = applyTodo(plan, { op: "rm", task: ["A", "C"] });
  expect(plan).toEqual([
    { content: "B", status: "in_progress", priority: "low" },
    { content: "D", status: "completed", priority: "low" },
  ]);
  plan = applyTodo(plan, { op: "done", task: "B" });
  expect(plan.map(entry => entry.status)).toEqual(["completed", "completed"]);
  expect(decodeTodo(JSON.parse(encodeTodo(plan)))).toEqual(plan);
  plan = applyTodo(plan, { op: "append", items: ["E"] });
  expect(plan.at(-1)?.status).toBe("in_progress");
  plan = applyTodo(plan, { op: "start", task: "B" });
  expect(plan.map(entry => entry.status)).toEqual(["in_progress", "completed", "pending"]);
  expect(applyTodo(plan, { op: "view" })).toEqual(plan);
  expect(decodeTodo(JSON.parse(encodeTodo(applyTodo(plan, { op: "drop" }))))).toEqual([]);
});

test("malformed or ambiguous updates fail without partial changes", () => {
  const plan = applyTodo([], { op: "init", items: ["Read tests", "Edit"] });
  const before = encodeTodo(plan);
  for (const args of [
    { op: "done", task: ["Read tests", "Read"] }, { op: "rm", task: ["Edit", "edit"] },
    { op: "start", task: ["Edit", "Read tests"] }, { op: "done", task: [] },
    { op: "done", task: ["Edit", "Edit"] }, { op: "append", items: ["New", " Edit "] },
    { op: "init", items: ["A", "A"] }, { op: "init", list: [] }, { op: "init", items: [] },
    { op: "init", items: ["A"], list: [{ phase: "P", items: ["B"] }] },
    { op: "init", list: [{ phase: "P", items: ["A"] }, { phase: "P", items: ["B"] }] },
    { op: "init", list: [{ phase: "P", items: ["A"] }, { phase: "Q", items: ["A"] }] },
    { op: "append", phase: " ", items: ["New"] }, { op: "append", items: ["New", 1] },
    { op: "init", items: [" "] }, { op: "init", items: ["A\nB"] }, { op: "drop", task: "Edit" },
  ]) {
    expect(() => applyTodo(plan, args)).toThrow();
    expect(encodeTodo(plan)).toBe(before);
  }
});

test("replay rejects foreign, incomplete and inconsistent plans", () => {
  const a = { phase: "P", content: "A", priority: "low", status: "in_progress" };
  const b = { ...a, phase: "Q", content: "B", status: "pending" };
  expect(decodeTodo({ tool: "other", entries: [a] })).toBeUndefined();
  for (const entries of [
    null, {}, [null], [b], [a, a], [a, { ...b, content: "A" }], [a, { ...b, status: "in_progress" }],
    [a, b, { ...b, phase: "P", content: "C" }], [a, { ...b, status: "failed" }],
    [{ ...a, phase: 1 }], [{ ...a, content: "\x1b[2J" }], [{ ...a, priority: "high" }],
  ]) expect(decodeTodo({ tool: "omp_todo", entries })).toBeUndefined();
});

test("UTF-8 and JSON escaping count toward the full replay budget", () => {
  const plan = applyTodo([], { op: "init", items: ["验\"".repeat(Math.floor(MAX_TOOL_BYTES / 5))] });
  expect(() => encodeTodo(plan)).toThrow(/bytes/);
  expect(decodeTodo({ tool: "omp_todo", entries: plan })).toBeUndefined();
});
