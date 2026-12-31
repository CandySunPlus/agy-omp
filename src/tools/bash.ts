import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { shellText } from "../ui/shell.ts";
import { utf16Boundary } from "./contract.ts";

export type BashSnapshot = {
  tool: "omp_bash";
  status: "running" | "completed" | "cancelled" | "failed";
  output: string;
  exitCode?: number;
  truncated?: boolean;
  incomplete?: true;
  pid?: number;
  elapsedMs: number;
  jobId?: string;
};

type BashContext = {
  cwd: string;
  signal: AbortSignal;
  timeout: number;
  onUpdate: (state: BashSnapshot) => void;
  onOverflow?: (middle: string, omitted: { start: number; end: number }) => void;
};

// Never forward the host's credentials, Tern resume token, shell startup hooks,
// exported functions or dynamic loader options to the approved command.
function environment() {
  const { HOME, USER, LOGNAME, PATH, TMPDIR, LANG, LC_ALL, LC_CTYPE, TZ } = process.env;
  return {
    HOME, USER, LOGNAME, TMPDIR, LANG, LC_ALL, LC_CTYPE, TZ, TERM: "dumb", NO_COLOR: "1",
    PATH: PATH?.split(":").filter(dir => dir.startsWith("/")).join(":") || "/usr/bin:/bin",
  };
}

const CAPTURE = 256 * 1024;
const WINDOW = 24 * 1024;
const OUTPUT_BYTES = 8400;
const UPDATE_MS = 100;
const OMITTED = "\n[... middle omitted ...]\n";
const PREVIEW_BYTES = OUTPUT_BYTES - Buffer.byteLength(JSON.stringify(OMITTED));

// Count JSON string content, excluding the two surrounding quotes. shellText
// removes controls other than newlines and tabs, but pages also accept raw text.
function fit(text: string, offset: number, budget: number, backwards = false) {
  let index = offset;
  while (backwards ? index > 0 : index < text.length) {
    const start = backwards ? utf16Boundary(text, index - 1) : index;
    const code = text.codePointAt(start)!;
    const bytes = code < 32 ? (code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6)
      : code === 34 || code === 92 ? 2 : code < 128 ? 1 : code < 2048 ? 2
      : code >= 0xd800 && code <= 0xdfff ? 6 : code > 65535 ? 4 : 3;
    if (bytes > budget) break;
    budget -= bytes;
    index = backwards ? start : start + (code > 65535 ? 2 : 1);
  }
  return index;
}

export function bashPage(text: string, offset: number): { output: string; nextOffset?: number } {
  const end = fit(text, offset, OUTPUT_BYTES - 2);
  const output = text.slice(offset, end);
  return end < text.length ? { output, nextOffset: end } : { output };
}

function preview(head: string, tail: string, onOverflow?: BashContext["onOverflow"]) {
  const first = head.slice(0, fit(head, 0, Math.floor(PREVIEW_BYTES / 2)));
  const remaining = PREVIEW_BYTES - Buffer.byteLength(JSON.stringify(first)) + 2;
  const tailStart = fit(tail, tail.length, remaining, true);
  // Only a complete capture has a middle. Record the marker span in the
  // preview itself: stdout can contain identical markers on either side.
  onOverflow?.(head.slice(first.length, tailStart), { start: first.length, end: first.length + OMITTED.length });
  return first + OMITTED + tail.slice(tailStart);
}

const openEscape = /\x1b(?:[\]PX^_][^\x07\x1b]*\x1b?|\[[0-?]*[ -/]*)?$/;
const openKey = /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*$/;
const tokenStart = /\b(?:sk-|AIza|gh[pousr]_|github_pat_|glpat-|AKIA|ASIA|xox[baprs]-|hf_|npm_|pypi-|(?:sk|rk)_(?:live|test)_|eyJ)/;
const unfinishedToken = new RegExp(`${tokenStart.source}[\\w.-]*$`);

function sanitize(raw: string, partial: boolean) {
  let text = shellText(raw.replace(openEscape, ""));
  // Don't publish the unfinished value before it reaches the detector's
  // minimum length, closing quote or URL delimiter.
  if (partial) {
    text = text.replace(unfinishedToken, "")
      .replace(/:\/\/[^/\s:@]+:[^/\s@]*$/, "://")
      .replace(/([:=]\s*["'`]?)[\w/+=-]+$/, "$1");
  }
  return redactSecretsInText(text, detectSecretsInText(text)).replace(openKey, "[REDACTED:private-key]");
}

class Capture {
  private readonly decoder = new TextDecoder();
  private raw = "";
  private bytes = 0;
  private head?: string;
  private skipLine = false;
  truncated = false;

  append(chunk: Uint8Array) {
    // Bound temporary strings even when the reader delivers a huge chunk.
    for (let i = 0; i < chunk.length; i += WINDOW) {
      const part = chunk.subarray(i, i + WINDOW);
      this.raw += this.decoder.decode(part, { stream: true });
      this.bytes += part.length;
      if (this.head === undefined && this.bytes > CAPTURE) {
        this.head = sanitize(this.raw.slice(0, utf16Boundary(this.raw, WINDOW)), true);
      }
      if (this.head !== undefined && this.raw.length > 2 * WINDOW) this.compact();
    }
  }

  private compact() {
    // Keep enough context for redaction before the visible tail. Never start
    // inside a credential line, an OSC payload or a private key. Carry the
    // opener rather than retaining an arbitrarily large sensitive body.
    const cut = utf16Boundary(this.raw, this.raw.length - WINDOW);
    const before = this.raw.slice(0, cut);
    const escape = openEscape.exec(before);
    const plain = shellText(escape ? before.slice(0, escape.index) : before);
    const line = plain.slice(plain.lastIndexOf("\n") + 1);
    // Carry a little context for an opener split exactly at the cut. For
    // longer sensitive lines discard through the next line break instead of
    // trying to classify the suffix of a password without its key.
    const overlap = utf16Boundary(line, Math.max(0, line.length - 128));
    const previous = plain.slice(0, plain.length - line.length);
    this.skipLine = (this.skipLine && !previous) || /[:=]\s+$/.test(previous)
      || (overlap > 0 && (/[:=]/.test(line) || tokenStart.test(line)));
    const begin = plain.lastIndexOf("-----BEGIN ");
    const key = begin > plain.lastIndexOf("-----END ") && /^-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(plain.slice(begin));
    const prefix = key ? "-----BEGIN PRIVATE KEY-----\n" : "";
    this.raw = prefix + line.slice(overlap) + (escape ? escape[0].slice(0, 2) : "") + this.raw.slice(cut);
  }

  snapshot(final: boolean, note: string, onOverflow?: BashContext["onOverflow"]): Pick<BashSnapshot, "output" | "truncated" | "incomplete"> {
    const incomplete = this.head !== undefined;
    let clean = sanitize(final ? this.raw + this.decoder.decode() : this.raw, !final || this.truncated);
    if (this.skipLine) clean = clean.replace(/^[^\n]*\n?/, "");
    if (note) clean += (clean && !clean.endsWith("\n") ? "\n" : "") + note;
    if (final && this.head !== undefined) return { output: preview(this.head, clean), truncated: true, incomplete: true };
    const start = fit(clean, clean.length, OUTPUT_BYTES - 2, true);
    const output = final && start ? preview(clean, clean, this.truncated ? undefined : onOverflow) : clean.slice(start);
    return this.truncated || incomplete || start ? { output, truncated: true } : { output };
  }
}

type BashChild = Pick<Bun.Subprocess<"ignore", "pipe", "ignore">, "pid" | "stdout" | "exited" | "exitCode" | "signalCode" | "kill">;

const posix = {
  spawn(command: string, cwd: string): BashChild {
    // Merge in the shell, not by racing two readers. The command remains
    // literal shell source (no quoting, eval, or additional argument parsing).
    return Bun.spawn(["/bin/bash", "--noprofile", "--norc", "-c", `exec 2>&1\n${command}`], {
      cwd, env: environment(), detached: true, stdin: "ignore", stdout: "pipe", stderr: "ignore",
    });
  },
  killGroup(pid: number) { process.kill(-pid, "SIGKILL"); },
};

function alreadyGone(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === "ESRCH";
}

export async function runBash(command: string, { cwd, signal, timeout, onUpdate, onOverflow }: BashContext, host = posix): Promise<BashSnapshot> {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  if (signal.aborted) return { tool: "omp_bash", status: "cancelled", output: "", elapsedMs: 0 };
  if (process.platform === "win32") return { tool: "omp_bash", status: "failed", output: "omp_bash requires POSIX.", elapsedMs: 0 };

  let child: BashChild;
  try {
    child = host.spawn(command, cwd);
  } catch {
    // Spawn errors can include the full command and environment.
    return { tool: "omp_bash", status: "failed", output: "Could not start /bin/bash in the working directory.", elapsedMs: elapsed() };
  }

  const { pid } = child;
  const reader = child.stdout.getReader();
  const capture = new Capture();
  // Cleanup may fail both at the deadline and after exit. Keep each failure
  // once, independently of what caused the command to stop.
  let stopped: "cancelled" | "timeout" | undefined;
  let groupFailed = false, childFailed = false, outputFailed = false;
  let update: NodeJS.Timeout | undefined;
  let drain: NodeJS.Timeout | undefined;
  let cancelling: Promise<void> | undefined;
  let eof = false;
  let nextUpdate = 0;

  function killGroup() {
    try {
      host.killGroup(pid);
    } catch (error) {
      // Normal completion generally leaves no members in the group.
      if (!alreadyGone(error)) groupFailed = true;
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill("SIGKILL");
      } catch (error) {
        if (!alreadyGone(error)) childFailed = true;
      }
    }
  }
  function stop(reason: NonNullable<typeof stopped>) {
    if (stopped || outputFailed) return;
    stopped = reason;
    killGroup();
  }
  function publish() {
    update = undefined;
    if (stopped || outputFailed) return;
    nextUpdate = performance.now() + UPDATE_MS;
    onUpdate({ tool: "omp_bash", status: "running", pid, elapsedMs: elapsed(), ...capture.snapshot(false, "") });
  }
  async function collect() {
    let burst = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        eof = true;
        return;
      }
      capture.append(value);
      // An always-readable pipe can otherwise starve the cancellation and
      // timeout callbacks with an uninterrupted chain of microtasks.
      burst += value.length;
      if (burst >= 1024 * 1024) {
        burst = 0;
        await Bun.sleep(0);
      }
      if (update || stopped) continue;
      const delay = nextUpdate - performance.now();
      if (delay <= 0) publish();
      else update = setTimeout(publish, delay);
    }
  }

  const abort = () => stop("cancelled");
  signal.addEventListener("abort", abort, { once: true });
  const deadline = setTimeout(() => stop("timeout"), timeout * 1000);
  try {
    onUpdate({ tool: "omp_bash", status: "running", pid, elapsedMs: elapsed(), output: "" });
    const reading = collect().catch(() => {
      outputFailed = true;
      if (!stopped) killGroup();
    });
    const code = await child.exited;
    // A shell can exit with background children still holding its output
    // pipe. Stop the group *before* waiting for EOF, even on success.
    clearTimeout(deadline);
    signal.removeEventListener("abort", abort);
    killGroup();
    // A process that created its own session could retain a duplicate fd.
    if (!eof) drain = setTimeout(() => {
      capture.truncated = true;
      cancelling = reader.cancel().catch(() => { outputFailed = true; });
    }, 250);
    await reading;
    if (cancelling) await cancelling;
    const failed = groupFailed || childFailed || outputFailed;
    const status = stopped === "cancelled" ? "cancelled" : stopped || failed || code !== 0 ? "failed" : "completed";
    let note = stopped === "timeout" ? `Command timed out after ${timeout}s.`
      : stopped === "cancelled" ? "Command cancelled."
      : !outputFailed && child.signalCode ? `Command terminated by ${child.signalCode}.` : "";
    if (groupFailed) note += "\nCould not stop the command group.";
    if (childFailed) note += "\nCould not stop the child process.";
    if (outputFailed) note += "\nCould not collect command output.";
    return {
      tool: "omp_bash", status, pid, elapsedMs: elapsed(), ...capture.snapshot(true, note.trimStart(), outputFailed ? undefined : onOverflow),
      ...(!stopped && !failed && child.exitCode !== null ? { exitCode: child.exitCode } : {}),
    };
  } finally {
    clearTimeout(deadline);
    clearTimeout(update);
    clearTimeout(drain);
    signal.removeEventListener("abort", abort);
    if (child.exitCode === null && child.signalCode === null) killGroup();
  }
}
