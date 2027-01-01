import { advancedTools } from "../tools/advanced.ts";
import { MAX_TOOL_BYTES, toolJSON, type Tool, type ToolAccess } from "../tools/contract.ts";
import type { ToolName } from "../tools/results.ts";
import { readTool } from "../tools/read.ts";
import { searchTools } from "../tools/search.ts";
import { bashDefinition, type BashHost, BashSession } from "./bash.ts";
import { draftDefinition, type DraftHost, DraftSession } from "./drafts.ts";
import type { DraftKind } from "../tools/draft-contract.ts";
import { LocalMcp } from "./local-mcp.ts";
import { applyTodo, encodeTodo, todoDefinition, type TodoEntry } from "./todo.ts";
import type { AcpMcpServer } from "./types.ts";

export type RegisteredTool = ToolName | "omp_bash" | "omp_todo" | `omp_${DraftKind}`;
const registered = new WeakMap<AcpMcpServer, RegisteredTool[]>();

// Don't enable eager loading or provide trusted instructions for an unrelated project MCP named omp.
export function registeredTools(servers?: AcpMcpServer[]): RegisteredTool[] | undefined {
  const local = servers?.find(server => registered.has(server));
  return local && registered.get(local);
}

export class OmpTools extends LocalMcp {
  static create(cwd: string, access: ToolAccess, host?: BashHost, draftHost?: DraftHost): OmpTools | undefined {
    const tools = searchTools(access, cwd);
    const { ompTools, ompBash, ompTodo, ompWrite, ompEdit } = access();
    if (ompTools) tools.push(readTool, ...advancedTools(cwd));
    const bash = ompBash && host && process.platform !== "win32" && Bun.which("/bin/bash")
      ? new BashSession(cwd, host) : undefined;
    const drafts: DraftKind[] = [];
    if (draftHost && ompWrite) drafts.push("write");
    if (draftHost && ompEdit) drafts.push("edit");
    if (!tools.length && !bash && !ompTodo && !drafts.length) return;
    return new OmpTools(cwd, access, tools, bash, !!ompTodo, drafts, draftHost);
  }

  private entries: readonly TodoEntry[] = [];
  readonly drafts?: DraftSession;

  private constructor(private readonly cwd: string, private readonly access: ToolAccess,
    private readonly handlers: Tool[], readonly bash: BashSession | undefined, private readonly todo: boolean,
    private readonly kinds: DraftKind[], draftHost?: DraftHost) {
    const definitions = handlers.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    super("omp", [...definitions, ...(bash ? [bashDefinition] : []), ...(todo ? [todoDefinition] : []),
      ...kinds.map(draftDefinition)]);
    if (draftHost && kinds.length) {
      this.drafts = new DraftSession(cwd, draftHost, kind => kinds.includes(kind) && this.allowed(`omp_${kind}`));
    }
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
    for (const kind of this.kinds) names.push(`omp_${kind}`);
    registered.set(descriptor, names);
    return descriptor;
  }

  private allowed(name: string): boolean {
    const settings = this.access();
    if (name === "omp_bash") return settings.ompBash === true;
    if (name === "omp_todo") return settings.ompTodo === true;
    if (name === "omp_write") return settings.ompWrite === true;
    if (name === "omp_edit") return settings.ompEdit === true;
    return Boolean(name === "omp_find" ? settings.ompFind : settings.ompTools);
  }

  get todoEnabled(): boolean {
    return this.todo && this.allowed("omp_todo");
  }

  beginDraft(): string | undefined {
    if (this.kinds.some(kind => this.allowed(`omp_${kind}`))) return this.drafts?.beginTurn();
  }

  revokeDisabled(): void {
    this.cancelCalls(name => !this.allowed(name));
    this.drafts?.revokeDisabled();
    if (!this.allowed("omp_bash")) this.bash?.stopAll();
  }

  override cancelTurn() {
    super.cancelTurn();
    this.bash?.endTurn();
    this.drafts?.cancelTurn();
  }

  override dispose() {
    super.dispose();
    this.bash?.stopAll();
  }

  protected async call(name: string, args: Record<string, unknown>, signal: AbortSignal, meta?: Record<string, unknown>) {
    if (!this.allowed(name)) throw new Error("Tool disabled in settings");
    const root = meta?.["antigravity.google/root_conversation_id"];
    const conversation = meta?.["antigravity.google/conversation_id"];
    const child = root && root !== conversation;
    if (name === "omp_write" || name === "omp_edit") {
      if (!this.drafts || child) throw new Error("Only the main conversation can submit drafts.");
      const receipt = await this.drafts.call(name === "omp_write" ? "write" : "edit", args, signal);
      return { content: [{ type: "text", text: JSON.stringify(receipt) }] };
    }
    if (name === "omp_todo") {
      if (child) throw new Error("This checklist belongs to the parent conversation.");
      const next = applyTodo(this.entries, args);
      const text = encodeTodo(next);
      this.entries = next;
      return { content: [{ type: "text", text }] };
    }
    if (name === "omp_bash" && this.bash) {
      // Children share the endpoint and root ID, but not captured command output.
      const state = await this.bash.call(args, signal, JSON.stringify([root, conversation]));
      const text = JSON.stringify(state);
      return {
        ...("status" in state && (state.status === "failed" || state.status === "cancelled") ? { isError: true } : {}),
        content: [{ type: "text", text }],
      };
    }
    const handler = this.handlers.find(tool => tool.name === name);
    if (!handler) return null;
    // Leave room for the CLI's default 20s ranking budget to return partial hits.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(name === "omp_find" ? 25000 : 20000)]);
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
