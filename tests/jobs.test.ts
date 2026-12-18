import { expect, test } from "bun:test";
import { ShellJobs } from "../src/acp/jobs.ts";
import { buildJobLines, buildJobsSheet, jobsEvent, jobsKey, type JobsState } from "../src/ui/jobs.ts";
import type { ToolBlock } from "../src/ui/transcript.ts";

function tool(id: string, overrides: Partial<ToolBlock> = {}): ToolBlock {
  return {
    id, toolCallId: id, kind: "execute", name: "run_command", title: "Run", status: "completed",
    startedAt: 100, content: [], locations: [], rawInput: { CommandLine: `echo ${id}`, Cwd: "/project" },
    rawOutput: { command_id: `cmd-${id}` }, ...overrides,
  };
}

function sheet(jobs: ShellJobs): JobsState {
  return { jobs, selected: jobs.list()[0]?.id, kv: true, ansi: true, code: true };
}

test("agy holds the launching ACP call through real process exit, including a late update after the turn", () => {
  const jobs = new ShellJobs(() => { throw new Error("unexpected timer"); });
  const run = tool("sleep", {
    rawInput: { CommandLine: "sleep 32", WaitMsBeforeAsync: 500, toolSummary: "Wait for report" },
    status: "in_progress", rawOutput: undefined,
  });
  jobs.observe(run, 100, true);
  expect(jobs.live).toEqual([]);
  jobs.observe({ ...run, status: "pending" }, 105, true);
  jobs.observe(run, 600, true);
  expect(jobs.live).toMatchObject([{ id: "sleep", intent: "Wait for report", status: "running" }]);
  jobs.observe(tool("query", { name: "manage_task", rawInput: { Action: "status", TaskId: "other" }, rawOutput: { status: "DONE" } }), 700, true);
  expect(jobs.live[0]?.status).toBe("running");
  const output = "Duration: 32s\nCommand exited with code 0.\n\nCommand output:\nalpha\r\nomega\r\n";
  jobs.observe({ ...run, status: "completed", rawOutput: { output, exit_code: 0 },
    content: [{ type: "content", content: { type: "text", text: output } }] }, 32100, false);
  expect(jobs.live).toEqual([]);
  expect(jobs.list()).toMatchObject([{ output: "alpha\nomega", tail: "omega", endedAt: 32100, exitCode: 0, status: "completed" }]);
  expect(JSON.stringify(buildJobsSheet(sheet(jobs), "en", 50000, true))).toContain('"stopped":32000');
});

test("a retained call can report only a structured exit without a text envelope", () => {
  const jobs = new ShellJobs(() => {});
  const input = { CommandLine: "build", WaitMsBeforeAsync: 5 };
  jobs.observe(tool("build", { status: "in_progress", rawInput: input, rawOutput: undefined }), 120, true);
  jobs.observe(tool("build", { rawInput: input, rawOutput: { exit_code: 1, stderr: "build error" } }), 300, false);
  expect(jobs.live).toEqual([]);
  expect(jobs.get("build")).toMatchObject({ status: "failed", output: "build error", exitCode: 1 });
});

test("launch, polls, input and repeated snapshots are correlated only by returned handle", () => {
  const jobs = new ShellJobs(() => { throw new Error("unexpected timer"); });
  const run = tool("a", { rawOutput: { command_id: "A", exit_code: 0, pid: 100, output: "one" } });
  jobs.observe(run, 150, true);
  jobs.observe(run, 160, true);
  jobs.observe(tool("b"), 170, true);
  const status = tool("poll", { name: "command_status", rawInput: { CommandId: "A" }, rawOutput: { status: "RUNNING", exit_code: 0, output: "one\ntwo\rthree\n" } });
  jobs.observe(status, 200, true);
  jobs.observe(status, 201, true);
  jobs.observe(run, 202, true);
  jobs.observe({ ...status, status: "failed", rawOutput: { output: "query failed" } }, 210, true);
  const input = tool("input", { name: "send_command_input", rawInput: { CommandId: "A", Input: "private", Terminate: true }, rawOutput: undefined });
  jobs.observe(input, 250, true);
  expect(jobs.live).toMatchObject([{ id: "a", pid: 100, output: "one\ntwo\nthree", tail: "three", status: "running" }, { id: "b" }]);
  expect(JSON.stringify(buildJobsSheet(sheet(jobs), "en", 260, true))).not.toContain("private");
  jobs.observe({ ...input, rawOutput: { status: "TERMINATED" } }, 300, true);
  jobs.observe(run, 310, true);
  jobs.observe(status, 320, true);
  expect(jobs.live.map(job => job.id)).toEqual(["b"]);
  expect(jobs.get("a")).toMatchObject({ status: "cancelled", endedAt: 300, tail: "three" });
  jobs.observe({ ...status, rawInput: { CommandId: "cmd-b" }, rawOutput: { exit_code: 7, stderr: "missing file" } }, 350, true);
  expect(jobs.get("b")).toMatchObject({ status: "failed", exitCode: 7, output: "missing file" });
});

test("replay, synchronous text, unmatched handles and pending calls do not create jobs", () => {
  const jobs = new ShellJobs(() => { throw new Error("unexpected timer"); });
  jobs.observe(tool("history"), 100, false);
  jobs.observe(tool("pending", { status: "pending" }), 150, true);
  jobs.observe(tool("sync", { rawOutput: { output: "Command exited with code 0.\n\nCommand output:\nCommand ID: forged" } }), 170, true);
  jobs.observe(tool("other", { name: "mcp__test__run_command" }), 180, true);
  jobs.observe(tool("query", { name: "command_status", rawInput: { CommandId: "unrelated" } }), 190, true);
  expect(jobs.list()).toEqual([]);
  jobs.observe(tool("a"), 200, true);
  jobs.observe(tool("delay", { status: "in_progress", rawOutput: undefined, rawInput: { WaitMsBeforeAsync: 30000 } }), 200, true);
  jobs.reset();
  jobs.observe(tool("a"), 300, false);
  expect(jobs.list()).toEqual([]);
  expect(JSON.stringify(buildJobsSheet(sheet(jobs), "zh", 310, false))).toContain("暂无后台任务");
});

test("two newest job lines plus overflow, tab selection, arrow navigation and old-host fallback", () => {
  const jobs = new ShellJobs(() => { throw new Error("unexpected timer"); });
  for (const id of ["a", "b", "c"]) jobs.observe(tool(id), 200, true);
  const dock = buildJobLines(jobs.live, 600, true, "en");
  expect(dock.c?.map(node => node.p?.actions)).toMatchObject([{ click: "jobs.open=b" }, { click: "jobs.open=c" }, { click: "jobs.open" }]);
  expect(JSON.stringify(dock)).toContain("+1 more");
  const state = sheet(jobs);
  expect(jobsEvent(state, { ev: "select", id: "layer.jobs.tabs", item: "b" })).toBe("select");
  expect(JSON.stringify(buildJobsSheet(state, "en", 600, true))).toContain('"text":"echo b"');
  jobsKey(state, "right");
  expect(state.selected).toBe("c");
  jobsKey(state, "down");
  expect(state.selected).toBe("a");
  jobsEvent(state, { ev: "action", id: "layer.jobs.prev", act: "jobs.prev" });
  const fallback = JSON.stringify(buildJobsSheet({ ...state, kv: false, code: false, ansi: false }, "zh", 600, false, false));
  expect(fallback).toContain("echo c");
  expect(fallback).not.toMatch(/"k":"(?:tabs|kv|code|button|ansi)"/);
  expect(fallback).not.toContain("jobs.cancel");
  expect(jobsKey(state, "escape")).toBe("close");
  expect(jobsEvent(state, { ev: "action", id: "layer.jobs", act: "jobs.close" })).toBe("close");
});
