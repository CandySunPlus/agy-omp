import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgyOmpApp } from "../src/app.ts";
import { TspClient } from "../src/tsp/client.ts";
import type {
  KeyEvent,
  SurfaceOpenOptions,
  SurfaceRegions,
  TspEvent,
  TspNode,
  TspOp,
} from "../src/tsp/types.ts";
import { DRAFT_EDITOR_ID } from "../src/ui/composer.ts";
import {
  AGY_SPLASH_SURFACE_CSS,
  buildSplashRegions,
  getSplashStageLabel,
  getSplashStageProgress,
  isSplashSkipKey,
  shouldShowStartupSplash,
  SPLASH_MIN_MS,
  SPLASH_SURFACE_ID,
  SPLASH_SURFACE_ROLE,
  type StartupSplashStage,
} from "../src/ui/splash.ts";
import { AGY_OMP_VERSION } from "../src/version.ts";

function findNode(root: TspNode | undefined, id: string): TspNode | undefined {
  if (!root) return undefined;
  if (root.id === id) return root;
  for (const child of root.c ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return undefined;
}

function decodeApcFrames(
  frames: string[],
): Array<{ verb: string; payload: Record<string, unknown> }> {
  return frames.map((raw) => {
    const inner = raw.slice(6, -2); // strip `\x1b_tsp;` and `\x1b\\`
    const firstSemi = inner.indexOf(";");
    const verb = inner.slice(0, firstSemi);
    const body = inner.slice(firstSemi + 1);
    return { verb, payload: JSON.parse(body) as Record<string, unknown> };
  });
}

describe("Startup Splash UI Builders & Helpers", () => {
  test("renders the particle title with live startup status and skip controls", () => {
    const regions = buildSplashRegions({
      agentVersion: "1.9.0",
      appVersion: "0.2.0",
      stage: "authenticating",
      resuming: false,
      art: { style: "tide", atlas: "blob-splash" },
      dark: true,
      supportsEl: true,
      supportsStyles: true,
      supportsShimmer: true,
      supportsProgress: true,
      supportsSpinner: true,
      locale: "en",
    });

    const splash = findNode(regions.main, "main.splash");
    expect(splash?.k).toBe("col");
    expect(splash?.p?.role).toBe("omp.setup.splash");
    expect(splash?.p?.grow).toBe(1);
    expect(splash?.p?.align).toBe("center");
    expect(splash?.p?.actions).toEqual({ click: "skip" });

    const fx = findNode(splash, "main.splash.fx");
    expect(fx?.k).toBe("el");
    const atlas = findNode(splash, "main.splash.atlas");
    expect(atlas?.k).toBe("image");
    expect(atlas?.p).toMatchObject({ blob: "blob-splash", alt: "Antigravity" });
    expect(findNode(splash, "main.splash.lockup")).toBeUndefined();

    const spinner = findNode(splash, "main.splash.status.line.spinner");
    expect(spinner?.k).toBe("spinner");
    expect(spinner?.p).toMatchObject({ style: "orbit", tone: "accent" });

    const shimmer = findNode(splash, "main.splash.status.line.shimmer");
    expect(shimmer?.k).toBe("shimmer");
    expect(shimmer?.p).toMatchObject({
      role: "omp.setup.outro.status",
      text: "Authenticating…",
      mode: "classic",
    });

    const progress = findNode(splash, "main.splash.status.progress");
    expect(progress?.k).toBe("progress");
    expect(progress?.p).toMatchObject({
      role: "omp.setup.outro.progress",
      value: 0.42,
    });

    const hint = findNode(splash, "main.splash.hint");
    expect(hint?.k).toBe("row");
    expect(hint?.p?.role).toBe("omp.setup.hint");
    expect(findNode(hint, "main.splash.hint.key")?.p).toEqual({
      key: "key",
      keys: ["enter"],
    });
  });

  test("formats stage progress, ready check, resuming copy, and exit veil in EN and ZH", () => {
    const stages: StartupSplashStage[] = [
      "starting",
      "authenticating",
      "session",
      "configuring",
      "ready",
    ];
    expect(stages.map((s) => getSplashStageProgress(s))).toEqual([0.18, 0.42, 0.7, 0.9, 1]);

    expect(
      getSplashStageLabel({ stage: "session", resuming: false, locale: "en" }),
    ).toBe("Creating session…");
    expect(
      getSplashStageLabel({ stage: "session", resuming: true, locale: "en" }),
    ).toBe("Resuming session…");
    expect(
      getSplashStageLabel({ stage: "session", resuming: true, locale: "zh" }),
    ).toBe("正在恢复会话…");
    expect(
      getSplashStageLabel({
        stage: "ready",
        resuming: false,
        modelLabel: "Gemini 4 Neon",
        locale: "zh",
      }),
    ).toBe("已就绪 · Gemini 4 Neon");

    const readyZh = buildSplashRegions({
      agentVersion: "",
      appVersion: AGY_OMP_VERSION,
      stage: "ready",
      resuming: true,
      modelLabel: "Orchestrator (Neon)",
      art: { style: "tide", atlas: "blob-1" },
      dark: false,
      exiting: true,
      supportsEl: true,
      supportsStyles: true,
      supportsShimmer: true,
      supportsProgress: true,
      supportsSpinner: true,
      locale: "zh",
    });

    expect(findNode(readyZh.main, "main.splash.atlas")?.p?.blob).toBe("blob-1");
    expect(findNode(readyZh.main, "main.splash.status.line.icon")?.p).toMatchObject({
      name: "check",
      tone: "success",
    });
    expect(findNode(readyZh.main, "main.splash.status.line.text")?.p).toMatchObject({
      role: "omp.setup.outro.status",
      spans: [{ s: "success", t: "已就绪 · Orchestrator (Neon)" }],
    });
    expect(findNode(readyZh.main, "main.splash.status.line.spinner")).toBeUndefined();
    expect(findNode(readyZh.main, "main.splash.status.line.shimmer")).toBeUndefined();
    expect(findNode(readyZh.main, "main.splash.veil")?.p).toMatchObject({
      tag: "div",
      class: "agy-sp-veil light",
    });
    expect(findNode(readyZh.main, "main.splash.hint.pre")?.p?.spans).toEqual([
      { s: "muted", t: "按" },
    ]);
    expect(findNode(readyZh.main, "main.splash.hint.post")?.p?.spans).toEqual([
      { s: "muted", t: "跳过" },
    ]);
  });

  test("degrades gracefully when el, styles, shimmer, progress, or spinner are unsupported", () => {
    const fallback = buildSplashRegions({
      agentVersion: "1.9.0",
      appVersion: "0.2.0",
      stage: "starting",
      resuming: false,
      logoBlobId: null,
      art: { style: "tide", atlas: "blob-splash" },
      dark: true,
      exiting: true,
      supportsEl: false,
      supportsStyles: false,
      supportsShimmer: false,
      supportsProgress: false,
      supportsSpinner: false,
      locale: "en",
    });

    expect(findNode(fallback.main, "main.splash.fx")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.atlas")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.lockup.mark.wordmark")?.p?.spans).toEqual([
      { s: "strong", t: "Antigravity" },
    ]);
    expect(findNode(fallback.main, "main.splash.veil")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.lockup.logo")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.status.line.spinner")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.status.line.shimmer")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.status.progress")).toBeUndefined();
    expect(findNode(fallback.main, "main.splash.status.line.text")?.p).toMatchObject({
      role: "omp.setup.outro.status",
      spans: [{ s: "muted", t: "Starting Antigravity…" }],
    });
  });

  test("evaluates skip keys and startup splash gating matrix", () => {
    const mkKey = (overrides: Partial<KeyEvent>): KeyEvent => ({
      name: "",
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
      ...overrides,
    });

    expect(isSplashSkipKey(mkKey({ name: "enter" }))).toBe(true);
    expect(isSplashSkipKey(mkKey({ name: "space" }))).toBe(true);
    expect(isSplashSkipKey(mkKey({ name: "escape" }))).toBe(true);
    expect(isSplashSkipKey(mkKey({ name: "unknown", text: " " }))).toBe(true);
    expect(isSplashSkipKey(mkKey({ name: "enter", ctrl: true }))).toBe(false);
    expect(isSplashSkipKey(mkKey({ name: "escape", alt: true }))).toBe(false);
    expect(isSplashSkipKey(mkKey({ name: "a", text: "a" }))).toBe(false);

    expect(shouldShowStartupSplash({})).toBe(true);
    expect(shouldShowStartupSplash({ enabled: false })).toBe(false);
    expect(shouldShowStartupSplash({ enabled: false, cliForce: true })).toBe(true);
    expect(shouldShowStartupSplash({ enabled: true, cliDisable: true })).toBe(false);
    expect(shouldShowStartupSplash({ enabled: true, cliForce: true, cliDisable: true })).toBe(
      false,
    );
    expect(shouldShowStartupSplash({ enabled: true, cliForce: true, reduceMotion: true })).toBe(
      false,
    );
  });

  test("splash CSS honors reduced motion", () => {
    expect(AGY_SPLASH_SURFACE_CSS).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("TspClient atomic surface transition & stylesheet dedup", () => {
  function setupMockClient(surfaceId = SPLASH_SURFACE_ID) {
    const frames: string[] = [];
    const client = new TspClient(surfaceId, {
      onKey: () => {},
      onPaste: () => {},
      onEvent: () => {},
    });
    const internal = client as unknown as {
      writeRaw: (data: string) => void;
      handleStdin: (chunk: string) => void;
      openSurface: (opts: SurfaceOpenOptions) => void;
      pendingOpen: {
        openOpts: SurfaceOpenOptions;
        initialRegions?: SurfaceRegions;
        initialSettleIds?: ReadonlySet<string>;
      } | null;
      inFlight: number;
    };
    internal.writeRaw = (data: string) => {
      frames.push(data);
    };
    return { client, frames, internal };
  }

  test("deduplicates identical stylesheets on the open surface and permits updates or removal", () => {
    const { client, frames, internal } = setupMockClient(SPLASH_SURFACE_ID);
    internal.openSurface({
      id: SPLASH_SURFACE_ID,
      mode: "screen",
      title: "Antigravity",
      role: SPLASH_SURFACE_ROLE,
    });
    frames.length = 0;

    client.sendStylesheet("agy-splash", ".a { opacity: 1; }");
    client.sendStylesheet("agy-splash", ".a { opacity: 1; }");
    expect(frames.length).toBe(1);

    client.sendStylesheet("agy-splash", ".a { opacity: 0.5; }");
    expect(frames.length).toBe(2);

    client.sendStylesheet("agy-splash", null);
    client.sendStylesheet("agy-splash", null);
    expect(frames.length).toBe(3);

    client.close();
  });

  test("transitions atomically from splash to inline acp and ignores late splash acks", () => {
    const { client, frames, internal } = setupMockClient(SPLASH_SURFACE_ID);
    internal.openSurface({
      id: SPLASH_SURFACE_ID,
      mode: "screen",
      title: "Antigravity",
      role: SPLASH_SURFACE_ROLE,
    });
    client.sendStylesheet("agy-splash", ".fx { opacity: 1; }");
    client.render({ main: { id: "main", k: "col", c: [{ id: "main.s", k: "text", p: { text: "hi" } }] } });
    // Splash has 1 unacked frame; simulate a second unacked frame so it hits maxCredits (2)
    client.render({ main: { id: "main", k: "col", c: [{ id: "main.s", k: "text", p: { text: "hi2" } }] } });
    expect(internal.inFlight).toBe(2);
    frames.length = 0;

    client.transitionToSurface(
      { id: "acp", mode: "inline", title: "Antigravity", role: "omp.session" },
      {
        stylesheet: { name: "agy-omp", css: ".sf-card { opacity: 1; }" },
        regions: {
          main: { id: "main", k: "col", c: [{ id: "main.e0", k: "card", p: { role: "omp.welcome" } }] },
          dock: { id: "dock", k: "col", c: [{ id: "dock.composer.editor", k: "editor", p: { text: "" } }] },
        },
        extraOps: [["focus", "dock.composer.editor"]],
        keepPrevious: false,
      },
    );

    expect(client.getSurfaceId()).toBe("acp");
    const decoded = decodeApcFrames(frames);
    expect(decoded.map((d) => d.verb)).toEqual(["o", "s", "f", "x"]);
    expect(decoded[0]?.payload).toMatchObject({
      id: "acp",
      mode: "inline",
      role: "omp.session",
    });
    expect(decoded[1]?.payload).toMatchObject({
      sf: "acp",
      name: "agy-omp",
    });
    expect(decoded[2]?.payload).toMatchObject({
      sf: "acp",
      s: 1,
    });
    const ops = decoded[2]?.payload.ops as TspOp[];
    expect(ops.some((op) => op[0] === "focus" && op[1] === "dock.composer.editor")).toBe(true);
    expect(decoded[3]?.payload).toEqual({ id: SPLASH_SURFACE_ID, keep: false });

    // Late ack for closed "splash" surface must not decrement "acp"'s inFlight (currently 1)
    expect(internal.inFlight).toBe(1);
    internal.handleStdin('\x1b_tsp;e;{"ev":"ack","sf":"splash","s":1}\x1b\\');
    expect(internal.inFlight).toBe(1);

    // Matching ack for "acp" decrements inFlight to 0
    internal.handleStdin('\x1b_tsp;e;{"ev":"ack","sf":"acp","s":1}\x1b\\');
    expect(internal.inFlight).toBe(0);

    client.close();
  });

  test("handles non-optimistic transition while pendingOpen awaits hello", () => {
    const { client, frames, internal } = setupMockClient(SPLASH_SURFACE_ID);
    internal.pendingOpen = {
      openOpts: {
        id: SPLASH_SURFACE_ID,
        mode: "screen",
        title: "Antigravity",
        role: SPLASH_SURFACE_ROLE,
      },
      initialRegions: { main: { id: "main", k: "col" } },
    };
    client.sendStylesheet("agy-splash", ".fx { opacity: 1; }");

    client.transitionToSurface(
      { id: "acp", mode: "inline", title: "Antigravity", role: "omp.session" },
      {
        stylesheet: { name: "agy-omp", css: ".card { opacity: 1; }" },
        regions: { main: { id: "main", k: "col" } },
        extraOps: [["focus", DRAFT_EDITOR_ID]],
      },
    );

    expect(client.getSurfaceId()).toBe("acp");
    expect(frames).toEqual([]);

    internal.handleStdin(
      '\x1b_tsp;r;{"r":"hello","v":1,"features":["styles","edit"],"kinds":["col","card","editor"]}\x1b\\',
    );

    const decoded = decodeApcFrames(frames);
    expect(decoded.map((d) => d.verb)).toEqual(["o", "s", "f"]);
    expect(decoded[0]?.payload.id).toBe("acp");
    expect(decoded[1]?.payload).toMatchObject({ sf: "acp", name: "agy-omp" });
    expect(decoded[2]?.payload).toMatchObject({ sf: "acp", s: 1 });
    expect((decoded[2]?.payload.ops as TspOp[]).some((op) => op[0] === "focus")).toBe(true);

    client.close();
  });
});

interface AppHarnessInternal {
  tsp: {
    start: (opts: SurfaceOpenOptions) => void;
    render: (regions: SurfaceRegions, extraOps?: TspOp[], settleIds?: ReadonlySet<string>) => void;
    transitionToSurface: (
      nextOpts: SurfaceOpenOptions,
      options?: {
        stylesheet?: { name: string; css: string | null };
        regions?: SurfaceRegions;
        extraOps?: TspOp[];
        settleIds?: ReadonlySet<string>;
        keepPrevious?: boolean;
      },
    ) => void;
    focus: (id: string | null) => void;
    reveal: (id: string, align?: "start" | "end" | "nearest") => void;
    setProgramStatus: (state: string) => void;
    clearProgramStatus: () => void;
    writeOsc: (seq: string) => void;
    setTitle: (title: string) => void;
    copyToClipboard: (text: string) => void;
    sendBlob: (mime: string, data: Uint8Array | string) => string;
    sendStylesheet: (name: string, css: string | null) => void;
    close: (keep?: boolean) => void;
    hasKind: (kind: string) => boolean;
    hasFeature: (feature: string) => boolean;
    isHour12: () => boolean;
    isDark: () => boolean;
    isReduceMotion: () => boolean;
    getLocale: () => string | null;
  };
  acp: {
    start: () => Promise<{ agentInfo?: { name?: string; title?: string; version?: string } }>;
    authenticate: () => Promise<Record<string, unknown>>;
    newSession: (cwd: string, addDirs?: string[]) => Promise<{ sessionId: string }>;
    loadSession: (sessionId: string, cwd: string) => Promise<{ sessionId: string }>;
    listSessions: (cwd: string) => Promise<{ sessions: Array<{ sessionId: string }> }>;
    setConfigOption: (sid: string, id: string, val: string) => Promise<Record<string, unknown>>;
    setModel: (sid: string, modelId: string) => Promise<void>;
    stop: () => void;
    shutdown: (sessionId?: string | null) => Promise<void>;
  };
  exitProcess: (code: number) => void;
  shutdownPromise: Promise<void> | null;
  splashActive: boolean;
  splashExiting: boolean;
  splashStartedAt: number;
  splashStage: StartupSplashStage;
  tspHelloReceived: boolean;
  handleKey: (key: KeyEvent) => void;
  handleTspEvent: (ev: TspEvent) => void;
  onHelloCallback: () => void;
}

const apps = new Map<AgyOmpApp, string>();
const origXdgConfig = process.env.XDG_CONFIG_HOME;

afterEach(async () => {
  for (const [app, dir] of apps) {
    await app.shutdown(false, { printResumeHint: false });
    rmSync(dir, { recursive: true, force: true });
  }
  apps.clear();
  if (origXdgConfig === undefined) {
    delete process.env.XDG_CONFIG_HOME;
  } else {
    process.env.XDG_CONFIG_HOME = origXdgConfig;
  }
});

function createSplashAppHarness(opts?: {
  reduceMotion?: boolean;
  startupSplash?: boolean;
  splashStyle?: string;
  cliSplash?: boolean;
}) {
  const dir = mkdtempSync(join(tmpdir(), "agy-omp-splash-"));
  process.env.XDG_CONFIG_HOME = dir;
  const settingsDir = join(dir, "agy-omp");
  mkdirSync(settingsDir, { recursive: true });
  writeFileSync(
    join(settingsDir, "settings.json"),
    JSON.stringify({
      language: "en",
      syncAgySettings: false,
      startupSplash: opts?.startupSplash ?? true,
      splashStyle: opts?.splashStyle,
    }),
    "utf8",
  );

  const app = new AgyOmpApp({
    cwd: dir,
    ...(opts?.cliSplash !== undefined ? { splash: opts.cliSplash } : {}),
  });
  const internal = app as unknown as AppHarnessInternal;

  const events: Array<{ type: string; data?: unknown }> = [];
  internal.exitProcess = code => events.push({ type: "exit", data: code });
  apps.set(app, dir);
  let reduceMotion = opts?.reduceMotion ?? false;
  let acpResolveStart: (() => void) | null = null;
  let acpRejectStart: ((err: Error) => void) | null = null;

  const realTsp = (app as unknown as { tsp: { callbacks?: { onHello?: () => void } } }).tsp;
  internal.onHelloCallback = () => {
    realTsp.callbacks?.onHello?.();
  };

  internal.tsp = {
    start: (openOpts) => events.push({ type: "tsp.start", data: openOpts }),
    render: (regions) => events.push({ type: "tsp.render", data: regions }),
    transitionToSurface: (nextOpts, transOpts) =>
      events.push({ type: "tsp.transition", data: { nextOpts, transOpts } }),
    focus: (id) => events.push({ type: "tsp.focus", data: id }),
    reveal: () => {},
    setProgramStatus: (state) => events.push({ type: "tsp.status", data: state }),
    clearProgramStatus: () => events.push({ type: "tsp.clearStatus" }),
    writeOsc: (seq) => events.push({ type: "tsp.osc", data: seq }),
    setTitle: () => {},
    copyToClipboard: () => {},
    sendBlob: (mime) => `blob-${mime}`,
    sendStylesheet: (name, css) =>
      events.push({ type: "tsp.stylesheet", data: { name, len: css?.length ?? 0 } }),
    close: (keep) => events.push({ type: "tsp.close", data: keep }),
    hasKind: () => true,
    hasFeature: () => true,
    isHour12: () => false,
    isDark: () => true,
    isReduceMotion: () => reduceMotion,
    getLocale: () => "en",
  };

  internal.acp = {
    start: () =>
      new Promise<{ agentInfo?: { name?: string; title?: string; version?: string } }>(
        (resolve, reject) => {
          acpResolveStart = () =>
            resolve({ agentInfo: { title: "Antigravity", version: "1.9.0" } });
          acpRejectStart = reject;
        },
      ),
    authenticate: async () => ({}),
    newSession: async () => ({ sessionId: "sess-splash-1" }),
    loadSession: async (sessionId) => ({ sessionId }),
    listSessions: async () => ({ sessions: [] }),
    setConfigOption: async () => ({}),
    setModel: async () => {},
    stop: () => events.push({ type: "acp.stop" }),
    shutdown: async (sessionId) => {
      events.push({ type: "acp.shutdown", data: sessionId });
    },
  };

  return {
    app,
    internal,
    events,
    setReduceMotion: (val: boolean) => {
      reduceMotion = val;
    },
    resolveAcpStart: () => acpResolveStart?.(),
    rejectAcpStart: (err: Error) => acpRejectStart?.(err),
  };
}

describe("AgyOmpApp startup splash lifecycle", () => {
  test.each(["orbit", "gate", "terrain"])("loads and skips the %s scene", async (splashStyle) => {
    const h = createSplashAppHarness({ splashStyle });
    const run = h.app.run();
    const { main } = h.events.find((e) => e.type === "tsp.render")!.data as SurfaceRegions;
    expect(findNode(main, "main.splash.fx")?.p?.class).toContain(`agy-${splashStyle}`);
    expect(findNode(main, "main.splash.scene.sky")?.p?.blob).toBe("blob-image/png");
    expect(findNode(main, "main.splash.scene.fx")?.p?.blob).toBe("blob-image/png");
    expect(findNode(main, "main.splash.scene.title")?.p?.alt).toBe("Antigravity");
    expect(findNode(main, "main.splash.atlas")).toBeUndefined();
    const meter = findNode(main, "main.splash.status.progress")?.p?.spans as { t: string }[];
    expect(meter.map((span) => span.t).join("")).toBe("[####................] 18%");
    h.internal.handleKey({ name: "escape", ctrl: false, alt: false, shift: false, meta: false });
    expect(h.internal.splashActive).toBe(false);
    h.resolveAcpStart();
    await run;
  });

  test("progresses through stages and transitions cleanly to inline acp with draft focus", async () => {
    const h = createSplashAppHarness();
    const runPromise = h.app.run();

    expect(h.internal.splashActive).toBe(true);
    expect(h.events[0]).toEqual({
      type: "tsp.start",
      data: {
        id: SPLASH_SURFACE_ID,
        mode: "screen",
        title: "Antigravity",
        role: SPLASH_SURFACE_ROLE,
      },
    });
    expect(h.events.some((e) => e.type === "tsp.focus")).toBe(false);

    // Backdate splash start past SPLASH_MIN_MS so completion uses SPLASH_READY_HOLD_MS + SPLASH_EXIT_MS
    h.internal.splashStartedAt = Date.now() - SPLASH_MIN_MS - 50;
    h.resolveAcpStart();
    await runPromise;

    expect(h.internal.splashStage).toBe("ready");
    // Wait for SPLASH_READY_HOLD_MS (180ms) + SPLASH_EXIT_MS (220ms)
    await new Promise((r) => setTimeout(r, 520));

    expect(h.internal.splashActive).toBe(false);
    const renders = h.events.filter((e) => e.type === "tsp.render");
    const initial = renders[0]!.data as SurfaceRegions;
    expect(findNode(initial.main, "main.splash.atlas")?.p?.blob).toBe("blob-image/png");
    expect(
      renders.some((r) => {
        const reg = r.data as SurfaceRegions;
        return Boolean(findNode(reg.main, "main.splash.veil"));
      }),
    ).toBe(true);

    const transition = h.events.find((e) => e.type === "tsp.transition");
    expect(transition).toBeDefined();
    const payload = transition?.data as {
      nextOpts: SurfaceOpenOptions;
      transOpts: {
        stylesheet: { name: string };
        extraOps?: TspOp[];
        keepPrevious?: boolean;
      };
    };
    expect(payload.nextOpts).toEqual({
      id: "acp",
      mode: "inline",
      title: "Antigravity",
      role: "omp.session",
    });
    expect(payload.transOpts.stylesheet.name).toBe("agy-omp");
    expect(payload.transOpts.extraOps).toEqual([["focus", DRAFT_EDITOR_ID]]);
    expect(payload.transOpts.keepPrevious).toBe(false);
  });

  test("skips splash immediately via Enter, Space, Escape, or pointer skip action", async () => {
    const keys: Array<{ label: string; trigger: (h: ReturnType<typeof createSplashAppHarness>) => void }> = [
      {
        label: "enter",
        trigger: (h) =>
          h.internal.handleKey({
            name: "enter",
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
          }),
      },
      {
        label: "space",
        trigger: (h) =>
          h.internal.handleKey({
            name: "space",
            text: " ",
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
          }),
      },
      {
        label: "escape",
        trigger: (h) =>
          h.internal.handleKey({
            name: "escape",
            ctrl: false,
            alt: false,
            shift: false,
            meta: false,
          }),
      },
      {
        label: "action:skip",
        trigger: (h) => h.internal.handleTspEvent({ ev: "action", act: "skip" }),
      },
    ];

    for (const entry of keys) {
      const h = createSplashAppHarness();
      const runPromise = h.app.run();
      expect(h.internal.splashActive).toBe(true);

      entry.trigger(h);
      expect(h.internal.splashActive).toBe(false);
      expect(h.events.some((e) => e.type === "tsp.transition")).toBe(true);

      h.resolveAcpStart();
      await runPromise;
      await h.app.shutdown(false, { printResumeHint: false });
    }
  });

  test("dismisses splash immediately on reduceMotion hello or motion event", async () => {
    const h1 = createSplashAppHarness();
    const run1 = h1.app.run();
    h1.setReduceMotion(true);
    h1.internal.onHelloCallback();
    expect(h1.internal.splashActive).toBe(false);
    expect(h1.events.some((e) => e.type === "tsp.transition")).toBe(true);
    h1.resolveAcpStart();
    await run1;
    await h1.app.shutdown(false, { printResumeHint: false });

    const h2 = createSplashAppHarness();
    const run2 = h2.app.run();
    h2.internal.handleTspEvent({ ev: "motion", reduce: true });
    expect(h2.internal.splashActive).toBe(false);
    expect(h2.events.some((e) => e.type === "tsp.transition")).toBe(true);
    h2.resolveAcpStart();
    await run2;
  });

  test("dismisses splash immediately on ACP connect error so notice is visible", async () => {
    const h = createSplashAppHarness();
    const runPromise = h.app.run();
    expect(h.internal.splashActive).toBe(true);

    h.rejectAcpStart(new Error("agy binary missing"));
    await runPromise;

    expect(h.internal.splashActive).toBe(false);
    const transition = h.events.find((e) => e.type === "tsp.transition");
    expect(transition).toBeDefined();
    const payload = transition?.data as {
      transOpts: { regions: SurfaceRegions };
    };
    const errText = JSON.stringify(payload.transOpts.regions.main);
    expect(errText).toContain("agy binary missing");
  });

  test("shutting down one app leaves only the other live app's listeners", async () => {
    const listeners = () => [
      process.stdin.listeners("end"),
      ...["SIGINT", "SIGTERM", "SIGHUP", "SIGTSTP", "SIGCONT"].map(signal => process.listeners(signal)),
    ];
    const original = listeners();
    const first = createSplashAppHarness();
    const second = createSplashAppHarness();
    const runFirst = first.app.run();
    const firstOnly = listeners();
    const runSecond = second.app.run();
    second.rejectAcpStart(new Error("offline"));
    await runSecond;
    await second.app.shutdown(false, { printResumeHint: false });
    expect(listeners()).toEqual(firstOnly);
    first.resolveAcpStart();
    await runFirst;
    await first.app.shutdown(false, { printResumeHint: false });
    expect(listeners()).toEqual(original);
  });

  test("handles Ctrl+C clean exit while splash is active", async () => {
    const h = createSplashAppHarness();
    const run = h.app.run();
    expect(h.internal.splashActive).toBe(true);
    h.internal.handleKey({
      name: "c",
      ctrl: true,
      alt: false,
      shift: false,
      meta: false,
    });
    await h.internal.shutdownPromise;
    h.resolveAcpStart();
    await run;

    expect(h.events.filter(e => e.type === "exit")).toEqual([{ type: "exit", data: 0 }]);
    expect(h.internal.splashActive).toBe(false);
    expect(h.events.some((e) => e.type === "acp.shutdown")).toBe(true);
    expect(h.events.some((e) => e.type === "tsp.close")).toBe(true);
  });
});
