import { describe, expect, test } from "bun:test";
import type { SubagentView } from "../src/acp/subagents.ts";
import { AGY_OMP_SURFACE_CSS, GIT_EVENT_MIN_INTERVAL_MS, shouldRefreshGitSummary } from "../src/app.ts";
import { detectSecretsInText } from "../src/editor/secrets.ts";
import { buildDockRegion, DRAFT_EDITOR_ID } from "../src/ui/composer.ts";
import {
  buildFileTreeNodes,
  buildLayerRegion,
  buildNormalizedEffortBar,
  COMPLETE_ITEM_PREFIX,
  COMPLETE_LIST_ID,
  computeGhostText,
  computeInlineArgHint,
} from "../src/ui/overlays.ts";
import { buildMainRegion, buildToolNode, type ToolBlock, type TranscriptItem, type UiSettings } from "../src/ui/transcript.ts";
import { AGY_OMP_VERSION } from "../src/version.ts";

function descendant(node: import("../src/tsp/types.ts").TspNode | undefined, id: string): import("../src/tsp/types.ts").TspNode | undefined {
  if (node?.id === id) return node;
  for (const child of node?.c ?? []) {
    const match = descendant(child, id);
    if (match) return match;
  }
}

const SETTINGS: UiSettings = {
  diffMode: "auto",
  foldThinking: false,
  toolPreviewLines: 6,
  showRate: true,
  showUsage: true,
};

describe("OMP UI Builders (Tern ACP parity)", () => {
  test("charts completed tables as native SVG without mutating the message or duplicating usage", () => {
    const table = "| Quarter | Revenue |\n| --- | ---: |\n| Q1 | 10 |\n| Q2 | 20 |\n| Q3 | 30 |\n| Q4 | 40 |";
    const text = `${table}\n\n说明\n\n${table}`;
    const reply: TranscriptItem = { id: "r", kind: "reply", text, at: 1, live: true };
    const render = (autoGraph = true) => buildMainRegion({
      agentName: "Antigravity", agentVersion: "1.6", cwd: "/workspace",
      modelLabel: "Test", modeLabel: "Default", effortLabel: null,
      connecting: false, connectionError: null, now: 10, settings: SETTINGS,
      items: [reply], autoGraph,
    }).c![1]!.c!;
    const streaming = render();
    expect(streaming[1]?.p?.text).toStartWith("```svg\n<svg");
    expect(streaming[2]?.p?.stream).toBe(true);
    expect(streaming[2]?.p?.text).not.toContain("Q4");
    reply.live = false;
    expect(render(false).map(n => n.p?.text)).toEqual([text]);
    reply.interrupted = true;
    expect(render().map(n => n.p?.text)).toEqual([text]);
    reply.interrupted = false;
    reply.durationMs = 9;
    const nodes = render();
    expect(nodes.map(n => n.k)).toEqual(["md", "md", "md", "md", "row"]);
    for (const chart of [nodes[1], nodes[3]]) {
      expect(chart?.p?.text).toStartWith("```svg\n<svg");
      expect(chart?.p?.text).toContain("var(--");
      expect(chart?.p?.text).toContain("Revenue");
    }
    expect(`${nodes[0]?.p?.text}${nodes[2]?.p?.text}`).toBe(text);
    expect(reply.text).toBe(text);
    expect(render().filter(n => n.k === "row")).toHaveLength(1);
    delete reply.durationMs;
    for (const source of [
      `\`\`\`md\n\n${table}\n\`\`\``, `~~~md\n\n${table}\n\n~~~`,
      `:::details Sample\n\n${table}\n\n:::`, table.replace(/\d0/g, "10"),
      table.replace(/\d0/g, "N/A"), table.split("\n").slice(0, 4).join("\n"),
    ]) {
      reply.text = source;
      expect(render().map(n => n.p?.text)).toEqual([source]);
    }
  });

  test("renders a direct welcome card for Tern's empty-session layout", () => {
    const main = buildMainRegion({
      agentName: "Google Antigravity",
      agentVersion: "1.5.30",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      logoBlobId: "sha256-test",
      connecting: false,
      connectionError: null,
      items: [],
      settings: SETTINGS,
      now: 1000,
    });
    expect(main.id).toBe("main");
    const welcome = main.c?.[0];
    expect(welcome?.id).toBe("main.e0");
    expect(welcome?.k).toBe("card");
    expect(welcome?.p?.role).toBe("omp.welcome");

    const lockup = welcome?.c?.find((n) => n.id === "main.e0.lockup");
    expect(lockup?.c?.find((n) => n.id === "main.e0.lockup.logo")?.p?.blob).toBe("sha256-test");
    const mark = lockup?.c?.find((n) => n.id === "main.e0.lockup.mark");
    expect(mark?.c?.find((n) => n.id === "main.e0.lockup.mark.version")?.p?.spans).toEqual([
      { t: "1.5.30", s: "dim" },
    ]);
    expect(welcome?.c?.some((n) => n.id === "main.e0.tip")).toBe(false);

    const noAgentMain = buildMainRegion({
      agentName: "Google Antigravity",
      agentVersion: "",
      appVersion: "9.9.9",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: null,
      connecting: false,
      connectionError: null,
      items: [],
      settings: SETTINGS,
      now: 1000,
    });
    const noAgentMark = noAgentMain.c?.[0]?.c
      ?.find((n) => n.id === "main.e0.lockup")
      ?.c?.find((n) => n.id === "main.e0.lockup.mark");
    expect(noAgentMark?.c?.some((n) => n.id === "main.e0.lockup.mark.version")).toBe(false);
  });

  test("renders flat main children for prompts, thoughts, todo plan, bash, edit, read, reply, and notices", () => {
    const items: TranscriptItem[] = [
      { id: "p1", kind: "prompt", at: 1000, text: "Inspect repo" },
      {
        id: "th1",
        kind: "thought",
        at: 1100,
        data: { id: "th1", text: "Planning steps", startedAt: 1100, endedAt: 1600, live: false },
      },
      {
        id: "pl1",
        kind: "plan",
        at: 1650,
        status: "running",
        entries: [
          { content: "Run tests", status: "completed", priority: "high" },
          { content: "Patch bug", status: "in_progress", priority: "medium" },
        ],
      },
      {
        id: "t-bash",
        kind: "tool",
        at: 1700,
        data: {
          id: "t-bash",
          toolCallId: "tc-bash",
          name: "bash",
          title: "git status",
          kind: "execute",
          status: "completed",
          startedAt: 1700,
          endedAt: 2200,
          rawInput: { command: "git status" },
          content: [{ type: "content", content: { type: "text", text: "On branch main" } }],
          locations: [],
        },
      },
      {
        id: "t-edit",
        kind: "tool",
        at: 2300,
        data: {
          id: "t-edit",
          toolCallId: "tc-edit",
          name: "edit",
          title: "src/app.ts",
          kind: "edit",
          status: "completed",
          startedAt: 2300,
          endedAt: 2400,
          content: [
            {
              type: "diff",
              path: "/workspace/src/app.ts",
              oldText: "const a = 1;\n",
              newText: "const a = 2;\n",
            },
          ],
          locations: [{ path: "/workspace/src/app.ts", line: 1 }],
        },
      },
      {
        id: "t-read",
        kind: "tool",
        at: 2450,
        data: {
          id: "t-read",
          toolCallId: "tc-read",
          name: "read",
          title: "README.md",
          kind: "read",
          status: "completed",
          startedAt: 2450,
          endedAt: 2500,
          content: [],
          locations: [{ path: "/workspace/README.md", line: 1 }],
        },
      },
      {
        id: "r1",
        kind: "reply",
        at: 2600,
        text: "All done.",
        live: false,
        durationMs: 1600,
      },
      {
        id: "an1",
        kind: "agent-notice",
        at: 2700,
        severity: "warning",
        title: "Heads up",
        description: "Check logs",
      },
      {
        id: "n1",
        kind: "notice",
        at: 2800,
        severity: "info",
        text: "Copied last reply",
      },
    ];

    const main = buildMainRegion({
      agentName: "Google Antigravity",
      agentVersion: "1.5.30",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      items,
      settings: SETTINGS,
      now: 3000,
    });

    const kids = main.c ?? [];
    expect(kids[0]?.p?.role).toBe("omp.welcome.block");
    expect(kids[0]?.c?.[1]?.c?.some((n) => n.id === "main.e0.tip")).toBe(true);
    expect(kids.map((n) => n.id)).toEqual([
      "main.e0",
      "main.p1",
      "main.th1",
      "main.pl1",
      "main.tool:tc-bash",
      "main.tool:tc-edit",
      "main.tool:tc-read",
      "main.r1",
      "main.an1",
      "main.n1",
    ]);

    // Prompt card with hover tools
    const promptNode = kids[1];
    expect(promptNode?.k).toBe("card");
    expect(promptNode?.p?.role).toBe("omp.user");
    expect(promptNode?.p?.chatPart).toBe("prompt");
    const toolsRow = promptNode?.c?.find((n) => n.id === "main.p1.tools");
    expect(toolsRow?.p?.role).toBe("omp.user.tools");
    expect(toolsRow?.c?.find((n) => n.id === "main.p1.tools.copy")?.p?.actions).toEqual({
      click: "copy-message",
    });
    expect(toolsRow?.c?.find((n) => n.id === "main.p1.tools.edit")?.p?.actions).toEqual({
      click: "edit-message",
    });

    // Thought section collapsed when completed (even when foldThinking is false)
    const thoughtSec = kids[2]?.c?.[0];
    expect(thoughtSec?.k).toBe("section");
    expect(thoughtSec?.p?.role).toBe("omp.thinking");
    expect(thoughtSec?.p?.collapsed).toBe(true);
    expect(thoughtSec?.p?.took).toBe(500);

    // Plan todo node
    const planNode = kids[3];
    expect(planNode?.k).toBe("tool");
    expect(planNode?.p?.role).toBe("omp.tool.todo");
    expect(planNode?.p?.target).toBe("1/2");
    expect(planNode?.c?.[0]?.k).toBe("checklist");

    // Bash tool uses omp.run + omp.run.foot
    const bashNode = kids[4];
    expect(bashNode?.k).toBe("tool");
    expect(bashNode?.p?.role).toBe("omp.tool.bash");
    expect(bashNode?.p?.frame).toBe("card");
    expect(bashNode?.p?.preview).toBe("children");
    const runCol = bashNode?.c?.[0];
    expect(runCol?.p?.role).toBe("omp.run");
    expect(runCol?.c?.some((n) => n.id === "main.tool:tc-bash.run.foot")).toBe(true);

    // Edit tool uses card frame + structured diff hunks + meta diff stat
    const editNode = kids[5];
    expect(editNode?.k).toBe("tool");
    expect(editNode?.p?.frame).toBe("card");
    expect(editNode?.p?.meta).toEqual(["+1 −1"]);
    const diffChild = editNode?.c?.find((n) => n.k === "diff");
    expect(Array.isArray(diffChild?.p?.hunks)).toBe(true);

    // Read tool is compact inline row with preview: "none"
    const readNode = kids[6];
    expect(readNode?.k).toBe("tool");
    expect(readNode?.p?.frame).toBe("inline");
    expect(readNode?.p?.preview).toBe("none");

    // Reply includes omp.turn.usage footer when complete
    const replyNode = kids[7];
    expect(replyNode?.p?.role).toBe("omp.assistant");
    expect(replyNode?.c?.some((n) => n.p?.role === "omp.turn.usage")).toBe(true);

    // Agent notice section & UI notice row
    expect(kids[8]?.k).toBe("section");
    expect(kids[8]?.p?.role).toBe("omp.notice.agent");
    expect(kids[9]?.k).toBe("row");
    expect(kids[9]?.p?.role).toBe("omp.notice.info");
  });

  test("tracks child state independently of completed ACP delegation and preserves approval controls", () => {
    const agent: SubagentView = {
      id: "tc-1",
      role: "Reviewer",
      model: "Neon",
      prompt: "Check totals\nand tax",
      state: "running",
      startedAt: 1500,
      inputTokens: 40,
      outputTokens: 8,
      activities: ["Read orders", "Search VAT"],
    };
    const tool: ToolBlock = {
      id: "t1",
      toolCallId: agent.id,
      name: "invoke_subagent",
      kind: "other",
      title: "Invoke",
      status: "completed",
      startedAt: 1000,
      endedAt: 1100,
      subagent: agent,
      content: [],
      locations: [],
      rawOutput: { thought: "private reasoning" },
    };
    const ctx = {
      agentName: "agy",
      agentVersion: "1",
      modelLabel: "Neon",
      modeLabel: "Default",
      effortLabel: null,
      connecting: false,
      connectionError: null,
      cwd: "/work",
      settings: SETTINGS,
      now: 3000,
      items: [],
      supportsAgentKind: true,
    };
    const live = buildToolNode(tool, ctx);
    expect(live.k).toBe("agent");
    expect(live.p).toMatchObject({
      name: "Reviewer",
      model: "Neon",
      status: "running",
      collapsed: true,
      task: [{ t: "Check totals and tax" }, { s: "muted", t: " · Search VAT" }],
      stats: { tokens: 48, age: 1500 },
    });
    expect(live.p?.stats).not.toHaveProperty("done");
    expect(live.p?.stats).not.toHaveProperty("took");
    expect(live.c?.find((n) => n.p?.role === "omp.task.assignment")?.p?.text).toBe(agent.prompt);
    expect(live.c?.find((n) => n.p?.key === "activity")?.p?.spans).toEqual([
      { s: "muted", t: "Read orders\nSearch VAT" },
    ]);
    expect(JSON.stringify(live)).not.toContain("private reasoning");

    const report = { ...agent, state: "reported" as const, endedAt: 2500, result: "Tax matches" };
    const completed = buildToolNode({ ...tool, subagent: report }, { ...ctx, toolsExpandedAll: true });
    expect(completed.p).toMatchObject({ status: "done", collapsed: false, stats: { took: 1000 } });
    expect(completed.c?.find((n) => n.p?.role === "omp.task.output")?.p?.text).toBe(report.result);
    const fallback = buildToolNode({ ...tool, subagent: report }, { ...ctx, supportsAgentKind: false });
    expect(fallback.k).toBe("tool");
    expect(fallback.p).toMatchObject({ status: "done", took: 1000 });
    expect(fallback.c).toEqual(completed.c);
    expect(JSON.stringify(fallback)).not.toContain("private reasoning");

    const delegated = buildToolNode({ ...tool, subagent: { ...agent, state: "delegated" } }, ctx);
    expect(delegated.p?.status).toBe("pending");
    expect(delegated.p?.badges).toBeUndefined();
    expect(delegated.p?.stats).not.toHaveProperty("took");
    expect(buildToolNode({ ...tool, status: "failed" }, ctx).p?.status).toBe("failed");
    expect(buildToolNode({ ...tool, status: "cancelled" }, ctx).p?.status).toBe("aborted");
    const pending = buildToolNode({
      ...tool,
      pendingApproval: {
        title: "Allow review?",
        options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }],
        selectedOptionId: "yes",
      },
    }, ctx);
    expect(pending.k).toBe("tool");
    expect(pending.p).toMatchObject({ status: "ask", collapsed: false, ask: { text: "Allow review?" } });
    expect(buildToolNode({ ...tool, approved: "denied" }, ctx).p).toMatchObject({
      status: "error",
      approved: "denied",
    });
  });

  test("opens the localized hub from the native pill on hosts without a tray", () => {
    const child = {
      role: "Review", model: "Neon", startedAt: 1000, inputTokens: 3, outputTokens: 5,
      activities: ["Read files", "Check totals"], timeline: "+0s  Read files\n+1s  Check totals",
    };
    const subagents: SubagentView[] = [
      { ...child, id: "one", state: "reported", endedAt: 3000, result: "Totals match" },
      { ...child, id: "two", state: "failed", result: "Permission denied" },
      { ...child, id: "three", state: "running" },
      { ...child, id: "four", state: "stopped" },
      { ...child, id: "five", state: "delegated" },
    ];
    const dock = buildDockRegion({
      subagents,
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Neon",
      modeLabel: "Default",
      effortLevel: null,
      hasModeOption: false,
      hasEffortOption: false,
      usage: null,
      tokensPerSec: 0,
      settings: SETTINGS,
      locale: "zh",
      now: 5000,
    });
    const pill = dock.c?.find((n) => n.p?.role === "omp.hud")?.c?.[0];
    expect(pill?.p?.role).toBe("omp.hud.pill");
    expect(pill?.c?.[0]?.p).toMatchObject({
      role: "omp.hud.seg", aria: "2 个代理运行中", actions: { click: "agents.open" },
    });
    expect(pill?.c?.[0]?.c?.[1]?.p?.spans).toEqual([{ t: "2", s: "num" }]);
    expect(dock.c?.some(n => n.p?.role === "omp.tray")).toBe(false);
    expect(JSON.stringify(pill)).not.toContain("Totals match");
  });

  test("renders dock HUD, queue, context meter, composer editor, and bar with Orchestrator seg", () => {
    const dock = buildDockRegion({
      draftText: "/co",
      cursor: 3,
      decor: [{ from: 0, to: 3, s: "accent" }],
      ghost: "ok ",
      busy: true,
      connecting: false,
      workingLabel: "Reading files",
      turnStartedAt: 1000,
      queuedPrompts: ["First follow-up", "Second follow-up"],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Orchestrator",
      modeLabel: "Default",
      effortLevel: "high",
      hasModeOption: true,
      hasEffortOption: true,
      isOrchestrator: true,
      orchestratorSummary: "Carbon → Neon",
      usage: { used: 25000, size: 100000 },
      tokensPerSec: 42.3,
      settings: SETTINGS,
      now: 5000,
    });

    expect(dock.id).toBe("dock");
    expect(dock.c?.map((n) => n.id)).toEqual(["dock.activity", "dock.queue", "dock.composer"]);

    const hud = dock.c?.[0]?.c?.[0];
    expect(hud?.p?.role).toBe("omp.hud.status");
    expect(hud?.c?.[0]?.p?.role).toBe("omp.working");

    const queue = dock.c?.[1];
    expect(queue?.p?.role).toBe("omp.queue");
    expect(queue?.c?.[0]?.p?.actions).toEqual({ click: "edit-queued:0" });
    expect(queue?.c?.[1]?.p?.actions).toEqual({ click: "edit-queued:1" });
    expect(queue?.c?.[0]?.c?.some((n) => n.p?.role === "omp.queue.count")).toBe(true);
    expect(queue?.c?.[1]?.c?.some((n) => n.p?.role === "omp.queue.edit")).toBe(true);

    const composer = dock.c?.[2];
    expect(composer?.p?.role).toBe("omp.editor");
    expect(composer?.p?.composerPart).toBe("composer");
    expect(composer?.c?.find((n) => n.id === "dock.composer.context")?.p?.value).toBe(0.25);

    const line = composer?.c?.find((n) => n.id === "dock.composer.line");
    const editor = line?.c?.find((n) => n.id === DRAFT_EDITOR_ID);
    expect(editor?.k).toBe("editor");
    expect(editor?.p?.ghost).toBe("ok ");
    expect(editor?.p?.placeholder).toContain("Queue follow-up (Enter)");
    expect(editor?.p?.placeholder).toContain("Steer now (Alt+Enter / Ctrl+Enter)");

    const bar = composer?.c?.find((n) => n.id === "dock.composer.bar");
    expect(bar?.p?.role).toBe("omp.composer.bar");
    const extras = bar?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(extras?.k).toBe("status");
    expect(extras?.c?.find((n) => n.id === "dock.composer.bar.extras.orch")?.p?.text).toBe("Carbon → Neon");
    expect(extras?.c?.find((n) => n.id === "dock.composer.bar.extras.delivery")).toBeUndefined();
    expect(extras?.c?.find((n) => n.id === "dock.composer.bar.extras.rate")?.p?.text).toBe("42.3 tok/s");
    // Draft is non-empty so send kbd is shown instead of Stop
    const sendBtn = bar?.c?.find((n) => n.id === "dock.composer.bar.send");
    expect(sendBtn?.k).toBe("kbd");
    expect(sendBtn?.c).toBeUndefined();
    expect(sendBtn?.p?.keys).toEqual(["enter"]);
    expect(sendBtn?.p?.role).toBe("omp.composer.send");
    expect(sendBtn?.p?.actions).toEqual({ click: "submit-draft" });
    expect(sendBtn?.p?.title).toContain("Queue");
    expect(sendBtn?.p?.title).toContain("⌥⏎ / ⌃⏎");
    expect(sendBtn?.p?.title).toContain("⌃Q");

    // Busy + send-immediately mode flips placeholder and send tooltip
    const steerBusy = buildDockRegion({
      draftText: "redirect",
      cursor: 8,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: null,
      hasModeOption: false,
      hasEffortOption: false,
      usage: null,
      tokensPerSec: 0,
      settings: { ...SETTINGS, queuedMessages: "send-immediately" },
      now: 2000,
    });
    const steerComposer = steerBusy.c?.find((n) => n.id === "dock.composer");
    const steerEditor = steerComposer?.c?.find((n) => n.id === "dock.composer.line")?.c?.find((n) => n.id === DRAFT_EDITOR_ID);
    expect(steerEditor?.p?.placeholder).toContain("Steer active turn (Enter)");
    expect(steerEditor?.p?.placeholder).toContain("Queue after turn (Alt+Enter / Ctrl+Enter)");
    const steerBar = steerComposer?.c?.find((n) => n.id === "dock.composer.bar");
    const steerExtras = steerBar?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(steerExtras?.c?.find((n) => n.id === "dock.composer.bar.extras.delivery")).toBeUndefined();
    const steerSendBtn = steerBar?.c?.find((n) => n.id === "dock.composer.bar.send");
    expect(steerSendBtn?.k).toBe("kbd");
    expect(steerSendBtn?.p?.tone).toBe("accent");
    expect(steerSendBtn?.p?.title).toContain("Steer active turn");
    expect(steerSendBtn?.p?.title).toContain("⌥⏎ / ⌃⏎");
    expect(steerSendBtn?.p?.title).toContain("⌃Q");

    // Idle hides delivery seg and shows busy shortcuts on send tooltip
    const idleDock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: null,
      hasModeOption: false,
      hasEffortOption: false,
      usage: null,
      tokensPerSec: 0,
      settings: SETTINGS,
      now: 2000,
    });
    const idleBar = idleDock.c
      ?.find((n) => n.id === "dock.composer")
      ?.c?.find((n) => n.id === "dock.composer.bar");
    const idleExtras = idleBar?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(idleExtras?.c?.find((n) => n.id === "dock.composer.bar.extras.delivery")).toBeUndefined();
    const idleSendBtn = idleBar?.c?.find((n) => n.id === "dock.composer.bar.send");
    expect(idleSendBtn?.k).toBe("kbd");
    expect(idleSendBtn?.p?.keys).toEqual(["enter"]);
    expect(idleSendBtn?.p?.title).toContain("Send");
    expect(idleSendBtn?.p?.title).toContain("⏎ Queue");
    expect(idleSendBtn?.p?.title).toContain("⌥⏎ / ⌃⏎ Steer");
    expect(idleSendBtn?.p?.title).toContain("⌃Q");

    const idleSteerDock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: null,
      hasModeOption: false,
      hasEffortOption: false,
      usage: null,
      tokensPerSec: 0,
      settings: { ...SETTINGS, queuedMessages: "send-immediately" },
      now: 2000,
    });
    const idleSteerSendTitle = idleSteerDock.c
      ?.find((n) => n.id === "dock.composer")
      ?.c?.find((n) => n.id === "dock.composer.bar")
      ?.c?.find((n) => n.id === "dock.composer.bar.send")?.p?.title;
    expect(idleSteerSendTitle).toContain("Send");
    expect(idleSteerSendTitle).toContain("⏎ Steer");
    expect(idleSteerSendTitle).toContain("⌥⏎ / ⌃⏎ Queue");
    expect(idleSteerSendTitle).toContain("⌃Q");

    // Empty draft while busy switches trailing action to Stop
    const busyEmpty = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: null,
      hasModeOption: false,
      hasEffortOption: false,
      usage: null,
      tokensPerSec: 0,
      settings: SETTINGS,
      now: 2000,
    });
    const busyBar = busyEmpty.c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar");
    expect(busyBar?.c?.some((n) => n.id === "dock.composer.bar.stop")).toBe(true);
  });

  test("renders always-present layer with permission modal, composer model picker + effort level, sessions cards, help, and caret completion", () => {
    const emptyLayer = buildLayerRegion({
      overlay: { type: "none" },
      completion: null,
      permission: null,
    });
    expect(emptyLayer).toEqual({ id: "layer", k: "col", c: [] });

    // Permission bottom overlay
    const permLayer = buildLayerRegion({
      overlay: { type: "none" },
      completion: null,
      permission: {
        toolCallId: "tc-perm",
        title: "Run `rm -rf build`?",
        detailCode: { text: "rm -rf build", lang: "bash" },
        options: [
          { optionId: "once", name: "Allow once", kind: "allow_once" },
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
    });
    const permNode = permLayer.c?.[0];
    expect(permNode?.id).toBe("layer.permission");
    expect(permNode?.k).toBe("overlay");
    expect(permNode?.p?.anchor).toBe("bottom");
    expect(permNode?.p?.role).toBe("omp.overlay.permission");
    const permFoot = permNode?.c?.find((n) => n.id === "layer.permission.foot");
    const primaryBtn = permFoot?.c?.find((n) => n.id === "layer.permission.foot.0");
    expect(primaryBtn?.p?.actions).toEqual({ click: "perm-opt:once" });

    // Caret completion overlay + ghost text
    const compState = {
      trigger: { kind: "slash" as const, triggerStart: 0, queryStart: 1, queryEnd: 3, query: "mo" },
      items: [
        { id: "cmd:model", label: "/model", detail: "Switch model", icon: "sparkles" },
        { id: "cmd:mode", label: "/mode", detail: "Switch mode", icon: "sliders" },
      ],
      selectedId: "cmd:model",
      preFiltered: true,
    };
    expect(computeGhostText(compState)).toBe("del ");
    const compLayer = buildLayerRegion({
      overlay: { type: "none" },
      completion: compState,
      permission: null,
    });
    const compOverlay = compLayer.c?.[0];
    expect(compOverlay?.id).toBe("layer.complete");
    expect(compOverlay?.k).toBe("overlay");
    expect(compOverlay?.p?.role).toBe("omp.autocomplete");
    expect(compOverlay?.p?.anchor).toEqual({ caret: DRAFT_EDITOR_ID });
    const listNode = compOverlay?.c?.[0]?.c?.[0];
    expect(listNode?.id).toBe(COMPLETE_LIST_ID);
    expect(listNode?.p?.selected).toBe(`${COMPLETE_ITEM_PREFIX}cmd:model`);

    // Model picker anchored to composer with level bar
    const modelLayer = buildLayerRegion({
      overlay: {
        type: "picker",
        state: {
          kind: "model",
          title: "Models",
          noun: "models",
          query: "",
          selectedId: "neon",
          currentId: "neon",
          loading: false,
          error: null,
          items: [{ id: "neon", label: "Gemini 4 Neon", detail: "Fast" }],
          level: {
            steps: [
              { id: "low", label: "Low" },
              { id: "high", label: "High" },
            ],
            value: "high",
          },
        },
      },
      completion: null,
      permission: null,
    });
    const modelPicker = modelLayer.c?.[0];
    expect(modelPicker?.id).toBe("layer.models");
    expect(modelPicker?.k).toBe("picker");
    expect(modelPicker?.p?.anchor).toBe("composer");
    expect(modelPicker?.p?.search).toBe("list");
    expect(modelPicker?.p?.density).toBe("snug");
    expect(modelPicker?.p?.actions).toEqual([]);
    expect((modelPicker?.p?.level as { value?: string })?.value).toBe("high");

    // Sessions picker with cards layout & folder scope action
    const sessLayer = buildLayerRegion({
      overlay: {
        type: "picker",
        state: {
          kind: "sessions",
          title: "Sessions",
          noun: "sessions",
          query: "",
          selectedId: "s1",
          currentId: null,
          loading: false,
          error: null,
          allFolders: false,
          items: [{ id: "s1", label: "Fix bug", detail: "C:/repo", facts: { when: 1000 } }],
        },
      },
      completion: null,
      permission: null,
    });
    expect(sessLayer.c?.[0]?.id).toBe("layer.sessions");
    expect(sessLayer.c?.[0]?.p?.layout).toBe("cards");
    expect((sessLayer.c?.[0]?.p?.actions as Array<{ id: string }>).some((a) => a.id === "scope")).toBe(true);

    // Help overlay
    const helpLayer = buildLayerRegion({
      overlay: { type: "help" },
      completion: null,
      permission: null,
    });
    expect(helpLayer.c?.[0]?.id).toBe("layer.help");
    expect(helpLayer.c?.[0]?.k).toBe("overlay");
    expect(helpLayer.c?.[0]?.p?.role).toBe("omp.overlay.hotkeys");
  });

  test("renders composer image & paste chips, transcript prompt images, and OMP-grade autocomplete items", () => {
    const img = {
      id: "img1",
      name: "screenshot.png",
      mimeType: "image/png" as const,
      data: "iVBORw0KGgo=",
      size: 145_000,
      width: 1920,
      height: 1080,
      blobId: "blob-img-1",
      path: "C:/tmp/screenshot.png",
    };
    const paste = {
      n: 1,
      token: "[Paste #1, +14 lines]",
      content: "const a = 1;\nconst b = 2;\nconst c = 3;",
      lineCount: 14,
      charCount: 320,
    };

    // Composer chips visible when attachments exist
    const dockWithChips = buildDockRegion({
      draftText: `[Paste #1, +14 lines] `,
      cursor: 22,
      decor: [{ from: 0, to: 21, s: "accent" }],
      attachedImages: [img],
      pastedTexts: [paste],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "high",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: SETTINGS,
      now: 1000,
    });
    const composer = dockWithChips.c?.find((n) => n.id === "dock.composer");
    const chipsRow = composer?.c?.find((n) => n.id === "dock.composer.chips");
    expect(chipsRow?.p?.hidden).toBe(false);
    expect(chipsRow?.c?.length).toBe(2);
    const imgChip = chipsRow?.c?.[0];
    expect(imgChip?.k).toBe("attachment");
    expect(imgChip?.p?.blob).toBe("blob-img-1");
    expect(imgChip?.p?.removable).toBe(true);
    expect(imgChip?.p?.meta).toBe("PNG · 1920×1080 · 142 KB");
    const pasteChip = chipsRow?.c?.[1];
    expect(pasteChip?.k).toBe("card");
    expect(pasteChip?.p?.role).toBe("omp.composer.chip");
    expect(pasteChip?.p?.kind).toBe("paste");
    expect(pasteChip?.p?.expansion).toBe(paste.content);
    expect(pasteChip?.p?.actions).toEqual({
      click: "preview-paste=1",
      menu: [{ id: "remove-paste=1", label: "Remove", icon: "x", danger: true }],
    });

    // Prompt node renders omp.user.images thumbnails
    const main = buildMainRegion({
      agentName: "Antigravity",
      agentVersion: "1.5.31",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      items: [{ id: "p-img", kind: "prompt", at: 1000, text: "Inspect this", images: [img] }],
      settings: SETTINGS,
      now: 2000,
    });
    const promptNode = main.c?.find((n) => n.id === "main.p-img");
    const imgsRow = promptNode?.c?.find((n) => n.id === "main.p-img.images");
    expect(imgsRow?.p?.role).toBe("omp.user.images");
    expect(imgsRow?.c?.[0]?.k).toBe("image");
    expect(imgsRow?.c?.[0]?.p?.role).toBe("omp.user.image");
    expect(imgsRow?.c?.[0]?.p?.blob).toBe("blob-img-1");

    // Rich autocomplete popup preserves distinct icons, mark spans, value, hint, tone, and footer status
    const compLayer = buildLayerRegion({
      overlay: { type: "none" },
      permission: null,
      completion: {
        trigger: { kind: "slash", triggerStart: 0, queryStart: 1, queryEnd: 3, query: "mo" },
        preFiltered: true,
        selectedId: "cmd:model",
        statusText: "2 commands · ↑↓ navigate · Tab complete",
        items: [
          {
            id: "cmd:model",
            label: "/model",
            detail: "Switch Antigravity model",
            icon: "sparkle",
            tone: "accent",
            value: "Neon (High)",
            hint: ["alt", "p"],
            hits: [[1, 3]],
          },
          {
            id: "cmd:mode",
            label: "/mode",
            detail: "Switch mode",
            icon: "sliders",
            tone: "accent",
            value: "Default",
            hint: ["alt", "m"],
            hits: [[1, 3]],
          },
        ],
      },
    });
    const selectCol = compLayer.c?.[0]?.c?.[0];
    const listNode = selectCol?.c?.[0];
    expect(listNode?.p?.max).toEqual({ lines: 10 });
    expect(listNode?.p?.filter).toBeUndefined();
    const firstItem = listNode?.c?.[0];
    expect(firstItem?.p?.icon).toBe("sparkle");
    expect(firstItem?.p?.tone).toBe("accent");
    expect(firstItem?.p?.label).toEqual([
      { t: "mo", s: "mark" },
      { t: "del" },
    ]);
    expect(firstItem?.p?.value).toEqual([{ t: "Neon (High)", s: "muted" }]);
    expect(firstItem?.p?.hint).toEqual(["alt", "p"]);
    const statusNode = selectCol?.c?.find((n) => n.id === "layer.complete.select.status");
    expect(statusNode?.p?.spans).toEqual([
      { t: "2 commands · ↑↓ navigate · Tab complete", s: "muted" },
    ]);

    // Inline argument ghost hint after `/ck:cook `
    expect(
      computeInlineArgHint("/ck:cook ", 9, (cmd) => (cmd === "ck:cook" ? "[--interactive | --fast] <task>" : undefined)),
    ).toBe("[--interactive | --fast] <task>");
  });

  test("renders dock todo HUD checklist, hostChips, and attachment variant", () => {
    const dock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      attachedImages: [
        {
          id: "img1",
          name: "snap.png",
          mimeType: "image/png",
          data: "AA==",
          width: 100,
          height: 100,
          size: 1200,
          blobId: "blob-1",
        },
      ],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "high",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      planEntries: [
        { content: "Inspect codebase", status: "completed", priority: "high" },
        { content: "Run tests", status: "in_progress", priority: "medium" },
      ],
      settings: {
        ...SETTINGS,
        showTodoHud: true,
        attachmentStyle: "tile",
        hostChips: ["place", "git"],
      },
      now: 1000,
    });

    const todoRow = dock.c?.find((n) => n.id === "dock.activity");
    expect(todoRow?.k).toBe("row");
    const checklist = todoRow?.c?.find((n) => n.id === "dock.todo.checklist");
    expect(checklist?.k).toBe("checklist");
    expect(checklist?.p?.mode).toBe("hud");

    const composer = dock.c?.find((n) => n.id === "dock.composer");
    const chips = composer?.c?.find((n) => n.id === "dock.composer.chips");
    expect(chips?.c?.[0]?.p?.variant).toBe("tile");

    const bar = composer?.c?.find((n) => n.id === "dock.composer.bar");
    expect(bar?.p?.hostChips).toEqual(["place"]);
  });

  test("renders self-drawn composer git branch chip and strips git from Tern hostChips", () => {
    const baseDockCtx = {
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "high",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      now: 1000,
    };

    const dirtyDock = buildDockRegion({
      ...baseDockCtx,
      gitSummary: {
        branch: "feat/remote-git-chip",
        upstream: "origin/feat/remote-git-chip",
        ahead: 2,
        behind: 1,
        detached: false,
        staged: 3,
        modified: 4,
        untracked: 5,
        unmerged: 1,
      },
      settings: {
        ...SETTINGS,
        hostChips: ["place", "git", "pull"],
      },
    });
    const dirtyBar = dirtyDock.c
      ?.find((n) => n.id === "dock.composer")
      ?.c?.find((n) => n.id === "dock.composer.bar");
    expect(dirtyBar?.p?.hostChips).toEqual(["place", "pull"]);
    const dirtyExtras = dirtyBar?.c?.find((n) => n.id === "dock.composer.bar.extras");
    const gitSeg = dirtyExtras?.c?.find((n) => n.id === "dock.composer.bar.extras.git");
    expect(gitSeg?.k).toBe("seg");
    expect(gitSeg?.p).toMatchObject({
      side: "right",
      icon: "branch",
      priority: 15,
      min: { w: "10ch" },
      actions: { click: "open-git" },
      spans: [
        { t: "feat/remote-git-chip" },
        { t: " ●4", s: "warning mono" },
        { t: " +3", s: "success mono" },
        { t: " ?5", s: "muted mono" },
        { t: " !1", s: "error mono" },
        { t: " ↑2", s: "muted mono" },
        { t: " ↓1", s: "muted mono" },
      ],
    });
    expect(String(gitSeg?.p?.title)).toContain("feat/remote-git-chip");
    expect(String(gitSeg?.p?.title)).toContain("4 modified");
    expect(gitSeg?.p?.hovercard).toBeDefined();

    // Detached HEAD renders @<hash> with muted mono span and detached hovercard heading
    const detachedDock = buildDockRegion({
      ...baseDockCtx,
      gitSummary: {
        branch: "abc1234",
        ahead: 0,
        behind: 0,
        detached: true,
        staged: 0,
        modified: 0,
        untracked: 0,
        unmerged: 0,
      },
      settings: SETTINGS,
    });
    const detachedBar = detachedDock.c
      ?.find((n) => n.id === "dock.composer")
      ?.c?.find((n) => n.id === "dock.composer.bar");
    expect(detachedBar?.p?.hostChips).toEqual(["place", "pull"]);
    const detachedGitSeg = detachedBar?.c
      ?.find((n) => n.id === "dock.composer.bar.extras")
      ?.c?.find((n) => n.id === "dock.composer.bar.extras.git");
    expect(detachedGitSeg?.p?.spans).toEqual([{ t: "@abc1234", s: "muted mono" }]);
    expect(JSON.stringify(detachedGitSeg?.p?.hovercard)).toContain("HEAD (detached · abc1234)");

    // Omitting "git" hides the self-drawn seg and forwards remaining chips verbatim
    for (const chips of [["place"], []] as Array<Array<"place" | "git" | "pull">>) {
      const hiddenDock = buildDockRegion({
        ...baseDockCtx,
        gitSummary: {
          branch: "dev",
          ahead: 0,
          behind: 0,
          detached: false,
          staged: 0,
          modified: 0,
          untracked: 0,
          unmerged: 0,
        },
        settings: { ...SETTINGS, hostChips: chips },
      });
      const hiddenBar = hiddenDock.c
        ?.find((n) => n.id === "dock.composer")
        ?.c?.find((n) => n.id === "dock.composer.bar");
      expect(hiddenBar?.p?.hostChips).toEqual(chips);
      const hiddenExtras = hiddenBar?.c?.find((n) => n.id === "dock.composer.bar.extras");
      expect(hiddenExtras?.c?.some((n) => n.id === "dock.composer.bar.extras.git")).toBeFalsy();
    }

    // Refresh guard helper
    expect(
      shouldRefreshGitSummary({
        force: true,
        disposed: true,
        showGitChip: true,
        lastFetchAt: 0,
        now: 10_000,
        minIntervalMs: GIT_EVENT_MIN_INTERVAL_MS,
      }),
    ).toBe(false);
    expect(
      shouldRefreshGitSummary({
        force: true,
        disposed: false,
        showGitChip: false,
        lastFetchAt: 0,
        now: 10_000,
        minIntervalMs: GIT_EVENT_MIN_INTERVAL_MS,
      }),
    ).toBe(false);
    expect(
      shouldRefreshGitSummary({
        force: true,
        disposed: false,
        showGitChip: true,
        lastFetchAt: 9_900,
        now: 10_000,
        minIntervalMs: GIT_EVENT_MIN_INTERVAL_MS,
      }),
    ).toBe(true);
    expect(
      shouldRefreshGitSummary({
        force: false,
        disposed: false,
        showGitChip: true,
        lastFetchAt: 9_000,
        now: 10_000,
        minIntervalMs: GIT_EVENT_MIN_INTERVAL_MS,
      }),
    ).toBe(false);
    expect(
      shouldRefreshGitSummary({
        force: false,
        disposed: false,
        showGitChip: true,
        lastFetchAt: 8_000,
        now: 10_000,
        minIntervalMs: GIT_EVENT_MIN_INTERVAL_MS,
      }),
    ).toBe(true);
  });

  test("renders tool inline approvals, exit badge, intent, preview lines, json fallback, and toasts", () => {
    const main = buildMainRegion({
      agentName: "Google Antigravity",
      agentVersion: "1.5.32",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      supportsJsonKind: true,
      settings: { ...SETTINGS, toolPreviewLines: 14 },
      now: 2000,
      toast: {
        id: 7,
        text: "Copied to clipboard",
        sub: "2 lines",
        tone: "success",
        ttl: 3000,
      },
      items: [
        {
          id: "t-bash-ask",
          kind: "tool",
          at: 1000,
          data: {
            id: "t-bash-ask",
            toolCallId: "tc-bash-ask",
            name: "bash",
            title: "bun test",
            kind: "execute",
            status: "failed",
            startedAt: 1000,
            endedAt: 1500,
            exitCode: 2,
            intent: "Verify unit test suite",
            rawInput: { command: "bun test" },
            content: [],
            locations: [],
            pendingApproval: {
              title: "Run bun test?",
              selectedOptionId: "allow_session",
              options: [
                { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
                { optionId: "allow_session", name: "Allow session", kind: "allow_always" },
                { optionId: "deny", name: "Deny", kind: "reject_once" },
              ],
            },
          },
        },
        {
          id: "t-json",
          kind: "tool",
          at: 1600,
          data: {
            id: "t-json",
            toolCallId: "tc-json",
            name: "custom_lookup",
            title: "Inspect JSON payload",
            kind: "other",
            status: "completed",
            startedAt: 1600,
            endedAt: 1800,
            rawOutput: { ok: true, count: 4 },
            content: [],
            locations: [],
            pendingApproval: {
              title: "Read payload?",
              selectedOptionId: "allow_once",
              options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }],
            },
          },
        },
      ],
    });

    const bashNode = main.c?.find((n) => n.id === "main.tool:tc-bash-ask");
    expect(bashNode?.p?.status).toBe("ask");
    expect(bashNode?.p?.confirm).toBe("scopes");
    expect(bashNode?.p?.exit).toBe(2);
    expect(bashNode?.p?.intent).toBe("Verify unit test suite");
    expect(bashNode?.p?.tools).toEqual([{ id: "copy", label: "Copy" }]);
    expect(bashNode?.p?.ask).toMatchObject({
      text: "Run bun test?",
      scope: "allow_session",
    });

    const jsonTool = main.c?.find((n) => n.id === "main.tool:tc-json");
    expect(jsonTool?.p?.status).toBe("ask");
    expect(jsonTool?.p?.confirm).toBe("card");
    expect(jsonTool?.p?.preview).toEqual({ lines: 14 });
    expect(jsonTool?.p?.tools).toEqual([{ id: "copy", label: "Copy" }]);
    expect(jsonTool?.c?.[0]).toMatchObject({
      id: "main.tool:tc-json.raw",
      k: "json",
      p: { key: "raw", value: { ok: true, count: 4 }, open: 1 },
    });

    const toastNode = main.c?.find((n) => n.id === "main.toast.7");
    expect(toastNode).toMatchObject({
      k: "toast",
      p: {
        text: "Copied to clipboard",
        sub: "2 lines",
        tone: "success",
        ttl: 3000,
      },
    });
  });

  test("renders rich pickers, liquid scope-bar autocomplete, and /context stats panel", () => {
    const richLayer = buildLayerRegion({
      autocompleteStyle: "bar",
      overlay: {
        type: "picker",
        state: {
          kind: "skills",
          title: "Skills & Commands",
          noun: "skills",
          query: "",
          selectedId: "ck:cook",
          currentId: null,
          loading: false,
          error: null,
          scopes: [
            { id: "all", label: "All", count: 2 },
            { id: "built-in", label: "Built-in", count: 1 },
            { id: "project", label: "Project", count: 1 },
          ],
          scope: "built-in",
          scopeStyle: "rail",
          tabs: [
            { id: "all", label: "All", count: 2 },
            { id: "recent", label: "Recent", count: 1 },
          ],
          tab: "all",
          previewMode: "aside",
          previewChildren: [
            { id: "layer.skills.preview.body", k: "md", p: { key: "body", text: "# Cook" } },
          ],
          confirm: { text: "Run selected skill?", act: "run", label: "Run" },
          items: [
            {
              id: "ck:cook",
              label: "/ck:cook",
              detail: "Implement features",
              scopeId: "built-in",
              mark: { text: "G", icon: "provider:google" },
              badges: [{ text: "skill", tone: "accent" }],
            },
            {
              id: "local:lint",
              label: "/local:lint",
              detail: "Project linter",
              scopeId: "project",
            },
          ],
        },
      },
      completion: null,
      permission: null,
    });

    const skillsPicker = richLayer.c?.find((n) => n.id === "layer.skills");
    expect(skillsPicker?.k).toBe("picker");
    expect(skillsPicker?.p?.scopeStyle).toBe("rail");
    expect(skillsPicker?.p?.scope).toBe("built-in");
    expect(skillsPicker?.p?.preview).toBe("aside");
    expect(skillsPicker?.p?.confirm).toEqual({
      text: "Run selected skill?",
      act: "run",
      label: "Run",
    });
    expect((skillsPicker?.p?.items as Array<{ id: string }>).map((i) => i.id)).toEqual(["ck:cook"]);
    expect(skillsPicker?.c?.[0]?.id).toBe("layer.skills.preview.body");

    const barLayer = buildLayerRegion({
      autocompleteStyle: "bar",
      overlay: { type: "none" },
      completion: {
        trigger: { kind: "slash", triggerStart: 0, queryStart: 1, queryEnd: 3, query: "ck" },
        selectedId: "ck:cook",
        scopes: [
          { id: "all", label: "All", count: 1 },
          { id: "skills", label: "Skills", count: 1 },
        ],
        scope: "skills",
        items: [
          {
            id: "ck:cook",
            label: "/ck:cook",
            detail: "Implement features",
            group: "Skills",
            value: "[--fast]",
            icon: "layers",
          },
        ],
      },
      permission: null,
    });

    const barComplete = barLayer.c?.find((n) => n.id === "layer.complete");
    expect(barComplete?.k).toBe("picker");
    expect(barComplete?.p?.modal).toBe(false);
    expect(barComplete?.p?.search).toBe("bar");
    expect(barComplete?.p?.anchor).toEqual({
      caret: DRAFT_EDITOR_ID,
      query: { from: 1, to: 3 },
    });
    expect(barComplete?.p?.scope).toBe("skills");

    const ctxLayer = buildLayerRegion({
      overlay: {
        type: "context",
        data: {
          sessionId: "sess-123",
          cwd: "D:/Vsense/Light/platform",
          agentVersion: "1.5.32",
          appVersion: AGY_OMP_VERSION,
          modelLabel: "Orchestrator (Neon)",
          effortLabel: "High",
          modeLabel: "Default",
          isOrchestrator: true,
          orchestratorSummary: "Neon H -> Hydrogen H",
          usage: { used: 250000, size: 1000000 },
          turnCount: 4,
          skillCount: 12,
          toolCount: 9,
        },
      },
      completion: null,
      permission: null,
    });

    const ctxOverlay = ctxLayer.c?.find((n) => n.id === "layer.context");
    expect(ctxOverlay?.k).toBe("overlay");
    expect(ctxOverlay?.p?.role).toBe("omp.overlay.context");
    const ctxBody = ctxOverlay?.c?.find((n) => n.id === "layer.context.body");
    expect(ctxBody?.c?.some((n) => n.id === "layer.context.body.stats" && n.k === "stats")).toBe(true);
    expect(ctxBody?.c?.some((n) => n.id === "layer.context.body.meter" && n.k === "meter")).toBe(true);
    const kvNode = ctxBody?.c?.find((n) => n.id === "layer.context.body.kv");
    expect(kvNode?.k).toBe("kv");
    expect(kvNode?.p?.items).toContainEqual({
      k: "Version",
      v: `agy 1.5.32 · agy-omp ${AGY_OMP_VERSION}`,
    });
    expect(kvNode?.p?.items).toContainEqual({ k: "Orchestrator", v: "Neon H -> Hydrogen H" });

    // Quota bar segment in dock + omp.overlay.usage modal
    const quotaSnap = {
      fetchedAt: Date.parse("2026-12-17T08:05:00Z"),
      groups: [
        {
          name: "Gemini Models",
          description: "Gemini 4 Neon, Orchestrator (Neon)",
          buckets: [
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remainingFraction: 0.93,
              usedFraction: 0.07,
              remainingPct: 93,
              usedPct: 7,
              resetTime: "2026-12-17T11:57:24Z",
            },
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remainingFraction: 0.43,
              usedFraction: 0.57,
              remainingPct: 43,
              usedPct: 57,
              resetTime: "2026-12-22T14:57:24Z",
            },
          ],
        },
      ],
    };

    const dockWithQuota = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Orchestrator (Neon)",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: { used: 10000, size: 1000000 },
      quota: quotaSnap,
      tokensPerSec: 0,
      settings: SETTINGS,
      now: Date.parse("2026-12-17T08:05:00Z"),
    });
    const composerBar = dockWithQuota.c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar");
    const barIds = (composerBar?.c ?? []).map((n) => n.id);
    const extrasIdx = barIds.indexOf("dock.composer.bar.extras");
    const usageIdx = barIds.indexOf("dock.composer.bar.usage");
    const sendIdx = barIds.indexOf("dock.composer.bar.send");
    expect(extrasIdx).toBeGreaterThanOrEqual(0);
    expect(usageIdx).toBe(extrasIdx + 1);
    expect(sendIdx).toBe(usageIdx + 1);

    const extras = composerBar?.c?.[extrasIdx];
    expect((extras?.c ?? []).some((n) => n.id === "dock.composer.bar.extras.quota")).toBe(false);

    const usageNode = composerBar?.c?.[usageIdx];
    expect(usageNode?.k).toBe("text");
    expect(usageNode?.p?.key).toBe("usage");
    expect(usageNode?.p?.role).toBe("omp.composer.usage");
    expect(usageNode?.p?.text).toBe("5h 93% · wk 43%");
    expect(usageNode?.p?.wrap).toBe("none");
    expect(usageNode?.p?.tone).toBeUndefined();
    expect(usageNode?.p?.actions).toEqual({ click: "open-usage" });

    // Omitted when showUsage is false or quota is null
    const dockHiddenUsage = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Orchestrator (Neon)",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: { used: 10000, size: 1000000 },
      quota: quotaSnap,
      tokensPerSec: 0,
      settings: { ...SETTINGS, showUsage: false },
      now: Date.parse("2026-12-17T08:05:00Z"),
    });
    const hiddenBar = dockHiddenUsage.c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar");
    expect(hiddenBar?.c?.some((n) => n.id === "dock.composer.bar.usage")).toBe(false);

    const dockNullQuota = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Orchestrator (Neon)",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: { used: 10000, size: 1000000 },
      quota: null,
      tokensPerSec: 0,
      settings: SETTINGS,
      now: Date.parse("2026-12-17T08:05:00Z"),
    });
    const nullQuotaBar = dockNullQuota.c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar");
    expect(nullQuotaBar?.c?.some((n) => n.id === "dock.composer.bar.usage")).toBe(false);

    // Warning and error tones propagate to dock.composer.bar.usage
    const makeToneDock = (remainingPct: number) =>
      buildDockRegion({
        draftText: "",
        cursor: 0,
        decor: [],
        busy: false,
        connecting: false,
        workingLabel: "Working",
        turnStartedAt: null,
        queuedPrompts: [],
        hasPendingPermission: false,
        hasModalOverlay: false,
        modelLabel: "Orchestrator (Neon)",
        modeLabel: "Default",
        effortLevel: "High",
        hasModeOption: true,
        hasEffortOption: true,
        usage: null,
        quota: {
          fetchedAt: Date.parse("2026-12-17T08:05:00Z"),
          groups: [
            {
              name: "Gemini Models",
              description: "Orchestrator (Neon)",
              buckets: [
                {
                  id: "gemini-5h",
                  name: "Five Hour Limit Remaining",
                  window: "5h",
                  remainingFraction: remainingPct / 100,
                  usedFraction: 1 - remainingPct / 100,
                  remainingPct,
                  usedPct: 100 - remainingPct,
                  resetTime: null,
                },
              ],
            },
          ],
        },
        tokensPerSec: 0,
        settings: SETTINGS,
        now: Date.parse("2026-12-17T08:05:00Z"),
      });
    const warnUsage = makeToneDock(20).c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar")?.c?.find((n) => n.id === "dock.composer.bar.usage");
    expect(warnUsage?.p?.tone).toBe("warning");
    const errUsage = makeToneDock(8).c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar")?.c?.find((n) => n.id === "dock.composer.bar.usage");
    expect(errUsage?.p?.tone).toBe("error");

    const usageLayer = buildLayerRegion({
      overlay: {
        type: "usage",
        data: {
          snapshot: quotaSnap,
          loading: false,
          activeModelLabel: "Orchestrator (Neon)",
          sessionUsage: { used: 10000, size: 1000000 },
          turnCount: 3,
          now: Date.parse("2026-12-17T08:05:00Z"),
        },
      },
      completion: null,
      permission: null,
    });
    const usageOverlay = usageLayer.c?.find((n) => n.id === "layer.usage");
    expect(usageOverlay?.p?.role).toBe("omp.overlay.usage");
    const usageBody = usageOverlay?.c?.find((n) => n.id === "layer.usage.body");
    expect(descendant(usageBody, "layer.usage.body.stats")?.p?.role).toBe("omp.usage.stats");
    expect(descendant(usageBody, "layer.usage.body.group.0")?.p?.role).toBe("omp.usage.provider");
    expect(descendant(usageOverlay, "layer.usage.foot.refresh")?.p?.actions).toBeDefined();

    // YOLO mode renders warning tone and bolt icon in the composer mode chip
    const yoloDock = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "YOLO",
      isYoloMode: true,
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: SETTINGS,
      now: 2000,
    });
    const yoloBar = yoloDock.c?.find((n) => n.id === "dock.composer")?.c?.find((n) => n.id === "dock.composer.bar");
    const yoloModeChip = yoloBar?.c?.find((n) => n.id === "dock.composer.bar.mode");
    expect(yoloModeChip?.p?.tone).toBe("warning");
    expect(yoloModeChip?.c?.find((n) => n.id === "dock.composer.bar.mode.icon")?.p).toMatchObject({
      name: "bolt",
      tone: "warning",
    });
    expect(yoloModeChip?.c?.find((n) => n.id === "dock.composer.bar.mode.name")?.p).toMatchObject({
      text: "YOLO",
      tone: "warning",
    });
  });
  test("handles Always fold thinking (foldThinking) across live and completed thinking sections", () => {
    const liveThought: TranscriptItem = {
      id: "th-live",
      kind: "thought",
      at: 1000,
      data: { id: "th-live", text: "Reasoning…", startedAt: 1000, live: true },
    };
    const doneThought: TranscriptItem = {
      id: "th-done",
      kind: "thought",
      at: 2000,
      data: { id: "th-done", text: "Finished", startedAt: 2000, endedAt: 2500, live: false },
    };

    const unfoldMain = buildMainRegion({
      agentName: "Antigravity",
      agentVersion: "1.5.32",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      items: [liveThought, doneThought],
      settings: { ...SETTINGS, foldThinking: false },
      now: 3000,
    });
    expect(unfoldMain.c?.[1]?.c?.[0]?.p).toMatchObject({ live: true, collapsed: false });
    expect(unfoldMain.c?.[2]?.c?.[0]?.p).toMatchObject({ live: false, collapsed: true });

    const alwaysFoldMain = buildMainRegion({
      agentName: "Antigravity",
      agentVersion: "1.5.32",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      items: [liveThought, doneThought],
      settings: { ...SETTINGS, foldThinking: true },
      now: 3000,
    });
    expect(alwaysFoldMain.c?.[1]?.c?.[0]?.p?.collapsed).toBe(true);
    expect(alwaysFoldMain.c?.[2]?.c?.[0]?.p?.collapsed).toBe(true);
  });

  test("renders native rate node, paste-preview doc/code fallback, and streaming diff.stream", () => {
    const dockWithRate = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 42.34,
      supportsRateKind: true,
      settings: SETTINGS,
      now: 2000,
    });
    const rateBar = dockWithRate.c
      ?.find((n) => n.id === "dock.composer")
      ?.c?.find((n) => n.id === "dock.composer.bar");
    const rateNode = rateBar?.c?.find((n) => n.id === "dock.composer.bar.rate");
    expect(rateNode).toMatchObject({
      id: "dock.composer.bar.rate",
      k: "rate",
      p: { role: "omp.composer.rate", value: 42.3, unit: "tok/s" },
    });
    const extrasNode = rateBar?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(extrasNode?.c?.some((n) => n.id === "dock.composer.bar.extras.rate")).toBeFalsy();

    const paste = {
      n: 1,
      token: "[Paste #1, +3 lines]",
      content: '{"ok": true}\n',
      lineCount: 3,
      charCount: 13,
    };
    const previewDocLayer = buildLayerRegion({
      overlay: {
        type: "paste-preview",
        data: { paste, supportsDocKind: true },
      },
      completion: null,
      permission: null,
    });
    const chipPreviewDoc = previewDocLayer.c?.[0];
    expect(chipPreviewDoc?.id).toBe("layer.chipPreview");
    expect(chipPreviewDoc?.k).toBe("overlay");
    expect(chipPreviewDoc?.p?.role).toBe("omp.composer.chipPreview");
    expect(chipPreviewDoc?.p?.anchor).toEqual({
      node: "dock.composer.chips.paste:1",
      side: "above",
    });
    expect(chipPreviewDoc?.c?.[0]).toMatchObject({
      id: "layer.chipPreview.body",
      k: "doc",
      p: { edit: true, text: paste.content },
    });

    const previewCodeLayer = buildLayerRegion({
      overlay: {
        type: "paste-preview",
        data: { paste, supportsDocKind: false },
      },
      completion: null,
      permission: null,
    });
    expect(previewCodeLayer.c?.[0]?.c?.[0]).toMatchObject({
      id: "layer.chipPreview.body",
      k: "code",
      p: { lang: "json", text: paste.content },
    });

    const mainDiff = buildMainRegion({
      agentName: "Google Antigravity",
      agentVersion: "1.5.32",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      settings: SETTINGS,
      now: 2000,
      items: [
        {
          id: "t-live",
          kind: "tool",
          at: 1000,
          data: {
            id: "t-live",
            toolCallId: "tc-live",
            name: "edit",
            title: "src/app.ts",
            kind: "edit",
            status: "in_progress",
            startedAt: 1000,
            content: [
              {
                type: "diff",
                path: "/workspace/src/app.ts",
                oldText: "const x = 1;\n",
                newText: "const x = 2;\n",
              },
            ],
            locations: [],
          },
        },
        {
          id: "t-done",
          kind: "tool",
          at: 1500,
          data: {
            id: "t-done",
            toolCallId: "tc-done",
            name: "edit",
            title: "src/app.ts",
            kind: "edit",
            status: "completed",
            startedAt: 1500,
            endedAt: 1800,
            content: [
              {
                type: "diff",
                path: "/workspace/src/app.ts",
                oldText: "const x = 1;\n",
                newText: "const x = 2;\n",
              },
            ],
            locations: [],
          },
        },
      ],
    });
    const liveDiff = mainDiff.c?.find((n) => n.id === "main.tool:tc-live")?.c?.[0];
    const doneDiff = mainDiff.c?.find((n) => n.id === "main.tool:tc-done")?.c?.[0];
    expect(liveDiff?.k).toBe("diff");
    expect(liveDiff?.p?.stream).toBe(true);
    expect(doneDiff?.k).toBe("diff");
    expect(doneDiff?.p?.stream).toBeUndefined();
  });

  test("renders omp.dock.dialog rising approval, secret paste prompt, standalone omp.composer.effort, and hovercards", () => {
    const quotaSnap = {
      fetchedAt: Date.parse("2026-12-17T08:05:00Z"),
      groups: [
        {
          name: "Gemini Models",
          description: "Gemini 4 Neon",
          buckets: [
            {
              id: "g5h",
              name: "Five Hour",
              window: "5h",
              remainingFraction: 0.9,
              usedFraction: 0.1,
              remainingPct: 90,
              usedPct: 10,
              resetTime: "2026-12-17T10:00:00Z",
            },
          ],
        },
      ],
    };

    const img = {
      id: "img1",
      name: "shot.png",
      mimeType: "image/png" as const,
      data: "AA==",
      width: 640,
      height: 480,
      size: 2048,
      blobId: "blob-shot",
    };
    const paste = {
      n: 1,
      token: "[Paste #1, +5 lines]",
      content: "line1\nline2\nline3\nline4\nline5",
      lineCount: 5,
      charCount: 29,
    };

    // Standalone effort chip + hovercards + annotate action
    const dockStandalone = buildDockRegion({
      draftText: "Refactor UI",
      cursor: 11,
      decor: [],
      attachedImages: [img],
      pastedTexts: [paste],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: true,
      hasModalOverlay: false,
      modelLabel: "Orchestrator (Neon)",
      modeLabel: "Default",
      effortLevel: "High",
      effortLevels: ["low", "medium", "high"],
      hasModeOption: true,
      hasEffortOption: true,
      isOrchestrator: true,
      orchestratorSummary: "Carbon → Neon",
      usage: null,
      quota: quotaSnap,
      tokensPerSec: 0,
      supportsAnnotate: true,
      supportsButtonKind: true,
      supportsButtonsKind: true,
      dockApproval: {
        toolCallId: "tc-rm",
        title: "Run rm -rf build",
        toolName: "bash",
        detailCode: { text: "rm -rf build", lang: "bash" },
        options: [
          { optionId: "once", name: "Allow once", kind: "allow_once" },
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
        selectedOptionId: "once",
        drafting: true,
        navigated: false,
        armed: false,
      },
      settings: { ...SETTINGS, compactThinkingLevel: false },
      now: Date.parse("2026-12-17T08:05:00Z"),
    });

    expect(dockStandalone.p?.transition).toBe("layout");
    const approvalWrapper = dockStandalone.c?.find((n) => n.id === "dock.approval");
    expect(approvalWrapper?.p?.role).toBe("omp.dock.dialog");
    expect(approvalWrapper?.p?.motionKey).toBe("dialog");

    const approvalCard = approvalWrapper?.c?.[0];
    expect(approvalCard?.p?.role).toBe("omp.approval");
    const termCol = approvalCard?.c?.find((n) => n.id === "dock.approval.term");
    expect(termCol?.c?.find((n) => n.id === "dock.approval.cmd")?.p?.role).toBe("omp.approval.cmd");
    const choices = approvalCard?.c?.find((n) => n.id === "dock.approval.choices");
    expect(choices?.p?.role).toBe("omp.approval.choices");
    expect(choices?.c?.[0]?.id).toBe("dock.approval.choices.always");
    const hint = approvalCard?.c
      ?.find((n) => n.id === "dock.approval.actions")
      ?.c?.find((n) => n.id === "dock.approval.hint");
    expect(hint?.p?.text).toBe("Arming…");

    const buttonsGroup = approvalCard?.c
      ?.find((n) => n.id === "dock.approval.actions")
      ?.c?.find((n) => n.id === "dock.approval.buttons");
    expect(buttonsGroup?.k).toBe("buttons");
    expect(buttonsGroup?.c?.map((b) => b.k)).toEqual(["button", "button"]);

    // Armed dock approval with draft displays steer deny hint
    const dockArmed = buildDockRegion({
      draftText: "skip build cleanup",
      cursor: 18,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "Waiting",
      turnStartedAt: 1000,
      queuedPrompts: [],
      hasPendingPermission: true,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      effortLevels: ["low", "medium", "high"],
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      dockApproval: {
        toolCallId: "tc-rm",
        title: "Run rm -rf build",
        options: [{ optionId: "once", name: "Allow once", kind: "allow_once" }],
        selectedOptionId: "once",
        drafting: true,
        navigated: false,
        armed: true,
      },
      settings: SETTINGS,
      now: 2000,
    });
    const armedHint = dockArmed.c
      ?.find((n) => n.id === "dock.approval")
      ?.c?.[0]?.c?.find((n) => n.id === "dock.approval.actions")
      ?.c?.find((n) => n.id === "dock.approval.hint");
    expect(armedHint?.p?.text).toBe("Enter denies and sends your message");

    // Composer standalone effort chip + hovercards + image annotate action
    const composer = dockStandalone.c?.find((n) => n.id === "dock.composer");
    expect(composer?.p?.folded).toBe(true);
    expect(descendant(composer, "dock.composer.line")?.p?.composerPart).toBe("fold-row");
    expect(descendant(composer, "dock.composer.bar")?.p?.composerPart).toBe("bar");
    // Taking the bar out of flow puts it over the editor during Tern's fold animation.
    expect(AGY_OMP_SURFACE_CSS).not.toMatch(/composer\.bar[^{]*\{[^}]*position:\s*absolute/);
    const chips = composer?.c?.find((n) => n.id === "dock.composer.chips");
    const imgChip = chips?.c?.find((n) => n.id === "dock.composer.chips.img:img1");
    expect(imgChip?.p?.hovercard).toBeDefined();
    expect(imgChip?.p?.actions).toEqual([
      { act: "preview-image", icon: "pen", title: "Preview & annotate" },
    ]);
    const pasteChip = chips?.c?.find((n) => n.id === "dock.composer.chips.paste:1");
    expect(pasteChip?.p?.hovercard).toBeDefined();

    const bar = composer?.c?.find((n) => n.id === "dock.composer.bar");
    const modelChip = bar?.c?.find((n) => n.id === "dock.composer.bar.model");
    expect(modelChip?.p?.hovercard).toBeDefined();
    expect(modelChip?.c?.find((n) => n.id === "dock.composer.bar.model.icon")?.k).toBe("icon");
    const effortChip = bar?.c?.find((n) => n.id === "dock.composer.bar.effort");
    expect(effortChip?.p?.role).toBe("omp.composer.effort");
    expect(effortChip?.p?.hovercard).toBeDefined();
    expect(effortChip?.c?.[0]).toMatchObject({
      k: "effort",
      p: { level: "high", levels: ["low", "medium", "high"] },
    });
    expect(effortChip?.c?.[1]).toMatchObject({ k: "text", p: { text: "high" } });

    const extras = bar?.c?.find((n) => n.id === "dock.composer.bar.extras");
    expect(extras?.c?.find((n) => n.id === "dock.composer.bar.extras.orch")?.p?.hovercard).toBeDefined();
    expect(bar?.c?.find((n) => n.id === "dock.composer.bar.usage")?.p?.hovercard).toBeDefined();

    // Compact mode moves effort back into model chip
    const dockCompact = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      effortLevels: ["low", "high"],
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      settings: { ...SETTINGS, compactThinkingLevel: true },
      now: 2000,
    });
    const compactBar = dockCompact.c
      ?.find((n) => n.id === "dock.composer")
      ?.c?.find((n) => n.id === "dock.composer.bar");
    expect(compactBar?.c?.some((n) => n.id === "dock.composer.bar.effort")).toBe(false);
    expect(
      compactBar?.c
        ?.find((n) => n.id === "dock.composer.bar.model")
        ?.c?.find((n) => n.id === "dock.composer.bar.model.effort")?.p?.levels,
    ).toEqual(["low", "high"]);

    // Secret paste prompt in dock.dialog
    const rawSecret = "OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop";
    const secrets = detectSecretsInText(rawSecret);
    const dockSecret = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: false,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: null,
      queuedPrompts: [],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: null,
      hasModeOption: true,
      hasEffortOption: false,
      usage: null,
      tokensPerSec: 0,
      secretPaste: { secrets, selected: "redact" },
      settings: SETTINGS,
      now: 2000,
    });
    const secretDialog = dockSecret.c?.find((n) => n.id === "dock.dialog");
    expect(secretDialog?.p?.role).toBe("omp.dock.dialog");
    const secretCard = secretDialog?.c?.[0];
    expect(secretCard?.p?.role).toBe("omp.overlay.hook-select");
    const censorText = secretCard?.c
      ?.find((n) => n.id === "dock.dialog.secret.head")
      ?.c?.find((n) => n.id === "dock.dialog.secret.line")
      ?.c?.find((n) => n.id === "dock.dialog.secret.value")
      ?.c?.find((n) => n.id === "dock.dialog.secret.censor")?.p?.spans as Array<{ t: string }>;
    expect(censorText[0]?.t).not.toContain("1234567890");
    const secretList = secretCard?.c?.find((n) => n.id === "dock.dialog.secret.options");
    expect(secretList?.c?.map((o) => o.id)).toEqual([
      "dock.dialog.secret.options.redact",
      "dock.dialog.secret.options.plain",
      "dock.dialog.secret.options.cancel",
    ]);
  });

  test("renders all 9 chatPart values, image preview annotate gating, and /usage + /context native kinds", () => {
    const main = buildMainRegion({
      agentName: "Google Antigravity",
      agentVersion: "1.5.32",
      cwd: "/workspace",
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLabel: "High",
      connecting: false,
      connectionError: null,
      settings: SETTINGS,
      now: 3000,
      items: [
        { id: "p1", kind: "prompt", at: 1000, text: "Check chatPart" },
        {
          id: "th1",
          kind: "thought",
          at: 1100,
          data: { id: "th1", text: "Thinking", startedAt: 1100, endedAt: 1200, live: false },
        },
        { id: "r1", kind: "reply", at: 1300, text: "Done", live: false },
        { id: "n-info", kind: "notice", at: 1400, severity: "info", text: "Folded note" },
        { id: "n-warn", kind: "notice", at: 1500, severity: "warning", text: "Visible warning" },
      ],
    });
    expect(main.c?.find((n) => n.id === "main.e0")?.p?.chatPart).toBe("welcome");
    expect(main.c?.find((n) => n.id === "main.p1")?.p?.chatPart).toBe("prompt");
    const thought = main.c?.find((n) => n.id === "main.th1");
    expect(thought?.p?.chatPart).toBe("reply");
    expect(thought?.c?.[0]?.p?.chatPart).toBe("thought");
    expect(main.c?.find((n) => n.id === "main.r1")?.p?.chatPart).toBe("reply");
    expect(main.c?.find((n) => n.id === "main.n-info")?.p?.chatPart).toBe("note");
    expect(main.c?.find((n) => n.id === "main.n-warn")?.p?.chatPart).toBe("notice");

    const dockParts = buildDockRegion({
      draftText: "",
      cursor: 0,
      decor: [],
      busy: true,
      connecting: false,
      workingLabel: "Working",
      turnStartedAt: 1000,
      queuedPrompts: ["queued"],
      hasPendingPermission: false,
      hasModalOverlay: false,
      modelLabel: "Gemini 4 Neon",
      modeLabel: "Default",
      effortLevel: "High",
      hasModeOption: true,
      hasEffortOption: true,
      usage: null,
      tokensPerSec: 0,
      planEntries: [{ content: "Task", status: "in_progress", priority: "high" }],
      settings: SETTINGS,
      now: 2000,
    });
    const activity = dockParts.c?.find(n => n.p?.role === "omp.hud.activity");
    expect(activity).toMatchObject({ k: "row", p: { align: "center", chatPart: "hud" } });
    expect(activity?.c?.[0]?.p?.chatPart).toBe("working");
    expect(activity?.c?.at(-1)).toMatchObject({ k: "checklist", p: { mode: "hud" } });
    expect(dockParts.c?.find((n) => n.id === "dock.queue")?.p?.chatPart).toBe("queue");

    // Image preview with and without annotate feature
    const img = {
      id: "img1",
      name: "snap.png",
      mimeType: "image/png" as const,
      data: "AA==",
      width: 200,
      height: 120,
      size: 512,
      blobId: "blob-snap",
    };
    const imgAnnotateLayer = buildLayerRegion({
      overlay: {
        type: "image-preview",
        data: { image: img, supportsAnnotate: true, supportsButtonKind: true, supportsButtonsKind: true },
      },
      completion: null,
      permission: null,
    });
    const imgOverlay = imgAnnotateLayer.c?.[0];
    expect(imgOverlay?.p?.anchor).toEqual({ node: "dock.composer.chips.img:img1", side: "above" });
    expect(imgOverlay?.c?.[0]).toMatchObject({
      id: "layer.chipPreview.body",
      k: "image",
      p: { blob: "blob-snap", actions: { click: "annotate" } },
    });

    const imgNoAnnotateLayer = buildLayerRegion({
      overlay: {
        type: "image-preview",
        data: { image: img, supportsAnnotate: false },
      },
      completion: null,
      permission: null,
    });
    expect(imgNoAnnotateLayer.c?.[0]?.c?.[0]?.p?.actions).toBeUndefined();

    // Native /usage with tabs, chart, rule, button, buttons
    const usageNativeLayer = buildLayerRegion({
      overlay: {
        type: "usage",
        data: {
          snapshot: {
            fetchedAt: Date.parse("2026-12-17T08:05:00Z"),
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "g5h",
                    name: "Five Hour",
                    window: "5h",
                    remainingFraction: 0.2,
                    usedFraction: 0.8,
                    remainingPct: 20,
                    usedPct: 80,
                    resetTime: "2026-12-17T10:00:00Z",
                  },
                ],
              },
            ],
          },
          loading: false,
          activeModelLabel: "Gemini 4 Neon",
          sessionUsage: null,
          turnCount: 2,
          tab: "overview",
          supportsTabsKind: true,
          supportsChartKind: true,
          supportsRuleKind: true,
          supportsButtonKind: true,
          supportsButtonsKind: true,
          now: Date.parse("2026-12-17T08:05:00Z"),
        },
      },
      completion: null,
      permission: null,
    });
    const usageBody = usageNativeLayer.c?.[0]?.c?.find((n) => n.id === "layer.usage.body");
    expect(descendant(usageBody, "layer.usage.body.tabs")?.k).toBe("tabs");
    expect(descendant(usageBody, "layer.usage.body.chart")?.k).toBe("chart");
    expect(descendant(usageBody, "layer.usage.body.rule")?.k).toBe("rule");
    const usageFoot = usageNativeLayer.c?.[0]?.c?.find((n) => n.id === "layer.usage.foot");
    expect(usageFoot?.c?.find((n) => n.id === "layer.usage.foot.buttons")?.k).toBe("buttons");

    // Native /context with progress (waiting usage), rule, and file tree
    const tree = buildFileTreeNodes(["src/ui/composer.ts", "src/app.ts", "README.md"]);
    expect(tree[0]?.label).toBe("src");
    expect(tree[1]?.label).toBe("README.md");

    const contextNativeLayer = buildLayerRegion({
      overlay: {
        type: "context",
        data: {
          sessionId: "sess-1",
          cwd: "/workspace",
          modelLabel: "Gemini 4 Neon",
          effortLabel: "High",
          modeLabel: "Default",
          isOrchestrator: false,
          orchestratorSummary: "",
          usage: null,
          turnCount: 1,
          skillCount: 5,
          toolCount: 3,
          touchedFiles: ["src/ui/composer.ts", "src/app.ts", "README.md"],
          supportsProgressKind: true,
          supportsRuleKind: true,
          supportsTreeKind: true,
          supportsButtonKind: true,
          supportsButtonsKind: true,
        },
      },
      completion: null,
      permission: null,
    });
    const ctxBody = contextNativeLayer.c?.[0]?.c?.find((n) => n.id === "layer.context.body");
    expect(ctxBody?.c?.find((n) => n.id === "layer.context.body.progress")?.k).toBe("progress");
    expect(ctxBody?.c?.find((n) => n.id === "layer.context.body.rule")?.k).toBe("rule");
    const filesTree = ctxBody
      ?.c?.find((n) => n.id === "layer.context.body.files")
      ?.c?.find((n) => n.id === "layer.context.body.files.tree");
    expect(filesTree?.k).toBe("tree");
    expect((filesTree?.p?.nodes as unknown[])?.length).toBe(2);
  });

  test("buildNormalizedEffortBar sorts steps low-to-high and hides level slider when Orchestrator is highlighted", () => {
    const sorted = buildNormalizedEffortBar(
      [
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra" },
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "Duplicate High" },
      ],
      "High",
    );
    expect(sorted).toEqual({
      steps: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra" },
      ],
      value: "high",
    });

    const aliasResolved = buildNormalizedEffortBar(
      [
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra" },
        { id: "low", label: "Low" },
      ],
      "Extra",
    );
    expect(aliasResolved?.value).toBe("xhigh");
    expect(aliasResolved?.steps.map((s) => s.id)).toEqual(["low", "high", "xhigh"]);
    expect(buildNormalizedEffortBar([], "high")).toBeUndefined();

    const sampleItems = [
      { id: "gemini-4-neon", label: "Gemini 4 Neon", detail: "Fast" },
      { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", detail: "Orch" },
    ];
    const sampleLevel = {
      steps: [
        { id: "high", label: "High" },
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "xhigh", label: "XHigh" },
      ],
      value: "High",
    };

    const standardLayer = buildLayerRegion({
      overlay: {
        type: "picker",
        state: {
          kind: "model",
          title: "Models",
          noun: "models",
          query: "",
          selectedId: "gemini-4-neon",
          currentId: "gemini-4-neon",
          loading: false,
          error: null,
          items: sampleItems,
          level: sampleLevel,
        },
      },
      completion: null,
      permission: null,
    });
    const stdLevel = standardLayer.c?.[0]?.p?.level as {
      steps?: Array<{ id: string; label: string }>;
      value?: string;
    };
    expect(stdLevel?.steps?.map((s) => s.id)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(stdLevel?.value).toBe("high");

    const orchLayer = buildLayerRegion({
      overlay: {
        type: "picker",
        state: {
          kind: "model",
          title: "Models",
          noun: "models",
          query: "",
          selectedId: "gemini-pro-orchestrator-neon",
          currentId: "gemini-pro-orchestrator-neon",
          loading: false,
          error: null,
          items: sampleItems,
          level: sampleLevel,
        },
      },
      completion: null,
      permission: null,
    });
    expect(orchLayer.c?.[0]?.p?.level).toBeUndefined();
  });
});
