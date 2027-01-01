import { expect, test } from "bun:test";
import { ShellJobs } from "../src/acp/jobs.ts";
import type { TspNode } from "../src/tsp/types.ts";
import { buildJobLines, buildJobsSheet, buildJobWait, jobsEvent, jobsKey, type JobsState, toggleJobOutput } from "../src/ui/jobs.ts";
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

test("jobs use the structured exit over conflicting text and recognize CRLF command receipts", () => {
  const jobs = new ShellJobs(() => {});
  const output = "Duration: 2s\r\nCommand exited with code 7.\r\n\r\nCommand output:\r\nreport";
  jobs.observe(tool("a"), 110, true);
  jobs.observe(poll("cmd-a", { output, exit_code: 0 }), 120, true);
  expect(jobs.get("a")).toMatchObject({ exitCode: 0, status: "completed" });
  jobs.observe(tool("b"), 130, true);
  jobs.observe({ ...poll("cmd-b", { output, stderr: "failed" }),
    content: [{ type: "content", content: { type: "text", text: "report" } }] }, 140, true);
  expect(jobs.get("b")).toMatchObject({ exitCode: 7, status: "failed", output: "report\nfailed" });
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

test("large overviews select the reported process without losing the tile fallback", () => {
  const jobs = new ShellJobs(() => {});
  for (let i = 0; i < 6; i++) jobs.observe(tool(String(i)), 200, true);
  const state = { ...sheet(jobs), table: true, overview: true };
  const draw = () => buildJobsSheet(state, "en", 300, true);
  const table = find(draw(), "omp.tool.proc.table")!;
  const last = jobs.list().at(-1)!;
  jobsEvent(state, { ev: "select", id: table.id, item: last.id });
  expect(state.selected).toBe(last.id);
  expect(find(draw(), "omp.jobs.command")?.p?.text).toBe(last.command);
  state.table = false;
  expect(find(draw(), "omp.job.tiles")?.c?.at(-1)?.p?.mark).toBe("pick");
  jobs.reset();
});

function find(node: TspNode, role: string): TspNode | undefined {
  if (node.p?.role === role) return node;
  for (const child of node.c ?? []) {
    const match = find(child, role);
    if (match) return match;
  }
}

function poll(commandId: string, rawOutput: unknown): ToolBlock {
  return tool(`poll-${commandId}`, { name: "command_status", rawInput: { CommandId: commandId }, rawOutput });
}

test("the HUD prioritizes retained calls, distinguishes an explicit queue and previews reported output", () => {
  const jobs = new ShellJobs(() => {});
  jobs.observe(tool("held", { status: "in_progress", rawOutput: { command_id: "H", status: "QUEUED" } }), 110, true);
  jobs.observe(tool("other"), 120, true);
  jobs.observe(tool("new"), 130, true);
  const hud = () => buildJobLines(jobs.live, 500, true, "en").c![0]!;
  expect(hud().p).toMatchObject({ ref: "held", status: "queued", aria: "echo held, Queued" });
  expect(find(hud(), "omp.hud.job.dot.queued")).toBeDefined();
  jobs.observe(poll("H", { status: "RUNNING", output: "old\n1\n2\n3\n4\nnew" }), 200, true);
  expect(hud().p).toMatchObject({ status: "running", aria: "echo held, new" });
  expect(JSON.stringify(hud().p?.hovercard)).toContain("1\\n2\\n3\\n4\\nnew");
  expect(JSON.stringify(hud().p?.hovercard)).not.toContain("old");
  jobs.observe(tool("held", { status: "failed", rawOutput: { stderr: "bad launch" } }), 220, true);
  expect(jobs.get("held")).toMatchObject({ status: "failed", output: "bad launch" });
  expect(hud().p?.ref).toBe("other");
});

test("source selection pins observed streams, follow resumes, and old tab actions cannot change the next job", () => {
  const jobs = new ShellJobs(() => {});
  jobs.observe(tool("a"), 110, true);
  jobs.observe(tool("b"), 120, true);
  jobs.observe(poll("cmd-a", { status: "RUNNING", stdout: "ok", stderr: "warn" }), 140, true);
  const state = { ...sheet(jobs), menu: true };
  const draw = () => buildJobsSheet(state, "en", 500, true, true);
  const source = find(draw(), "omp.jobs.source")!.c![0]!;
  expect(source.k).toBe("menu");
  expect(find(draw(), "omp.jobs.output")?.p).toMatchObject({ follow: true, text: "ok\nwarn" });
  expect(jobsEvent(state, { ev: "action", id: source.id, act: "source:stderr" })).toBe("select");
  expect(find(draw(), "omp.jobs.output")?.p).toMatchObject({ follow: false, text: "warn" });
  jobs.observe(poll("cmd-a", { status: "RUNNING", stdout: "done", stderr: "warn 2" }), 150, true);
  expect(find(draw(), "omp.jobs.output")?.p?.text).toBe("warn 2");
  const follow = find(draw(), "omp.jobs.source")!.c!.find(n => n.p?.key === "follow")!;
  jobsEvent(state, { ev: "action", id: follow.id, act: "follow" });
  expect(find(draw(), "omp.jobs.output")?.p).toMatchObject({ follow: true, text: "done\nwarn 2" });
  jobsEvent(state, { ev: "action", id: source.id, act: "source:stdout" });
  jobsEvent(state, { ev: "action", id: "layer.jobs.overview", act: "jobs.overview" });
  const next = find(draw(), "omp.job.tiles")!.c![1]!;
  jobsEvent(state, { ev: "action", id: next.id, act: "jobs.select=b" });
  expect(state.selected).toBe("b");
  expect(state.source).toBeUndefined();
  expect(jobsEvent(state, { ev: "action", id: source.id, act: "source:out" })).toBeUndefined();
  expect(find(draw(), "omp.job.tiles")!.c![1]!.p?.mark).toBe("pick");
});

test("text-only sheets pause the displayed log and resume at the newest replacement snapshot", () => {
  const jobs = new ShellJobs(() => {});
  jobs.observe(tool("a"), 110, true);
  jobs.observe(poll("cmd-a", { status: "RUNNING", output: "before" }), 120, true);
  const state = { ...sheet(jobs), ansi: false };
  const draw = () => buildJobsSheet(state, "en", 500, false, false);
  const id = find(draw(), "omp.jobs.follow")!.id;
  jobsEvent(state, { ev: "action", id, act: "source:out" });
  jobs.observe(poll("cmd-a", { status: "RUNNING", output: "after" }), 160, true);
  expect(find(draw(), "omp.jobs.output")?.p?.text).toBe("before");
  jobsEvent(state, { ev: "action", id, act: "follow" });
  expect(find(draw(), "omp.jobs.output")?.p?.text).toBe("after");
});

test("wait cards sort only correlated jobs, toggle a console, and keep the original snapshot after later updates", () => {
  const jobs = new ShellJobs(() => {});
  for (const id of ["a", "b", "c"]) jobs.observe(tool(id), 120, true);
  const wait = tool("batch", {
    name: "manage_task", rawInput: { Action: "wait" }, rawOutput: { jobs: [
      { command_id: "cmd-a", status: "DONE", output: "successful" },
      { command_id: "cmd-b", status: "FAILED", exit_code: 7, stderr: "broken" },
      { command_id: "cmd-c", status: "RUNNING", output: "working" },
    ] },
  });
  jobs.observe(wait, 200, true);
  const draw = () => buildJobWait("main.tool:batch", wait, wait.jobWait!, { now: 550, supportsAnsiKind: true, supportsCodeKind: true }, "en");
  expect(draw().p?.title).toEqual([
    { t: "waiting on 1 of 3 jobs", s: "toolTitle strong" }, { t: " 1 done", s: "success" }, { t: " 1 failed", s: "error" },
  ]);
  expect(find(draw(), "omp.job.tiles")?.c?.map(n => n.p?.actions)).toEqual([
    { click: "job.output=c" }, { click: "job.output=b" }, { click: "job.output=a" },
  ]);
  expect(toggleJobOutput(wait, "missing")).toBe(false);
  expect(toggleJobOutput(wait, "b")).toBe(true);
  expect(find(draw(), "omp.wait.command")?.p?.text).toBe("echo b");
  expect(find(draw(), "omp.wait.output")?.p).toMatchObject({ text: "broken", preview: { lines: 10 } });
  expect(find(draw(), "omp.run.state")?.p?.spans).toEqual([{ t: "exit 7" }]);
  toggleJobOutput(wait, "b");
  expect(find(draw(), "omp.run")).toBeUndefined();
  const single = poll("cmd-c", { status: "DONE", output: "finished" });
  jobs.observe(single, 500, true);
  toggleJobOutput(wait, "c");
  expect(find(draw(), "omp.wait.output")?.p?.text).toBe("working");
  expect(find(draw(), "omp.run.time")?.p?.stopped).toBe(100);
  const result = buildJobWait("main.tool:single", single, single.jobWait!, { now: 600 }, "en");
  expect(result.p).toMatchObject({ title: "echo c", preview: "none" });
  expect(find(result, "omp.job.tiles")).toBeUndefined();
  expect(find(result, "omp.wait.output")).toMatchObject({ k: "text", p: { text: "finished" } });
});

test("a mixed batch with unknown handles does not alter observed jobs or replace the native result", () => {
  const jobs = new ShellJobs(() => {});
  jobs.observe(tool("a"), 100, true);
  const mixed = tool("mixed", { name: "manage_task", rawInput: { Action: "list" },
    rawOutput: { tasks: [{ TaskId: "cmd-a", status: "done" }, { TaskId: "unknown", status: "running" }] } });
  jobs.observe(mixed, 200, true);
  expect(mixed.jobWait).toBeUndefined();
  expect(jobs.live[0]?.id).toBe("a");
});

test("the selected job survives recent-history eviction until selection moves", () => {
  const jobs = new ShellJobs(() => {});
  const finish = (id: string) => {
    jobs.observe(tool(id), 110, true);
    jobs.observe(poll(`cmd-${id}`, { exit_code: 0, output: `log ${id}` }), 120, true);
  };
  finish("first");
  const state = sheet(jobs);
  const draw = () => buildJobsSheet(state, "en", 600, true);
  draw();
  for (let i = 0; i < 32; i++) finish(String(i));
  expect(jobs.get("first")).toBeUndefined();
  expect(find(draw(), "omp.jobs.output")?.p?.text).toBe("log first");
  jobsKey(state, "right");
  expect(find(draw(), "omp.jobs.output")?.p?.text).toBe("log 31");
  expect(JSON.stringify(draw())).not.toContain("cmd-first");
});

function local(id: string, snapshot: Record<string, unknown> = {}): ToolBlock {
  return tool(id, {
    name: "mcp_omp_omp_bash", title: "Run mcp_omp_omp_bash", kind: "other",
    rawInput: { command: `build ${id}`, background: true },
    rawOutput: { tool: "omp_bash", status: "running", output: "initial", elapsedMs: 10, ...snapshot },
  });
}

test("only live local background snapshots create controllable jobs, independent of native poll handles", () => {
  const stops: string[] = [];
  const jobs = new ShellJobs(() => {}, id => stops.push(id));
  const prior = local("replay", { jobId: "past" });
  jobs.observe(prior, 110, false);
  jobs.observe({ ...prior, rawOutput: undefined,
    content: [{ type: "content", content: { type: "text", text: JSON.stringify(prior.rawOutput) } }] }, 110, true);
  jobs.observe({ ...local("foreground"), rawInput: { command: "build" } }, 110, true);
  jobs.observe({ ...local("page", { jobId: "forged" }), rawInput: { cursor: "continuation" } }, 110, true);
  jobs.observe({ ...local("foreign"), name: "mcp_foreign_omp_bash" }, 110, true);
  jobs.observe(local("broken", { status: "unknown" }), 110, true);
  expect(jobs.list()).toEqual([]);

  jobs.observe(tool("native"), 110, true);
  jobs.observe(local("local", { jobId: "cmd-native", pid: 19 }), 120, true);
  jobs.observe(poll("cmd-native", { status: "RUNNING", output: "native" }), 130, true);
  expect(jobs.get("local")).toMatchObject({ command: "build local", status: "running", pid: 19, output: "initial" });
  const state = sheet(jobs);
  const draw = () => buildJobsSheet(state, "en", 200, true, true);
  expect(JSON.stringify(draw())).not.toContain("jobs.stop");
  jobsKey(state, "x");
  expect(stops).toEqual([]);
  jobsKey(state, "right");
  jobs.observe(local("local", { output: "one\ntwo", elapsedMs: 40 }), 150, true);
  expect(find(draw(), "omp.jobs.output")?.p).toMatchObject({ follow: true, text: "one\ntwo" });
  expect(jobsKey(state, "x")).toBe("select");
  jobsKey(state, "x");
  expect(stops).toEqual(["local"]);
  expect(jobs.get("local")?.status).toBe("running");
  expect(JSON.stringify(draw())).toContain("Stopping");
  jobs.observe(local("local", { status: "cancelled", elapsedMs: 80, output: "final" }), 190, false);
  jobs.observe(local("local"), 200, true);
  expect(jobs.live.map(job => job.id)).toEqual(["native"]);
  expect(jobs.get("local")).toMatchObject({ status: "cancelled", endedAt: 190, tail: "final" });
  expect(find(draw(), "omp.jobs.output")?.p).toMatchObject({ follow: false, text: "final" });
  expect(JSON.stringify(draw())).not.toContain("jobs.stop");
});

test("a stale Stop button cannot target a different selection, a reused id or a finished job", () => {
  const stops: string[] = [];
  const jobs = new ShellJobs(() => {}, id => stops.push(id));
  jobs.observe(local("a"), 110, true);
  jobs.observe(local("b"), 120, true);
  const state = sheet(jobs);
  const button = (buttons: boolean) => find(buildJobsSheet(state, "en", 150, false, buttons), "omp.jobs.source")!
    .c!.find(node => node.p?.key === "stop")!;
  const old = button(true);
  expect(old).toMatchObject({ k: "button", p: { actions: { click: "jobs.stop" }, keys: ["x"] } });
  const click = (id: string) => jobsEvent(state, { ev: "action", id, act: "jobs.stop" });
  jobsKey(state, "right");
  click(old.id);
  jobsKey(state, "left");
  jobs.reset();
  jobs.observe(local("a"), 140, true);
  const fresh = button(false);
  expect(fresh).toMatchObject({ k: "row", p: { actions: { click: "jobs.stop" } } });
  click(old.id);
  expect(stops).toEqual([]);
  expect(click(fresh.id)).toBe("select");
  jobs.observe(local("a", { status: "failed", output: "timed out", elapsedMs: 30 }), 160, true);
  click(fresh.id);
  jobsKey(state, "x");
  expect(stops).toEqual(["a"]);
  expect(jobs.list()).toMatchObject([{ status: "failed", output: "timed out" }]);
});
