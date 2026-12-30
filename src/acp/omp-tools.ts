import { advancedTools } from "../tools/advanced.ts";
import { MAX_TOOL_BYTES, toolJSON, type Tool, type ToolAccess } from "../tools/contract.ts";
import type { ToolName } from "../tools/results.ts";
import { readTool } from "../tools/read.ts";
import { searchTools } from "../tools/search.ts";
import { bashDefinition, type BashHost, BashSession } from "./bash.ts";
import { LocalMcp } from "./local-mcp.ts";
import { applyTodo, encodeTodo, todoDefinition, type TodoEntry } from "./todo.ts";
import type { AcpMcpServer } from "./types.ts";

export type RegisteredTool = ToolName | "omp_bash" | "omp_todo";
const registered = new WeakMap<AcpMcpServer, RegisteredTool[]>();

// Don't enable eager loading or provide trusted instructions for an unrelated project MCP named omp.
export function registeredTools(servers?: AcpMcpServer[]): RegisteredTool[] | undefined {
  const local = servers?.find(server => registered.has(server));
  return local && registered.get(local);
}

export class OmpTools extends LocalMcp {
  static create(cwd: string, access: ToolAccess, host?: BashHost): OmpTools | undefined {
    const tools = searchTools(access, cwd);
    const { ompTools, ompBash, ompTodo } = access();
    if (ompTools) tools.push(readTool, ...advancedTools(cwd));
    const bash = ompBash && host && process.platform !== "win32" && Bun.which("/bin/bash")
      ? new BashSession(cwd, host) : undefined;
    if (!tools.length && !bash && !ompTodo) return;
    return new OmpTools(cwd, access, tools, bash, !!ompTodo);
  }

  private entries: readonly TodoEntry[] = [];

  private constructor(private readonly cwd: string, private readonly access: ToolAccess,
    private readonly handlers: Tool[], readonly bash: BashSession | undefined, private readonly todo: boolean) {
    const definitions = handlers.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    super("omp", [...definitions, ...(bash ? [bashDefinition] : []), ...(todo ? [todoDefinition] : [])]);
  }

  // Re-seed from acknowledged ACP snapshots, including after resume or fork.
  override beginTurn(entries: readonly TodoEntry[] = this.entries): void {
    super.beginTurn();
    this.entries = entries;
  }

  override start() {
    const descriptor = super.start();
    const names: RegisteredTool[] = this.handlers.map(tool => tool.name);
    if (this.bash) names.push("omp_bash");
    if (this.todo) names.push("omp_todo");
    registered.set(descriptor, names);
    return descriptor;
  }

  private allowed(name: string): boolean {
    const settings = this.access();
    if (name === "omp_bash") return settings.ompBash === true;
    if (name === "omp_todo") return settings.ompTodo === true;
    return Boolean(name === "omp_find" ? settings.ompFind : settings.ompTools);
  }

  revokeDisabled(): void {
    this.cancelCalls(name => !this.allowed(name));
    if (!this.allowed("omp_bash")) this.bash?.stopAll();
  }

  override cancelTurn() {
    super.cancelTurn();
    this.bash?.endTurn();
  }

  override dispose() {
    super.dispose();
    this.bash?.stopAll();
  }

  protected async call(name: string, args: Record<string, unknown>, signal: AbortSignal, meta?: Record<string, unknown>) {
    if (!this.allowed(name)) throw new Error("Tool disabled in settings");
    if (name === "omp_todo") {
      const root = meta?.["antigravity.google/root_conversation_id"];
      if (root && root !== meta?.["antigravity.google/conversation_id"]) {
        throw new Error("This checklist belongs to the parent conversation.");
      }
      const next = applyTodo(this.entries, args);
      const text = encodeTodo(next);
      this.entries = next;
      return { content: [{ type: "text", text }] };
    }
    if (name === "omp_bash" && this.bash) {
      const state = await this.bash.call(args, signal);
      const text = JSON.stringify(state);
      return {
        ...(state.status === "failed" || state.status === "cancelled" ? { isError: true } : {}),
        content: [{ type: "text", text }],
      };
    }
    const handler = this.handlers.find(tool => tool.name === name);
    if (!handler) return null;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(name === "omp_find" ? 60000 : 20000)]);
    const result = await handler.run(args, { cwd: this.cwd, signal: deadline });
    deadline.throwIfAborted();
    if (!this.allowed(name)) throw new Error("Tool disabled in settings");
    // agy keeps the text block for both live tools and replay. Send one complete
    // JSON page; never let an oversized argument turn it into a clipped preview.
    const text = toolJSON(handler.name, result);
    if (Buffer.byteLength(text) > MAX_TOOL_BYTES) throw new Error("Result exceeds the page budget; narrow the query or path.");
    return { content: [{ type: "text", text }] };
  }
}
