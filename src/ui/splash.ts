import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent, SurfaceRegions, TspNode } from "../tsp/types.ts";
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

export const ANTIGRAVITY_SPLASH_LOGO_SVG = `<svg width="128" height="128" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
<defs>
<linearGradient id="agyGrad" x1="0" y1="0" x2="16" y2="16" gradientUnits="userSpaceOnUse">
<stop offset="0%" stop-color="#60A5FA"/>
<stop offset="50%" stop-color="#8B5CF6"/>
<stop offset="100%" stop-color="#22D3EE"/>
</linearGradient>
</defs>
<path d="M14.1452 14.6818C14.9937 15.3182 16.2664 14.894 15.0997 13.7273C11.5998 10.3333 12.3421 1 7.99366 1C3.64518 1 4.3876 10.3333 0.887603 13.7273C-0.385123 15 0.993664 15.3182 1.84215 14.6818C5.13002 12.4545 4.9179 8.5303 7.99366 8.5303C11.0694 8.5303 10.8573 12.4545 14.1452 14.6818Z" fill="url(#agyGrad)"/>
</svg>
`;

export const AGY_SPLASH_SURFACE_CSS = `
[data-role='omp.setup.splash'] {
  position: relative;
  overflow: hidden;
}
[data-role='omp.setup.splash'] > :not(.agy-sp-fx):not(.agy-sp-veil) {
  position: relative;
  z-index: 2;
}
.agy-sp-fx {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 0;
}
.agy-sp-stars,
.agy-sp-stars2 {
  position: absolute;
  inset: 0;
  background-repeat: repeat;
}
.agy-sp-fx.dark .agy-sp-stars {
  background-image:
    radial-gradient(circle 1.5px at 22px 34px, rgb(255 255 255 / 72%) 42%, transparent),
    radial-gradient(circle 1.2px at 96px 118px, rgb(147 197 253 / 68%) 42%, transparent),
    radial-gradient(circle 1.5px at 158px 54px, rgb(255 255 255 / 60%) 42%, transparent),
    radial-gradient(circle 1.8px at 64px 176px, rgb(196 181 253 / 66%) 42%, transparent),
    radial-gradient(circle 1.2px at 190px 186px, rgb(103 232 249 / 64%) 42%, transparent);
  background-size: 220px 220px;
  opacity: 0.72;
  animation: agy-sp-drift-a 22s linear infinite;
}
.agy-sp-fx.dark .agy-sp-stars2 {
  background-image:
    radial-gradient(circle 1.2px at 36px 26px, rgb(224 242 254 / 52%) 42%, transparent),
    radial-gradient(circle 1.4px at 104px 86px, rgb(196 181 253 / 48%) 42%, transparent),
    radial-gradient(circle 1px at 78px 128px, rgb(255 255 255 / 45%) 42%, transparent);
  background-size: 140px 140px;
  opacity: 0.48;
  animation: agy-sp-drift-b 14s linear infinite;
}
.agy-sp-fx.light .agy-sp-stars {
  background-image:
    radial-gradient(circle 1.5px at 22px 34px, rgb(59 130 246 / 28%) 42%, transparent),
    radial-gradient(circle 1.2px at 96px 118px, rgb(139 92 246 / 26%) 42%, transparent),
    radial-gradient(circle 1.5px at 158px 54px, rgb(8 145 178 / 24%) 42%, transparent),
    radial-gradient(circle 1.8px at 64px 176px, rgb(99 102 241 / 25%) 42%, transparent),
    radial-gradient(circle 1.2px at 190px 186px, rgb(14 165 233 / 24%) 42%, transparent);
  background-size: 220px 220px;
  opacity: 0.78;
  animation: agy-sp-drift-a 22s linear infinite;
}
.agy-sp-fx.light .agy-sp-stars2 {
  background-image:
    radial-gradient(circle 1.2px at 36px 26px, rgb(59 130 246 / 20%) 42%, transparent),
    radial-gradient(circle 1.4px at 104px 86px, rgb(139 92 246 / 18%) 42%, transparent),
    radial-gradient(circle 1px at 78px 128px, rgb(6 182 212 / 18%) 42%, transparent);
  background-size: 140px 140px;
  opacity: 0.56;
  animation: agy-sp-drift-b 14s linear infinite;
}
@keyframes agy-sp-drift-a {
  from {
    background-position: 0 0;
  }
  to {
    background-position: -220px -220px;
  }
}
@keyframes agy-sp-drift-b {
  from {
    background-position: 0 0;
  }
  to {
    background-position: 140px -140px;
  }
}
.agy-sp-aura {
  position: absolute;
  left: 50%;
  top: 44%;
  width: min(640px, 92vw);
  height: min(440px, 76vh);
  transform: translate(-50%, -50%);
  border-radius: 50%;
  background: radial-gradient(
    ellipse at 50% 50%,
    rgb(96 165 250 / 22%) 0%,
    rgb(139 92 246 / 18%) 38%,
    rgb(34 211 238 / 10%) 56%,
    transparent 70%
  );
  animation: agy-sp-breathe 3.6s ease-in-out infinite;
}
.agy-sp-fx.light .agy-sp-aura {
  background: radial-gradient(
    ellipse at 50% 50%,
    rgb(59 130 246 / 14%) 0%,
    rgb(139 92 246 / 12%) 38%,
    rgb(6 182 212 / 8%) 56%,
    transparent 70%
  );
}
.agy-sp-fx.ready .agy-sp-aura {
  background: radial-gradient(
    ellipse at 50% 50%,
    rgb(34 211 238 / 28%) 0%,
    rgb(96 165 250 / 22%) 38%,
    rgb(139 92 246 / 14%) 58%,
    transparent 70%
  );
}
@keyframes agy-sp-breathe {
  0%,
  100% {
    transform: translate(-50%, -50%) scale(0.95);
    opacity: 0.78;
  }
  50% {
    transform: translate(-50%, -50%) scale(1.06);
    opacity: 1;
  }
}
.agy-sp-orbit,
.agy-sp-orbit2 {
  position: absolute;
  left: 50%;
  top: 44%;
  transform: translate(-50%, -50%);
  border-radius: 50%;
  mask-image: radial-gradient(circle closest-side, transparent 96%, #000 97%);
  -webkit-mask-image: radial-gradient(circle closest-side, transparent 96%, #000 97%);
}
.agy-sp-orbit {
  width: 290px;
  height: 290px;
  background: conic-gradient(
    from 0deg,
    transparent 0deg,
    rgb(96 165 250 / 42%) 55deg,
    rgb(34 211 238 / 36%) 115deg,
    transparent 180deg,
    rgb(139 92 246 / 34%) 255deg,
    transparent 360deg
  );
  animation: agy-sp-spin 14s linear infinite;
}
.agy-sp-orbit2 {
  width: 380px;
  height: 380px;
  opacity: 0.6;
  background: conic-gradient(
    from 140deg,
    transparent 0deg,
    rgb(139 92 246 / 32%) 60deg,
    rgb(34 211 238 / 24%) 130deg,
    transparent 210deg,
    rgb(96 165 250 / 28%) 290deg,
    transparent 360deg
  );
  animation: agy-sp-spin 22s linear infinite reverse;
}
.agy-sp-fx.light .agy-sp-orbit {
  opacity: 0.68;
}
.agy-sp-fx.light .agy-sp-orbit2 {
  opacity: 0.45;
}
@keyframes agy-sp-spin {
  from {
    transform: translate(-50%, -50%) rotate(0deg);
  }
  to {
    transform: translate(-50%, -50%) rotate(360deg);
  }
}
.agy-sp-beam {
  width: min(240px, 60vw);
  height: 2px;
  border-radius: 999px;
  margin-bottom: 6px;
  background: linear-gradient(90deg, #60a5fa, #8b5cf6, #22d3ee, #60a5fa);
  background-size: 240% 100%;
  animation: agy-sp-shimmer 2.4s linear infinite;
  opacity: 0.9;
}
@keyframes agy-sp-shimmer {
  from {
    background-position: 0% 0%;
  }
  to {
    background-position: 240% 0%;
  }
}
[data-role='omp.setup.splash'] [data-role='omp.welcome.logo'] {
  filter: drop-shadow(0 0 18px rgb(96 165 250 / 34%)) drop-shadow(0 0 36px rgb(139 92 246 / 22%));
  animation:
    agy-sp-logo-in 0.65s cubic-bezier(0.16, 1, 0.3, 1) both,
    agy-sp-float 3.4s ease-in-out 0.65s infinite;
}
[data-role='omp.setup.splash'] [data-role='omp.welcome.wordmark'] {
  letter-spacing: -0.02em;
  animation: agy-sp-wordmark-in 0.6s cubic-bezier(0.16, 1, 0.3, 1) 0.1s both;
}
[data-role='omp.setup.splash'] [data-role='omp.welcome.version'] {
  animation: agy-sp-fade-up 0.55s ease-out 0.2s both;
}
[data-role='omp.setup.splash'] [data-id='main.splash.status'] {
  margin-top: 20px;
  animation: agy-sp-fade-up 0.55s ease-out 0.28s both;
}
[data-role='omp.setup.splash'] [data-role='omp.setup.outro.progress'] {
  width: min(260px, 68vw);
}
[data-role='omp.setup.splash'] [data-role='omp.setup.hint'] {
  opacity: 0.72;
  animation: agy-sp-fade-up 0.55s ease-out 0.38s both;
}
@keyframes agy-sp-logo-in {
  from {
    opacity: 0;
    transform: translateY(18px) scale(0.84);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
@keyframes agy-sp-float {
  0%,
  100% {
    transform: translateY(0);
  }
  50% {
    transform: translateY(-6px);
  }
}
@keyframes agy-sp-wordmark-in {
  from {
    opacity: 0;
    transform: translateY(10px);
    letter-spacing: 0.08em;
  }
  to {
    opacity: 1;
    transform: translateY(0);
    letter-spacing: -0.02em;
  }
}
@keyframes agy-sp-fade-up {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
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
  .agy-sp-stars,
  .agy-sp-stars2,
  .agy-sp-aura,
  .agy-sp-orbit,
  .agy-sp-orbit2,
  .agy-sp-beam,
  [data-role='omp.setup.splash'] [data-role='omp.welcome.logo'],
  [data-role='omp.setup.splash'] [data-role='omp.welcome.wordmark'],
  [data-role='omp.setup.splash'] [data-role='omp.welcome.version'],
  [data-role='omp.setup.splash'] [data-id='main.splash.status'],
  [data-role='omp.setup.splash'] [data-role='omp.setup.hint'],
  .agy-sp-veil {
    animation: none !important;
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
}): boolean {
  if (opts.cliDisable || opts.reduceMotion) return false;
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
  dark: boolean;
  exiting?: boolean;
  supportsEl: boolean;
  supportsStyles: boolean;
  supportsShimmer: boolean;
  supportsProgress: boolean;
  supportsSpinner: boolean;
  locale?: Locale;
}

/**
 * Builds the OMP-parity `omp.setup.splash` TSP region tree for the fullscreen startup screen.
 */
export function buildSplashRegions(ctx: SplashBuildContext): SurfaceRegions {
  const locale = ctx.locale ?? "en";
  const themeClass = ctx.dark ? "dark" : "light";
  const useCosmos = ctx.supportsEl && ctx.supportsStyles;
  const splashChildren: TspNode[] = [];

  if (useCosmos) {
    const fxClasses = ["agy-sp-fx", themeClass];
    if (ctx.stage === "ready") fxClasses.push("ready");
    if (ctx.exiting) fxClasses.push("exiting");
    splashChildren.push({
      id: "main.splash.fx",
      k: "el",
      p: { key: "fx", tag: "div", class: fxClasses.join(" ") },
      c: [
        { id: "main.splash.fx.stars", k: "el", p: { key: "stars", tag: "div", class: "agy-sp-stars" } },
        { id: "main.splash.fx.stars2", k: "el", p: { key: "stars2", tag: "div", class: "agy-sp-stars2" } },
        { id: "main.splash.fx.aura", k: "el", p: { key: "aura", tag: "div", class: "agy-sp-aura" } },
        { id: "main.splash.fx.orbit", k: "el", p: { key: "orbit", tag: "div", class: "agy-sp-orbit" } },
        { id: "main.splash.fx.orbit2", k: "el", p: { key: "orbit2", tag: "div", class: "agy-sp-orbit2" } },
      ],
    });
  }

  splashChildren.push({
    id: "main.splash.top",
    k: "spacer",
    p: { key: "top", grow: 1 },
  });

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

  splashChildren.push({
    id: "main.splash.lockup",
    k: "row",
    p: { key: "lockup", role: "omp.welcome.lockup", align: "center", gap: "md" },
    c: lockupChildren,
  });

  const stageLabel = getSplashStageLabel({
    stage: ctx.stage,
    resuming: ctx.resuming,
    modelLabel: ctx.modelLabel,
    locale,
  });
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
  if (useCosmos) {
    statusChildren.push({
      id: "main.splash.status.beam",
      k: "el",
      p: { key: "beam", tag: "div", class: "agy-sp-beam" },
    });
  }
  statusChildren.push({
    id: "main.splash.status.line",
    k: "row",
    p: { key: "line", align: "center", gap: "xs" },
    c: lineChildren,
  });
  if (ctx.supportsProgress) {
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

  if (ctx.exiting && useCosmos) {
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
