import type { TspClient } from "../../tsp/client.ts";
import type { TspNode } from "../../tsp/types.ts";
import tide from "../splash-atlas.png.base64.txt" with { type: "text" };
import gate from "./gate.png.base64.txt" with { type: "text" };
import gateFx from "./gate-fx.png.base64.txt" with { type: "text" };
import orbit from "./orbit.png.base64.txt" with { type: "text" };
import orbitFx from "./orbit-fx.png.base64.txt" with { type: "text" };
import terrain from "./terrain.png.base64.txt" with { type: "text" };
import terrainFx from "./terrain-fx.png.base64.txt" with { type: "text" };
import title from "./title.png.base64.txt" with { type: "text" };

const scenes = {
  orbit: { background: orbit, foreground: orbitFx },
  gate: { background: gate, foreground: gateFx },
  terrain: { background: terrain, foreground: terrainFx },
};

export type SplashStyle = "tide" | keyof typeof scenes;

export function normalizeSplashStyle(value: unknown): SplashStyle {
  return value === "orbit" || value === "gate" || value === "terrain" ? value : "tide";
}

export type SplashArt =
  | { style: "tide"; atlas: string }
  | { style: keyof typeof scenes; backdrop: TspNode; title: TspNode };

// Upload only the selected art once. Stage updates reuse these nodes; Tern owns the timeline.
export function prepareSplashArt(tsp: Pick<TspClient, "sendBlob">, style: SplashStyle): SplashArt {
  if (style === "tide") {
    return { style, atlas: tsp.sendBlob("image/png", Buffer.from(tide, "base64")) };
  }
  const { background, foreground } = scenes[style];
  function layer(key: "sky" | "fx" | "title", data: string): TspNode {
    const isTitle = key === "title";
    return {
      id: `main.splash.scene.${key}`,
      k: "image",
      p: {
        key,
        role: `agy.splash.${key}`,
        blob: tsp.sendBlob("image/png", Buffer.from(data, "base64")),
        alt: isTitle ? "Antigravity" : "",
        w: isTitle ? 368 : 1600,
        h: isTitle ? 48 : 1000,
      },
    };
  }
  return {
    style,
    backdrop: {
      id: "main.splash.fx",
      k: "el",
      p: { key: "fx", tag: "div", class: `agy-scene agy-${style}` },
      c: [layer("sky", background), layer("fx", foreground)],
    },
    title: layer("title", title),
  };
}

export const SCENE_CSS = `
.agy-scene {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  background: #050817;
}
.agy-scene [data-role='agy.splash.sky'], .agy-scene [data-role='agy.splash.fx'] {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
}
.agy-scene .sf-img-frame {
  width: 100%;
  height: 100%;
  max-height: none;
  object-fit: cover;
}
.agy-scene .sf-image, [data-role='agy.splash.title'] {
  border: none;
  border-radius: 0;
  background: transparent;
  pointer-events: none;
}
.agy-scene .sf-img-over, [data-role='agy.splash.title'] .sf-img-over { display: none }
.agy-orbit [data-role='agy.splash.sky'] {
  animation: agy-rise 5s ease-out infinite alternate;
}
.agy-orbit [data-role='agy.splash.fx'] {
  animation: agy-orbits 7s ease-out infinite alternate;
}
@keyframes agy-rise {
  from { transform: translateY(7%) scale(1.16) }
  to { transform: translateY(-2%) scale(1.05) }
}
@keyframes agy-orbits {
  from { transform: rotate(-11deg) scale(1.19) }
  to { transform: rotate(13deg) scale(1.32) }
}
.agy-gate [data-role='agy.splash.sky'] {
  animation: agy-dolly 3.6s ease-out infinite alternate;
}
.agy-gate [data-role='agy.splash.fx'] {
  animation: agy-warp 1.8s linear infinite;
}
@keyframes agy-dolly {
  from { transform: scale(1) }
  to { transform: scale(1.32) }
}
@keyframes agy-warp {
  0% { transform: scale(1); opacity: 0 }
  14% { transform: scale(1.08); opacity: 1 }
  66% { transform: scale(1.55); opacity: 1 }
  100% { transform: scale(2.25); opacity: 0 }
}
.agy-terrain [data-role='agy.splash.sky'] {
  animation: agy-fly 4.5s ease-out infinite alternate;
}
.agy-terrain [data-role='agy.splash.fx'] {
  animation: agy-rain 3.8s linear infinite;
}
@keyframes agy-fly {
  from { transform: scale(1.03) translateY(-1%) }
  to { transform: scale(1.24) translateY(5%) }
}
@keyframes agy-rain {
  0% { transform: translateY(-19%); opacity: 0 }
  15% { transform: translateY(-12%); opacity: 1 }
  80% { transform: translateY(18%); opacity: 1 }
  100% { transform: translateY(27%); opacity: 0 }
}
[data-role='agy.splash.title'] {
  width: 368px;
  height: 48px;
  animation: agy-arrive .42s steps(6) both;
}
@keyframes agy-arrive {
  from { transform: translateY(8px); opacity: .25 }
  to { transform: translateY(0); opacity: 1 }
}
[data-role='omp.setup.splash'] .agy-scene ~ [data-id='main.splash.status'] {
  margin-bottom: 0;
  margin-top: 12px;
}
.agy-scene ~ [data-id='main.splash.status'], .agy-scene ~ [data-id='main.splash.hint'] {
  background: #04070dba;
  padding: 5px 12px;
  color: #d9e5ff;
}
.agy-scene ~ [data-id='main.splash.hint'] * { color: #c1cce4 }
.agy-scene ~ [data-id='main.splash.status'] [data-role='omp.setup.outro.status'] {
  margin: 0;
}
.agy-scene ~ [data-id='main.splash.status'] .sf-t-mono {
  font-family: monospace;
  color: #d9e5ff;
}
.agy-scene ~ [data-id='main.splash.status'] .sf-t-muted { color: #9aaabb }
.agy-scene ~ [data-id='main.splash.status'] .sf-t-success { color: #87f6c9 }
.agy-orbit ~ [data-id='main.splash.status'] .sf-t-strong { color: #61eaff }
.agy-gate ~ [data-id='main.splash.status'] .sf-t-strong { color: #ffab58 }
.agy-terrain ~ [data-id='main.splash.status'] .sf-t-strong { color: #f587ff }
.agy-cursor {
  width: 7px;
  height: 13px;
  background: #d9e5ff;
  animation: agy-blink 1s steps(1) infinite;
}
@keyframes agy-blink {
  0%, 100% { opacity: 1 }
  55% { opacity: 0 }
}
@media (max-width: 680px) {
  [data-role='agy.splash.title'] { max-width: 253px; max-height: 33px }
}
@media (max-height: 460px) {
  [data-role='agy.splash.title'] { max-width: 253px; max-height: 33px }
}
@media (prefers-reduced-motion: reduce) {
  .agy-scene [data-role='agy.splash.sky'], .agy-scene [data-role='agy.splash.fx'],
  [data-role='agy.splash.title'], .agy-cursor { animation: none !important }
}
`;
