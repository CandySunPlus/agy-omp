import { describe, expect, test } from "bun:test";
import type { SubagentEvent, SubagentView } from "../src/acp/subagents.ts";
import { agentTool, taskBrief, taskModel } from "../src/ui/task-brief.ts";
import type { ToolBlock } from "../src/ui/transcript.ts";

const agent: SubagentView = {
  id: "call_001", role: "架构分析师", state: "running", inputTokens: 0, outputTokens: 0, activities: [],
  prompt: "你担任「架构分析师」，对项目 `/home/user/my repo` 分析依赖。只汇报一次。",
};

function spawn(rawInput: unknown): ToolBlock {
  return {
    id: "spawn", toolCallId: agent.id, name: "invoke_subagent", title: "Run invoke_subagent", kind: "other",
    status: "completed", content: [], locations: [], startedAt: 100, rawInput,
  };
}

const uuid = "8a08767b-5d1c-4c0a-ad5e-f1ee24c934be";
const secret = `ghp_${"a1".repeat(16)}`;

describe("taskBrief", () => {
  test("prefers a real brief but skips generic tool titles and repeated roles", () => {
    const Description = "Trace\n import  cycles";
    expect(taskBrief(agent, spawn({ toolSummary: "Check layering", Description }))).toBe("Check layering");
    expect(taskBrief(agent, spawn({ toolSummary: "Run spawn_subagent", Description }))).toBe("Trace import cycles");
    expect(taskBrief(agent, spawn({ toolSummary: "Run invoke_subagent", Description: agent.role }))).toBe("分析依赖。");
    expect(taskBrief({ ...agent, role: "Reviewer", prompt: "You are the Reviewer. In the project `C:\\work tree`, check imports." }))
      .toBe("check imports.");
  });

  test("reduces a direct file assignment to its first sentence and basename", () => {
    const Prompt = "请只读取 `/tmp/tmp.abc/sample/arch.txt` 这一个文件，并将其完整内容原样回报一次。严格遵守：不要执行任何命令。";
    expect(taskBrief({ ...agent, prompt: undefined }, spawn({ Role: agent.role, TypeName: "reader", Prompt })))
      .toBe("请只读取 arch.txt 这一个文件，并将其完整内容原样回报一次。");
  });

  test("does not substitute private input or a bare role for an absent task", () => {
    const tool = spawn({ CommandLine: "private command", Message: "private message", Role: agent.role });
    for (const prompt of [undefined, "你担任「架构分析师」", "你担任「架构分析师」，对项目 `/private`", "Read /private/file",
      `Report to ${uuid}`, "Run `echo private`", `Check ${secret}`, `Read \`/private/${secret}\``]) {
      expect(taskBrief({ ...agent, prompt }, tool)).toBeUndefined();
    }
    expect(taskBrief(agent, spawn({ toolSummary: `Check ${secret}` }))).toBe("分析依赖。");
  });

  test("keeps composed characters intact at the truncation boundary", () => {
    const prompt = "解".repeat(70) + "e\u0301".repeat(12);
    expect(taskBrief({ ...agent, prompt })).toBe("解".repeat(70) + "…");
  });
});

test("taskModel compacts known planner and worker ids without guessing an inherited model", () => {
  expect(taskModel("gemini-pro-orchestrator-neon")).toBe("Orch Neon");
  expect(taskModel("gemini-4-neon-high")).toBe("Neon H");
  expect(taskModel("Gemini 4 Hydrogen (XHigh)")).toBe("Hydrogen XH");
  expect(taskModel("local-model")).toBe("local-model");
  for (const model of ["inherit", secret, uuid, "/private/model"]) expect(taskModel(model)).toBeUndefined();
});

describe("agentTool", () => {
  const read: SubagentEvent = { kind: "tool", state: "run", at: 100, tool: "read_file", text: "read_file 树.ts" };

  test("uses only the running public event, even with parallel calls", () => {
    const events: SubagentEvent[] = [read, { ...read, tool: "send_message", state: "done", endedAt: 150 }];
    expect(agentTool({ ...agent, events }, 300)).toEqual({ name: "read_file", intent: "树.ts", age: 200 });
    expect(agentTool({ ...agent, state: "reported", events }, 300)).toBeNull();
    expect(agentTool({ ...agent, events: [{ ...read, state: undefined }], activities: ["run_command"] }, 300)).toBeNull();
    expect(agentTool({ ...agent, events: [{ ...read, kind: "message" }] }, 300)).toBeNull();
  });

  test("never treats commands, arbitrary event text, full paths or tokens as an intent", () => {
    for (const text of ["private text", "read_file C:\\private\\a.ts", "read_file /private/a.ts", `read_file ${secret}`, `read_file ${uuid}`]) {
      expect(agentTool({ ...agent, events: [{ ...read, text }] }, 99)).toEqual({ name: "read_file", age: 0 });
    }
    const command = { ...read, tool: "run_command", text: "run_command echo private" };
    expect(agentTool({ ...agent, events: [command] }, 101)).toEqual({ name: "run_command", age: 1 });
  });
});
