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
  return {
    id: "layer.git.compare", k: "row", p: { key: "compare", gap: "sm", grow: 1 },
    c: (["before", "after"] as const).map(side => {
      const ref = media[side];
      const id = `layer.git.compare.${side}`;
      const rev = ref?.rev;
      const origin = rev === ":0" ? t(locale, "git.index") : rev ?? t(locale, "git.disk");
      const label = t(locale, side === "before" ? "git.before" : "git.after");
      const facts = ref ? `${origin} · ${ref.bytes === undefined ? t(locale, "git.unavailable") : `${ref.bytes} B`}` : t(locale, "git.absent");
      return {
        id, k: "col", p: { key: side, grow: 1, basis: 0, gap: "xs", role: "omp.app.git.media-side" },
        c: [
          { id: `${id}.head`, k: "text", p: { role: "omp.app.git.media-head", spans: [{ s: "strong", t: label }, { s: "muted", t: ` · ${facts}` }] } },
          ...(ref && native && ref.bytes !== undefined && mediaFormat(ref.path) ? [{
            id: `${id}.${Bun.hash(ref.path).toString(36)}.${rev ?? "disk"}`, k: "media",
            p: { path: ref.path, ...(rev ? { rev } : {}), link: "git-compare", role: "omp.app.git.media", grow: 1 },
          }] : ref ? [{
            id: `${id}.fallback`, k: "text", p: { role: "omp.app.git.media-none", text: ref.path, truncate: "middle" },
          }] : []),
        ],
      };
    }),
  };
}
