#!/usr/bin/env bun
/**
 * Transparent ACP (Agent Client Protocol) stdio proxy for Tern's built-in native ACP UI (`tern-acp`).
 *
 * Bridges Tern's native Rust/GPU ACP client <-> `agy acp --process-per-session`, adding:
 * 1. Native Tern configOptions dropdowns for Orchestrator Planner, Worker (Executor), and Presets
 *    (synced atomically with `~/.gemini/antigravity-cli/settings.json` + transparent worker reload).
 * 2. Auto-sync of the user's saved default model (e.g. `Orchestrator (Neon)`) on `session/new`.
 * 3. OMP-style Skills & Slash Commands natively inside Tern's built-in `/` autocomplete:
 *    - Deduplicates `ck:*` vs `ck-*` duplicates and trims multi-line descriptions to clean 1-line hints
 *    - Adds `input.hint` showing ClaudeKit/OMP flags (`--interactive | --fast | --tdd | --hard ...`)
 *    - Injects local Project & OMP skills (`~/.omp/agent/skills`, `.claude/skills`, `.agents/skills`)
 *    - Adds instant local `/orch`, `/skills`, `/usage`, and `/yolo` commands (zero LLM tokens)
 *    - Adds virtual `YOLO` mode + persistent `defaultMode` in `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json`
 *    - Normalizes `/skill:<name>` (leading or inline) & expands local-only `SKILL.md` skills on prompt
 */

import { resolve } from "node:path";
import type {
  AgyOrchestratorConfig,
} from "./acp/agy-settings.ts";
import {
  computeModelRestorePlan,
  formatAgySettingsModelName,
  formatOrchestratorSummary,
  getOrchestratorPresets,
  getOrchestratorWorkerCandidates,
  isOrchestratorModelId,
  matchOrchestratorPreset,
  ORCHESTRATOR_PRESETS,
  readAgyCliSettings,
  readOrchestratorConfig,
  updateAgyCliSettings,
} from "./acp/agy-settings.ts";
import { fetchAgyUsage, formatUsageMarkdown } from "./acp/agy-usage.ts";
import { newSessionGuidance } from "./acp/conversation.ts";
import {
  ensureYoloInSelectOptions,
  getYoloModeDescription,
  isModeConfigOption,
  isModelConfigOption,
  isYoloModeId,
  pickAutoApproveOption,
  readProjectMcpMode,
  readSavedLanguage,
  readSavedMode,
  readTrustedMcpProjects,
  resolveCanonicalModeId,
  resolveYoloBackingMode,
  saveDefaultMode,
  trustMcpProject,
  untrustMcpProject,
  YOLO_MODE_ID,
  YOLO_MODE_LABEL,
} from "./acp/omp-settings.ts";
import {
  computeProjectMcpFingerprint,
  discoverProjectMcpFiles,
  formatMcpListMarkdown,
  formatMcpSummaryChip,
  loadMcpInventory,
  type McpInventorySnapshot,
  normalizeClientMcpServers,
  toggleMcpServerDisabled,
} from "./acp/project-mcp.ts";
import type {
  AcpAvailableCommand,
  AcpConfigOption,
  AcpContentBlock,
  AcpInitializeResult,
  AcpLegacyModel,
  AcpMcpServer,
  AcpPermissionOption,
  AcpSessionModeState,
  JsonRpcId,
} from "./acp/types.ts";
import { flattenConfigOptions } from "./acp/types.ts";
import { CommandRegistry, scanLocalSkills } from "./commands/registry.ts";
import { type Locale, readTernHostLocale, resolveLocale, t } from "./i18n/index.ts";
import { stripResumeTokenEnv } from "./tsp/resume.ts";
import { AGY_OMP_VERSION } from "./version.ts";

export const ORCH_PRESET_CONFIG_ID = "orchestrator_preset";
export const ORCH_PLANNER_CONFIG_ID = "orchestrator_planner";
export const ORCH_EXECUTOR_CONFIG_ID = "orchestrator_executor";

export interface SessionTrack {
  clientSessionId: string;
  upstreamSessionId: string;
  cwd: string;
  hasTurns: boolean;
  inFlightPrompts: number;
  rawConfigOptions: AcpConfigOption[];
  legacyModels: AcpLegacyModel[];
  legacyModes: AcpSessionModeState | null;
  currentModelValue: string;
  currentModeValue: string;
  yoloMode: boolean;
  lastNonYoloModeValue: string;
  registry: CommandRegistry;
  rawAcpCommands: AcpAvailableCommand[];
  clientMcpServers?: AcpMcpServer[];
  newSessionMeta?: Record<string, unknown>;
  mcpInventory?: McpInventorySnapshot | null;
}

export function parseProxyCliArgs(argv: string[]): {
  agyArgs: string[];
  mcpConfigPaths: string[];
  disableAutoProjectMcp: boolean;
} {
  const rest: string[] = [];
  const mcpConfigPaths: string[] = [];
  let disableAutoProjectMcp = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--no-project-mcp") {
      disableAutoProjectMcp = true;
    } else if (a === "--mcp-config" && i + 1 < argv.length) {
      mcpConfigPaths.push(resolve(argv[++i]!));
    } else if (a.startsWith("--mcp-config=")) {
      const val = a.slice("--mcp-config=".length).trim();
      if (val) mcpConfigPaths.push(resolve(val));
    } else {
      rest.push(a);
    }
  }

  return {
    agyArgs: ["acp", "--process-per-session", ...rest],
    mcpConfigPaths,
    disableAutoProjectMcp,
  };
}

export function buildEnrichedLegacyModes(
  rawModes: AcpSessionModeState | null | undefined,
  yoloMode = false,
  locale: Locale = "en",
): AcpSessionModeState | null | undefined {
  if (!rawModes) return rawModes;
  const availableModes = [...rawModes.availableModes];
  if (!availableModes.some((m) => isYoloModeId(m.id))) {
    availableModes.push({
      id: YOLO_MODE_ID,
      name: YOLO_MODE_LABEL,
      description: getYoloModeDescription(locale),
    });
  }
  return {
    currentModeId: yoloMode ? YOLO_MODE_ID : rawModes.currentModeId,
    availableModes,
  };
}

export function buildEnrichedConfigOptions(
  rawConfigOptions: AcpConfigOption[],
  legacyModels: AcpLegacyModel[],
  orch: AgyOrchestratorConfig,
  yoloMode = false,
  locale: Locale = "en",
): AcpConfigOption[] {
  const base = rawConfigOptions
    .filter(
      (o) =>
        o.id !== ORCH_PRESET_CONFIG_ID &&
        o.id !== ORCH_PLANNER_CONFIG_ID &&
        o.id !== ORCH_EXECUTOR_CONFIG_ID,
    )
    .map((o) => {
      if (!isModeConfigOption(o) || o.type !== "select") {
        return o;
      }
      return {
        ...o,
        options: ensureYoloInSelectOptions(o.options, locale),
        ...(yoloMode ? { currentValue: YOLO_MODE_ID } : {}),
      };
    });

  const modelOpt = base.find(isModelConfigOption);
  const currentModelVal = modelOpt ? String(modelOpt.currentValue) : "";
  const flatModels = modelOpt ? flattenConfigOptions(modelOpt.options) : [];
  const currentModelName = flatModels.find((m) => m.value === currentModelVal)?.name ?? currentModelVal;

  const orchActive =
    isOrchestratorModelId(currentModelVal) || isOrchestratorModelId(currentModelName);
  if (!orchActive) {
    return base;
  }

  const candidates = getOrchestratorWorkerCandidates(legacyModels, locale);
  const candidateOptions = candidates.map((c) => ({ value: c.name, name: c.name }));
  if (!candidateOptions.some((o) => o.value === orch.planner)) {
    candidateOptions.unshift({ value: orch.planner, name: orch.planner });
  }
  if (!candidateOptions.some((o) => o.value === orch.executor)) {
    candidateOptions.unshift({ value: orch.executor, name: orch.executor });
  }

  const matchedPreset = matchOrchestratorPreset(currentModelVal, orch);
  const presetOptions = [
    ...getOrchestratorPresets(locale).map((p) => ({
      value: p.id,
      name: p.label,
      description: p.detail,
    })),
    {
      value: "custom",
      name: t(locale, "proxy.orchPreset.custom", { summary: formatOrchestratorSummary(orch) }),
    },
  ];

  const orchOptions: AcpConfigOption[] = [
    {
      id: ORCH_PLANNER_CONFIG_ID,
      name: t(locale, "proxy.orchPlanner.name"),
      description: t(locale, "proxy.orchPlanner.desc"),
      type: "select",
      currentValue: orch.planner,
      options: candidateOptions,
    },
    {
      id: ORCH_EXECUTOR_CONFIG_ID,
      name: t(locale, "proxy.orchExecutor.name"),
      description: t(locale, "proxy.orchExecutor.desc"),
      type: "select",
      currentValue: orch.executor,
      options: candidateOptions,
    },
    {
      id: ORCH_PRESET_CONFIG_ID,
      name: t(locale, "proxy.orchPreset.name"),
      description: t(locale, "proxy.orchPreset.desc"),
      type: "select",
      currentValue: matchedPreset?.id ?? "custom",
      options: presetOptions,
    },
  ];

  // Insert Orchestrator controls right after `model` option so they appear next to Model in Tern's bar
  const modelIdx = modelOpt ? base.indexOf(modelOpt) : -1;
  if (modelIdx >= 0) {
    return [...base.slice(0, modelIdx + 1), ...orchOptions, ...base.slice(modelIdx + 1)];
  }
  return [...orchOptions, ...base];
}

export function buildTernAvailableCommands(
  registry: CommandRegistry,
  locale: Locale = registry.getLocale(),
): AcpAvailableCommand[] {
  const out: AcpAvailableCommand[] = [
    {
      name: "orch",
      description: t(locale, "proxy.cmd.orchDesc"),
      input: { hint: "[status | planner <model> | worker <model> | preset <id> | neon | carbon | reload]" },
    },
    {
      name: "skills",
      description: t(locale, "proxy.cmd.skillsDesc"),
      input: { hint: "[filter]" },
    },
    {
      name: "usage",
      description: t(locale, "proxy.cmd.usageDesc"),
    },
    {
      name: "yolo",
      description: t(locale, "proxy.cmd.yoloDesc"),
      input: { hint: "[on | off | status]" },
    },
    {
      name: "mcp",
      description: t(locale, "proxy.cmd.mcpDesc"),
      input: { hint: "[list | status | reload | trust | untrust | enable <name> | disable <name>]" },
    },
  ];

  const seen = new Set<string>(["orch", "skills", "usage", "yolo", "mcp"]);
  const catTag: Record<string, string> = {
    antigravity: t(locale, "group.tag.antigravity"),
    project: t(locale, "group.tag.project"),
    ck: t(locale, "group.tag.ck"),
    omp: t(locale, "group.tag.omp"),
    skill: t(locale, "group.tag.skill"),
  };
  const catOrder: Record<string, number> = {
    antigravity: 1,
    project: 2,
    ck: 3,
    omp: 4,
    skill: 5,
  };

  const entries = registry
    .getAll()
    .filter((e) => !e.isBuiltin)
    .sort((a, b) => {
      const diff = (catOrder[a.category] ?? 9) - (catOrder[b.category] ?? 9);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name);
    });

  for (const e of entries) {
    const key = e.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const tag = catTag[e.category] ?? "";
    const desc = tag ? `${tag} ${e.description}` : e.description;
    const hint = registry.getInputHint(e.name, locale);

    out.push({
      name: e.name,
      description: desc,
      ...(hint ? { input: { hint } } : {}),
    });
  }

  return out;
}

export function rewritePromptBlocks(
  blocks: AcpContentBlock[],
  registry: CommandRegistry,
): { blocks: AcpContentBlock[]; localCommand?: { cmd: string; arg: string } } {
  const firstTextIdx = blocks.findIndex((b) => b.type === "text" && typeof b.text === "string");
  if (firstTextIdx === -1) return { blocks };

  const rawText = (blocks[firstTextIdx]!.text ?? "").trim();

  // Check proxy-local instant commands (`/orch`, `/orchestrator`, `/skills`)
  if (rawText.startsWith("/")) {
    const spaceIdx = rawText.search(/\s/);
    const token = (spaceIdx === -1 ? rawText.slice(1) : rawText.slice(1, spaceIdx)).toLowerCase();
    const arg = spaceIdx === -1 ? "" : rawText.slice(spaceIdx + 1).trim();

    if (token === "orch" || token === "orchestrator" || token === "worker") {
      return { blocks, localCommand: { cmd: "orch", arg } };
    }
    if (token === "skills") {
      return { blocks, localCommand: { cmd: "skills", arg } };
    }
    if (token === "usage" || token === "quota") {
      return { blocks, localCommand: { cmd: "usage", arg } };
    }
    if (token === "yolo") {
      return { blocks, localCommand: { cmd: "yolo", arg } };
    }
    if (token === "mcp" || token === "mcps") {
      return { blocks, localCommand: { cmd: "mcp", arg } };
    }
    if (token === "skill" && !arg) {
      return { blocks, localCommand: { cmd: "skills", arg: "" } };
    }
    if (token === "skill" && arg) {
      // `/skill cook --tdd fix` -> resolve as `/skill:cook --tdd fix`
      const sp = arg.search(/\s/);
      const skName = sp === -1 ? arg : arg.slice(0, sp);
      const skRest = sp === -1 ? "" : arg.slice(sp + 1).trim();
      const resolved = registry.resolveSubmission(skRest ? `/skill:${skName} ${skRest}` : `/skill:${skName}`);
      const next = [...blocks];
      next[firstTextIdx] = { ...blocks[firstTextIdx]!, text: resolved.text };
      return { blocks: next };
    }
  }

  // Normalize `/skill:<name>`, `ck-*`, short aliases, or local/OMP-only skills
  const resolved = registry.resolveSubmission(blocks[firstTextIdx]!.text ?? "");
  if (resolved.text !== blocks[firstTextIdx]!.text) {
    const next = [...blocks];
    next[firstTextIdx] = { ...blocks[firstTextIdx]!, text: resolved.text };
    return { blocks: next };
  }

  return { blocks };
}

export function resolveCandidateModelName(
  query: string,
  legacyModels: AcpLegacyModel[],
): string | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const candidates = getOrchestratorWorkerCandidates(legacyModels);

  const exact = candidates.find((c) => c.name.toLowerCase() === q || c.id.toLowerCase() === q);
  if (exact) return exact.name;

  // Allow shorthand like "neon high", "hydrogen high", "carbon medium", "opus high"
  const tokens = q.split(/[\s()-]+/).filter(Boolean);
  const matched = candidates.find((c) => {
    const low = c.name.toLowerCase();
    return tokens.every((t) => low.includes(t));
  });
  return matched?.name ?? null;
}

export function formatSkillsMarkdown(
  registry: CommandRegistry,
  filter: string,
  locale: Locale = registry.getLocale(),
): string {
  const matches = registry.search(filter, { limit: 35, skillsOnly: true });
  if (matches.length === 0) {
    return t(locale, "proxy.skills.noneMatched", { filter });
  }

  const lines: string[] = [
    filter
      ? t(locale, "proxy.skills.matchedHeading", { filter, count: matches.length })
      : t(locale, "proxy.skills.installedHeading", {
          count: matches.length,
          total: registry.getSkills().length,
        }),
    "",
  ];

  let lastGroup = "";
  for (const m of matches) {
    if (m.entry.group !== lastGroup) {
      lastGroup = m.entry.group;
      lines.push(`#### ${lastGroup}`);
    }
    const hint = registry.getInputHint(m.entry.name, locale);
    const hintStr = hint ? ` \`${hint}\`` : "";
    lines.push(`- **\`${m.entry.label}\`**${hintStr} — ${m.entry.description}`);
  }
  lines.push("", t(locale, "proxy.skills.tip"));
  return lines.join("\n");
}

interface PendingUpstreamRpc {
  resolve: (result: unknown) => void;
  reject: (err: { code: number; message: string; data?: unknown }) => void;
}

export class AgyAcpProxy {
  private proc: ReturnType<typeof Bun.spawn> | null = null;
  private upstreamNextId = 1_000_000;
  private pendingUpstream = new Map<JsonRpcId, PendingUpstreamRpc>();
  private sessionsByClient = new Map<string, SessionTrack>();
  private clientIdByUpstream = new Map<string, string>();
  private agyBinary: string;
  private agyArgs: string[];
  private mcpConfigPaths: string[];
  private disableAutoProjectMcp: boolean;
  private upstreamCapabilities: AcpInitializeResult["agentCapabilities"];

  constructor(
    opts: {
      agyBinary?: string;
      agyArgs?: string[];
      mcpConfigPaths?: string[];
      disableAutoProjectMcp?: boolean;
    } = {},
  ) {
    const parsedCli = parseProxyCliArgs(process.argv.slice(2));
    this.agyBinary = opts.agyBinary ?? process.env.AGY_BIN ?? "agy";
    this.agyArgs = opts.agyArgs ?? parsedCli.agyArgs;
    this.mcpConfigPaths = opts.mcpConfigPaths ?? parsedCli.mcpConfigPaths;
    this.disableAutoProjectMcp = opts.disableAutoProjectMcp ?? parsedCli.disableAutoProjectMcp;
  }

  private getLocale(): Locale {
    return resolveLocale(readSavedLanguage(), {
      hostLocale: readTernHostLocale(),
    });
  }

  async start(): Promise<void> {
    const proc = Bun.spawn([this.agyBinary, ...this.agyArgs], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: stripResumeTokenEnv(process.env),
    });
    this.proc = proc;

    const cleanup = () => {
      try {
        (this.proc?.stdin as { end?: () => void } | null)?.end?.();
      } catch {
        // ignore
      }
      try {
        this.proc?.kill();
      } catch {
        // ignore
      }
    };
    process.on("SIGINT", () => {
      cleanup();
      process.exit(0);
    });
    process.on("SIGTERM", () => {
      cleanup();
      process.exit(0);
    });

    // Forward upstream stderr straight to our stderr
    void this.pipeLines(proc.stderr as ReadableStream<Uint8Array>, (line) => {
      process.stderr.write(`${line}\n`);
    });

    // Read upstream JSON-RPC messages (agy acp -> proxy -> Tern)
    void this.pipeLines(proc.stdout as ReadableStream<Uint8Array>, (line) => {
      void this.handleUpstreamLine(line);
    });

    // Read client JSON-RPC messages (Tern -> proxy -> agy acp); shut down upstream cleanly on EOF
    void this.pipeLines(Bun.stdin.stream() as ReadableStream<Uint8Array>, (line) => {
      void this.handleClientLine(line);
    }).then(() => {
      cleanup();
    });

    proc.exited.then((code) => {
      for (const [, p] of this.pendingUpstream) {
        p.reject({ code: -32603, message: `agy acp exited with code ${code}` });
      }
      this.pendingUpstream.clear();
      process.exit(code ?? 0);
    });
  }

  private sendToClient(msg: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  }

  private sendToUpstream(msg: Record<string, unknown>): void {
    if (!this.proc?.stdin || typeof this.proc.stdin === "number") return;
    try {
      this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
      this.proc.stdin.flush?.();
    } catch {
      // ignore on shutdown
    }
  }

  private requestUpstream<T = any>(method: string, params?: unknown): Promise<T> {
    const id = ++this.upstreamNextId;
    return new Promise<T>((resolve, reject) => {
      this.pendingUpstream.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.sendToUpstream({
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      });
    });
  }

  private async pipeLines(
    stream: ReadableStream<Uint8Array>,
    onLine: (line: string) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl !== -1) {
          const line = buf.slice(0, nl).replace(/\r$/, "");
          buf = buf.slice(nl + 1);
          if (line.length > 0) onLine(line);
          nl = buf.indexOf("\n");
        }
      }
      if (buf.trim().length > 0) onLine(buf.trim());
    } catch {
      // closed
    } finally {
      reader.releaseLock();
    }
  }

  private mapClientToUpstreamSessionId(clientSid: string): string {
    return this.sessionsByClient.get(clientSid)?.upstreamSessionId ?? clientSid;
  }

  private mapUpstreamToClientSessionId(upstreamSid: string): string {
    return this.clientIdByUpstream.get(upstreamSid) ?? upstreamSid;
  }

  private emitSessionUpdate(clientSessionId: string, update: Record<string, unknown>): void {
    this.sendToClient({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: clientSessionId,
        update,
      },
    });
  }

  // ---- Client (Tern) -> Proxy -> Upstream (agy acp) ----

  private async handleClientLine(line: string): Promise<void> {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    // Response from Tern to an upstream agent request (e.g. session/request_permission, fs/*)
    if ("id" in msg && !("method" in msg)) {
      this.sendToUpstream(msg);
      return;
    }

    // Notification from Tern (e.g. session/cancel)
    if ("method" in msg && !("id" in msg)) {
      if (msg.params?.sessionId) {
        msg = {
          ...msg,
          params: {
            ...msg.params,
            sessionId: this.mapClientToUpstreamSessionId(String(msg.params.sessionId)),
          },
        };
      }
      this.sendToUpstream(msg);
      return;
    }

    // Request from Tern
    const clientId = msg.id as JsonRpcId;
    const method = String(msg.method ?? "");
    const params = (msg.params ?? {}) as Record<string, any>;

    try {
      if (method === "initialize") {
        const result = await this.requestUpstream<AcpInitializeResult>(method, params);
        this.upstreamCapabilities = result.agentCapabilities;
        this.sendToClient({ jsonrpc: "2.0", id: clientId, result });
        return;
      }
      if (method === "session/new") {
        await this.handleSessionNew(clientId, params);
        return;
      }
      if (method === "session/load" || method === "session/resume") {
        await this.handleSessionLoadOrResume(clientId, method, params);
        return;
      }
      if (method === "session/fork") {
        await this.handleSessionFork(clientId, params);
        return;
      }
      if (method === "session/set_config_option") {
        await this.handleSetConfigOption(clientId, params);
        return;
      }
      if (method === "session/set_mode") {
        await this.handleSessionSetMode(clientId, params);
        return;
      }
      if (method === "session/prompt") {
        await this.handleSessionPrompt(clientId, params);
        return;
      }

      // Default transparent passthrough with sessionId translation
      const fwdParams =
        params && typeof params.sessionId === "string"
          ? { ...params, sessionId: this.mapClientToUpstreamSessionId(params.sessionId) }
          : params;

      const result = await this.requestUpstream(method, fwdParams);
      this.sendToClient({ jsonrpc: "2.0", id: clientId, result });
    } catch (err: any) {
      this.sendToClient({
        jsonrpc: "2.0",
        id: clientId,
        error: {
          code: typeof err?.code === "number" ? err.code : -32603,
          message: typeof err?.message === "string" ? err.message : String(err),
          ...(err?.data !== undefined ? { data: err.data } : {}),
        },
      });
    }
  }

  private async applySavedModelToTrack(track: SessionTrack): Promise<void> {
    const savedModel = readAgyCliSettings().model;
    const plan = computeModelRestorePlan(
      typeof savedModel === "string" ? savedModel : undefined,
      track.rawConfigOptions,
      track.legacyModels,
    );
    if (!plan) return;

    try {
      if (plan.modelValue) {
        const sw = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
          "session/set_config_option",
          {
            sessionId: track.upstreamSessionId,
            configId: plan.modelConfigId,
            value: plan.modelValue,
          },
        );
        if (sw?.configOptions) {
          this.updateTrackConfig(track, sw.configOptions);
        }
      }
      if (plan.thoughtLevel) {
        const effOpt =
          track.rawConfigOptions.find((o) => o.category === "thought_level") ??
          track.rawConfigOptions.find((o) => o.id === plan.effortConfigId);
        if (effOpt && String(effOpt.currentValue) !== plan.thoughtLevel) {
          const effSw = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
            "session/set_config_option",
            {
              sessionId: track.upstreamSessionId,
              configId: effOpt.id,
              value: plan.thoughtLevel,
            },
          ).catch(() => null);
          if (effSw?.configOptions) {
            this.updateTrackConfig(track, effSw.configOptions);
          }
        }
      }
    } catch {
      // keep server default if saved model is unavailable
    }
  }

  private loadInventoryForCwd(
    cwd: string,
    clientMcpServers: AcpMcpServer[] = [],
  ): McpInventorySnapshot {
    const locale = this.getLocale();
    return loadMcpInventory({
      cwd,
      mcpCapabilities: this.upstreamCapabilities?.mcpCapabilities ?? {},
      mode: readProjectMcpMode(),
      disableAutoProjectMcp: this.disableAutoProjectMcp,
      trustedProjects: readTrustedMcpProjects(),
      agySettings: readAgyCliSettings(),
      extraConfigPaths: this.mcpConfigPaths,
      clientMcpServers,
      locale,
    });
  }

  private prepareSessionMcpParams(
    cwd: string,
    params: Record<string, any>,
    fallbackClientServers: AcpMcpServer[] = [],
  ): {
    inventory: McpInventorySnapshot;
    clientMcpServers: AcpMcpServer[];
    forwardParams: Record<string, any>;
  } {
    const locale = this.getLocale();
    const clientMcpServers = Array.isArray(params.mcpServers)
      ? normalizeClientMcpServers(params.mcpServers, locale)
      : fallbackClientServers;
    const inventory = this.loadInventoryForCwd(cwd, clientMcpServers);
    return {
      inventory,
      clientMcpServers,
      forwardParams: {
        ...params,
        mcpServers: inventory.acpServers,
      },
    };
  }

  private emitMcpWarningsIfNeeded(clientSessionId: string, inventory: McpInventorySnapshot): void {
    const locale = this.getLocale();
    const untrusted = inventory.warnings.find((w) => w.code === "untrusted_project");
    if (untrusted) {
      this.emitSessionUpdate(clientSessionId, {
        sessionUpdate: "notice",
        severity: "warning",
        title: t(locale, "notice.mcpUntrusted.title"),
        description: untrusted.message,
      });
    }
    const otherWarnings = inventory.warnings.filter(
      (w) =>
        w.code === "parse_error" ||
        w.code === "missing_file" ||
        w.code === "unsupported_sse" ||
        w.code === "unsupported_http" ||
        w.code === "missing_env",
    );
    if (otherWarnings.length > 0) {
      this.emitSessionUpdate(clientSessionId, {
        sessionUpdate: "notice",
        severity: "warning",
        title: t(locale, "notice.mcpWarning.title"),
        description: otherWarnings.map((w) => w.message).join("\n"),
      });
    }
  }

  private async finalizeSessionSetup(
    clientId: JsonRpcId,
    track: SessionTrack,
    res: Record<string, any>,
    cwd: string,
  ): Promise<void> {
    // Auto-apply saved default model from `~/.gemini/antigravity-cli/settings.json` (e.g. "Orchestrator (Neon)")
    await this.applySavedModelToTrack(track);

    const savedMode = readSavedMode();
    if (savedMode) {
      await this.applyModeToTrack(track, savedMode, false).catch(() => {});
    }

    const locale = this.getLocale();
    track.registry.setLocale(locale);
    const orch = readOrchestratorConfig();
    const enriched = buildEnrichedConfigOptions(
      track.rawConfigOptions,
      track.legacyModels,
      orch,
      track.yoloMode,
      locale,
    );
    const enrichedModes = buildEnrichedLegacyModes(
      track.legacyModes ?? (res.modes as AcpSessionModeState | null | undefined),
      track.yoloMode,
      locale,
    );

    this.sendToClient({
      jsonrpc: "2.0",
      id: clientId,
      result: {
        ...res,
        configOptions: enriched,
        ...(res.modes !== undefined ? { modes: enrichedModes } : {}),
      },
    });

    // Scan local Project & OMP skills asynchronously and refresh available_commands_update
    void scanLocalSkills(cwd).then((skills) => {
      const scanLocale = this.getLocale();
      track.registry.setLocale(scanLocale);
      track.registry.setLocalSkills(skills);
      if (track.rawAcpCommands.length > 0) {
        this.emitSessionUpdate(track.clientSessionId, {
          sessionUpdate: "available_commands_update",
          availableCommands: buildTernAvailableCommands(track.registry, scanLocale),
        });
      }
    });
  }

  private async handleSessionNew(clientId: JsonRpcId, params: Record<string, any>): Promise<void> {
    const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
    const { inventory, clientMcpServers, forwardParams } = this.prepareSessionMcpParams(cwd, params);
    Object.assign(forwardParams, newSessionGuidance(this.upstreamCapabilities, params._meta));
    const res = await this.requestUpstream<Record<string, any>>("session/new", forwardParams);
    const sid = String(res.sessionId);

    const track = this.registerSession(sid, cwd, res);
    track.newSessionMeta = forwardParams._meta;
    track.clientMcpServers = clientMcpServers;
    track.mcpInventory = inventory;

    await this.finalizeSessionSetup(clientId, track, res, cwd);
    this.emitMcpWarningsIfNeeded(track.clientSessionId, inventory);
  }

  private async handleSessionLoadOrResume(
    clientId: JsonRpcId,
    method: string,
    params: Record<string, any>,
  ): Promise<void> {
    const cwd = typeof params.cwd === "string" ? params.cwd : process.cwd();
    const clientSid = typeof params.sessionId === "string" ? params.sessionId : "";
    const existingTrack = clientSid ? this.sessionsByClient.get(clientSid) : undefined;
    const upstreamSid = clientSid ? this.mapClientToUpstreamSessionId(clientSid) : "";
    const { inventory, clientMcpServers, forwardParams } = this.prepareSessionMcpParams(
      cwd,
      {
        ...params,
        ...(upstreamSid ? { sessionId: upstreamSid } : {}),
      },
      existingTrack?.clientMcpServers ?? [],
    );

    const res = await this.requestUpstream<Record<string, any>>(method, forwardParams);
    const sid = String(params.sessionId ?? res.sessionId);
    const track = this.registerSession(sid, cwd, res);
    track.hasTurns = true;
    track.clientMcpServers = clientMcpServers;
    track.mcpInventory = inventory;

    await this.finalizeSessionSetup(clientId, track, res, cwd);
  }

  private async handleSessionFork(clientId: JsonRpcId, params: Record<string, any>): Promise<void> {
    const sourceClientSid = String(params.sessionId ?? "");
    const sourceTrack = sourceClientSid ? this.sessionsByClient.get(sourceClientSid) : undefined;
    const upstreamSourceSid = sourceClientSid
      ? this.mapClientToUpstreamSessionId(sourceClientSid)
      : "";
    const cwd = typeof params.cwd === "string" ? params.cwd : (sourceTrack?.cwd ?? process.cwd());
    const { inventory, clientMcpServers, forwardParams } = this.prepareSessionMcpParams(
      cwd,
      {
        ...params,
        ...(upstreamSourceSid ? { sessionId: upstreamSourceSid } : {}),
      },
      sourceTrack?.clientMcpServers ?? [],
    );

    const res = await this.requestUpstream<Record<string, any>>("session/fork", forwardParams);
    const sid = String(res.sessionId);
    const track = this.registerSession(sid, cwd, res);
    track.hasTurns = true;
    track.clientMcpServers = clientMcpServers;
    track.mcpInventory = inventory;

    await this.finalizeSessionSetup(clientId, track, res, cwd);
  }

  private registerSession(
    sid: string,
    cwd: string,
    res: Record<string, any>,
  ): SessionTrack {
    const rawConfigOptions = Array.isArray(res.configOptions)
      ? (res.configOptions as AcpConfigOption[])
      : [];
    const legacyModels = Array.isArray(res.models?.availableModels)
      ? (res.models.availableModels as AcpLegacyModel[])
      : [];
    const legacyModes =
      res.modes && typeof res.modes === "object"
        ? (res.modes as AcpSessionModeState)
        : null;

    const existing = this.sessionsByClient.get(sid);
    const locale = this.getLocale();
    const track: SessionTrack = existing ?? {
      clientSessionId: sid,
      upstreamSessionId: sid,
      cwd,
      hasTurns: false,
      inFlightPrompts: 0,
      rawConfigOptions: [],
      legacyModels: [],
      legacyModes: null,
      currentModelValue: "",
      currentModeValue: "default",
      yoloMode: false,
      lastNonYoloModeValue: "default",
      registry: new CommandRegistry([], locale),
      rawAcpCommands: [],
    };
    track.registry.setLocale(locale);
    track.cwd = cwd;
    if (legacyModels.length > 0) track.legacyModels = legacyModels;
    if (legacyModes) track.legacyModes = legacyModes;
    this.updateTrackConfig(track, rawConfigOptions);

    this.sessionsByClient.set(sid, track);
    this.clientIdByUpstream.set(track.upstreamSessionId, sid);
    return track;
  }

  private updateTrackConfig(track: SessionTrack, rawConfigOptions: AcpConfigOption[]): void {
    track.rawConfigOptions = rawConfigOptions;
    const mOpt = rawConfigOptions.find(isModelConfigOption);
    if (mOpt) track.currentModelValue = String(mOpt.currentValue);
    const modeOpt = rawConfigOptions.find(isModeConfigOption);
    if (modeOpt) {
      track.currentModeValue = String(modeOpt.currentValue);
      if (
        !track.yoloMode &&
        track.currentModeValue &&
        track.currentModeValue.toLowerCase() !== "plan" &&
        !isYoloModeId(track.currentModeValue)
      ) {
        track.lastNonYoloModeValue = track.currentModeValue;
      }
    }
  }

  private async setUpstreamModeForTrack(
    track: SessionTrack,
    modeId: string,
    preferLegacyRpc = false,
  ): Promise<void> {
    const modeOpt = track.rawConfigOptions.find(isModeConfigOption);
    if (modeOpt && !preferLegacyRpc) {
      const res = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
        "session/set_config_option",
        { sessionId: track.upstreamSessionId, configId: modeOpt.id, value: modeId },
      );
      if (Array.isArray(res?.configOptions)) {
        this.updateTrackConfig(track, res.configOptions);
      } else {
        modeOpt.currentValue = modeId;
        track.currentModeValue = modeId;
      }
      return;
    }

    if (track.legacyModes || preferLegacyRpc) {
      await this.requestUpstream("session/set_mode", {
        sessionId: track.upstreamSessionId,
        modeId,
      });
      if (track.legacyModes) {
        track.legacyModes = { ...track.legacyModes, currentModeId: modeId };
      }
      if (modeOpt) {
        modeOpt.currentValue = modeId;
      }
      track.currentModeValue = modeId;
      return;
    }

    if (modeOpt) {
      const res = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
        "session/set_config_option",
        { sessionId: track.upstreamSessionId, configId: modeOpt.id, value: modeId },
      );
      if (Array.isArray(res?.configOptions)) {
        this.updateTrackConfig(track, res.configOptions);
      } else {
        modeOpt.currentValue = modeId;
        track.currentModeValue = modeId;
      }
    }
  }

  private async applyModeToTrack(
    track: SessionTrack,
    modeId: string,
    persist: boolean,
    preferLegacyRpc = false,
  ): Promise<void> {
    const target = resolveCanonicalModeId(
      modeId,
      track.rawConfigOptions,
      track.legacyModes?.availableModes,
    );
    if (!target) return;

    if (isYoloModeId(target)) {
      const cur = track.currentModeValue;
      if (cur && cur.toLowerCase() !== "plan" && !isYoloModeId(cur)) {
        track.lastNonYoloModeValue = cur;
      }
      track.yoloMode = true;
      const backing = resolveYoloBackingMode(
        track.rawConfigOptions,
        track.legacyModes?.availableModes,
      );
      if (backing && track.currentModeValue !== backing) {
        await this.setUpstreamModeForTrack(track, backing, preferLegacyRpc);
      }
      if (persist) {
        saveDefaultMode(YOLO_MODE_ID);
      }
      return;
    }

    track.yoloMode = false;
    await this.setUpstreamModeForTrack(track, target, preferLegacyRpc);
    if (target.toLowerCase() !== "plan") {
      track.lastNonYoloModeValue = target;
    }
    if (persist) {
      saveDefaultMode(target);
    }
  }

  private async handleSetConfigOption(
    clientId: JsonRpcId,
    params: Record<string, any>,
  ): Promise<void> {
    const clientSid = String(params.sessionId ?? "");
    const configId = String(params.configId ?? "");
    const value = params.value;
    const track = this.sessionsByClient.get(clientSid);

    // 1. Proxy-managed Orchestrator Planner / Worker / Preset options
    if (
      track &&
      (configId === ORCH_PLANNER_CONFIG_ID ||
        configId === ORCH_EXECUTOR_CONFIG_ID ||
        configId === ORCH_PRESET_CONFIG_ID)
    ) {
      const orch = readOrchestratorConfig();
      let switchModelId: string | undefined;

      if (configId === ORCH_PLANNER_CONFIG_ID && typeof value === "string") {
        orch.planner = value;
      } else if (configId === ORCH_EXECUTOR_CONFIG_ID && typeof value === "string") {
        orch.executor = value;
      } else if (configId === ORCH_PRESET_CONFIG_ID && typeof value === "string") {
        const preset = ORCHESTRATOR_PRESETS.find((p) => p.id === value);
        if (preset) {
          orch.planner = preset.planner;
          orch.executor = preset.executor;
          switchModelId = preset.orchestratorModelId;
        }
      }

      const writeRes = updateAgyCliSettings({ orchestrator: orch });
      const locale = this.getLocale();
      if (!writeRes.ok) {
        this.sendToClient({
          jsonrpc: "2.0",
          id: clientId,
          error: {
            code: -32603,
            message: t(locale, "proxy.saveSettingsError", {
              error: writeRes.error ?? "",
            }),
          },
        });
        return;
      }

      if (switchModelId && switchModelId !== track.currentModelValue) {
        const modelConfigId = track.rawConfigOptions.find(isModelConfigOption)?.id ?? "model";
        const sw = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
          "session/set_config_option",
          { sessionId: track.upstreamSessionId, configId: modelConfigId, value: switchModelId },
        );
        if (sw?.configOptions) this.updateTrackConfig(track, sw.configOptions);
        this.persistActiveModelName(track);
      }

      await this.reloadWorkerTransparently(track);

      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.sendToClient({
        jsonrpc: "2.0",
        id: clientId,
        result: { configOptions: enriched },
      });
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "config_option_update",
        configOptions: enriched,
      });
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "notice",
        severity: "info",
        title: t(locale, "toast.orchUpdated.title"),
        description: t(locale, "proxy.orch.noticeSummary", {
          planner: orch.planner,
          executor: orch.executor,
        }),
      });
      return;
    }

    // 2. Proxy-managed execution mode (virtual YOLO + defaultMode persistence)
    const modeOpt = track?.rawConfigOptions.find(isModeConfigOption);
    const isModeOption = Boolean(modeOpt ? configId === modeOpt.id : /^mode$/i.test(configId));

    if (track && isModeOption && typeof value === "string") {
      const wasYolo = track.yoloMode;
      await this.applyModeToTrack(track, value, true);
      const locale = this.getLocale();
      const orch = readOrchestratorConfig();
      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.sendToClient({
        jsonrpc: "2.0",
        id: clientId,
        result: { configOptions: enriched },
      });
      if (track.yoloMode !== wasYolo) {
        this.emitSessionUpdate(track.clientSessionId, {
          sessionUpdate: "notice",
          severity: track.yoloMode ? "warning" : "info",
          title: track.yoloMode
            ? t(locale, "toast.yoloEnabled.title")
            : t(locale, "toast.yoloDisabled.title"),
          description: track.yoloMode
            ? t(locale, "toast.yoloEnabled.sub")
            : t(locale, "toast.yoloDisabled.sub", { mode: track.currentModeValue }),
        });
      }
      return;
    }

    // 3. Upstream ACP config option (`model`, `thought_level`, etc.)
    const upstreamSid = track?.upstreamSessionId ?? clientSid;
    const res = await this.requestUpstream<Record<string, any>>("session/set_config_option", {
      ...params,
      sessionId: upstreamSid,
    });

    if (track && Array.isArray(res?.configOptions)) {
      this.updateTrackConfig(track, res.configOptions as AcpConfigOption[]);
      const modelOpt = track.rawConfigOptions.find(isModelConfigOption);
      if (configId === (modelOpt?.id ?? "model") || configId === "thought_level") {
        this.persistActiveModelName(track);
      }
      const locale = this.getLocale();
      const orch = readOrchestratorConfig();
      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.sendToClient({
        jsonrpc: "2.0",
        id: clientId,
        result: { ...res, configOptions: enriched },
      });
      return;
    }

    this.sendToClient({ jsonrpc: "2.0", id: clientId, result: res });
  }

  private async handleSessionSetMode(
    clientId: JsonRpcId,
    params: Record<string, any>,
  ): Promise<void> {
    const clientSid = String(params.sessionId ?? "");
    const modeId = String(params.modeId ?? "");
    const track = this.sessionsByClient.get(clientSid);

    if (!track) {
      const result = await this.requestUpstream("session/set_mode", params);
      this.sendToClient({ jsonrpc: "2.0", id: clientId, result });
      return;
    }

    const wasYolo = track.yoloMode;
    await this.applyModeToTrack(track, modeId, true, true);

    const locale = this.getLocale();
    const orch = readOrchestratorConfig();
    const enriched = buildEnrichedConfigOptions(
      track.rawConfigOptions,
      track.legacyModels,
      orch,
      track.yoloMode,
      locale,
    );
    this.sendToClient({ jsonrpc: "2.0", id: clientId, result: {} });
    this.emitSessionUpdate(track.clientSessionId, {
      sessionUpdate: "config_option_update",
      configOptions: enriched,
    });
    if (track.yoloMode !== wasYolo) {
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "notice",
        severity: track.yoloMode ? "warning" : "info",
        title: track.yoloMode
          ? t(locale, "toast.yoloEnabled.title")
          : t(locale, "toast.yoloDisabled.title"),
        description: track.yoloMode
          ? t(locale, "toast.yoloEnabled.sub")
          : t(locale, "toast.yoloDisabled.sub", { mode: track.currentModeValue }),
      });
    }
  }

  private persistActiveModelName(track: SessionTrack): void {
    const mOpt = track.rawConfigOptions.find(isModelConfigOption);
    const eOpt = track.rawConfigOptions.find((o) => o.category === "thought_level");
    if (!mOpt) return;
    const mName =
      flattenConfigOptions(mOpt.options).find((o) => o.value === mOpt.currentValue)?.name ??
      String(mOpt.currentValue);
    const eName = eOpt
      ? (flattenConfigOptions(eOpt.options).find((o) => o.value === eOpt.currentValue)?.name ??
        String(eOpt.currentValue))
      : null;
    const formatted = formatAgySettingsModelName(mName, eName);
    if (formatted) updateAgyCliSettings({ model: formatted });
  }

  /**
   * Transparently retires the old `agy acp` worker and boots a fresh worker that reads
   * the updated `~/.gemini/antigravity-cli/settings.json` (`orchestrator.planner`/`executor`)
   * without breaking Tern's open session tab.
   */
  private async reloadWorkerTransparently(track: SessionTrack): Promise<boolean> {
    if (track.inFlightPrompts > 0) return false;
    const oldUpstream = track.upstreamSessionId;
    const targetModel = track.currentModelValue;
    const wasYolo = track.yoloMode;
    const targetMode = wasYolo ? YOLO_MODE_ID : track.currentModeValue;

    try {
      await this.requestUpstream("session/close", { sessionId: oldUpstream }).catch(() => {});

      const mcp = this.loadInventoryForCwd(track.cwd, track.clientMcpServers ?? []);
      track.mcpInventory = mcp;

      let newUpstream = oldUpstream;
      let res: Record<string, any> | null = null;

      if (track.hasTurns) {
        res = await this.requestUpstream<Record<string, any>>("session/load", {
          sessionId: oldUpstream,
          cwd: track.cwd,
          mcpServers: mcp.acpServers,
        }).catch(() => null);
      }

      if (!res) {
        res = await this.requestUpstream<Record<string, any>>("session/new", {
          cwd: track.cwd,
          mcpServers: mcp.acpServers,
          ...(track.newSessionMeta
            ? { _meta: track.newSessionMeta }
            : newSessionGuidance(this.upstreamCapabilities)),
        });
        newUpstream = String(res.sessionId);
      }

      this.clientIdByUpstream.delete(oldUpstream);
      track.upstreamSessionId = newUpstream;
      this.clientIdByUpstream.set(newUpstream, track.clientSessionId);

      if (Array.isArray(res.configOptions)) {
        this.updateTrackConfig(track, res.configOptions);
      }
      if (Array.isArray(res.models?.availableModels)) {
        track.legacyModels = res.models.availableModels;
      }
      if (res.modes && typeof res.modes === "object") {
        track.legacyModes = res.modes as AcpSessionModeState;
      }

      if (targetModel && targetModel !== track.currentModelValue) {
        const modelConfigId = track.rawConfigOptions.find(isModelConfigOption)?.id ?? "model";
        const sw = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
          "session/set_config_option",
          { sessionId: newUpstream, configId: modelConfigId, value: targetModel },
        ).catch(() => null);
        if (sw?.configOptions) this.updateTrackConfig(track, sw.configOptions);
      }
      if (
        targetMode &&
        (wasYolo || (targetMode !== "default" && targetMode !== track.currentModeValue))
      ) {
        await this.applyModeToTrack(track, targetMode, false).catch(() => {});
      }
      return true;
    } catch {
      return false;
    }
  }

  private async handleSessionPrompt(
    clientId: JsonRpcId,
    params: Record<string, any>,
  ): Promise<void> {
    const clientSid = String(params.sessionId ?? "");
    const track = this.sessionsByClient.get(clientSid);
    const blocks = Array.isArray(params.prompt) ? (params.prompt as AcpContentBlock[]) : [];

    if (!track) {
      const result = await this.requestUpstream("session/prompt", params);
      this.sendToClient({ jsonrpc: "2.0", id: clientId, result });
      return;
    }

    const rewritten = rewritePromptBlocks(blocks, track.registry);

    // Handle proxy-local `/orch` and `/skills` commands instantly (0 tokens, native Markdown reply)
    if (rewritten.localCommand) {
      const replyMd = await this.runLocalProxyCommand(
        track,
        rewritten.localCommand.cmd,
        rewritten.localCommand.arg,
      );
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: replyMd },
      });
      this.sendToClient({
        jsonrpc: "2.0",
        id: clientId,
        result: { stopReason: "end_turn" },
      });
      return;
    }

    track.inFlightPrompts += 1;
    track.hasTurns = true;
    try {
      const result = await this.requestUpstream("session/prompt", {
        ...params,
        sessionId: track.upstreamSessionId,
        prompt: rewritten.blocks,
      });
      this.sendToClient({ jsonrpc: "2.0", id: clientId, result });
    } finally {
      track.inFlightPrompts = Math.max(0, track.inFlightPrompts - 1);
    }
  }

  private async runLocalProxyCommand(
    track: SessionTrack,
    cmd: string,
    arg: string,
  ): Promise<string> {
    const locale = this.getLocale();
    track.registry.setLocale(locale);

    if (cmd === "skills") {
      return formatSkillsMarkdown(track.registry, arg, locale);
    }
    if (cmd === "usage") {
      const snapshot = await fetchAgyUsage({ binary: this.agyBinary, locale });
      return formatUsageMarkdown(snapshot, track.currentModelValue, Date.now(), locale);
    }
    if (cmd === "yolo") {
      const sub = arg.trim().toLowerCase();
      if (sub === "status") {
        const saved = readSavedMode() ?? t(locale, "common.none");
        return track.yoloMode
          ? t(locale, "proxy.yolo.statusOn", { mode: track.currentModeValue, saved })
          : t(locale, "proxy.yolo.statusOff", { mode: track.currentModeValue, saved });
      }

      let enable: boolean;
      if (sub === "on" || sub === "enable") {
        enable = true;
      } else if (sub === "off" || sub === "disable") {
        enable = false;
      } else if (!sub) {
        enable = !track.yoloMode;
      } else {
        return t(locale, "proxy.yolo.unknownOption", { opt: arg.trim() });
      }

      const target = enable
        ? YOLO_MODE_ID
        : track.lastNonYoloModeValue && !isYoloModeId(track.lastNonYoloModeValue)
          ? track.lastNonYoloModeValue
          : "default";

      await this.applyModeToTrack(track, target, true);

      const orch = readOrchestratorConfig();
      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "config_option_update",
        configOptions: enriched,
      });
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "current_mode_update",
        currentModeId: track.yoloMode ? YOLO_MODE_ID : track.currentModeValue,
      });

      return track.yoloMode
        ? t(locale, "proxy.yolo.enabled", { mode: track.currentModeValue })
        : t(locale, "proxy.yolo.disabled", { mode: track.currentModeValue });
    }
    if (cmd === "mcp") {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "list").toLowerCase();
      const rest = parts.slice(1).join(" ").trim();

      if (sub === "list" || sub === "status" || !arg.trim()) {
        const inv = this.loadInventoryForCwd(track.cwd, track.clientMcpServers ?? []);
        track.mcpInventory = inv;
        return formatMcpListMarkdown(inv, locale);
      }

      if (sub === "reload") {
        const reloaded = await this.reloadWorkerTransparently(track);
        const inv = track.mcpInventory ?? this.loadInventoryForCwd(track.cwd, track.clientMcpServers ?? []);
        if (!reloaded) {
          return t(locale, "proxy.mcp.reloadBusy");
        }
        return `${t(locale, "proxy.mcp.reloaded", {
          summary: formatMcpSummaryChip(inv, locale),
        })}\n\n${formatMcpListMarkdown(inv, locale)}`;
      }

      if (sub === "trust") {
        const { projectRoot, repoFiles } = discoverProjectMcpFiles(
          track.cwd,
          this.mcpConfigPaths,
          this.disableAutoProjectMcp,
        );
        const fp = computeProjectMcpFingerprint(repoFiles);
        if (!fp) {
          return t(locale, "notice.mcpNoProjectFiles");
        }
        const writeRes = trustMcpProject(projectRoot, fp);
        if (!writeRes.ok) {
          return `${t(locale, "notice.mcpTrustFailed")}: ${writeRes.error ?? ""}`;
        }
        const reloaded = await this.reloadWorkerTransparently(track);
        return t(locale, "proxy.mcp.trusted", {
          root: projectRoot,
          reloaded: reloaded ? t(locale, "proxy.orch.reloadedYes") : t(locale, "proxy.orch.reloadedNo"),
        });
      }

      if (sub === "untrust") {
        const { projectRoot } = discoverProjectMcpFiles(
          track.cwd,
          this.mcpConfigPaths,
          this.disableAutoProjectMcp,
        );
        const writeRes = untrustMcpProject(projectRoot);
        if (!writeRes.ok) {
          return `${t(locale, "notice.mcpTrustFailed")}: ${writeRes.error ?? ""}`;
        }
        const reloaded = await this.reloadWorkerTransparently(track);
        return t(locale, "proxy.mcp.untrusted", {
          root: projectRoot,
          reloaded: reloaded ? t(locale, "proxy.orch.reloadedYes") : t(locale, "proxy.orch.reloadedNo"),
        });
      }

      if (sub === "enable" || sub === "disable") {
        if (!rest) {
          return t(locale, "notice.mcpToggleUsage");
        }
        const { projectRoot, repoFiles } = discoverProjectMcpFiles(
          track.cwd,
          this.mcpConfigPaths,
          this.disableAutoProjectMcp,
        );
        const prevFp = computeProjectMcpFingerprint(repoFiles);
        const wasTrustedByOmp = Boolean(prevFp && readTrustedMcpProjects()[projectRoot] === prevFp);

        const res = toggleMcpServerDisabled({
          serverName: rest,
          disable: sub === "disable",
          cwd: track.cwd,
          extraConfigPaths: this.mcpConfigPaths,
          locale,
        });
        if (!res.ok) {
          return res.error ?? t(locale, "notice.mcpToggleFailed");
        }
        if (res.scope === "project" && wasTrustedByOmp) {
          const nextDiscovery = discoverProjectMcpFiles(
            track.cwd,
            this.mcpConfigPaths,
            this.disableAutoProjectMcp,
          );
          const nextFp = computeProjectMcpFingerprint(nextDiscovery.repoFiles);
          if (nextFp) trustMcpProject(projectRoot, nextFp);
        }
        const reloaded = await this.reloadWorkerTransparently(track);
        return t(locale, res.disabled ? "proxy.mcp.disabled" : "proxy.mcp.enabled", {
          name: res.serverName,
          reloaded: reloaded ? t(locale, "proxy.orch.reloadedYes") : t(locale, "proxy.orch.reloadedNo"),
        });
      }

      return t(locale, "proxy.mcp.unknownSub", { sub });
    }

    // `/orch` command
    const orch = readOrchestratorConfig();
    const parts = arg.trim().split(/\s+/).filter(Boolean);
    const sub = (parts[0] ?? "status").toLowerCase();
    const rest = parts.slice(1).join(" ").trim();

    if (sub === "status" || !arg.trim()) {
      const presetLines = getOrchestratorPresets(locale)
        .map((p) => `- \`/orch preset ${p.id}\` — **${p.label}** (${p.detail})`)
        .join("\n");
      return [
        t(locale, "proxy.orch.heading"),
        t(locale, "proxy.orch.activeModel", { model: track.currentModelValue }),
        t(locale, "proxy.orch.plannerLine", { planner: orch.planner }),
        t(locale, "proxy.orch.executorLine", { executor: orch.executor }),
        "",
        t(locale, "proxy.orch.quickCommands"),
        t(locale, "proxy.orch.cmdPlanner"),
        t(locale, "proxy.orch.cmdWorker"),
        t(locale, "proxy.orch.cmdSwitch"),
        t(locale, "proxy.orch.cmdReload"),
        "",
        t(locale, "proxy.orch.presetsHeading"),
        presetLines,
      ].join("\n");
    }

    if (sub === "neon" || sub === "carbon" || sub === "argon") {
      const targetId =
        sub === "neon"
          ? "gemini-pro-orchestrator-neon"
          : sub === "carbon"
            ? "gemini-pro-orchestrator"
            : "gemini-pro-orchestrator-argon";
      const modelConfigId = track.rawConfigOptions.find(isModelConfigOption)?.id ?? "model";
      const sw = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
        "session/set_config_option",
        { sessionId: track.upstreamSessionId, configId: modelConfigId, value: targetId },
      );
      if (sw?.configOptions) this.updateTrackConfig(track, sw.configOptions);
      this.persistActiveModelName(track);
      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "config_option_update",
        configOptions: enriched,
      });
      return t(locale, "proxy.orch.switched", {
        variant: sub[0]!.toUpperCase() + sub.slice(1),
        planner: orch.planner,
        executor: orch.executor,
      });
    }

    if (sub === "planner" || sub === "plan" || sub === "worker" || sub === "executor" || sub === "exec") {
      const isPlanner = sub === "planner" || sub === "plan";
      const resolved = resolveCandidateModelName(rest, track.legacyModels);
      if (!resolved) {
        const list = getOrchestratorWorkerCandidates(track.legacyModels, locale)
          .map((c) => `- \`${c.name}\``)
          .join("\n");
        return t(locale, "proxy.orch.noMatchModel", {
          query: rest || `(${t(locale, "common.none")})`,
          list,
        });
      }
      if (isPlanner) orch.planner = resolved;
      else orch.executor = resolved;
      updateAgyCliSettings({ orchestrator: orch });
      const reloaded = await this.reloadWorkerTransparently(track);
      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "config_option_update",
        configOptions: enriched,
      });
      return t(locale, "proxy.orch.updatedRole", {
        role: isPlanner ? t(locale, "proxy.orch.rolePlanner") : t(locale, "proxy.orch.roleWorker"),
        model: resolved,
        planner: orch.planner,
        executor: orch.executor,
        reloaded: reloaded ? t(locale, "proxy.orch.reloadedYes") : t(locale, "proxy.orch.reloadedNo"),
      });
    }

    if (sub === "preset") {
      const preset = getOrchestratorPresets(locale).find(
        (p) => p.id.toLowerCase() === rest.toLowerCase() || p.label.toLowerCase().includes(rest.toLowerCase()),
      );
      if (!preset) {
        return t(locale, "proxy.orch.unknownPreset", {
          preset: rest,
          available: ORCHESTRATOR_PRESETS.map((p) => `\`${p.id}\``).join(", "),
        });
      }
      orch.planner = preset.planner;
      orch.executor = preset.executor;
      updateAgyCliSettings({ orchestrator: orch });
      const modelConfigId = track.rawConfigOptions.find(isModelConfigOption)?.id ?? "model";
      const sw = await this.requestUpstream<{ configOptions?: AcpConfigOption[] }>(
        "session/set_config_option",
        { sessionId: track.upstreamSessionId, configId: modelConfigId, value: preset.orchestratorModelId },
      );
      if (sw?.configOptions) this.updateTrackConfig(track, sw.configOptions);
      this.persistActiveModelName(track);
      await this.reloadWorkerTransparently(track);
      const enriched = buildEnrichedConfigOptions(
        track.rawConfigOptions,
        track.legacyModels,
        orch,
        track.yoloMode,
        locale,
      );
      this.emitSessionUpdate(track.clientSessionId, {
        sessionUpdate: "config_option_update",
        configOptions: enriched,
      });
      return t(locale, "proxy.orch.appliedPreset", {
        label: preset.label,
        planner: orch.planner,
        executor: orch.executor,
      });
    }

    if (sub === "reload") {
      const ok = await this.reloadWorkerTransparently(track);
      return ok
        ? t(locale, "proxy.orch.reloaded", {
            planner: orch.planner,
            executor: orch.executor,
          })
        : t(locale, "proxy.orch.reloadBusy");
    }

    return t(locale, "proxy.orch.unknownSub", { sub });
  }

  // ---- Upstream (agy acp) -> Proxy -> Client (Tern) ----

  private async handleUpstreamLine(line: string): Promise<void> {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    // Response to a proxy-initiated upstream request
    if ("id" in msg && !("method" in msg)) {
      const pending = this.pendingUpstream.get(msg.id);
      if (pending) {
        this.pendingUpstream.delete(msg.id);
        if (msg.error) pending.reject(msg.error);
        else pending.resolve(msg.result);
        return;
      }
      // Otherwise forward response verbatim to Tern
      this.sendToClient(msg);
      return;
    }

    // Incoming notification from agy acp (e.g. session/update)
    if ("method" in msg && !("id" in msg)) {
      if (msg.method === "session/update" && msg.params?.sessionId && msg.params?.update) {
        const upstreamSid = String(msg.params.sessionId);
        const clientSid = this.mapUpstreamToClientSessionId(upstreamSid);
        const track = this.sessionsByClient.get(clientSid);
        const update = msg.params.update as Record<string, any>;

        if (track && update.sessionUpdate === "available_commands_update") {
          const locale = this.getLocale();
          track.rawAcpCommands = Array.isArray(update.availableCommands)
            ? (update.availableCommands as AcpAvailableCommand[])
            : [];
          track.registry.setLocale(locale);
          track.registry.setAcpCommands(track.rawAcpCommands);
          this.emitSessionUpdate(clientSid, {
            sessionUpdate: "available_commands_update",
            availableCommands: buildTernAvailableCommands(track.registry, locale),
          });
          return;
        }

        if (track && update.sessionUpdate === "config_option_update") {
          const rawOpts = Array.isArray(update.configOptions)
            ? (update.configOptions as AcpConfigOption[])
            : [];
          this.updateTrackConfig(track, rawOpts);
          if (track.yoloMode && track.currentModeValue.toLowerCase() === "plan") {
            track.yoloMode = false;
          }
          const orch = readOrchestratorConfig();
          const locale = this.getLocale();
          this.emitSessionUpdate(clientSid, {
            sessionUpdate: "config_option_update",
            configOptions: buildEnrichedConfigOptions(
              rawOpts,
              track.legacyModels,
              orch,
              track.yoloMode,
              locale,
            ),
          });
          return;
        }

        if (track && update.sessionUpdate === "current_mode_update") {
          const nextMode = String(update.currentModeId ?? "");
          if (nextMode) {
            track.currentModeValue = nextMode;
            if (track.legacyModes) {
              track.legacyModes = { ...track.legacyModes, currentModeId: nextMode };
            }
          }
          if (track.yoloMode) {
            if (nextMode.toLowerCase() === "plan") {
              track.yoloMode = false;
              this.emitSessionUpdate(clientSid, {
                ...update,
                currentModeId: nextMode,
              });
            } else {
              this.emitSessionUpdate(clientSid, {
                ...update,
                currentModeId: YOLO_MODE_ID,
              });
            }
            return;
          }
          if (nextMode && !isYoloModeId(nextMode) && nextMode.toLowerCase() !== "plan") {
            track.lastNonYoloModeValue = nextMode;
          }
          this.emitSessionUpdate(clientSid, update);
          return;
        }

        // Default session/update passthrough with translated sessionId
        this.sendToClient({
          ...msg,
          params: {
            ...msg.params,
            sessionId: clientSid,
          },
        });
        return;
      }

      this.sendToClient(msg);
      return;
    }

    // Incoming request from agy acp to client (e.g. session/request_permission, fs/*)
    if ("method" in msg && "id" in msg) {
      if (msg.method === "session/request_permission") {
        const upstreamSid = String(msg.params?.sessionId ?? "");
        const clientSid = upstreamSid
          ? this.mapUpstreamToClientSessionId(upstreamSid)
          : "";
        const track = clientSid ? this.sessionsByClient.get(clientSid) : undefined;
        if (track?.yoloMode) {
          const options = Array.isArray(msg.params?.options)
            ? (msg.params.options as AcpPermissionOption[])
            : [];
          const chosen = pickAutoApproveOption(options);
          if (chosen) {
            this.sendToUpstream({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                outcome: { outcome: "selected", optionId: chosen.optionId },
              },
            });
            return;
          }
        }
      }

      if (msg.params?.sessionId) {
        msg = {
          ...msg,
          params: {
            ...msg.params,
            sessionId: this.mapUpstreamToClientSessionId(String(msg.params.sessionId)),
          },
        };
      }
      this.sendToClient(msg);
    }
  }
}

if (import.meta.main) {
  const cliArgs = process.argv.slice(2);
  if (cliArgs.length === 1 && (cliArgs[0] === "-v" || cliArgs[0] === "--version")) {
    process.stdout.write(`agy-acp-omp ${AGY_OMP_VERSION}\n`);
    process.exit(0);
  }
  const proxy = new AgyAcpProxy();
  await proxy.start();
}
