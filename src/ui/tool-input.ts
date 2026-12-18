import type { ToolBlock } from "./transcript.ts";

export function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
}

export function isWebTool(tool: ToolBlock): boolean {
  return tool.kind === "fetch" || /(?:^|[_-])(?:web|url)(?:[_-]|$)|^(?:websearch|webfetch|readurl)$/i.test(tool.name);
}

export interface McpCall {
  server?: string;
  method: string;
  args?: unknown;
}

export function mcpCall(tool: ToolBlock): McpCall | undefined {
  const input = record(tool.rawInput);
  const name = /^mcp__(.+?)__(.+)$/i.exec(tool.name) ?? /^mcp[._:/-]([^.:/_]+)[.:/_](.+)$/i.exec(tool.name);
  const server = input?.serverName ?? input?.ServerName ?? input?.server_name ?? name?.[1] ?? input?.server;
  const method = input?.toolName ?? input?.ToolName ?? input?.tool_name ?? input?.mcpToolName ?? name?.[2] ?? input?.tool;
  if (!/^mcp(?:$|[._:/-])/i.test(tool.name) && !(server && method)) return;
  return {
    server: typeof server === "string" ? server : undefined,
    method: typeof method === "string" ? method : tool.name,
    args: input?.arguments ?? input?.Arguments ?? input?.args ?? input?.toolArguments ?? (name ? input : undefined),
  };
}

export const readHeader = /^Showing lines (\d+)-(\d+) of (\d+)\r?\n/;

export interface ReadLocation {
  path: string;
  selector?: string;
  start?: number;
}

export function readLocation(tool: ToolBlock): ReadLocation | undefined {
  const input = record(tool.rawInput);
  const location = tool.locations[0];
  const path = location?.path ?? input?.Path ?? input?.path ?? input?.TargetFile ?? input?.file_path ??
    input?.filePath ?? input?.AbsolutePath ?? input?.DirectoryPath ?? input?.directory ?? input?.file;
  if (typeof path !== "string" || !path) return;
  const first = tool.content[0];
  const output = record(tool.rawOutput);
  const text = first?.type === "content" && first.content.type === "text" ? first.content.text :
    output?.text ?? output?.content ?? output?.output ?? tool.rawOutput;
  const header = typeof text === "string" ? readHeader.exec(text) : null;
  const start = header ? Number(header[1]) : input?.StartLine ?? input?.startLine ?? input?.start_line ?? input?.offset ?? location?.line;
  const end = header ? Number(header[2]) : input?.EndLine ?? input?.endLine ?? input?.end_line;
  const suffix = /^(.+):(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*)$/.exec(path);
  if (suffix) return { path: suffix[1], selector: suffix[2], start: parseInt(suffix[2], 10) };
  const selector = input?.selector ?? input?.Selector;
  if (typeof selector === "string" && selector.trim()) {
    const line = parseInt(selector, 10);
    return { path, selector: selector.trim(), start: line > 0 ? line : undefined };
  }
  if (typeof start === "number" && start > 0) {
    const last = typeof end === "number" ? end : typeof input?.limit === "number" ? start + input.limit - 1 : start;
    return { path, selector: last > start ? `${start}-${last}` : String(start), start };
  }
  return { path };
}
