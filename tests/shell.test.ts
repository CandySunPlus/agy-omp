import { expect, test } from "bun:test";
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

test("a pending title is not a traced shell command or an elapsed execution", () => {
  const tool = call({ title: "Requesting approval", status: "pending", endedAt: undefined });
  const run = buildToolNode(tool, context).c![0]!;
  expect(run.c).toMatchObject([{ k: "code", p: { text: "Requesting approval" } }]);
});
