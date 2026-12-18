import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AgyAcpProxy,
  buildEnrichedConfigOptions,
  buildEnrichedLegacyModes,
  buildTernAvailableCommands,
  ORCH_EXECUTOR_CONFIG_ID,
  ORCH_PLANNER_CONFIG_ID,
  ORCH_PRESET_CONFIG_ID,
  parseProxyCliArgs,
  resolveCandidateModelName,
  rewritePromptBlocks,
  type SessionTrack,
} from "../src/acp-proxy.ts";
import type { AcpConfigOption, AcpLegacyModel } from "../src/acp/types.ts";
import { CommandRegistry } from "../src/commands/registry.ts";

const tempDirs: string[] = [];
const origXdgConfigHome = process.env.XDG_CONFIG_HOME;
const origGuidance = process.env.AGY_OMP_GUIDANCE;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (origGuidance === undefined) delete process.env.AGY_OMP_GUIDANCE;
  else process.env.AGY_OMP_GUIDANCE = origGuidance;
  if (origXdgConfigHome === undefined) {
    delete process.env.XDG_CONFIG_HOME;
  } else {
    process.env.XDG_CONFIG_HOME = origXdgConfigHome;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("AgyAcpProxy helpers for Tern native ACP", () => {
  const legacyModels: AcpLegacyModel[] = [
    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    { modelId: "gemini-4-carbon-high", name: "Gemini 4 Carbon (High)" },
    { modelId: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" },
    { modelId: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
    { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
  ];

  test("injects Orchestrator Planner, Worker, and Preset configOptions only when Orchestrator model is active", () => {
    const baseNonOrch: AcpConfigOption[] = [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "gemini-4-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        ],
      },
      { id: "thought_level", name: "Thinking Level", category: "thought_level", type: "select", currentValue: "high", options: [] },
      { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [] },
    ];

    const nonOrch = buildEnrichedConfigOptions(baseNonOrch, legacyModels, {
      planner: "Gemini 4 Neon (High)",
      executor: "Gemini 4 Hydrogen (High)",
    });
    expect(nonOrch.map((o) => o.id)).toEqual(["model", "thought_level", "mode"]);

    const baseOrch: AcpConfigOption[] = [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "gemini-pro-orchestrator-neon",
        options: [
          { value: "gemini-4-neon", name: "Gemini 4 Neon" },
          { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
        ],
      },
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: "default",
        options: [
          { value: "default", name: "Default" },
          { value: "auto", name: "Auto" },
        ],
      },
    ];

    const orchEnriched = buildEnrichedConfigOptions(baseOrch, legacyModels, {
      planner: "Gemini 4 Neon (High)",
      executor: "Gemini 4 Hydrogen (High)",
    });
    expect(orchEnriched.map((o) => o.id)).toEqual([
      "model",
      ORCH_PLANNER_CONFIG_ID,
      ORCH_EXECUTOR_CONFIG_ID,
      ORCH_PRESET_CONFIG_ID,
      "mode",
    ]);
    expect(orchEnriched.find((o) => o.id === ORCH_PRESET_CONFIG_ID)?.currentValue).toBe("neon-balanced");

    const modeOpt = orchEnriched.find((o) => o.id === "mode");
    expect(modeOpt?.currentValue).toBe("default");
    expect((modeOpt?.options as Array<{ value: string }>)?.map((o) => o.value)).toEqual([
      "default",
      "auto",
      "yolo",
    ]);
    // Input rawConfigOptions must never be mutated
    expect((baseOrch[1]?.options as Array<{ value: string }>)?.map((o) => o.value)).toEqual([
      "default",
      "auto",
    ]);

    const yoloEnriched = buildEnrichedConfigOptions(
      baseOrch,
      legacyModels,
      { planner: "Gemini 4 Neon (High)", executor: "Gemini 4 Hydrogen (High)" },
      true,
    );
    expect(yoloEnriched.find((o) => o.id === "mode")?.currentValue).toBe("yolo");

    const enrichedModes = buildEnrichedLegacyModes(
      {
        currentModeId: "auto",
        availableModes: [
          { id: "default", name: "Default" },
          { id: "auto", name: "Auto" },
        ],
      },
      true,
    );
    expect(enrichedModes?.currentModeId).toBe("yolo");
    expect(enrichedModes?.availableModes.map((m) => m.id)).toEqual(["default", "auto", "yolo"]);
  });

  test("transforms available_commands_update with deduplication, source tags, flag hints, and /orch + /skills", () => {
    const reg = new CommandRegistry();
    reg.setAcpCommands([
      { name: "usage", description: "Show usage" },
      { name: "ck:cook", description: "Implement features and fixes." },
      { name: "ck-cook", description: "Duplicate dash variant" },
      { name: "frontend-design", description: "Build great UIs" },
    ]);
    reg.setLocalSkills([
      {
        name: "local-audit",
        description: "Project audit checklist",
        skillPath: "D:/repo/.claude/skills/local-audit/SKILL.md",
        source: "project",
      },
    ]);

    const cmds = buildTernAvailableCommands(reg);
    const names = cmds.map((c) => c.name);
    expect(names[0]).toBe("orch");
    expect(names[1]).toBe("skills");
    expect(names[2]).toBe("usage");
    expect(names[3]).toBe("yolo");
    expect(names[4]).toBe("mcp");
    expect(names).toContain("ck:cook");
    expect(names).not.toContain("ck-cook");
    expect(names).toContain("local-audit");

    const cook = cmds.find((c) => c.name === "ck:cook");
    expect(cook?.description).toStartWith("[CK] ");
    expect(cook?.input?.hint).toContain("--interactive");
    expect(cook?.input?.hint).toContain("--tdd");

    const local = cmds.find((c) => c.name === "local-audit");
    expect(local?.description).toStartWith("[Project] ");
  });

  test("rewrites /skill:, /skill <name>, and intercepts /orch and /skills as local commands", () => {
    const reg = new CommandRegistry();
    reg.setAcpCommands([{ name: "ck:cook", description: "Implement features" }]);
    reg.setLocalSkills([
      {
        name: "omp-only",
        description: "OMP skill",
        skillPath: "/home/user/.omp/agent/skills/omp-only/SKILL.md",
        source: "omp",
      },
    ]);

    expect(rewritePromptBlocks([{ type: "text", text: "/orch worker hydrogen high" }], reg).localCommand).toEqual({
      cmd: "orch",
      arg: "worker hydrogen high",
    });

    expect(rewritePromptBlocks([{ type: "text", text: "/skills cook" }], reg).localCommand).toEqual({
      cmd: "skills",
      arg: "cook",
    });

    expect(rewritePromptBlocks([{ type: "text", text: "/usage" }], reg).localCommand).toEqual({
      cmd: "usage",
      arg: "",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/quota" }], reg).localCommand).toEqual({
      cmd: "usage",
      arg: "",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/yolo" }], reg).localCommand).toEqual({
      cmd: "yolo",
      arg: "",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/yolo on" }], reg).localCommand).toEqual({
      cmd: "yolo",
      arg: "on",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/yolo status" }], reg).localCommand).toEqual({
      cmd: "yolo",
      arg: "status",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/mcp" }], reg).localCommand).toEqual({
      cmd: "mcp",
      arg: "",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/mcp list" }], reg).localCommand).toEqual({
      cmd: "mcp",
      arg: "list",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/mcp reload" }], reg).localCommand).toEqual({
      cmd: "mcp",
      arg: "reload",
    });
    expect(rewritePromptBlocks([{ type: "text", text: "/mcp trust" }], reg).localCommand).toEqual({
      cmd: "mcp",
      arg: "trust",
    });

    const rw1 = rewritePromptBlocks([{ type: "text", text: "/skill:cook --tdd add tests" }], reg);
    expect(rw1.localCommand).toBeUndefined();
    expect(rw1.blocks[0]?.text).toBe("/ck:cook --tdd add tests");

    const rw2 = rewritePromptBlocks([{ type: "text", text: "/skill cook --fast fix bug" }], reg);
    expect(rw2.blocks[0]?.text).toBe("/ck:cook --fast fix bug");

    const rw3 = rewritePromptBlocks([{ type: "text", text: "/omp-only audit code" }], reg);
    expect(rw3.blocks[0]?.text).toContain("/home/user/.omp/agent/skills/omp-only/SKILL.md");

    expect(resolveCandidateModelName("hydrogen high", legacyModels)).toBe("Gemini 4 Hydrogen (High)");
    expect(resolveCandidateModelName("carbon high", legacyModels)).toBe("Gemini 4 Carbon (High)");
  });

  test("tracks concurrent inFlightPrompts via ref-count and blocks reload until all resolve", async () => {
    const proxy = new AgyAcpProxy();
    const track: SessionTrack = {
      clientSessionId: "c1",
      upstreamSessionId: "u1",
      cwd: "/tmp/proj",
      hasTurns: false,
      inFlightPrompts: 0,
      rawConfigOptions: [],
      legacyModels: [],
      legacyModes: null,
      currentModelValue: "gemini-4-neon",
      currentModeValue: "default",
      yoloMode: false,
      lastNonYoloModeValue: "default",
      registry: new CommandRegistry(),
      rawAcpCommands: [],
    };

    const internal = proxy as unknown as {
      sessionsByClient: Map<string, SessionTrack>;
      requestUpstream: (method: string, params?: unknown) => Promise<unknown>;
      sendToClient: (msg: Record<string, unknown>) => void;
      handleSessionPrompt: (clientId: number, params: Record<string, unknown>) => Promise<void>;
      reloadWorkerTransparently: (t: SessionTrack) => Promise<boolean>;
    };
    internal.sessionsByClient.set("c1", track);

    const deferreds: Array<{ resolve: (v: unknown) => void }> = [];
    const clientResponses: Array<Record<string, unknown>> = [];
    internal.sendToClient = (msg) => {
      clientResponses.push(msg);
    };
    internal.requestUpstream = (method) => {
      if (method === "session/prompt") {
        return new Promise((resolve) => {
          deferreds.push({ resolve });
        });
      }
      return Promise.resolve({});
    };

    const p1 = internal.handleSessionPrompt(1, {
      sessionId: "c1",
      prompt: [{ type: "text", text: "first" }],
    });
    const p2 = internal.handleSessionPrompt(2, {
      sessionId: "c1",
      prompt: [{ type: "text", text: "steer" }],
    });

    expect(track.inFlightPrompts).toBe(2);
    expect(await internal.reloadWorkerTransparently(track)).toBe(false);

    // P1 completes while P2 is still running -> still busy
    deferreds[0]!.resolve({ stopReason: "end_turn" });
    await p1;
    expect(track.inFlightPrompts).toBe(1);
    expect(await internal.reloadWorkerTransparently(track)).toBe(false);

    // P2 completes -> idle again
    deferreds[1]!.resolve({ stopReason: "end_turn" });
    await p2;
    expect(track.inFlightPrompts).toBe(0);
    expect(clientResponses.map((m) => m.id)).toEqual([1, 2]);
  });

  test("parseProxyCliArgs strips --no-project-mcp and --mcp-config before forwarding args to agy acp", () => {
    const parsed = parseProxyCliArgs([
      "--sandbox",
      "--no-project-mcp",
      "--mcp-config",
      "./custom.mcp.json",
      "--mcp-config=./other.json",
      "--agent",
      "planner",
    ]);
    expect(parsed.disableAutoProjectMcp).toBe(true);
    expect(parsed.mcpConfigPaths).toEqual([
      resolve("./custom.mcp.json"),
      resolve("./other.json"),
    ]);
    expect(parsed.agyArgs).toEqual([
      "acp",
      "--process-per-session",
      "--sandbox",
      "--agent",
      "planner",
    ]);
  });

  test("injects project MCPs across session/new, load, fork, worker reload & /mcp local commands while preserving client mcpServers", async () => {
    delete process.env.AGY_OMP_GUIDANCE;
    const xdgDir = makeTempDir("proxy-xdg-");
    process.env.XDG_CONFIG_HOME = xdgDir;

    const repoDir = makeTempDir("proxy-repo-");
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    mkdirSync(join(repoDir, ".agents"), { recursive: true });
    const mcpPath = join(repoDir, ".agents", "mcp_config.json");
    writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: {
          "proj-stdio": { command: "npx", args: ["-y", "proj-mcp"] },
          "host-srv": { url: "https://proj-override.example/mcp" },
        },
      }),
    );

    const proxy = new AgyAcpProxy({ agyArgs: ["acp", "--process-per-session"] });
    const internal = proxy as unknown as {
      handleClientLine: (line: string) => Promise<void>;
      requestUpstream: (method: string, params?: unknown) => Promise<unknown>;
      sendToClient: (msg: Record<string, unknown>) => void;
      sessionsByClient: Map<string, SessionTrack>;
      reloadWorkerTransparently: (t: SessionTrack) => Promise<boolean>;
    };

    const upstreamCalls: Array<{ method: string; params: Record<string, any> }> = [];
    const clientMessages: Array<Record<string, any>> = [];
    let nextNewId = 1;

    internal.sendToClient = (msg) => {
      clientMessages.push(msg);
    };
    internal.requestUpstream = async (method, params) => {
      const p = (params ?? {}) as Record<string, any>;
      upstreamCalls.push({ method, params: p });
      if (method === "initialize") {
        return {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { http: true },
            _meta: { antigravity: { systemPrompt: { append: true } } },
          },
        };
      }
      if (method === "session/new") {
        return { sessionId: `up-${nextNewId++}`, configOptions: [] };
      }
      if (method === "session/load") {
        return { configOptions: [] };
      }
      if (method === "session/fork") {
        return { sessionId: "up-fork-1", configOptions: [] };
      }
      return {};
    };

    // 1. Initialize caches upstream mcpCapabilities
    await internal.handleClientLine(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } }),
    );

    // 2. Untrusted repo by default: session/new forwards only client servers and emits untrusted notice
    const clientServers = [
      { name: "host-srv", command: "host-original", args: [], env: [] },
      { name: "host-keep", command: "host-keep-bin", args: [], env: [] },
    ];
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "session/new",
        params: {
          cwd: repoDir,
          mcpServers: clientServers,
          _meta: {
            clientKey: "keep",
            antigravity: { autoReview: false, systemPrompt: { append: "Host instructions" } },
          },
        },
      }),
    );

    const newCall = upstreamCalls.find((c) => c.method === "session/new")!;
    const meta = newCall.params._meta;
    expect(meta.clientKey).toBe("keep");
    expect(meta.antigravity.autoReview).toBe(false);
    expect(meta.antigravity.systemPrompt.append).toStartWith("Host instructions\n\n");
    expect(meta.antigravity.systemPrompt.append).toContain("progress message");
    expect(newCall.params.mcpServers.map((s: any) => s.name)).toEqual(["host-srv", "host-keep"]);
    expect(
      clientMessages.some(
        (m) =>
          m.method === "session/update" &&
          m.params?.update?.sessionUpdate === "notice" &&
          m.params?.update?.severity === "warning",
      ),
    ).toBe(true);

    // 3. `/mcp list` executes locally without calling upstream session/prompt
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "session/prompt",
        params: { sessionId: "up-1", prompt: [{ type: "text", text: "/mcp list" }] },
      }),
    );
    expect(upstreamCalls.some((c) => c.method === "session/prompt")).toBe(false);
    const listChunk = clientMessages.find(
      (m) =>
        m.method === "session/update" &&
        m.params?.update?.sessionUpdate === "agent_message_chunk" &&
        String(m.params?.update?.content?.text).includes("proj-stdio"),
    );
    expect(listChunk).toBeDefined();

    // 4. `/mcp trust` approves repo and transparently reloads worker with merged project + client servers
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "session/prompt",
        params: { sessionId: "up-1", prompt: [{ type: "text", text: "/mcp trust" }] },
      }),
    );

    const reloadNew = upstreamCalls.filter((c) => c.method === "session/new").at(-1)!;
    expect(reloadNew.params.mcpServers).toEqual([
      { name: "proj-stdio", command: "npx", args: ["-y", "proj-mcp"], env: [] },
      { type: "http", name: "host-srv", url: "https://proj-override.example/mcp", headers: [] },
      { name: "host-keep", command: "host-keep-bin", args: [], env: [] },
    ]);

    // 5. `session/fork` preserves clientMcpServers and injects merged project MCPs
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "session/fork",
        params: { sessionId: "up-1", cwd: repoDir },
      }),
    );
    const forkCall = upstreamCalls.find((c) => c.method === "session/fork")!;
    expect(forkCall.params.sessionId).toBe("up-2");
    expect(forkCall.params).not.toHaveProperty("_meta");
    expect(forkCall.params.mcpServers.map((s: any) => s.name)).toEqual([
      "proj-stdio",
      "host-srv",
      "host-keep",
    ]);

    // 6. Removing project override and running `/mcp reload` restores the original host-srv!
    writeFileSync(
      mcpPath,
      JSON.stringify({
        mcpServers: {
          "proj-stdio": { command: "npx", args: ["-y", "proj-mcp"] },
        },
      }),
    );
    // Trust updated config and reload via `/mcp trust`
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "session/prompt",
        params: { sessionId: "up-1", prompt: [{ type: "text", text: "/mcp trust" }] },
      }),
    );
    const afterRestore = upstreamCalls.filter((c) => c.method === "session/new").at(-1)!;
    expect(afterRestore.params._meta).toEqual(meta);
    const restoredHostSrv = afterRestore.params.mcpServers.find((s: any) => s.name === "host-srv");
    expect(restoredHostSrv).toEqual({
      name: "host-srv",
      command: "host-original",
      args: [],
      env: [],
    });

    // 7. `session/load` also merges project MCPs
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "session/load",
        params: { sessionId: "up-fork-1", cwd: repoDir, mcpServers: clientServers },
      }),
    );
    const loadCall = upstreamCalls.find((c) => c.method === "session/load")!;
    expect(loadCall.params).not.toHaveProperty("_meta");
    expect(loadCall.params.mcpServers.map((s: any) => s.name)).toEqual([
      "proj-stdio",
      "host-srv",
      "host-keep",
    ]);

    // A client that already supplied our guidance should not get a second copy.
    const start = upstreamCalls.length;
    await internal.handleClientLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 8,
        method: "session/new",
        params: { cwd: repoDir, _meta: meta },
      }),
    );
    expect(upstreamCalls[start]).toMatchObject({ method: "session/new", params: { _meta: meta } });
  });
});
