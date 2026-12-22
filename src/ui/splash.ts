import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent, SurfaceRegions, TspNode } from "../tsp/types.ts";
import { SCENE_CSS, type SplashArt } from "./splash/art.ts";
import { formatWelcomeVersion } from "./transcript.ts";

export const SPLASH_SURFACE_ID = "splash";
export const SPLASH_SURFACE_ROLE = "omp.app.setup";
export const SPLASH_STYLESHEET_NAME = "agy-splash";
export const SPLASH_MIN_MS = 1000;
export const SPLASH_READY_HOLD_MS = 180;
export const SPLASH_EXIT_MS = 220;

export type StartupSplashStage =
  | "starting"
  | "authenticating"
  | "session"
  | "configuring"
  | "ready";

// The transparent PNG contains 96 pre-rendered projections, in row-major order.
// Hold each tile until the next frame; interpolating between rows exposes other tiles.
const FRAME_WIDTH = 600;
const FRAME_HEIGHT = 160;
const COLUMNS = 6;
const ROWS = 16;
const FRAMES = COLUMNS * ROWS;
const WAVE_COLUMNS = 96;
const frameKeys = Array.from({ length: FRAMES }, (_, i) => {
  const x = -(i % COLUMNS) * FRAME_WIDTH;
  const y = -Math.floor(i / COLUMNS) * FRAME_HEIGHT;
  const start = ((100 * i) / FRAMES).toFixed(4);
  const end = ((100 * (i + 0.999)) / FRAMES).toFixed(4);
  return `${start}%,${end}%{transform:translate(${x}px,${y}px)}`;
}).join("");

export const AGY_SPLASH_SURFACE_CSS = `
[data-role='omp.setup.splash'] {
  position: relative;
  overflow: hidden;
}
.agy-tide {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  background: radial-gradient(ellipse at 50% 55%, #252342, #131420 75%);
}
.agy-tide.light {
  background: radial-gradient(ellipse at 50% 55%, #ebeeff, #fafbff 75%);
}
.agy-tide-waves {
  position: absolute;
  inset: 0;
}
.agy-tide-column {
  position: absolute;
  top: 69%;
  width: 3px;
  height: 125px;
  background-image: radial-gradient(circle 1.5px at 1.5px 3px, #9e90ff 60%, transparent);
  background-size: 3px 7px;
  background-repeat: repeat-y;
  animation: agy-swell 3.3s ease-in-out infinite alternate;
}
.agy-tide-front {
  background-image: radial-gradient(circle 1.5px at 1.5px 3px, #62d7fc 60%, transparent);
  height: 76px;
  animation: agy-surge 2.6s ease-in-out infinite alternate;
}
${Array.from({ length: WAVE_COLUMNS }, (_, i) =>
  `.agy-wave-${i}{left:${((i * 100) / WAVE_COLUMNS).toFixed(2)}%;animation-delay:-${(i * 0.123).toFixed(3)}s}`
).join("")}
@keyframes agy-swell {
  from { transform: translateY(-92px); opacity: .22 }
  to { transform: translateY(15px); opacity: .65 }
}
@keyframes agy-surge {
  from { transform: translateY(54px); opacity: .55 }
  to { transform: translateY(-37px); opacity: .18 }
}
.agy-particles {
  position: relative;
  width: ${FRAME_WIDTH}px;
  height: ${FRAME_HEIGHT}px;
  overflow: hidden;
  pointer-events: none;
}
.agy-particle-sheet {
  position: absolute;
  left: 0;
  top: 0;
  width: ${FRAME_WIDTH * COLUMNS}px;
  height: ${FRAME_HEIGHT * ROWS}px;
  animation: agy-cloud 4.25s linear infinite;
}
[data-role='agy.splash.atlas'] {
  width: ${FRAME_WIDTH * COLUMNS}px;
  height: ${FRAME_HEIGHT * ROWS}px;
  max-width: none;
  max-height: none;
}
@keyframes agy-cloud {
  ${frameKeys}
  100% { transform: translate(0px,0px) }
}
[data-role='omp.setup.splash'] > :not(.agy-tide):not(.agy-scene):not(.agy-sp-veil) {
  position: relative;
  z-index: 1;
}
[data-role='omp.setup.splash'] [data-id='main.splash.status'] {
  margin-bottom: 110px;
}
@media (max-height: 600px) {
  .agy-tide-waves { transform: scaleY(.72) translateY(28px) }
  [data-role='omp.setup.splash'] [data-id='main.splash.status'] {
    margin-bottom: 80px;
  }
}
@media (max-height: 420px) {
  .agy-tide-waves { display: none }
  [data-role='omp.setup.splash'] [data-id='main.splash.status'] {
    margin-bottom: 0;
  }
}
@media (max-width: 560px) {
  .agy-particles { transform: scale(.65); margin-bottom: -24px }
}
@media (max-width: 360px) {
  .agy-particles { transform: scale(.48) }
}
${SCENE_CSS}
.agy-sp-veil {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 10;
  background: var(--bg, light-dark(#f8fafc, #0b0d14));
  animation: agy-sp-veil-in 0.22s ease-in forwards;
}
.agy-sp-veil.dark {
  background: var(--bg, #0b0d14);
}
.agy-sp-veil.light {
  background: var(--bg, #f8fafc);
}
@keyframes agy-sp-veil-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@media (prefers-reduced-motion: reduce) {
  .agy-tide-column, .agy-particle-sheet, .agy-sp-veil {
    animation: none !important;
  }
  .agy-particle-sheet {
    transform: translate(0px, -${FRAME_HEIGHT * 4}px);
  }
}
`.trim();

const STAGE_PROGRESS: Record<StartupSplashStage, number> = {
  starting: 0.18,
  authenticating: 0.42,
  session: 0.7,
  configuring: 0.9,
  ready: 1,
};

/**
 * Returns normalized progress fraction in `(0, 1]` for a startup stage.
 */
export function getSplashStageProgress(stage: StartupSplashStage): number {
  return STAGE_PROGRESS[stage];
}

/**
 * Formats the localized status text for the active startup loading stage.
 */
export function getSplashStageLabel(opts: {
  stage: StartupSplashStage;
  resuming: boolean;
  modelLabel?: string | null;
  locale: Locale;
}): string {
  switch (opts.stage) {
    case "starting":
      return t(opts.locale, "splash.stage.starting");
    case "authenticating":
      return t(opts.locale, "splash.stage.authenticating");
    case "session":
      return t(
        opts.locale,
        opts.resuming ? "splash.stage.resumingSession" : "splash.stage.creatingSession",
      );
    case "configuring":
      return t(opts.locale, "splash.stage.configuring");
    case "ready": {
      const cleanModel = opts.modelLabel?.trim();
      return cleanModel
        ? t(opts.locale, "splash.stage.readyModel", { model: cleanModel })
        : t(opts.locale, "splash.stage.ready");
    }
  }
}

/**
 * Returns true if the pressed key should skip the startup splash screen.
 */
export function isSplashSkipKey(key: KeyEvent): boolean {
  if (key.ctrl || key.alt || key.meta) return false;
  return key.name === "enter" || key.name === "space" || key.name === "escape" || key.text === " ";
}

/**
 * Determines whether the animated startup splash should open on launch.
 */
export function shouldShowStartupSplash(opts: {
  enabled?: boolean;
  cliForce?: boolean;
  cliDisable?: boolean;
  reduceMotion?: boolean;
  hibernateResume?: boolean;
}): boolean {
  if (opts.cliDisable || opts.reduceMotion || opts.hibernateResume) return false;
  if (opts.cliForce) return true;
  return opts.enabled !== false;
}

export interface SplashBuildContext {
  agentVersion: string;
  appVersion?: string;
  stage: StartupSplashStage;
  resuming: boolean;
  modelLabel?: string | null;
  logoBlobId?: string | null;
  art?: SplashArt | null;
  dark: boolean;
  exiting?: boolean;
  supportsEl: boolean;
  supportsStyles: boolean;
  supportsShimmer: boolean;
  supportsProgress: boolean;
  supportsSpinner: boolean;
  locale?: Locale;
}

// Reuse the static wave nodes across ACP stage updates.
const waveColumns: TspNode[] = Array.from({ length: WAVE_COLUMNS * 2 }, (_, i) => ({
  id: `main.splash.wave.${i}`,
  k: "el",
  p: {
    key: `wave-${i}`,
    tag: "div",
    class: `agy-tide-column agy-wave-${i % WAVE_COLUMNS}${i >= WAVE_COLUMNS ? " agy-tide-front" : ""}`,
  },
}));

function buildParticles(blob: string): TspNode {
  return {
    id: "main.splash.particles",
    k: "el",
    p: { key: "particles", tag: "div", class: "agy-particles" },
    c: [{
      id: "main.splash.sheet",
      k: "el",
      p: { key: "sheet", tag: "div", class: "agy-particle-sheet" },
      c: [{
        id: "main.splash.atlas",
        k: "image",
        p: {
          key: "atlas",
          role: "agy.splash.atlas",
          blob,
          alt: "Antigravity",
          w: FRAME_WIDTH * COLUMNS,
          h: FRAME_HEIGHT * ROWS,
        },
      }],
    }],
  };
}

function buildStaticLockup(ctx: SplashBuildContext, locale: Locale): TspNode {
  const lockupChildren: TspNode[] = [];
  if (ctx.logoBlobId) {
    lockupChildren.push({
      id: "main.splash.lockup.logo",
      k: "image",
      p: {
        key: "logo",
        role: "omp.welcome.logo",
        blob: ctx.logoBlobId,
        alt: "Antigravity",
        w: 128,
        h: 128,
      },
    });
  }

  const markChildren: TspNode[] = [
    {
      id: "main.splash.lockup.mark.wordmark",
      k: "text",
      p: {
        key: "omp.welcome.wordmark",
        role: "omp.welcome.wordmark",
        wrap: "none",
        spans: [{ s: "strong", t: "Antigravity" }],
      },
    },
  ];

  const versionText = formatWelcomeVersion({
    connecting: false,
    agentVersion: ctx.agentVersion,
    appVersion: ctx.appVersion,
    locale,
  });
  if (versionText) {
    markChildren.push({
      id: "main.splash.lockup.mark.version",
      k: "text",
      p: {
        key: "omp.welcome.version",
        role: "omp.welcome.version",
        wrap: "none",
        spans: [{ s: "dim mono", t: versionText }],
      },
    });
  }

  lockupChildren.push({
    id: "main.splash.lockup.mark",
    k: "col",
    p: { key: "mark", role: "omp.welcome.mark" },
    c: markChildren,
  });

  return {
    id: "main.splash.lockup",
    k: "row",
    p: { key: "lockup", role: "omp.welcome.lockup", align: "center", gap: "md" },
    c: lockupChildren,
  };
}

export function buildSplashRegions(ctx: SplashBuildContext): SurfaceRegions {
  const locale = ctx.locale ?? "en";
  const themeClass = ctx.dark ? "dark" : "light";
  const art = ctx.supportsEl && ctx.supportsStyles ? ctx.art : null;
  const splashChildren: TspNode[] = [];
  if (art?.style === "tide") {
    splashChildren.push({
      id: "main.splash.fx",
      k: "el",
      p: { key: "fx", tag: "div", class: `agy-tide ${themeClass}` },
      c: [{
        id: "main.splash.waves",
        k: "el",
        p: { key: "waves", tag: "div", class: "agy-tide-waves" },
        c: waveColumns,
      }],
    });
  } else if (art) {
    splashChildren.push(art.backdrop);
  }
  splashChildren.push(
    { id: "main.splash.top", k: "spacer", p: { key: "top", grow: 1 } },
    !art ? buildStaticLockup(ctx, locale) : art.style === "tide" ? buildParticles(art.atlas) : art.title,
  );

  const stageLabel = getSplashStageLabel({
    stage: ctx.stage,
    resuming: ctx.resuming,
    modelLabel: ctx.modelLabel,
    locale,
  });
  const terminal = art && art.style !== "tide";
  const lineChildren: TspNode[] = [];
  if (ctx.stage === "ready") {
    lineChildren.push(
      {
        id: "main.splash.status.line.icon",
        k: "icon",
        p: { key: "icon", name: "check", tone: "success" },
      },
      {
        id: "main.splash.status.line.text",
        k: "text",
        p: {
          key: "text",
          role: "omp.setup.outro.status",
          wrap: "none",
          spans: [{ s: "success", t: stageLabel }],
        },
      },
    );
  } else if (terminal) {
    lineChildren.push(
      {
        id: "main.splash.status.line.text",
        k: "text",
        p: {
          key: "text",
          role: "omp.setup.outro.status",
          wrap: "none",
          spans: [{ s: "mono strong", t: "> " }, { s: "mono", t: stageLabel }],
        },
      },
      {
        id: "main.splash.status.line.cursor",
        k: "el",
        p: { key: "cursor", tag: "div", class: "agy-cursor" },
      },
    );
  } else {
    if (ctx.supportsSpinner) {
      lineChildren.push({
        id: "main.splash.status.line.spinner",
        k: "spinner",
        p: { key: "spinner", style: "orbit", tone: "accent" },
      });
    }
    if (ctx.supportsShimmer) {
      lineChildren.push({
        id: "main.splash.status.line.shimmer",
        k: "shimmer",
        p: {
          key: "shimmer",
          role: "omp.setup.outro.status",
          text: stageLabel,
          mode: "classic",
        },
      });
    } else {
      lineChildren.push({
        id: "main.splash.status.line.text",
        k: "text",
        p: {
          key: "text",
          role: "omp.setup.outro.status",
          wrap: "none",
          spans: [{ s: "muted", t: stageLabel }],
        },
      });
    }
  }

  const statusChildren: TspNode[] = [];
  statusChildren.push({
    id: "main.splash.status.line",
    k: "row",
    p: { key: "line", align: "center", gap: "xs" },
    c: lineChildren,
  });
  if (terminal) {
    const fraction = getSplashStageProgress(ctx.stage);
    const cells = 20;
    const filled = Math.round(fraction * cells);
    statusChildren.push({
      id: "main.splash.status.progress",
      k: "text",
      p: {
        key: "progress",
        wrap: "none",
        spans: [
          { s: "mono muted", t: "[" },
          { s: "mono strong", t: "#".repeat(filled) },
          { s: "mono muted", t: `${".".repeat(cells - filled)}] ` },
          { s: "mono strong", t: `${Math.round(fraction * 100)}%` },
        ],
      },
    });
  } else if (ctx.supportsProgress) {
    statusChildren.push({
      id: "main.splash.status.progress",
      k: "progress",
      p: {
        key: "progress",
        role: "omp.setup.outro.progress",
        value: getSplashStageProgress(ctx.stage),
      },
    });
  }

  splashChildren.push(
    {
      id: "main.splash.status",
      k: "col",
      p: { key: "status", align: "center", gap: "xs" },
      c: statusChildren,
    },
    {
      id: "main.splash.bottom",
      k: "spacer",
      p: { key: "bottom", grow: 1 },
    },
    {
      id: "main.splash.hint",
      k: "row",
      p: { key: "hint", role: "omp.setup.hint", align: "center", gap: "xs" },
      c: [
        {
          id: "main.splash.hint.pre",
          k: "text",
          p: {
            key: "pre",
            wrap: "none",
            spans: [{ s: "muted", t: t(locale, "splash.hint.pre") }],
          },
        },
        {
          id: "main.splash.hint.key",
          k: "kbd",
          p: { key: "key", keys: ["enter"] },
        },
        {
          id: "main.splash.hint.post",
          k: "text",
          p: {
            key: "post",
            wrap: "none",
            spans: [{ s: "muted", t: t(locale, "splash.hint.post") }],
          },
        },
      ],
    },
  );

  if (ctx.exiting && art) {
    splashChildren.push({
      id: "main.splash.veil",
      k: "el",
      p: { key: "veil", tag: "div", class: `agy-sp-veil ${themeClass}` },
    });
  }

  return {
    main: {
      id: "main",
      k: "col",
      c: [
        {
          id: "main.splash",
          k: "col",
          p: {
            key: "splash",
            role: "omp.setup.splash",
            grow: 1,
            align: "center",
            actions: { click: "skip" },
          },
          c: splashChildren,
        },
      ],
    },
  };
}
