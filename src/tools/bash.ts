import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { shellText } from "../ui/shell.ts";
import { utf16Boundary } from "./contract.ts";

export type BashSnapshot = {
  tool: "omp_bash";
  status: "running" | "completed" | "cancelled" | "failed";
  output: string;
  exitCode?: number;
  truncated?: boolean;
  pid?: number;
  elapsedMs: number;
  jobId?: string;
};

type BashContext = {
  cwd: string;
  signal: AbortSignal;
  timeout: number;
  onUpdate: (state: BashSnapshot) => void;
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

// Keep context beyond the wire tail so a secret or escape split across reads
// is recognized before clipping. Leave room for metadata, including a job ID.
const CAPTURE = 24 * 1024;
const OUTPUT_BYTES = 8400;
const UPDATE_MS = 100;

function wireTail(text: string): string {
  if (text.length <= OUTPUT_BYTES && Buffer.byteLength(JSON.stringify(text)) <= OUTPUT_BYTES) return text;
  let low = Math.max(0, text.length - OUTPUT_BYTES), high = text.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const tail = text.slice(utf16Boundary(text, mid));
    if (Buffer.byteLength(JSON.stringify(tail)) > OUTPUT_BYTES) low = mid + 1;
    else high = mid;
  }
  return text.slice(utf16Boundary(text, low));
}

class Capture {
  private readonly decoder = new TextDecoder();
  private raw = "";
  truncated = false;

  append(chunk: Uint8Array) {
    // At most four bytes per character. Even one very large read must not
    // require decoding the entire stream just to retain its last window.
    if (chunk.length > 4 * CAPTURE) chunk = chunk.subarray(-4 * CAPTURE);
    this.raw += this.decoder.decode(chunk, { stream: true });
    if (this.raw.length > CAPTURE) {
      this.raw = this.raw.slice(utf16Boundary(this.raw, this.raw.length - CAPTURE));
      this.truncated = true;
    }
  }

  snapshot(final: boolean, note: string): Pick<BashSnapshot, "output" | "truncated"> {
    const text = final ? this.raw + this.decoder.decode() : this.raw;
    // shellText recognizes complete sequences. Don't show a clipboard payload
    // or partial CSI while its terminator is still in the next read.
    const plain = shellText(text.replace(/\x1b(?:[\]PX^_][^\x07\x1b]*|\[[0-?]*[ -/]*)$/, ""));
    let clean = redactSecretsInText(plain, detectSecretsInText(plain));
    // The detector requires both PEM delimiters. Never publish an open key
    // while it is still arriving or if the process stopped mid-key.
    clean = clean.replace(/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*$/, "[REDACTED:private-key]");
    if (note) clean += (clean && !clean.endsWith("\n") ? "\n" : "") + note;
    const output = wireTail(clean);
    return this.truncated || output.length < clean.length ? { output, truncated: true } : { output };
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

export async function runBash(command: string, { cwd, signal, timeout, onUpdate }: BashContext, host = posix): Promise<BashSnapshot> {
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
      tool: "omp_bash", status, pid, elapsedMs: elapsed(), ...capture.snapshot(true, note.trimStart()),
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
