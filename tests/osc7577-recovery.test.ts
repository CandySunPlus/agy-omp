import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpClient } from "../src/acp/client.ts";
import { AgyOmpApp, buildResumeArgs, buildResumeCommand } from "../src/app.ts";
import {
  captureAndScrubResumeToken,
  formatOsc7577Clear,
  formatOsc7577Resume,
  isHibernateResume,
  isValidResumeCwd,
  isValidResumeProgram,
  OSC7577_MAX_BYTES,
  OSC7577_TOKEN_ENV,
  parseResumeToken,
  resolveResumeProgramArgv,
  stripResumeTokenEnv,
  TERN_HIBERNATE_RESUME_ENV,
} from "../src/tsp/resume.ts";
import { shouldShowStartupSplash } from "../src/ui/splash.ts";

const VALID_TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789_-ABCDE";
const tempDirs: string[] = [];

function makeTempDir(prefix = "agy-omp-osc7577-test-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function parseOsc7577(seq: string): { prefix: string; mac: string; fields: Record<string, string> } {
  expect(seq.startsWith("\x1b]7577;")).toBe(true);
  expect(seq.endsWith("\x1b\\")).toBe(true);
  const body = seq.slice("\x1b]7577;".length, -"\x1b\\".length);
  const macIdx = body.lastIndexOf(":mac=");
  expect(macIdx).toBeGreaterThan(0);
  const prefix = body.slice(0, macIdx);
  const mac = body.slice(macIdx + ":mac=".length);
  const fields: Record<string, string> = {};
  for (const part of prefix.split(":")) {
    const eq = part.indexOf("=");
    expect(eq).toBeGreaterThan(0);
    fields[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return { prefix, mac, fields };
}

function verifyMac(seq: string, token: string): void {
  const { prefix, mac } = parseOsc7577(seq);
  const expected = createHash("sha256")
    .update(prefix, "utf8")
    .update(":", "utf8")
    .update(token, "utf8")
    .digest("hex");
  expect(mac).toBe(expected);
}

afterEach(() => {
  delete process.env[OSC7577_TOKEN_ENV];
  delete process.env[TERN_HIBERNATE_RESUME_ENV];
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("OSC 7577 protocol encoding & token hygiene", () => {
  test("parseResumeToken enforces Tern's 22-64 URL-safe token grammar", () => {
    expect(parseResumeToken(VALID_TOKEN)).toBe(VALID_TOKEN);
    expect(parseResumeToken("a".repeat(22))).toBe("a".repeat(22));
    expect(parseResumeToken("a".repeat(64))).toBe("a".repeat(64));
    expect(parseResumeToken("a".repeat(21))).toBeNull();
    expect(parseResumeToken("a".repeat(65))).toBeNull();
    expect(parseResumeToken("invalid+token=with=padding==")).toBeNull();
    expect(parseResumeToken(null)).toBeNull();
    expect(parseResumeToken(undefined)).toBeNull();
  });

  test("captureAndScrubResumeToken removes OSC7577_TOKEN from env immediately", () => {
    const env: Record<string, string | undefined> = {
      PATH: "/usr/bin",
      [OSC7577_TOKEN_ENV]: VALID_TOKEN,
    };
    expect(captureAndScrubResumeToken(env)).toBe(VALID_TOKEN);
    expect(env[OSC7577_TOKEN_ENV]).toBeUndefined();
    expect(env.PATH).toBe("/usr/bin");

    const stripped = stripResumeTokenEnv({ [OSC7577_TOKEN_ENV]: VALID_TOKEN, FOO: "bar" });
    expect(stripped[OSC7577_TOKEN_ENV]).toBeUndefined();
    expect(stripped.FOO).toBe("bar");
  });

  test("isHibernateResume detects TERN_HIBERNATE_RESUME and skips startup splash", () => {
    expect(isHibernateResume({})).toBe(false);
    expect(isHibernateResume({ [TERN_HIBERNATE_RESUME_ENV]: "1" })).toBe(true);
    expect(shouldShowStartupSplash({ enabled: true, hibernateResume: true })).toBe(false);
    expect(shouldShowStartupSplash({ enabled: true, cliForce: true, hibernateResume: true })).toBe(
      false,
    );
    expect(shouldShowStartupSplash({ enabled: true, hibernateResume: false })).toBe(true);
  });

  test("formatOsc7577Resume produces valid Tern-verified signed sequences", () => {
    const seq = formatOsc7577Resume({
      argv: ["/usr/local/bin/agy-omp", "--resume", "sess-123", "--add-dir", "/tmp/work dir", ""],
      cwd: "/home/dev/my project",
      token: VALID_TOKEN,
      pid: 4242,
      timeSec: 1_750_000_000,
    });
    expect(seq).not.toBeNull();
    verifyMac(seq!, VALID_TOKEN);

    const { fields } = parseOsc7577(seq!);
    expect(fields.pid).toBe("4242");
    expect(fields.time).toBe("1750000000");
    const decodedArgv = fields.argv!
      .split(",")
      .map((part) => (part === "" ? "" : Buffer.from(part, "base64").toString("utf8")));
    expect(decodedArgv).toEqual([
      "/usr/local/bin/agy-omp",
      "--resume",
      "sess-123",
      "--add-dir",
      "/tmp/work dir",
      "",
    ]);
    expect(Buffer.from(fields.cwd!, "base64").toString("utf8")).toBe("/home/dev/my project");
  });

  test("formatOsc7577Resume rejects invalid programs, control chars, and oversized payloads", () => {
    expect(isValidResumeProgram("agy-omp")).toBe(true);
    expect(isValidResumeProgram("/usr/bin/agy-omp")).toBe(true);
    expect(isValidResumeProgram("C:\\bin\\agy-omp.exe")).toBe(true);
    expect(isValidResumeProgram("-flag")).toBe(false);
    expect(isValidResumeProgram("./relative/agy-omp")).toBe(false);
    expect(isValidResumeProgram("bad\nprog")).toBe(false);
    expect(isValidResumeCwd("/abs/dir")).toBe(true);
    expect(isValidResumeCwd("C:\\abs\\dir")).toBe(true);
    expect(isValidResumeCwd("relative/dir")).toBe(false);
    expect(isValidResumeCwd("/abs/\x07dir")).toBe(false);

    expect(
      formatOsc7577Resume({
        argv: ["./relative", "--resume", "s1"],
        token: VALID_TOKEN,
        pid: 100,
        timeSec: 1_750_000_000,
      }),
    ).toBeNull();

    expect(
      formatOsc7577Resume({
        argv: ["agy-omp", "--resume", "bad\nid"],
        token: VALID_TOKEN,
        pid: 100,
        timeSec: 1_750_000_000,
      }),
    ).toBeNull();

    // Relative cwd is omitted rather than poisoning the sequence
    const noCwd = formatOsc7577Resume({
      argv: ["agy-omp", "--resume", "s1"],
      cwd: "relative/path",
      token: VALID_TOKEN,
      pid: 100,
      timeSec: 1_750_000_000,
    });
    expect(noCwd).not.toBeNull();
    expect(parseOsc7577(noCwd!).fields.cwd).toBeUndefined();

    // Oversized sequence (> 2048 bytes) rejected
    expect(
      formatOsc7577Resume({
        argv: ["agy-omp", "--resume", "x".repeat(OSC7577_MAX_BYTES)],
        token: VALID_TOKEN,
        pid: 100,
        timeSec: 1_750_000_000,
      }),
    ).toBeNull();
  });

  test("formatOsc7577Clear produces a valid signed clear=1 report", () => {
    const clearSeq = formatOsc7577Clear({
      token: VALID_TOKEN,
      pid: 777,
      timeSec: 1_750_000_010,
    });
    expect(clearSeq).not.toBeNull();
    verifyMac(clearSeq!, VALID_TOKEN);
    const { fields } = parseOsc7577(clearSeq!);
    expect(fields).toEqual({
      pid: "777",
      time: "1750000010",
      clear: "1",
    });
  });

  test("resolveResumeProgramArgv handles compiled binary, script mode, and fallback", () => {
    expect(
      resolveResumeProgramArgv(["--resume", "s1"], {
        execPath: "/usr/local/bin/agy-omp",
        argv: ["bun", "/$bunfs/root/agy-omp"],
      }),
    ).toEqual(["/usr/local/bin/agy-omp", "--resume", "s1"]);

    expect(
      resolveResumeProgramArgv(["--resume", "s1"], {
        execPath: "C:\\Users\\dev\\bin\\agy-omp.exe",
        argv: ["bun", "B:\\~BUN\\root\\agy-omp.exe"],
      }),
    ).toEqual(["C:\\Users\\dev\\bin\\agy-omp.exe", "--resume", "s1"]);

    expect(
      resolveResumeProgramArgv(["--resume", "s1"], {
        execPath: "/home/dev/.bun/bin/bun",
        argv: ["/home/dev/.bun/bin/bun", "/home/dev/agy-omp/src/index.ts"],
      }),
    ).toEqual(["/home/dev/.bun/bin/bun", "/home/dev/agy-omp/src/index.ts", "--resume", "s1"]);

    expect(
      resolveResumeProgramArgv(["--resume", "s1"], {
        execPath: "bun",
        argv: ["bun", "src/index.ts"],
      }),
    ).toEqual(["agy-omp", "--resume", "s1"]);
  });
});

describe("buildResumeArgs & AgyOmpApp OSC 7577 lifecycle", () => {
  test("buildResumeArgs matches buildResumeCommand and omits transient flags", () => {
    const opts = {
      cwd: "/tmp/work dir",
      addDirs: ["/tmp/extra one", "   ", "/tmp/extra-two"],
      agent: "architect",
      sandbox: true,
      skipPermissions: true,
      agyBinary: "/opt/bin/agy custom",
      initialModel: "gemini-4",
      initialMode: "yolo",
      continueLatest: true,
      initialPrompt: "hello",
      hostLocale: "zh-CN",
      ternLocaleStatePath: "/tmp/tern-locale.json",
    };

    const args = buildResumeArgs("sess-abc", opts, { currentCwd: "/tmp/other" });
    expect(args).toEqual([
      "--resume",
      "sess-abc",
      "--cwd",
      "/tmp/work dir",
      "--add-dir",
      "/tmp/extra one",
      "--add-dir",
      "/tmp/extra-two",
      "--agent",
      "architect",
      "--sandbox",
      "--dangerously-skip-permissions",
      "--agy-bin",
      "/opt/bin/agy custom",
    ]);

    const cmd = buildResumeCommand("sess-abc", opts, {
      currentCwd: "/tmp/other",
      platform: "linux",
    });
    expect(cmd).toBe(
      "agy-omp --resume sess-abc --cwd '/tmp/work dir' --add-dir '/tmp/extra one' --add-dir /tmp/extra-two --agent architect --sandbox --dangerously-skip-permissions --agy-bin '/opt/bin/agy custom'",
    );
    expect(buildResumeArgs("   ", opts)).toBeNull();
  });

  function createTestApp(token: string | null) {
    if (token) {
      process.env[OSC7577_TOKEN_ENV] = token;
    } else {
      delete process.env[OSC7577_TOKEN_ENV];
    }
    const app = new AgyOmpApp({ cwd: process.cwd(), sandbox: true });
    const emittedOsc: string[] = [];
    const calls: string[] = [];
    let exitedCode: number | null = null;
    let shutdownSessionArg: string | null | undefined;

    const internal = app as unknown as {
      sessionId: string | null;
      sessionHasTurns: boolean;
      connecting: boolean;
      items: Array<{ kind: string; action?: { label: string; act: string } }>;
      syncResumeState: () => void;
      restartAgent: () => Promise<void>;
      createAcpClient: () => unknown;
      exitProcess: (code: number) => void;
      tsp: {
        setProgramStatus: (...args: unknown[]) => void;
        clearProgramStatus: () => void;
        writeOsc: (seq: string) => void;
        close: (keep?: boolean) => void;
        render: (...args: unknown[]) => void;
        focus: (...args: unknown[]) => void;
        hasFeature: (feature: string) => boolean;
        hasKind: (kind: string) => boolean;
        isHour12: () => boolean;
        isDark: () => boolean;
        isReduceMotion: () => boolean;
        getLocale: () => string | null;
      };
      acp: {
        stop: () => void;
        shutdown: (sessionId?: string | null) => Promise<void>;
      };
    };

    internal.exitProcess = (code: number) => {
      exitedCode = code;
      calls.push(`exit:${code}`);
    };
    internal.tsp = {
      setProgramStatus: () => {},
      clearProgramStatus: () => {
        calls.push("clearProgramStatus");
      },
      writeOsc: (seq: string) => {
        emittedOsc.push(seq);
        calls.push("writeOsc");
      },
      close: () => {
        calls.push("tsp.close");
      },
      render: () => {},
      focus: () => {},
      hasFeature: () => false,
      hasKind: () => true,
      isHour12: () => false,
      isDark: () => true,
      isReduceMotion: () => false,
      getLocale: () => "en",
    };
    internal.acp = {
      stop: () => {
        calls.push("acp.stop");
      },
      shutdown: async (sessionId?: string | null) => {
        shutdownSessionArg = sessionId;
        calls.push(`acp.shutdown:${sessionId ?? "none"}`);
      },
    };

    return {
      app,
      internal,
      emittedOsc,
      calls,
      getExitedCode: () => exitedCode,
      getShutdownSessionArg: () => shutdownSessionArg,
    };
  }

  test("captures and scrubs OSC7577_TOKEN, emits signed resume on active turns, and clears on /new", () => {
    const { internal, emittedOsc } = createTestApp(VALID_TOKEN);
    expect(process.env[OSC7577_TOKEN_ENV]).toBeUndefined();

    // No turns yet: no OSC 7577 emitted
    internal.sessionId = "sess-empty";
    internal.sessionHasTurns = false;
    internal.syncResumeState();
    expect(emittedOsc.length).toBe(0);

    // First turn starts: emits signed OSC 7577 resume
    internal.sessionHasTurns = true;
    internal.syncResumeState();
    expect(emittedOsc.length).toBe(1);
    verifyMac(emittedOsc[0]!, VALID_TOKEN);
    const decoded = parseOsc7577(emittedOsc[0]!).fields.argv!
      .split(",")
      .map((s) => Buffer.from(s, "base64").toString("utf8"));
    expect(decoded).toContain("--resume");
    expect(decoded).toContain("sess-empty");
    expect(decoded).toContain("--sandbox");

    // Switching to an empty /new session emits clear=1
    internal.sessionId = "sess-fresh";
    internal.sessionHasTurns = false;
    internal.syncResumeState();
    expect(emittedOsc.length).toBe(2);
    verifyMac(emittedOsc[1]!, VALID_TOKEN);
    expect(parseOsc7577(emittedOsc[1]!).fields.clear).toBe("1");
  });

  test("user-initiated shutdown clears OSC 7577, closes TSP, and awaits acp.shutdown(sessionId)", async () => {
    const { app, internal, emittedOsc, calls, getExitedCode, getShutdownSessionArg } =
      createTestApp(VALID_TOKEN);

    internal.sessionId = "sess-user-quit";
    internal.sessionHasTurns = true;
    internal.syncResumeState();
    emittedOsc.length = 0;
    calls.length = 0;

    await app.shutdown(false, { hungUp: false, printResumeHint: false, exitCode: 0 });

    expect(emittedOsc.length).toBe(1);
    verifyMac(emittedOsc[0]!, VALID_TOKEN);
    expect(parseOsc7577(emittedOsc[0]!).fields.clear).toBe("1");
    expect(getShutdownSessionArg()).toBe("sess-user-quit");
    expect(getExitedCode()).toBe(0);
    expect(calls).toEqual([
      "clearProgramStatus",
      "writeOsc",
      "tsp.close",
      "acp.shutdown:sess-user-quit",
      "exit:0",
    ]);
  });

  test("hangup shutdown (SIGTERM/SIGHUP/EOF) never clears OSC 7577 and still shuts down ACP gracefully", async () => {
    const { app, internal, emittedOsc, calls, getExitedCode, getShutdownSessionArg } =
      createTestApp(VALID_TOKEN);

    internal.sessionId = "sess-hung-up";
    internal.sessionHasTurns = true;
    internal.syncResumeState();
    emittedOsc.length = 0;
    calls.length = 0;

    await app.shutdown(false, { hungUp: true, printResumeHint: false, exitCode: 143 });

    expect(emittedOsc.length).toBe(0);
    expect(getShutdownSessionArg()).toBe("sess-hung-up");
    expect(getExitedCode()).toBe(143);
    expect(calls).toEqual([
      "clearProgramStatus",
      "tsp.close",
      "acp.shutdown:sess-hung-up",
      "exit:143",
    ]);
  });

  test("restartAgent respawns ACP, reopens previous active session, and clears stale restart button", async () => {
    const { internal, emittedOsc } = createTestApp(VALID_TOKEN);
    internal.connecting = false;
    internal.sessionId = "sess-prev";
    internal.sessionHasTurns = true;
    internal.items.push({
      kind: "notice",
      action: { label: "Restart", act: "restart-agent" },
    });

    const reopenedIds: string[] = [];
    internal.createAcpClient = () => ({
      start: async () => ({
        protocolVersion: 1,
        agentInfo: { name: "Antigravity", version: "2.0.0" },
        agentCapabilities: { loadSession: true },
      }),
      authenticate: async () => null,
      loadSession: async (id: string) => {
        reopenedIds.push(id);
        return { sessionId: id };
      },
      newSession: async () => ({ sessionId: "sess-fallback" }),
      stop: () => {},
      shutdown: async () => {},
    });

    await internal.restartAgent();

    expect(reopenedIds).toEqual(["sess-prev"]);
    expect(internal.sessionId).toBe("sess-prev");
    expect(internal.items[0]?.action).toBeUndefined();
    expect(emittedOsc.length).toBe(1);
    verifyMac(emittedOsc[0]!, VALID_TOKEN);
  });
});

describe("AcpClient subprocess isolation & graceful shutdown", () => {
  test("strips OSC7577_TOKEN from spawned child and sends session/close before stdin EOF", async () => {
    const dir = makeTempDir();
    const recordPath = join(dir, "record.json");
    const mockAgentPath = join(dir, "mock-acp.ts");
    writeFileSync(
      mockAgentPath,
      `
import { writeFileSync } from "node:fs";
const outPath = process.argv[2];
const seen = { hasToken: Boolean(process.env.OSC7577_TOKEN), methods: [] as string[], stdinEnded: false };
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      const msg = JSON.parse(line);
      seen.methods.push(msg.method);
      if (msg.method === "initialize") {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { close: {} } },
          },
        }) + "\\n");
      } else if (msg.method === "session/close") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }) + "\\n");
      }
    }
    nl = buf.indexOf("\\n");
  }
});
process.stdin.on("end", () => {
  seen.stdinEnded = true;
  writeFileSync(outPath, JSON.stringify(seen));
  process.exit(0);
});
`,
      "utf8",
    );

    process.env[OSC7577_TOKEN_ENV] = VALID_TOKEN;
    let onExitCalled = false;
    const client = new AcpClient({
      binary: process.execPath,
      args: [mockAgentPath, recordPath],
      cwd: dir,
      onSessionUpdate: () => {},
      onPermissionRequest: async () => ({ outcome: "cancelled" }),
      onExit: () => {
        onExitCalled = true;
      },
    });

    await client.start();
    await client.shutdown("sess-close-test", { closeTimeoutMs: 1500, graceTimeoutMs: 1500 });

    expect(onExitCalled).toBe(false);
    const seen = JSON.parse(readFileSync(recordPath, "utf8")) as {
      hasToken: boolean;
      methods: string[];
      stdinEnded: boolean;
    };
    expect(seen.hasToken).toBe(false);
    expect(seen.methods).toEqual(["initialize", "session/close"]);
    expect(seen.stdinEnded).toBe(true);
  });

  test("escalates to kill when agent ignores stdin EOF past graceTimeoutMs", async () => {
    const dir = makeTempDir();
    const stubbornAgentPath = join(dir, "stubborn-acp.ts");
    writeFileSync(
      stubbornAgentPath,
      `
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl = buf.indexOf("\\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (line) {
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        process.stdout.write(JSON.stringify({
          jsonrpc: "2.0",
          id: msg.id,
          result: { protocolVersion: 1, agentCapabilities: {} },
        }) + "\\n");
      }
    }
    nl = buf.indexOf("\\n");
  }
});
// Keep process alive even after stdin ends
setInterval(() => {}, 10_000);
`,
      "utf8",
    );

    const client = new AcpClient({
      binary: process.execPath,
      args: [stubbornAgentPath],
      cwd: dir,
      onSessionUpdate: () => {},
      onPermissionRequest: async () => ({ outcome: "cancelled" }),
    });

    await client.start();
    const started = Date.now();
    await client.shutdown("sess-stubborn", { closeTimeoutMs: 200, graceTimeoutMs: 150 });
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("Tern plugin files after legacy recovery removal", () => {
  test("host.luau and window.luau keep locale sync & launcher without legacy pane-state recovery", () => {
    const root = join(import.meta.dir, "..");
    const toml = readFileSync(join(root, "plugin", "plugin.toml"), "utf8");
    const host = readFileSync(join(root, "plugin", "host.luau"), "utf8");
    const win = readFileSync(join(root, "plugin", "window.luau"), "utf8");

    expect(toml).toContain('host = "host.luau"');
    expect(toml).toContain('window = "window.luau"');

    // Host plugin still syncs Tern UI locale
    expect(host).toContain("tern_ui_locale");
    expect(host).toContain("AGY_OMP_HOST_LOCALE");

    // Window plugin still provides launcher commands & live locale sync
    expect(win).toContain('id = "new_tab"');
    expect(win).toContain('id = "split_right"');
    expect(win).toContain('id = "continue_latest"');
    expect(win).toContain("agy-host-locale=");

    // Legacy file/KV/PTY-write recovery is completely gone
    for (const [name, src] of [
      ["host.luau", host],
      ["window.luau", win],
    ] as const) {
      expect(src.includes("auto_resume"), name).toBe(false);
      expect(src.includes("interrupted_sessions"), name).toBe(false);
      expect(src.includes("restore_interrupted"), name).toBe(false);
      expect(src.includes("tern.pane.write"), name).toBe(false);
    }
  });
});
