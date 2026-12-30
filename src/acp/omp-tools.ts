import { advancedTools } from "../tools/advanced.ts";
import { MAX_TOOL_BYTES, toolJSON, type Tool } from "../tools/contract.ts";
import type { ToolName } from "../tools/results.ts";
import { readTool } from "../tools/read.ts";
import { searchTools } from "../tools/search.ts";
import { LocalMcp } from "./local-mcp.ts";
import type { AcpMcpServer } from "./types.ts";

type Access = { ompFind?: boolean; ompTools?: boolean };
const registered = new WeakMap<AcpMcpServer, ToolName[]>();

// Don't enable eager loading or provide trusted instructions for an unrelated project MCP named omp.
export function registeredTools(servers?: AcpMcpServer[]): ToolName[] | undefined {
  const local = servers?.find(server => registered.has(server));
  return local && registered.get(local);
}

export class OmpTools extends LocalMcp {
  static create(cwd: string, access: () => Access): OmpTools | undefined {
    const { ompFind, ompTools } = access();
    if (!ompFind && !ompTools) return;
    const tools = searchTools({ find: !!ompFind, tools: !!ompTools }, cwd);
    if (ompTools) tools.push(readTool, ...advancedTools(cwd));
    if (!tools.length) return;
    return new OmpTools(cwd, access, tools);
  }

  private constructor(private readonly cwd: string, private readonly access: () => Access, private readonly handlers: Tool[]) {
    super("omp", handlers.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
  }

  override start() {
    const descriptor = super.start();
    registered.set(descriptor, this.handlers.map(tool => tool.name));
    return descriptor;
  }

  private allowed(name: string): boolean {
    const settings = this.access();
    return Boolean(name === "omp_find" ? settings.ompFind : settings.ompTools);
  }

  revokeDisabled(): void {
    this.cancelCalls(name => !this.allowed(name));
  }

  protected async call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    const handler = this.handlers.find(tool => tool.name === name);
    if (!handler) return null;
    if (!this.allowed(name)) throw new Error("Tool disabled in settings");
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
