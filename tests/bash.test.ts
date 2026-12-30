import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBash, type BashSnapshot } from "../src/tools/bash.ts";

const cwd = realpathSync(mkdtempSync(join(tmpdir(), "agy-bash-")));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

function context() {
  const controller = new AbortController();
  const updates: BashSnapshot[] = [];
  const ctx = { cwd, timeout: 3, signal: controller.signal, onUpdate: (state: BashSnapshot) => updates.push(state) };
  return { ctx, controller, updates };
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
    const result = await runBash(`for ((i=0;i<12000;i++)); do printf '%s' '${row}'; done; printf END`, ctx);
    expect(result).toMatchObject({ status: "completed", truncated: true, exitCode: 0 });
    expect(result.output).toEndWith(`${row}END`);
    expect(`${row.repeat(12000)}END`.endsWith(result.output)).toBe(true);
    for (const snapshot of [...updates, result]) {
      expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThan(8800);
      expect(snapshot.output).not.toMatch(/[\ud800-\udfff\ufffd]/u);
    }
    // One initial receipt, one immediate output and at most ten more per second.
    expect(updates.length).toBeLessThanOrEqual(2 + Math.ceil(result.elapsedMs / 100));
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
    expectStopped(Number(result.output));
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
