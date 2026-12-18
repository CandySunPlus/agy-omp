import type { GitFileDiff } from "../git/client.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { mediaFormat } from "./media.ts";

export function gitMediaBody(diff: GitFileDiff, locale: Locale, native?: boolean): TspNode | undefined {
  if (diff.previewBlocked) return {
    id: "layer.git.blocked", k: "notice", p: { tone: "warning", title: t(locale, "git.blocked") },
  };
  const media = diff.media;
  if (!media) return;
  const sides = (["before", "after"] as const).map(side => {
    const ref = media[side];
    const origin = ref?.rev === ":0" ? t(locale, "git.index") : ref?.rev ?? t(locale, "git.disk");
    const label = t(locale, side === "before" ? "git.before" : "git.after");
    const facts = ref ? `${origin} · ${ref.bytes === undefined ? t(locale, "git.unavailable") : `${ref.bytes} B`}`
      : t(locale, side === "before" ? "git.notCreated" : "git.deleted");
    return { side, ref, label, facts };
  });
  if (!native) return {
    id: "layer.git.asset", k: "col", p: { role: "omp.app.git.state", gap: "sm" },
    c: [
      { id: "layer.git.asset.title", k: "text", p: { spans: [{ s: "strong", t: t(locale, "git.binaryMedia") }] } },
      { id: "layer.git.asset.facts", k: "kv", p: {
        layout: "grid", items: sides.map(({ label, facts, ref }) => ({ k: label, v: ref ? `${facts} · ${ref.path}` : facts })),
      } },
    ],
  };
  return {
    id: "layer.git.compare", k: "row", p: { key: "compare", gap: "sm", align: "stretch", grow: 1, role: "omp.app.git.compare" },
    c: sides.map(({ side, ref, label, facts }) => {
      const id = `layer.git.compare.${side}`;
      const rev = ref?.rev;
      return {
        id, k: "col", p: { key: side, grow: 1, basis: 0, gap: "xs", role: "omp.app.git.media-side" },
        c: [
          { id: `${id}.head`, k: "text", p: { role: "omp.app.git.media-head", truncate: "end", spans: [{ s: "strong", t: label }, ...(ref ? [{ s: "muted", t: ` · ${facts}` }] : [])] } },
          ...(ref && ref.bytes !== undefined && mediaFormat(ref.path) ? [{
            id: `${id}.${Bun.hash(ref.path).toString(36)}.${rev ?? "disk"}`, k: "media",
            p: { path: ref.path, ...(rev ? { rev } : {}), link: "git-compare", role: "omp.app.git.media", grow: 1 },
          }] : [{
            id: `${id}.fallback`, k: "text", p: { role: "omp.app.git.media-none", spans: [{ s: "muted", t: ref?.path ?? facts }], truncate: "middle" },
          }]),
        ],
      };
    }),
  };
}
