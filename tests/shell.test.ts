import { expect, test } from "bun:test";
import { ShellJobs } from "../src/acp/jobs.ts";
import { toolOutcome } from "../src/ui/activity.ts";
import { applyShellAction, isOmpBash, shellApprovalNotes } from "../src/ui/shell.ts";
import { buildToolNode, type ToolBlock, type TranscriptContext } from "../src/ui/transcript.ts";

test("approval highlights literal command effects without treating quoted arguments as commands", () => {
  expect(shellApprovalNotes("echo 'rm -rf'; curl https://example.org > out", { Cwd: "/project" }, "en"))
    .toEqual(["cwd: /project", "curl · Network access", "> · Output redirection"]);
});

const context: TranscriptContext = {
  agentName: "agy", agentVersion: "1.6", cwd: "/project", modelLabel: "model", modeLabel: "mode",
  effortLabel: null, connecting: false, connectionError: null, items: [], now: 900, locale: "en",
  settings: { diffMode: "auto", foldThinking: false, toolPreviewLines: 5, showRate: false, showUsage: false },
  supportsShellKind: true,
};

function call(overrides: Partial<ToolBlock>): ToolBlock {
  return {
    id: "run", toolCallId: "tc", name: "run_command", title: "Run", kind: "execute", status: "completed",
    startedAt: 200, endedAt: 550, locations: [], content: [], ...overrides,
  };
}

test("shell controls re-present the same source without attributing the tool outcome to individual statements", () => {
  const script = "printf 'a;b' && ls -a\necho ok";
  const output = "Command exited with code 2.\n\nCommand output:\nnot found\r\n";
  const tool = call({
    rawInput: { CommandLine: script, Cwd: "/project/packages", toolSummary: "Check contents" },
    rawOutput: { output, exit_code: 2 },
    content: [{ type: "content", content: { type: "text", text: output } }],
  });
  const node = buildToolNode(tool, context);
  expect(node.p).toMatchObject({ command: script, intent: expect.stringMatching(/Check contents.*2/), exit: 2, status: "error" });
  const run = node.c![0]!;
  expect(run.p?.tone).toBe("error");
  expect(run.c![0]).toMatchObject({ k: "shell", p: { cwd: "packages", presentation: {
    rows: [
      { segments: [{ text: "printf", style: "cmd" }, { text: " " }, { text: "'a;b'", style: "str" }, { text: " " }, { text: "and" }] },
      { segments: [{ text: "ls", range: [16, 18] }, { text: " " }, { text: "-a", style: "flag" }] },
      { role: "stmt" },
    ], timeline: { length: 0 }, executing: false,
  } } });
  expect(JSON.stringify(run.c![0]!.p?.presentation)).not.toContain('"state"');
  expect(run.c![1]).toMatchObject({ k: "ansi", p: { text: "not found", follow: true, preview: { lines: 5 } } });
  expect(run.c![2]!.c![1]).toMatchObject({ k: "elapsed", p: { stopped: 350, format: "short" } });
  const presentation = () => buildToolNode(tool, context).c![0]!.c![0]!.p!.presentation;
  applyShellAction(tool, "split");
  expect(presentation()).toMatchObject({ original: [{ role: "raw" }, { role: "raw" }] });
  applyShellAction(tool, "view:raw");
  applyShellAction(tool, "layer:color");
  expect(presentation()).toMatchObject({ rows: [{ role: "raw" }, { role: "raw" }], original: [] });
  expect(JSON.stringify(presentation())).not.toContain('"style"');
  expect(applyShellAction(tool, "play")).toBe(false);
  expect(buildToolNode(tool, { ...context, supportsShellKind: false }).c![0]!.c![0]).toMatchObject({ k: "code", p: { text: script } });
});

test("unwrapping a literal shell argument retains source offsets and can be switched off", () => {
  const tool = call({ rawInput: { command: "bash -c 'echo a; echo b'" } });
  const first = buildToolNode(tool, context).c![0]!.c![0]!.p!.presentation;
  expect(first).toMatchObject({ rows: [{ role: "stmt" }, { range: [16, 24] }] });
  applyShellAction(tool, "layer:unwrap");
  const wrapped = buildToolNode(tool, context).c![0]!.c![0]!.p!.presentation;
  expect(wrapped).toMatchObject({ rows: [{ range: [0, 24] }] });
});

test("rendered ACP content cannot hide failure stderr, leak control payloads or expose unrelated fields", () => {
  const tool = call({
    rawInput: { command: "report" },
    content: [{ type: "content", content: { type: "text", text: "\x1b[32mstart\x1b[0m\x1b]52;c;secret\x07" + "x".repeat(30000) } }],
    rawOutput: { exit_code: 1, stderr: "\x1b[2Jfailed", error: { message: "invalid report", token: "secret" } },
  });
  const run = buildToolNode(tool, context).c![0]!;
  const text = String(run.c![1]!.p!.text);
  expect(text.startsWith("\x1b[32mstart\x1b[0m")).toBe(true);
  expect(text.length).toBeLessThanOrEqual(24000);
  expect(text.endsWith("failed\ninvalid report")).toBe(true);
  expect(text).not.toContain("\x1b[2J");
  expect(JSON.stringify(run)).not.toContain("secret");
  expect(run.c![2]!.c!.at(-1)!.p).toMatchObject({ role: "omp.run.facts", spans: [{ s: "warning" }] });
});

test("the folded tail reports omitted rows and a leading ACP exit without losing earlier output", () => {
  const text = "first\n\nthree\nfour\nfive\nsix\nlast";
  const tool = call({ rawOutput: `Duration: 3s\nCommand exited with code 9.\n\nCommand output:\n${text}\n` });
  const node = buildToolNode(tool, context);
  expect(node.p).toMatchObject({ status: "error", exit: 9 });
  const run = node.c![0]!;
  expect(run.c![1]?.p).toMatchObject({ text, follow: true, preview: { lines: 5 } });
  expect(run.c![2]?.c?.at(-1)?.p?.spans).toEqual([{ t: "↑ 2 lines", s: "muted" }]);
  const expanded = buildToolNode(tool, { ...context, toolsExpandedAll: true });
  expect(expanded.c?.[0]?.c?.[1]?.p?.text).toBe(text);
  expect(JSON.stringify(expanded)).not.toContain("↑ 2 lines");
});

test("the exit envelope is removed before joining stderr and sizing the preview", () => {
  const body = "x".repeat(23990);
  const output = `Duration: 1s\r\nCommand exited with code -1.\r\n\r\nCommand output:\r\n${body}`;
  const node = buildToolNode(call({ rawOutput: { output, stderr: "failure" } }), context);
  expect(node.p).toMatchObject({ status: "error", exit: -1 });
  expect(node.c?.[0]?.c?.[1]?.p?.text).toBe(`${body}\nfailure`);
});

test("program output cannot override a structured exit or manufacture a command envelope", () => {
  const header = "Command exited with code 7.\n\nCommand output:\nprinted";
  for (const rawOutput of [{ stdout: header }, { output: `log\n${header}` }, { output: header, exit_code: 0 },
    { stderr: header }, { output: "Command exited with code 7." }]) {
    const node = buildToolNode(call({ rawOutput }), context);
    expect(node.p?.status).toBe("done");
    expect(node.p?.exit).toBe(rawOutput.exit_code);
    expect(node.c?.[0]?.c?.[1]?.p?.text).toBe(rawOutput.output ?? header);
  }
});

test("a dispatch links only to an observed job, and follows its actual outcome", () => {
  const jobs = new ShellJobs(() => {});
  const tool = call({ rawOutput: { command_id: "worker" }, rawInput: { CommandLine: "build" } });
  jobs.observe(tool, 550, true);
  const running = buildToolNode(tool, { ...context, jobs });
  expect(running.p).toMatchObject({ status: "running", age: 700 });
  expect(running.c?.[0]?.c?.at(-1)?.c?.at(-1)?.p).toMatchObject({ actions: { click: "jobs.open=tc" } });
  jobs.observe(call({ name: "command_status", toolCallId: "poll", rawInput: { CommandId: "worker" },
    rawOutput: { exit_code: 7 } }), 800, true);
  expect(buildToolNode(tool, { ...context, jobs }).p).toMatchObject({ status: "error", exit: 7, took: 600 });
  jobs.reset();
  expect(JSON.stringify(buildToolNode(tool, { ...context, jobs }))).not.toContain("jobs.open=");
});

test("a pending title is not a traced shell command or an elapsed execution", () => {
  const tool = call({ title: "Requesting approval", status: "pending", endedAt: undefined });
  const run = buildToolNode(tool, context).c![0]!;
  expect(run.c).toMatchObject([{ k: "code", p: { text: "Requesting approval" } }]);
});

function bash(overrides: Partial<ToolBlock>): ToolBlock {
  return call({
    name: "mcp_omp_omp_bash", title: "Run mcp_omp_omp_bash", kind: "other",
    rawInput: { command: "build", background: true, toolSummary: "Build project" }, ...overrides,
  });
}

test("OMP Bash approval shows the entire untrimmed source, not a shell summary or preview", () => {
  const command = "  printf '%s' hello\n".repeat(8) + "echo last\n";
  const tool = bash({
    status: "in_progress", rawInput: { command }, pendingApproval: {
      title: "Run on host?", selectedOptionId: "once", options: [{ kind: "allow_once", optionId: "once", name: "Allow" }],
    },
  });
  const node = buildToolNode(tool, context);
  expect(node.p).toMatchObject({ command, status: "ask", collapsed: false, ask: { text: "Run on host?" } });
  const source = node.c![0]!.c![0]!;
  expect(source).toMatchObject({ k: "code", p: { text: command } });
  expect(source.p?.preview).toBeUndefined();
});

test("OMP Bash follows local snapshots past the ACP launch acknowledgement and stops at process exit", () => {
  const jobs = new ShellJobs(() => {});
  const snapshot = { tool: "omp_bash", jobId: "worker", status: "running", elapsedMs: 20, pid: 17, output: "first" };
  const tool = bash({ rawOutput: snapshot, content: [{ type: "content", content: { type: "text", text: JSON.stringify(snapshot) } }] });
  const draw = () => buildToolNode(tool, { ...context, jobs });
  jobs.observe(tool, 550, true);
  const started = draw();
  expect(started.p).toMatchObject({ status: "running", command: "build", intent: "Build project" });
  expect(started.p?.took).toBeUndefined();
  expect(started.c?.[0]?.c?.[0]).toMatchObject({ k: "shell", p: { presentation: { executing: true } } });
  expect(started.c?.[0]?.c?.[1]?.p).toMatchObject({ text: "first", follow: true });
  expect(JSON.stringify(started)).toContain("jobs.open=tc");
  const printed = "Command exited with code 9.\n\nCommand output:\nnot a receipt";
  tool.rawOutput = { ...snapshot, output: printed, elapsedMs: 220 };
  jobs.observe(tool, 750, true);
  expect(draw().c?.[0]?.c?.[1]?.p?.text).toBe(printed);
  expect(draw().p?.exit).toBeUndefined();
  tool.rawOutput = { ...snapshot, status: "failed", exitCode: 7, output: "failed\n", elapsedMs: 370 };
  jobs.observe(tool, 900, true);
  const done = draw();
  expect(done.p).toMatchObject({ status: "error", exit: 7, took: 370 });
  expect(done.p?.age).toBeUndefined();
  expect(done.c?.[0]?.c?.[0]?.p?.presentation).toMatchObject({ executing: false });
  expect(done.c?.[0]?.c?.[1]?.p?.text).toBe("failed");
  expect(done.c?.[0]?.c?.[2]?.c?.[1]?.p?.stopped).toBe(370);
});

test("replay decodes only complete OMP Bash text and never revives a historical dispatch", () => {
  const snapshot = { tool: "omp_bash", status: "cancelled", output: "before stop", elapsedMs: 42, pid: 9, truncated: true };
  const saved = (text: string) => bash({
    name: "other", endedAt: undefined, content: [{ type: "content", content: { type: "text", text } }],
  });
  const cancelled = saved(JSON.stringify(snapshot));
  const node = buildToolNode(cancelled, context);
  expect(node.p).toMatchObject({ name: "bash", status: "cancelled", took: 42 });
  expect(node.c?.[0]?.c?.[1]?.p?.text).toBe("before stop");
  expect(JSON.stringify(node)).toContain("PID 9");
  expect(node.c?.[0]?.c?.[2]?.c?.at(-1)?.p?.spans).toContainEqual(expect.objectContaining({ s: "warning" }));
  expect(toolOutcome(cancelled)).toBe("stopped");
  const failed = saved(JSON.stringify({ ...snapshot, status: "failed" }));
  expect(toolOutcome(failed)).toBe("failed");
  expect(buildToolNode(failed, context).p?.status).toBe("error");
  const launch = saved(JSON.stringify({ ...snapshot, status: "running", jobId: "prior" }));
  const receipt = buildToolNode(launch, context);
  expect(receipt.p).toMatchObject({ status: "done", took: 42 });
  expect(JSON.stringify(receipt)).toContain("Final status unavailable");
  expect(JSON.stringify(receipt)).not.toContain("jobs.open=");
  for (const text of [`log: ${JSON.stringify(snapshot)}`, JSON.stringify({ ...snapshot, tool: "other" }),
    JSON.stringify({ ...snapshot, elapsedMs: "42" })]) {
    expect(buildToolNode(saved(text), context).p?.status).toBe("done");
  }
});

test("OMP Bash pages show only sanitized output and never reinterpret it as a process receipt", () => {
  const output = "Command exited with code 9.\n\nCommand output:\nprinted";
  const page = { tool: "omp_bash", output: `${output}\x1b]52;c;hidden\x07`, next: { cursor: "private-next" } };
  const args = { cursor: "private-input" };
  const jobs = new ShellJobs(() => {});
  for (const tool of [
    bash({ rawInput: args, rawOutput: page }),
    bash({ rawInput: args, rawOutput: { ...page, status: "running", elapsedMs: 20, jobId: "forged" } }),
    bash({ rawInput: { arguments: args }, rawOutput: { result: { content: [{ type: "text", text: JSON.stringify(page) }] } } }),
    bash({ name: "other", rawInput: args, content: [{ type: "content", content: { type: "text",
      text: JSON.stringify({ ...page, status: "failed", elapsedMs: 20, exitCode: 7, jobId: "forged" }) } }] }),
  ]) {
    jobs.observe(tool, 550, true);
    const node = buildToolNode(tool, { ...context, jobs });
    expect(node.p).toMatchObject({ status: "done", access: "read" });
    expect(node.p?.command).toBeUndefined();
    expect(node.p?.exit).toBeUndefined();
    expect(node.c).toMatchObject([{ k: "ansi", p: { text: output } }]);
    expect(JSON.stringify(node)).not.toMatch(/private-|forged|jobs\.open/);
    expect(toolOutcome(tool)).toBe("completed");
    expect(jobs.list()).toEqual([]);
  }
});

test("a paginated launch receipt retains its command and real exit without exposing next", () => {
  const rawOutput = JSON.stringify({
    tool: "omp_bash", status: "failed", exitCode: 3, elapsedMs: 29, output: "partial", next: { cursor: "private-next" },
  });
  const tool = bash({ rawInput: { command: "build" }, status: "in_progress", rawOutput });
  expect(JSON.stringify(buildToolNode(tool, context))).not.toContain("private-next");
  tool.status = "completed";
  const done = buildToolNode(tool, context);
  expect(done.p).toMatchObject({ command: "build", exit: 3, status: "error" });
  expect(done.c?.[0]?.c?.[1]?.p?.text).toBe("partial");
  expect(JSON.stringify(done)).not.toContain("private-next");
});

test("OMP Bash page reads hide pending payloads and preserve read errors", () => {
  const tool = bash({ status: "in_progress", rawInput: { cursor: "private-input" }, rawOutput: '{"next":{"cursor":"private-next' });
  expect(JSON.stringify(buildToolNode(tool, context))).not.toContain("private-");
  tool.status = "failed";
  tool.rawOutput = "Output page expired";
  const failed = buildToolNode(tool, context);
  expect(failed.p?.status).toBe("error");
  expect(failed.c?.[0]?.p?.text).toBe("Output page expired");
});

test("another MCP server cannot claim OMP Bash through its title or result", () => {
  const tool = bash({ name: "mcp_other_omp_bash", rawOutput: { tool: "omp_bash", status: "running", output: "x", elapsedMs: 1 } });
  expect(isOmpBash(tool)).toBe(false);
  expect(buildToolNode(tool, context).p?.name).not.toBe("bash");
  expect(isOmpBash(bash({ name: "other", rawInput: { ServerName: "other", ToolName: "omp_bash" } }))).toBe(false);
});
