import { expect, test } from "bun:test";
import { ShellJobs } from "../src/acp/jobs.ts";
import { applyShellAction, shellApprovalNotes } from "../src/ui/shell.ts";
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
