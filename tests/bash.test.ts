import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashPage, runBash, type BashSnapshot } from "../src/tools/bash.ts";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "agy-bash-")));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function context() {
  const controller = new AbortController();
  const updates: BashSnapshot[] = [];
  const ctx = { cwd, timeout: 3, signal: controller.signal, onUpdate: (state: BashSnapshot) => updates.push(state) };
  return { ctx, controller, updates };
}

// Drive the pipe and process exit independently, without changing global signal
// handlers or relying on the test user lacking permission to kill a real child.
function deniedGroup(code = "EPERM", cancel?: () => void) {
  const exit = Promise.withResolvers<number>();
  let pipe!: Bun.ReadableStreamController<Uint8Array<ArrayBuffer>>;
  const child = {
    pid: 2147483647,
    stdout: new ReadableStream<Uint8Array<ArrayBuffer>>({ start(controller) { pipe = controller; }, cancel }),
    exited: exit.promise,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill() {
      child.signalCode = "SIGKILL";
      exit.resolve(137);
    },
  };
  const host = {
    spawn: () => child,
    killGroup() { throw Object.assign(new Error("private group details"), { code }); },
  };
  return { host, child, pipe, succeed() { child.exitCode = 0; exit.resolve(0); } };
}

function expectStopped(pid: number) {
  expect(pid).toBeGreaterThan(1);
  // An orphan may still be waiting for init to reap it. It must not be live.
  const ps = Bun.spawnSync(["/bin/ps", "-p", String(pid), "-o", "stat="], { stderr: "pipe" });
  expect(ps.stderr.toString()).toBe("");
  expect(ps.stdout.toString().trim()).toMatch(/^(?:Z.*)?$/);
}

describe.skipIf(process.platform === "win32")("omp_bash", () => {
  test("uses the requested directory, closed stdin, no tty, and no host startup hooks or tokens", async () => {
    const { ctx } = context();
    const hook = join(cwd, "startup");
    writeFileSync(hook, "printf injected");
    const { BASH_ENV, OSC7577_TOKEN } = process.env;
    let done: Promise<BashSnapshot>;
    try {
      process.env.BASH_ENV = hook;
      process.env.OSC7577_TOKEN = "host-terminal-token";
      done = runBash(`[[ -n "$BASH_VERSION" && ! -t 0 && ! -t 1 && ! -t 2 ]] || exit 1
        if read -r line; then exit 2; fi
        printf '%s' "$PWD:$BASH_ENV:$OSC7577_TOKEN"`, ctx);
    } finally {
      if (BASH_ENV === undefined) delete process.env.BASH_ENV;
      else process.env.BASH_ENV = BASH_ENV;
      if (OSC7577_TOKEN === undefined) delete process.env.OSC7577_TOKEN;
      else process.env.OSC7577_TOKEN = OSC7577_TOKEN;
    }
    expect(await done).toMatchObject({ status: "completed", exitCode: 0, output: `${cwd}::` });
  });

  test("publishes a pid before output, preserves write order, strips controls and redacts split secrets", async () => {
    const { ctx, updates } = context();
    const result = await runBash(String.raw`printf '\033[31mout\033[0m\r\n'; printf 'err\n' >&2
      printf '\033]52;c;clipboard\007ghp_123456789012345678901'
      sleep 0.12
      printf '234\n'; printf '\360\235'; sleep 0.02; printf '\204\236'; exit 7`, ctx);
    expect(result).toMatchObject({ tool: "omp_bash", status: "failed", exitCode: 7, output: "out\nerr\n[REDACTED:github-token]\n𝄞" });
    expect(result.pid).toBeGreaterThan(1);
    expect(updates[0]).toMatchObject({ pid: result.pid, status: "running", output: "" });
    expect(updates.some(update => update.output.includes("out"))).toBe(true);
    for (const update of updates) {
      expect(update.status).toBe("running");
      expect(update.output).not.toMatch(/\x1b|clipboard|ghp_123456789012345678901|\ufffd/);
    }
  });

  test("keeps live and final JSON bounded, including expensive escapes and split surrogate boundaries", async () => {
    const { ctx, updates } = context();
    const row = '界𝄞"\\\t\n';
    const overflows: string[] = [];
    const result = await runBash(`for ((i=0;i<12000;i++)); do printf '%s' '${row}'; done; printf END`, {
      ...ctx, onOverflow: text => overflows.push(text),
    });
    expect(result).toMatchObject({ status: "completed", truncated: true, exitCode: 0 });
    expect(result.output).toEndWith(`${row}END`);
    expect(result.output).toStartWith(row);
    expect(result.output).toContain("middle omitted");
    const [head, tail] = result.output.split("\n[... middle omitted ...]\n");
    expect(overflows).toHaveLength(1);
    expect(head + overflows[0]! + tail).toBe(`${row.repeat(12000)}END`);
    let offset = 0;
    for (;;) {
      const { output, nextOffset } = bashPage(overflows[0]!, offset);
      expect(Buffer.byteLength(JSON.stringify(output))).toBeLessThanOrEqual(8400);
      expect(output).not.toMatch(/[\ud800-\udfff\ufffd]/u);
      expect(output.length).toBeGreaterThan(0);
      expect(overflows[0]!.startsWith(output, offset)).toBe(true);
      offset += output.length;
      if (nextOffset === undefined) break;
      expect(nextOffset).toBe(offset);
    }
    expect(offset).toBe(overflows[0]!.length);
    for (const snapshot of [...updates, result]) {
      expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(8800);
      expect(snapshot.output).not.toMatch(/[\ud800-\udfff\ufffd]/u);
    }
    // One initial receipt, one immediate output and at most ten more per second.
    expect(updates.length).toBeLessThanOrEqual(2 + Math.ceil(result.elapsedMs / 100));
  });

  test("redacts across reads before splitting pages and does not replay fitting output", async () => {
    const { ctx, updates } = context();
    const overflows: string[] = [];
    const options = { ...ctx, onOverflow: (text: string) => overflows.push(text) };
    const prefix = "a".repeat(8397) + "\n";
    const suffix = "b".repeat(5000) + "END";
    const { host, pipe, succeed } = deniedGroup("ESRCH");
    const done = runBash("read", options, host);
    const encoder = new TextEncoder();
    pipe.enqueue(encoder.encode(prefix + "ghp_123456789"));
    pipe.enqueue(encoder.encode("012345678901\n\x1b]52;c;clipboard\x07" + suffix));
    pipe.close();
    succeed();
    const result = await done;
    expect(overflows[0]).toContain("[REDACTED:github-token]");
    expect(result.output.replace("\n[... middle omitted ...]\n", overflows[0]!)).toBe(prefix + "[REDACTED:github-token]\n" + suffix);
    for (const snapshot of [...updates, result]) expect(snapshot.output).not.toMatch(/123456789|clipboard/);
    expect((await runBash("printf '%08398d' 0", options)).truncated).toBeUndefined();
    expect(overflows).toHaveLength(1);
  });

  test("over-cap output keeps safe edges but never offers a partial replay", async () => {
    for (const body of [
      "row\n".repeat(100000),
      "-----BEGIN PRIVATE KEY-----\n" + "hidden\n".repeat(60000) + "-----END PRIVATE KEY-----\n",
      "\x1b]52;c;" + "hidden".repeat(70000) + "\x07\n",
      "token=\"" + "hidden123".repeat(50000) + "\"\n",
    ]) {
      const { ctx, updates } = context();
      const { host, pipe, succeed } = deniedGroup("ESRCH");
      const overflows: string[] = [];
      pipe.enqueue(new TextEncoder().encode("START\n" + body + "END"));
      pipe.close();
      succeed();
      const result = await runBash("read", { ...ctx, onOverflow: text => overflows.push(text) }, host);
      expect(result).toMatchObject({ status: "completed", incomplete: true, truncated: true });
      expect(result.output).toStartWith("START\n");
      expect(result.output).toContain("middle omitted");
      expect(result.output).toEndWith("END");
      for (const snapshot of [...updates, result]) {
        expect(snapshot.output).not.toContain("hidden");
        expect(Buffer.byteLength(JSON.stringify(snapshot.output))).toBeLessThanOrEqual(8400);
      }
      expect(overflows).toEqual([]);
    }
  });

  test("a live output callback can cancel the waiting shell and its TERM-ignoring child", async () => {
    const { ctx, controller } = context();
    const result = await runBash(`trap '' TERM; sleep 3 & printf '%s\n' "$!"; wait`, {
      ...ctx, onUpdate(state) {
        if (state.output.includes("\n")) controller.abort();
      },
    });
    expect(result.status).toBe("cancelled");
    expect(result.elapsedMs).toBeLessThan(2000);
    expect(result.output).toEndWith("\nCommand cancelled.");
    expectStopped(Number(result.output.split("\n")[0]));
  });

  test("timeout survives group kill failure, child fallback and clipping", async () => {
    const { host, pipe } = deniedGroup();
    pipe.enqueue(new TextEncoder().encode('"'.repeat(9000) + "waiting"));
    pipe.close();
    const result = await runBash("wait", { ...context().ctx, timeout: 0.001 }, host);
    expect(result).toMatchObject({ status: "failed", truncated: true });
    expect(result.output).toEndWith("waiting\nCommand timed out after 0.001s.\nCould not stop the command group.");
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8800);
  });

  test("cancellation survives failed group and child signals and a broken output pipe", async () => {
    const { ctx, controller } = context();
    const { host, child, pipe, succeed } = deniedGroup();
    child.kill = () => { throw Object.assign(new Error("private child details"), { code: "EPERM" }); };
    const done = runBash("wait", ctx, host);
    controller.abort();
    pipe.error(new Error("private pipe details"));
    succeed();
    expect(await done).toMatchObject({
      status: "cancelled",
      output: "Command cancelled.\nCould not stop the command group.\nCould not stop the child process.\nCould not collect command output.",
    });
  });

  test("group cleanup failure cannot turn a zero exit into success", async () => {
    const { host, pipe, succeed } = deniedGroup();
    pipe.close();
    succeed();
    const result = await runBash("true", context().ctx, host);
    expect(result).toMatchObject({ status: "failed", output: "Could not stop the command group." });
    expect(result.exitCode).toBeUndefined();
  });

  test("a broken pipe is not reported as a signal failure for an already gone group", async () => {
    const { host, pipe, succeed } = deniedGroup("ESRCH");
    const done = runBash("true", context().ctx, host);
    succeed();
    pipe.error(new Error("private pipe details"));
    expect(await done).toMatchObject({ status: "failed", output: "Could not collect command output." });
  });

  test("a failed drain on an inherited pipe cannot report a zero exit as success", async () => {
    const { host, succeed } = deniedGroup("ESRCH", () => { throw new Error("private drain details"); });
    succeed();
    const result = await runBash("true", context().ctx, host);
    expect(result).toMatchObject({ status: "failed", truncated: true, output: "Could not collect command output." });
  });

  test("timeout is in seconds, stops a TERM-ignoring process and preserves diagnostics", async () => {
    const { ctx } = context();
    const result = await runBash(`trap '' TERM; printf waiting; exec sleep 3`, { ...ctx, timeout: 0.15 });
    expect(result.status).toBe("failed");
    expect(result.output).toMatch(/waiting\n.*timed out/);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(130);
    expect(result.elapsedMs).toBeLessThan(2000);
    expectStopped(result.pid!);
  });

  test("successful shell exit also terminates background descendants holding the output pipe", async () => {
    const { ctx } = context();
    const result = await runBash(`trap '' TERM; sleep 3 & printf '%s\n' "$!"; exit 0`, { ...ctx, timeout: 1 });
    expect(result).toMatchObject({ status: "completed", exitCode: 0 });
    expectStopped(Number(result.output));
  });

  test("pre-cancelled and unlaunchable commands never advertise a running process", async () => {
    const { ctx, updates, controller } = context();
    const failure = await runBash("printf confidential", { ...ctx, cwd: join(cwd, "absent") });
    expect(failure.status).toBe("failed");
    expect(failure.output).not.toContain("confidential");
    controller.abort();
    const cancelled = await runBash("printf unexpected", ctx);
    expect(cancelled).toMatchObject({ status: "cancelled", output: "" });
    expect(updates).toEqual([]);
  });
});
