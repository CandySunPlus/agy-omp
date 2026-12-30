import { homedir } from "node:os";
import { LocalCommandError, runLocal, trustedCommands } from "../tools/contract.ts";

export function ompBinary(workspace: string): string | undefined {
  return trustedCommands(workspace)("omp");
}

export function isOmpSelector(value: unknown): value is string {
  return typeof value === "string" && /^[\w.][\w.-]*\/[^\s\x00-\x1f,*?\[\]]+$/.test(value);
}

export async function runOmp(args: string[], opts: Parameters<typeof runLocal>[2] & { workspace: string; maxBytes?: number }): Promise<string> {
  const command = ompBinary(opts.workspace);
  if (!command) throw new LocalCommandError("OMP is not installed");
  return runLocal(command, args, opts, opts.maxBytes);
}

// Never discover a model/provider from the repository we're inspecting.
export async function ompInfo(workspace: string, signal?: AbortSignal): Promise<{ version: string; models: string[] }> {
  const timeout = AbortSignal.timeout(15000);
  const opts = { workspace, cwd: homedir(), signal: signal ? AbortSignal.any([timeout, signal]) : timeout };
  const version = (await runOmp(["--version"], opts)).trim();
  const catalog = JSON.parse(await runOmp(["models", "--json", "--no-extensions"], opts));
  const models = new Set<string>();
  for (const row of catalog.models) {
    if (row.kind && row.kind !== "chat") continue;
    const selector = row.selector ?? (row.provider && row.id && `${row.provider}/${row.id}`);
    if (isOmpSelector(selector)) models.add(selector);
  }
  return { version, models: [...models].sort() };
}
