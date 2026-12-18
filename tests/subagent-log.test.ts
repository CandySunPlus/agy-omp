import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SubagentLog } from "../src/acp/subagent-log.ts";
import type { SubagentView } from "../src/acp/subagents.ts";

const dirs: string[] = [];

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "agy-omp-subagent-"));
  dirs.push(dir);
  const path = join(dir, "transcript.jsonl");
  const view: SubagentView = {
    id: "child", role: "reader", state: "running", prompt: "parent request",
    inputTokens: 0, outputTokens: 0, activities: [],
  };
  return { path, view, log: new SubagentLog(path) };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const planner = {
  type: "PLANNER_RESPONSE", created_at: "2026-12-18T14:00:51Z", model: "gemini-4-neon-high",
  input_tokens: 2552, output_tokens: 78, cache_read_tokens: 8299,
  tool_calls: [{ name: "read_file", args: { Path: "/private/project/index.ts" } }],
};

describe("SubagentLog", () => {
  test("sums planner usage only and exposes only tool names and sanitized basenames", async () => {
    const { path, view, log } = fixture();
    const original = { ...view };
    const rows = [
      planner,
      { type: "SYSTEM_MESSAGE", created_at: "2026-12-18T14:00:45Z", content: "private prompt" },
      { ...planner, type: "GENERIC", created_at: "2026-12-18T14:00:58Z", content: "private output" },
      {
        ...planner, created_at: "2026-12-18T14:00:54Z", input_tokens: 2169, output_tokens: 404,
        thinking: "private reasoning", content: "private response",
        tool_calls: [
          { name: "send_message", args: { Message: "private message", Recipient: "parent" } },
          { name: "run_command", args: { CommandLine: "private command" } },
          { name: "read_file", args: { Path: "C:\\private\\file\n\u202E.ts" } },
          { name: "read_file", args: { Path: JSON.stringify("/tmp/private/A1.txt") } },
          { name: "read_file", args: { Path: JSON.stringify("C:\\private\\test.ts") } },
          { name: "read_file", args: { Path: '"unterminated' } },
          { name: "read_file", args: { Path: `/project/token=${"ab".repeat(15)}` } },
        ],
      },
    ];
    writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
    expect(await log.refresh(view)).toBe(true);
    expect(view).toEqual({
      ...original, model: planner.model, inputTokens: 4721, outputTokens: 482, requests: 2,
      events: view.activities.map((text, index) => ({
        kind: "tool", tool: text.split(" ")[0], text, at: Date.parse(index ? "2026-12-18T14:00:54Z" : planner.created_at),
      })),
      startedAt: Date.parse("2026-12-18T14:00:45Z"), endedAt: Date.parse("2026-12-18T14:00:58Z"),
      toolCount: 8,
      timeline: [
        "+6s  read_file index.ts", "+9s  send_message", "+9s  run_command", "+9s  read_file file.ts",
        "+9s  read_file A1.txt", "+9s  read_file test.ts", "+9s  read_file", "+9s  read_file token=[REDACTED:credential]",
      ].join("\n"),
      activities: [
        "read_file index.ts", "send_message", "run_command", "read_file file.ts",
        "read_file A1.txt", "read_file test.ts", "read_file",
        "read_file token=[REDACTED:credential]",
      ],
    });
    expect(await log.refresh(view)).toBe(false);
  });

  test("pairs only indexed tool completions and keeps sparse or private records out of the event stream", async () => {
    const { path, view, log } = fixture();
    const records = [
      { ...planner, created_at: undefined, content: "private answer" },
      { ...planner, step_index: 4, thinking: "private reasoning", tool_calls: [
        { name: "run_command", args: { CommandLine: "private command", Path: "private.txt" } },
        null,
        { name: "send_message", args: { Message: "private message" } },
      ] },
      { type: "GENERIC", status: "DONE", step_index: 6, created_at: "2026-12-18T14:00:53Z", content: "private output" },
    ];
    writeFileSync(path, records.map(record => JSON.stringify(record)).join("\n") + "\n");
    await log.refresh(view);
    const at = Date.parse(planner.created_at);
    expect(view.requests).toBe(2);
    expect(view.events).toEqual([
      { kind: "tool", tool: "run_command", text: "run_command", at, state: "run" },
      { kind: "tool", tool: "send_message", text: "send_message", at, state: "run" },
    ]);
    const previous = view.events;
    appendFileSync(path, JSON.stringify({
      type: "GENERIC", status: "FAILED", step_index: 7, created_at: "2026-12-18T14:00:52Z", content: "private error",
    }) + "\n");
    expect(await log.refresh(view)).toBe(true);
    expect(previous?.[1]?.state).toBe("run");
    expect(view.events?.[1]).toMatchObject({ state: "failed", endedAt: at + 1000 });
    expect(JSON.stringify(view)).not.toContain("private");
    writeFileSync(path, "");
    await log.refresh(view);
    expect(view.events).toEqual([]);
    expect(view.requests).toBe(0);
  });

  test("waits for complete records across missing files and split UTF-8 writes", async () => {
    const { path, view, log } = fixture();
    expect(await log.refresh(view)).toBe(false);
    const bytes = Buffer.from(JSON.stringify({
      ...planner, tool_calls: [{ name: "read_file", args: { Path: "/project/树.ts" } }],
    }) + "\n");
    const split = bytes.indexOf("树") + 1;
    writeFileSync(path, JSON.stringify(planner) + "\n");
    appendFileSync(path, bytes.subarray(0, split));
    expect(await log.refresh(view)).toBe(true);
    expect(view.activities).toEqual(["read_file index.ts"]);
    appendFileSync(path, bytes.subarray(split, -1));
    expect(await log.refresh(view)).toBe(false);
    appendFileSync(path, "\n");
    expect(await log.refresh(view)).toBe(true);
    expect(view.activities).toEqual(["read_file index.ts", "read_file 树.ts"]);
    expect(view.inputTokens).toBe(5104);
    expect(view.outputTokens).toBe(156);
  });

  test("resets stale data on truncation, regrowth and atomic replacement", async () => {
    const { path, view, log } = fixture();
    writeFileSync(path, JSON.stringify(planner) + "\n");
    await log.refresh(view);
    writeFileSync(path, JSON.stringify({ ...planner, model: "another-model", input_tokens: 17, content: "x".repeat(500) }) + "\n");
    expect(await log.refresh(view)).toBe(true);
    expect(view.inputTokens).toBe(17);
    expect(view.model).toBe("another-model");
    writeFileSync(path + ".new", (JSON.stringify(planner) + "\n").repeat(4));
    renameSync(path + ".new", path);
    expect(await log.refresh(view)).toBe(true);
    expect(view.outputTokens).toBe(312);
    expect(view.model).toBe(planner.model);
    writeFileSync(path, "");
    expect(await log.refresh(view)).toBe(true);
    expect(view.outputTokens).toBe(0);
    expect(view.activities).toEqual([]);
    expect(view.timeline).toBeUndefined();
    expect(view.toolCount).toBe(0);
    expect(view.model).toBeUndefined();
    expect(view.startedAt).toBeUndefined();
    expect(view.endedAt).toBeUndefined();
  });

  test("skips malformed and oversized records and retains recent tools without losing usage", async () => {
    const { path, view, log } = fixture();
    const malformed = {
      type: "PLANNER_RESPONSE", input_tokens: "100", output_tokens: -100, created_at: "invalid",
      model: "bad\nmodel", tool_calls: [null, { name: "echo private" }, { name: 5 }],
    };
    writeFileSync(path, `null\n{bad}\n${JSON.stringify(malformed)}\n${" ".repeat(3 * 1024 * 1024)}`);
    expect(await log.refresh(view)).toBe(true);
    expect(view.requests).toBe(1);
    expect(view.toolCount ?? 0).toBe(0);
    expect(view.inputTokens).toBe(0);
    expect(view.model).toBeUndefined();
    appendFileSync(path, JSON.stringify(planner) + "\n");
    expect(await log.refresh(view)).toBe(false);
    const rows = Array.from({ length: 100 }, (_, i) => JSON.stringify({
      ...planner, tool_calls: [{ name: "read_file", args: { Path: `/project/${i}.ts` } }],
    }));
    appendFileSync(path, rows.join("\n") + "\n");
    expect(await log.refresh(view)).toBe(true);
    expect(view.activities.length).toBeLessThan(100);
    expect(view.activities.at(-1)).toBe("read_file 99.ts");
    expect(view.toolCount).toBe(100);
    expect(view.timeline).not.toContain("read_file 0.ts");
    expect(view.earlierTools?.[0]?.text).toBe("read_file 0.ts");
    expect([...(view.earlierTools ?? []), ...(view.events ?? [])].map(e => e.text)).toEqual(
      Array.from({ length: 100 }, (_, i) => `read_file ${i}.ts`),
    );
    expect(view.timeline).toContain("+0s  read_file 99.ts");
    expect(view.inputTokens).toBe(255200);
    expect(view.outputTokens).toBe(7800);
  });
});
