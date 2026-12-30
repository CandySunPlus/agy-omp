import { realpath, stat } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { spawn } from "node:child_process";

export type ToolResult = { text: string; details: Record<string, unknown> };
export type ToolContext = { cwd: string; signal: AbortSignal };
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
};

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

export async function workspacePath(cwd: string, path: unknown, kind: "directory" | "file" | "either"): Promise<string> {
  if (typeof path !== "string" || !path || path.includes("\0")) throw new Error("Invalid workspace path");
  const root = await realpath(cwd);
  const full = resolve(cwd, path);
  const rel = relative(cwd, full);
  if (!allowedPath(rel)) throw new Error("Path not permitted");
  const target = await realpath(full);
  if (!allowedPath(relative(root, target))) throw new Error("Path not permitted");
  const info = await stat(target);
  if (!(kind !== "directory" && info.isFile()) && !(kind !== "file" && info.isDirectory())) {
    throw new Error("Not a supported workspace path");
  }
  return target;
}

// No shell. Drain diagnostics without returning private configuration or provider errors to a model.
export async function runLocal(command: string, args: string[], ctx: ToolContext & { input?: string; allowPartial?: boolean }, maxBytes = 4 * 1024 * 1024): Promise<string> {
  ctx.signal.throwIfAborted();
  const group = process.platform !== "win32";
  const child = spawn(command, args, { cwd: ctx.cwd, detached: group, windowsHide: true,
    stdio: [ctx.input === undefined ? "ignore" : "pipe", "pipe", "ignore"] });
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const chunks: Buffer[] = [];
  let size = 0;
  let failure: Error | undefined;
  function stop(error: Error) {
    if (failure) return;
    failure = error;
    if (!child.pid) return;
    try {
      if (group) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") child.kill("SIGKILL");
    }
  }
  const abort = () => stop(new Error("Command cancelled or timed out"));
  ctx.signal.addEventListener("abort", abort, { once: true });
  child.on("error", stop);
  child.stdout!.on("data", (data: Buffer) => {
    if (failure) return;
    size += data.length;
    if (size > maxBytes) stop(new Error("Output limit exceeded; narrow the search"));
    else chunks.push(data);
  });
  child.on("close", code => {
    ctx.signal.removeEventListener("abort", abort);
    const partial = code === 1 && ((ctx.allowPartial && size > 0) || /(?:^|[\\/])(?:rg|ast-grep)(?:\.exe)?$/i.test(command));
    if (failure) reject(failure);
    else if (code !== 0 && !partial) reject(new Error(`Command failed (${code})`));
    else resolve((chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)).toString("utf8"));
  });
  if (child.stdin) {
    child.stdin.on("error", stop);
    child.stdin.end(ctx.input);
  }
  return promise;
}
