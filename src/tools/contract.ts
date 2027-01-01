import { realpath, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";
import type { ToolDetails, ToolName } from "./results.ts";

// Only plain excerpts need a text field. Lists already carry their content
// in structured rows; the UI formats those rows on demand for the clipboard.
export type ToolResult<N extends ToolName = ToolName> = {
  details: ToolDetails[N];
} & (N extends "omp_read" | "omp_lsp" ? { text: string } : { text?: never });

// agy replaces MCP text over ~10 KB with an incomplete preview. Budget the
// actual UTF-8 JSON, including escaping, metadata and continuation arguments.
export const MAX_TOOL_BYTES = 9000;

export function toolJSON(name: ToolName, { details, text }: ToolResult): string {
  return JSON.stringify({ tool: name, ...details, text });
}

export function fitsTool(name: ToolName, result: ToolResult): boolean {
  return Buffer.byteLength(toolJSON(name, result)) <= MAX_TOOL_BYTES;
}

// All text cursors use UTF-16 units. Never start a page on a low surrogate.
export function utf16Boundary(text: string, index: number): number {
  const unit = text.charCodeAt(index);
  return unit >= 0xdc00 && unit <= 0xdfff ? index - 1 : index;
}

// Try the entire page first. Only bisect on overflow, accounting for the
// actual JSON escaping and cursor on each attempt. Skip known oversize pages.
export function fitPage<N extends ToolName>(
  name: N, limit: number, build: (size: number) => ToolResult<N> | undefined,
): ToolResult<N> | undefined {
  let best: ToolResult<N> | undefined;
  let low = 1, high = limit;
  let size = high;
  while (low <= high) {
    const result = build(size);
    if (result && fitsTool(name, result)) {
      best = result;
      low = size + 1;
    } else {
      high = size - 1;
    }
    size = Math.floor((low + high) / 2);
  }
  return best;
}

export type ToolAccess = () => {
  ompFind?: boolean;
  ompTools?: boolean;
  ompBash?: boolean;
  ompTodo?: boolean;
  ompWrite?: boolean;
  ompEdit?: boolean;
};
export type ToolContext = { cwd: string; signal: AbortSignal };
export type Tool<N extends ToolName = ToolName> = {
  [K in N]: {
    name: K;
    description: string;
    inputSchema: Record<string, unknown>;
    run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult<K>>;
  };
}[N];

export function outside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}

// Ignore relative PATH entries, workspace shims and links back into the project, even under bun run.
export function trustedCommands(cwd: string) {
  const root = realpathSync(cwd);
  const PATH = process.env.PATH?.split(delimiter).filter(dir => isAbsolute(dir) && outside(cwd, dir) && outside(root, dir)).join(delimiter);
  return (name: string): string | undefined => {
    if (!PATH) return;
    const bin = Bun.which(name, { PATH });
    if (!bin) return;
    const real = realpathSync(bin);
    if (outside(root, real) && outside(root, realpathSync(dirname(bin)))) return real;
  };
}

// Check both the requested name and the resolved target, including paths returned by tools.
export function allowedPath(path: string): boolean {
  return !isAbsolute(path) && !/[\x00-\x1f]/.test(path) && !path.split(/[\\/]/).some(part =>
    /^(?:\.\.|\.git|\.ssh|\.aws|\.gnupg|\.kube|\.env(?:\..*)?|\.netrc|\.npmrc|\.pypirc|id_(?:rsa|dsa|ed25519|ecdsa)|credentials(?:\.json)?|.*\.(?:pem|p12|pfx|key))$/i.test(part));
}

export function displayPath(path: string): string {
  return sep === "/" ? path : path.replaceAll(sep, "/");
}

export async function workspacePath(cwd: string, path: unknown, kind: "directory" | "file" | "either") {
  if (typeof path !== "string" || !path || path.includes("\0")) throw new Error("Invalid workspace path");
  // Reject traversal before resolve can erase it, even if it leads back into the workspace.
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) throw new Error("Path not permitted");
  const rel = relative(cwd, resolve(cwd, path));
  if (!allowedPath(rel)) throw new Error("Path not permitted");
  const root = await realpath(cwd);
  const target = resolve(root, rel);
  if (await realpath(target) !== target) throw new Error("Symlinks are not allowed");
  const info = await stat(target);
  const isFile = info.isFile();
  if (isFile ? kind === "directory" : kind === "file" || !info.isDirectory()) {
    throw new Error("Not a supported workspace path");
  }
  return { root, target, rel: displayPath(rel) || ".", isFile };
}

// Distinguish unavailable/failed executables from access errors and cancellation.
export class LocalCommandError extends Error {}

// No shell. Drain diagnostics without returning private configuration or provider errors to a model.
export async function runLocal(command: string, args: string[], ctx: ToolContext & {
  input?: string; allowExit1?: "always" | "nonempty"; singleJsonReply?: boolean;
}, maxBytes = 4 * 1024 * 1024): Promise<string> {
  ctx.signal.throwIfAborted();
  const group = process.platform !== "win32";
  const child = spawn(command, args, { cwd: ctx.cwd, detached: group, windowsHide: true,
    stdio: [ctx.input === undefined ? "ignore" : "pipe", "pipe", "ignore"] });
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const chunks: Buffer[] = [];
  let size = 0;
  let failure: Error | undefined;
  let grace: NodeJS.Timeout | undefined;
  let completedReply: string | undefined;
  function output() {
    if (completedReply !== undefined) return completedReply;
    return (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)).toString("utf8");
  }
  function kill() {
    if (!child.pid) return;
    try {
      if (group) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") child.kill("SIGKILL");
    }
  }
  function stop(error: Error) {
    if (failure) return;
    failure = error;
    kill();
  }
  // Find can finish writing its sole JSON document but stay alive with a browser
  // helper. Prefer normal exit status; only reap a still-running command after
  // stdout has gone quiet with a complete document, never a partial chunk.
  function finishReply() {
    if (failure || child.exitCode !== null || child.signalCode !== null) return;
    const text = output();
    try {
      JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) stop(new LocalCommandError("Invalid command response"));
      return;
    }
    completedReply = text;
    kill();
  }
  const abort = () => stop(new Error("Command cancelled or timed out"));
  ctx.signal.addEventListener("abort", abort, { once: true });
  child.on("error", stop);
  child.stdout!.on("data", (data: Buffer) => {
    if (failure) return;
    size += data.length;
    if (size > maxBytes) stop(new LocalCommandError("Output limit exceeded; narrow the search"));
    else {
      chunks.push(data);
      if (ctx.singleJsonReply) {
        completedReply = undefined;
        clearTimeout(grace);
        grace = setTimeout(finishReply, 200);
      }
    }
  });
  child.on("close", (code, signal) => {
    clearTimeout(grace);
    ctx.signal.removeEventListener("abort", abort);
    const accepted = code === 1 && (ctx.allowExit1 === "always" || (ctx.allowExit1 === "nonempty" && size > 0));
    if (failure) reject(failure);
    else if (code !== 0 && !accepted && !(signal === "SIGKILL" && completedReply !== undefined)) {
      reject(new LocalCommandError(`Command failed (${code})`));
    } else resolve(output());
  });
  if (child.stdin) {
    child.stdin.on("error", stop);
    child.stdin.end(ctx.input);
  }
  return promise;
}
