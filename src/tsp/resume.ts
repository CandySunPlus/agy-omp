import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";

/** Environment variable carrying Tern's per-terminal OSC 7577 authentication token. */
export const OSC7577_TOKEN_ENV = "OSC7577_TOKEN";

/** Environment variable Tern sets when waking a hibernated pane in a staging terminal. */
export const TERN_HIBERNATE_RESUME_ENV = "TERN_HIBERNATE_RESUME";

/** Protocol minimum sequence length limit for OSC 7577 reports (`ESC ] 7577 ; ... ESC \`). */
export const OSC7577_MAX_BYTES = 2048;

/** Maximum argv entries accepted by Tern's OSC 7577 verifier. */
export const OSC7577_MAX_ARGV = 256;

const ESC = "\x1b";
const ST = "\x1b\\";
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;
const WINDOWS_ABS_RE = /^[A-Za-z]:[\\/]/;
const BUNFS_PATH_RE = /^(?:\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/i;

function isAbsolutePathAny(p: string): boolean {
  return isAbsolute(p) || WINDOWS_ABS_RE.test(p);
}

/**
 * Validates an OSC 7577 per-terminal token (22–64 ASCII chars of `[A-Za-z0-9_-]`).
 */
export function parseResumeToken(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  return TOKEN_RE.test(raw) ? raw : null;
}

/**
 * Reads `OSC7577_TOKEN` from `env` and immediately removes it so child processes
 * cannot inherit or forge resume reports on this terminal.
 */
export function captureAndScrubResumeToken(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env[OSC7577_TOKEN_ENV];
  delete env[OSC7577_TOKEN_ENV];
  return parseResumeToken(raw);
}

/**
 * Returns a shallow copy of `env` with `OSC7577_TOKEN` removed.
 */
export function stripResumeTokenEnv(
  env: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  delete out[OSC7577_TOKEN_ENV];
  return out;
}

/**
 * Returns `true` when Tern launched this process to wake a hibernated pane.
 */
export function isHibernateResume(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env[TERN_HIBERNATE_RESUME_ENV];
  return typeof raw === "string" && raw.trim().length > 0;
}

/**
 * Validates `argv[0]` per OSC 7577: non-empty, no control characters, does not start
 * with `-`, and is either a bare executable name (no path separators) or an absolute path.
 */
export function isValidResumeProgram(program: string): boolean {
  if (!program || program.startsWith("-") || CONTROL_CHAR_RE.test(program)) {
    return false;
  }
  if (isAbsolutePathAny(program)) return true;
  return !program.includes("/") && !program.includes("\\");
}

/**
 * Validates an explicit OSC 7577 `cwd` value (non-empty, absolute, no control chars).
 */
export function isValidResumeCwd(cwd: string): boolean {
  return Boolean(cwd) && !CONTROL_CHAR_RE.test(cwd) && isAbsolutePathAny(cwd);
}

/**
 * Resolves the exact executable `argv` for resuming `agy-omp` via OSC 7577:
 * - Compiled binary: `[execPath, ...resumeArgs]`
 * - Bun script checkout / wrapper: `[execPath, resolvedScriptPath, ...resumeArgs]`
 * - Fallback when `execPath` is unavailable/invalid: `["agy-omp", ...resumeArgs]`
 */
export function resolveResumeProgramArgv(
  resumeArgs: readonly string[],
  runtime?: { execPath?: string; argv?: readonly string[]; cwd?: string },
): string[] {
  const execPath = runtime?.execPath ?? process.execPath;
  const procArgv = runtime?.argv ?? process.argv;
  const script = procArgv[1];

  if (execPath && isAbsolutePathAny(execPath) && isValidResumeProgram(execPath)) {
    if (!script || BUNFS_PATH_RE.test(script)) {
      return [execPath, ...resumeArgs];
    }
    const resolvedScript = isAbsolutePathAny(script)
      ? script
      : resolve(runtime?.cwd ?? process.cwd(), script);
    if (!CONTROL_CHAR_RE.test(resolvedScript)) {
      return [execPath, resolvedScript, ...resumeArgs];
    }
  }

  return ["agy-omp", ...resumeArgs];
}

/**
 * Signs an OSC 7577 body (without `:mac=`) with `SHA-256(body + ":" + token)`
 * and wraps it in `ESC ] 7577 ; ... ESC \`.
 */
export function signOsc7577(body: string, token: string): string {
  const mac = createHash("sha256")
    .update(body, "utf8")
    .update(":", "utf8")
    .update(token, "utf8")
    .digest("hex");
  return `${ESC}]7577;${body}:mac=${mac}${ST}`;
}

export interface Osc7577ResumeParams {
  argv: readonly string[];
  cwd?: string;
  token: string;
  pid?: number;
  timeSec?: number;
  maxBytes?: number;
}

/**
 * Formats an authenticated OSC 7577 resume report for Tern's daemon.
 * Returns `null` if any field is invalid or the encoded sequence exceeds `maxBytes`.
 */
export function formatOsc7577Resume(params: Osc7577ResumeParams): string | null {
  const token = parseResumeToken(params.token);
  const pid = Math.floor(params.pid ?? process.pid);
  const timeSec = Math.floor(params.timeSec ?? Date.now() / 1000);
  const maxBytes = params.maxBytes ?? OSC7577_MAX_BYTES;

  if (!token || !Number.isFinite(pid) || pid <= 0 || !Number.isFinite(timeSec) || timeSec <= 0) {
    return null;
  }
  if (params.argv.length === 0 || params.argv.length > OSC7577_MAX_ARGV) {
    return null;
  }
  if (!isValidResumeProgram(params.argv[0]!)) {
    return null;
  }

  const encodedArgs: string[] = [];
  for (const arg of params.argv) {
    if (CONTROL_CHAR_RE.test(arg)) return null;
    encodedArgs.push(arg.length === 0 ? "" : Buffer.from(arg, "utf8").toString("base64"));
  }

  let body = `pid=${pid}:time=${timeSec}:argv=${encodedArgs.join(",")}`;
  if (params.cwd !== undefined && isValidResumeCwd(params.cwd)) {
    body += `:cwd=${Buffer.from(params.cwd, "utf8").toString("base64")}`;
  }

  const seq = signOsc7577(body, token);
  if (Buffer.byteLength(seq, "utf8") > maxBytes) {
    return null;
  }
  return seq;
}

export interface Osc7577ClearParams {
  token: string;
  pid?: number;
  timeSec?: number;
}

/**
 * Formats an authenticated OSC 7577 `clear=1` report for user-initiated exit.
 */
export function formatOsc7577Clear(params: Osc7577ClearParams): string | null {
  const token = parseResumeToken(params.token);
  const pid = Math.floor(params.pid ?? process.pid);
  const timeSec = Math.floor(params.timeSec ?? Date.now() / 1000);
  if (!token || !Number.isFinite(pid) || pid <= 0 || !Number.isFinite(timeSec) || timeSec <= 0) {
    return null;
  }
  return signOsc7577(`pid=${pid}:time=${timeSec}:clear=1`, token);
}
