import { type ChildProcess, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { stripResumeTokenEnv } from "../tsp/resume.ts";
import { AGY_OMP_VERSION } from "../version.ts";
import { newSessionGuidance } from "./conversation.ts";
import { registeredTools } from "./omp-tools.ts";
import type {
  AcpContentBlock,
  AcpInitializeResult,
  AcpListSessionsResult,
  AcpMcpCapabilities,
  AcpMcpServer,
  AcpNewSessionResult,
  AcpPromptResult,
  AcpRequestPermissionParams,
  AcpSessionUpdate,
  JsonRpcId,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcResponse,
} from "./types.ts";

export interface AcpClientOptions {
  binary?: string;
  args?: string[];
  cwd: string;
  sandbox?: boolean;
  skipPermissions?: boolean;
  /** Isolated side sessions must not use the host as a filesystem proxy. */
  disableClientFs?: boolean;
  agent?: string;
  addDirs?: string[];
  onSessionUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  onPermissionRequest: (
    params: AcpRequestPermissionParams,
  ) => Promise<{ outcome: "selected"; optionId: string } | { outcome: "cancelled" }>;
  onStderr?: (line: string) => void;
  onExit?: (code: number | null) => void;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/** Default timeout waiting for `session/close` during graceful shutdown. */
export const ACP_CLOSE_WAIT_MS = 2000;
/** Default grace window waiting for the agent process to exit after stdin EOF. */
export const ACP_SHUTDOWN_GRACE_MS = 3000;

export class AcpClient {
  private proc: ChildProcess | null = null;
  private procExited: Promise<number | null> | null = null;
  private procDetached = false;
  private nextId = 0;
  private pending = new Map<JsonRpcId, PendingRpc>();
  private opts: AcpClientOptions;
  private initResult: AcpInitializeResult | null = null;
  private closed = false;

  constructor(opts: AcpClientOptions) {
    this.opts = opts;
  }

  getInitializeResult(): AcpInitializeResult | null {
    return this.initResult;
  }

  async start(): Promise<AcpInitializeResult> {
    this.closed = false;
    this.initResult = null;
    const bin = this.opts.binary ?? "agy";
    const args = this.opts.args ?? ["acp", "--process-per-session"];
    const fullArgs = [...args];
    if (this.opts.sandbox !== undefined) {
      fullArgs.push(this.opts.sandbox ? "--sandbox" : "--sandbox=false");
    }
    if (this.opts.skipPermissions) fullArgs.push("--dangerously-skip-permissions");
    if (this.opts.agent) fullArgs.push("--agent", this.opts.agent);
    if (this.opts.addDirs) {
      for (const d of this.opts.addDirs) fullArgs.push("--add-dir", d);
    }

    // Isolate the agent into its own Unix session so pane hangup (SIGHUP) reaches
    // agy-omp first, allowing us to send `session/close` before stopping the agent.
    const detached = process.platform !== "win32";
    const proc = spawn(bin, fullArgs, {
      cwd: this.opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: stripResumeTokenEnv(process.env),
      detached,
      windowsHide: true,
    });
    this.proc = proc;
    this.procDetached = detached;

    let spawnError: Error | null = null;
    const exitDeferred = Promise.withResolvers<number | null>();
    let exitSettled = false;
    const finishExit = (code: number | null) => {
      if (exitSettled) return;
      exitSettled = true;
      exitDeferred.resolve(code);
    };
    proc.once("error", (err) => {
      spawnError = err instanceof Error ? err : new Error(String(err));
      finishExit(null);
    });
    proc.once("close", (code) => {
      finishExit(code);
    });
    this.procExited = exitDeferred.promise;

    if (proc.stdout) {
      this.attachLineReader(proc.stdout, (line) => this.handleStdoutLine(line));
    }
    if (proc.stderr) {
      this.attachLineReader(proc.stderr, (line) => this.opts.onStderr?.(line));
    }

    this.procExited.then((code) => {
      const reason = spawnError
        ? spawnError
        : new Error(`agy acp exited with code ${code}`);
      for (const [, p] of this.pending) {
        p.reject(reason);
      }
      this.pending.clear();
      if (this.proc === proc) {
        this.proc = null;
      }
      if (!this.closed) {
        this.opts.onExit?.(code);
      }
    });

    const result = await this.request<AcpInitializeResult>("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        ...(this.opts.disableClientFs ? {} : { fs: { readTextFile: true, writeTextFile: true } }),
        session: {
          notices: {},
          compaction: {},
          configOptions: { boolean: {} },
        },
      },
      clientInfo: {
        name: "agy-omp",
        title: "Antigravity OMP",
        version: AGY_OMP_VERSION,
      },
    });
    this.initResult = result;
    return result;
  }

  async authenticate(
    methodId?: string,
  ): Promise<{ _meta?: { antigravity?: { tier?: { name?: string; id?: string } } } } | null> {
    const id = methodId ?? this.initResult?.authMethods?.[0]?.id;
    if (!id) return null;
    try {
      return await this.request("authenticate", { methodId: id });
    } catch {
      return null;
    }
  }

  getMcpCapabilities(): AcpMcpCapabilities {
    return this.initResult?.agentCapabilities?.mcpCapabilities ?? {};
  }

  async newSession(
    cwd: string,
    additionalDirectories?: string[],
    mcpServers?: AcpMcpServer[],
  ): Promise<AcpNewSessionResult> {
    return this.request<AcpNewSessionResult>("session/new", {
      cwd,
      ...newSessionGuidance(this.initResult?.agentCapabilities, undefined,
        mcpServers?.some(s => s.name === "agy_ask"), registeredTools(mcpServers)),
      mcpServers: mcpServers ?? [],
      ...(additionalDirectories && additionalDirectories.length > 0
        ? { additionalDirectories }
        : {}),
    });
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServer[],
  ): Promise<AcpNewSessionResult> {
    const caps = this.initResult?.agentCapabilities;
    const servers = mcpServers ?? [];
    if (caps?.loadSession) {
      const res = await this.request<Omit<AcpNewSessionResult, "sessionId">>("session/load", {
        sessionId,
        cwd,
        mcpServers: servers,
      });
      return { sessionId, ...res };
    }
    const res = await this.request<Omit<AcpNewSessionResult, "sessionId">>("session/resume", {
      sessionId,
      cwd,
      mcpServers: servers,
    });
    return { sessionId, ...res };
  }

  async forkSession(
    sessionId: string,
    cwd: string,
    mcpServers?: AcpMcpServer[],
  ): Promise<AcpNewSessionResult> {
    return this.request<AcpNewSessionResult>("session/fork", {
      sessionId,
      cwd,
      mcpServers: mcpServers ?? [],
    });
  }

  async closeSession(sessionId: string): Promise<void> {
    const caps = this.initResult?.agentCapabilities?.sessionCapabilities;
    if (!caps?.close) return;
    try {
      await this.request("session/close", { sessionId });
    } catch {
      // ignore if worker already retired
    }
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.request("session/delete", { sessionId });
  }

  async listSessions(cwd?: string, cursor?: string): Promise<AcpListSessionsResult> {
    return this.request<AcpListSessionsResult>("session/list", {
      ...(cwd ? { cwd } : {}),
      ...(cursor ? { cursor } : {}),
    });
  }

  async setMode(sessionId: string, modeId: string): Promise<void> {
    await this.request("session/set_mode", { sessionId, modeId });
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.request("session/set_model", { sessionId, modelId });
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string | boolean,
  ): Promise<{ configOptions?: AcpNewSessionResult["configOptions"] }> {
    const params =
      typeof value === "boolean"
        ? { sessionId, configId, type: "boolean", value }
        : { sessionId, configId, value };
    return this.request("session/set_config_option", params);
  }

  async prompt(sessionId: string, prompt: AcpContentBlock[]): Promise<AcpPromptResult> {
    return this.request<AcpPromptResult>("session/prompt", {
      sessionId,
      prompt,
    });
  }

  cancel(sessionId: string): void {
    this.notify("session/cancel", { sessionId });
  }

  private signalProc(proc: ChildProcess, signal: NodeJS.Signals): void {
    if (this.procDetached && typeof proc.pid === "number" && proc.pid > 0) {
      try {
        process.kill(-proc.pid, signal);
        return;
      } catch {
        // fall back to direct child signal
      }
    }
    try {
      proc.kill(signal);
    } catch {
      // ignore if already exited
    }
  }

  /**
   * Gracefully shuts down the agent: sends `session/close` when supported (up to
   * `closeTimeoutMs`), closes stdin to signal EOF, waits up to `graceTimeoutMs`
   * for exit, and escalates to SIGTERM / SIGKILL so the agent never outlives the chat.
   */
  async shutdown(
    sessionId?: string | null,
    opts?: { closeTimeoutMs?: number; graceTimeoutMs?: number },
  ): Promise<void> {
    const proc = this.proc;
    const exited = this.procExited;
    if (!proc || this.closed) {
      this.closed = true;
      return;
    }

    const closeTimeoutMs = opts?.closeTimeoutMs ?? ACP_CLOSE_WAIT_MS;
    const graceTimeoutMs = opts?.graceTimeoutMs ?? ACP_SHUTDOWN_GRACE_MS;

    if (sessionId && this.initResult?.agentCapabilities?.sessionCapabilities?.close) {
      const timeout = Promise.withResolvers<void>();
      const closeTimer = setTimeout(() => timeout.resolve(), closeTimeoutMs);
      closeTimer.unref?.();
      try {
        await Promise.race([this.closeSession(sessionId), timeout.promise]);
      } finally {
        clearTimeout(closeTimer);
      }
    }

    this.closed = true;
    try {
      proc.stdin?.end();
    } catch {
      // ignore
    }

    const waitWithTimeout = async (ms: number): Promise<boolean> => {
      if (!exited || proc.exitCode !== null || proc.signalCode !== null) return true;
      const timeout = Promise.withResolvers<boolean>();
      const timer = setTimeout(() => timeout.resolve(false), ms);
      timer.unref?.();
      try {
        return await Promise.race([exited.then(() => true), timeout.promise]);
      } finally {
        clearTimeout(timer);
      }
    };

    const exitedAfterEof = await waitWithTimeout(graceTimeoutMs);
    if (!exitedAfterEof) {
      this.signalProc(proc, "SIGTERM");
      const exitedAfterTerm = await waitWithTimeout(500);
      if (!exitedAfterTerm) {
        this.signalProc(proc, "SIGKILL");
        await waitWithTimeout(250);
      }
    }

    for (const [, p] of this.pending) {
      p.reject(new Error("ACP client shut down"));
    }
    this.pending.clear();
    if (this.proc === proc) {
      this.proc = null;
    }
  }

  stop(): void {
    this.closed = true;
    const proc = this.proc;
    if (proc) {
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
      this.signalProc(proc, "SIGTERM");
      this.proc = null;
    }
    for (const [, p] of this.pending) {
      p.reject(new Error("ACP client stopped"));
    }
    this.pending.clear();
  }

  request<T = unknown>(method: string, params?: unknown): Promise<T> {
    const id = ++this.nextId;
    const msg: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
      });
      this.sendJson(msg);
    });
  }

  notify(method: string, params?: unknown): void {
    const msg: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.sendJson(msg);
  }

  private sendJson(obj: unknown): void {
    if (!this.proc?.stdin || this.proc.stdin.destroyed || this.proc.stdin.writableEnded) return;
    const line = `${JSON.stringify(obj)}\n`;
    try {
      this.proc.stdin.write(line);
    } catch {
      // ignore write errors during exit
    }
  }

  private attachLineReader(
    stream: NodeJS.ReadableStream,
    onLine: (line: string) => void,
  ): void {
    const decoder = new TextDecoder();
    let buffer = "";
    stream.on("data", (chunk: Buffer | Uint8Array | string) => {
      buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line.length > 0) onLine(line);
        nl = buffer.indexOf("\n");
      }
    });
    stream.on("end", () => {
      buffer += decoder.decode();
      const tail = buffer.trim();
      if (tail.length > 0) onLine(tail);
    });
    stream.on("error", () => {
      // ignore closed pipe errors
    });
  }

  private handleStdoutLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }

    // Response to our outgoing request
    if ("id" in msg && !("method" in msg)) {
      const resp = msg as unknown as JsonRpcResponse;
      const pending = this.pending.get(resp.id);
      if (!pending) return;
      this.pending.delete(resp.id);
      if (resp.error) {
        pending.reject(new Error(`${resp.error.message} (${resp.error.code})`));
      } else {
        pending.resolve(resp.result);
      }
      return;
    }

    // Incoming notification from agent
    if ("method" in msg && !("id" in msg)) {
      const notif = msg as unknown as JsonRpcNotification;
      if (notif.method === "session/update" && notif.params && typeof notif.params === "object") {
        const p = notif.params as { sessionId?: string; update?: AcpSessionUpdate };
        if (p.sessionId && p.update) {
          this.opts.onSessionUpdate(p.sessionId, p.update);
        }
      }
      return;
    }

    // Incoming request from agent (e.g. session/request_permission, fs/*)
    if ("method" in msg && "id" in msg) {
      const req = msg as unknown as JsonRpcRequest;
      void this.handleAgentRequest(req);
    }
  }

  private async handleAgentRequest(req: JsonRpcRequest): Promise<void> {
    try {
      if (req.method === "session/request_permission") {
        const outcome = await this.opts.onPermissionRequest(
          req.params as AcpRequestPermissionParams,
        );
        this.sendJson({
          jsonrpc: "2.0",
          id: req.id,
          result: { outcome },
        });
        return;
      }

      if (!this.opts.disableClientFs && req.method === "fs/read_text_file") {
        const p = req.params as { path: string; line?: number | null; limit?: number | null };
        let content = await readFile(p.path, "utf8");
        if (p.line || p.limit) {
          const lines = content.split("\n");
          const start = Math.max(0, (p.line ?? 1) - 1);
          const end = p.limit ? start + p.limit : lines.length;
          content = lines.slice(start, end).join("\n");
        }
        this.sendJson({
          jsonrpc: "2.0",
          id: req.id,
          result: { content },
        });
        return;
      }

      if (!this.opts.disableClientFs && req.method === "fs/write_text_file") {
        const p = req.params as { path: string; content: string };
        await writeFile(p.path, p.content, "utf8");
        this.sendJson({
          jsonrpc: "2.0",
          id: req.id,
          result: {},
        });
        return;
      }

      this.sendJson({
        jsonrpc: "2.0",
        id: req.id,
        error: { code: -32601, message: `Method not implemented: ${req.method}` },
      });
    } catch (err) {
      this.sendJson({
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
}
