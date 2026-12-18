import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { AcpContentBlock, AcpToolCallContent } from "../acp/types.ts";
import { getImageDimensions, sniffImageMime } from "../editor/clipboard.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { extractToolExitCode } from "./activity.ts";
import type { ToolBlock, TranscriptContext, TranscriptItem } from "./transcript.ts";

export interface MediaBlock {
  kind: "image" | "audio" | "resource" | "terminal";
  name?: string;
  mime?: string;
  uri?: string;
  text?: string;
  blob?: string;
  size?: { width: number; height: number };
  /** Canonical workspace-relative image path, only from a successful local read. */
  path?: string;
  /** Number of non-media tool parts preceding this block. */
  after?: number;
}

interface BlobHost {
  hasKind(kind: string): boolean;
  sendBlob(mime: string, data: Uint8Array): string;
}

const BLOB_LIMIT = 16 * 1024 * 1024;
const SVG_LIMIT = 256 * 1024;

function label(value?: string): string | undefined {
  return value && !/^\s*data:/i.test(value) ? value.slice(0, 1024) : undefined;
}

/** Consume base64 once, never retain it in the transcript or put it in a frame. */
export function captureMedia(block: AcpContentBlock, host: BlobHost): MediaBlock | undefined {
  if (block.type === "text") return;
  const resource = block.resource;
  const mime = label(resource?.mimeType ?? block.mimeType)?.toLowerCase();
  const uri = label(resource?.uri ?? block.uri);
  const name = label(block.name);
  if (resource?.text !== undefined) return { kind: "resource", name, uri, mime, text: resource.text };
  if (block.type === "audio" || mime?.startsWith("audio/")) return { kind: "audio", name, uri, mime };
  const data = resource?.blob ?? block.data;
  if (block.type !== "image" && !(data && mime?.startsWith("image/"))) {
    return { kind: "resource", name, uri, mime };
  }
  const image: MediaBlock = { kind: "image", name, uri, mime };
  const limit = mime === "image/svg+xml" ? SVG_LIMIT : BLOB_LIMIT;
  if (!data || data.length > Math.ceil(limit / 3) * 4 || !host.hasKind("image")) return image;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > limit) return image;
  const type = sniffImageMime(bytes) ?? (mime === "image/svg+xml" ? mime : undefined);
  if (!type || type === "image/bmp") return image;
  image.mime = type;
  image.size = getImageDimensions(bytes, type);
  if (image.size && Math.max(image.size.width, image.size.height) > 4096) return image;
  image.blob = host.sendBlob(type, bytes);
  return image;
}

function outside(path: string): boolean {
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
}

// Replayed reads can report only a binary-file notice. Let Tern resolve the
// picture, never a URL, arbitrary resource URI, or a link outside the project.
function workspaceImage(tool: ToolBlock, cwd: string): string | undefined {
  if (tool.status !== "completed" || tool.pendingApproval || tool.approved === "denied" || extractToolExitCode(tool)) return;
  if (tool.kind !== "read" && !(tool.kind === "other" && /^(read|read_file|view_file)$/i.test(tool.name))) return;
  const out = tool.rawOutput;
  if (out && typeof out === "object" && (("isError" in out && out.isError) || ("error" in out && out.error))) return;
  const file = tool.locations[0]?.path;
  if (!file || tool.locations.length !== 1 || !/\.(png|jpe?g|gif|webp|svg)$/i.test(file)) return;
  const absolute = resolve(cwd, file);
  if (outside(relative(cwd, absolute))) return;
  try {
    const target = realpathSync(absolute);
    const path = relative(realpathSync(cwd), target);
    if (outside(path) || !/\.(png|jpe?g|gif|webp|svg)$/i.test(path) || /[%\\\x00-\x1f]/.test(path)) return;
    const stat = statSync(target);
    if (!stat.isFile() || stat.size > (/\.svg$/i.test(path) ? SVG_LIMIT : BLOB_LIMIT)) return;
    return path;
  } catch {
    // Deleted or inaccessible since the original read: keep the tool's text.
    return;
  }
}

/** ACP content replaces the previous snapshot; a status-only update preserves it. */
export function updateToolMedia(tool: ToolBlock, content: AcpToolCallContent[] | null | undefined, cwd: string, host: BlobHost): void {
  if (content) {
    tool.media = undefined;
    let rest: AcpToolCallContent[] | undefined;
    for (let i = 0; i < content.length; i++) {
      const part = content[i]!;
      const media: MediaBlock | undefined = part.type === "terminal"
        ? { kind: "terminal", name: label(part.terminalId) }
        : part.type === "content" ? captureMedia(part.content, host) : undefined;
      if (!media) {
        rest?.push(part);
        continue;
      }
      rest ??= content.slice(0, i);
      media.after = rest.length;
      (tool.media ??= []).push(media);
    }
    tool.content = rest ?? content;
  }
  // A path-only preview is derived from status and locations. Recompute it
  // when either changes, without discarding authoritative ACP content.
  if (tool.media?.[0]?.path && !tool.media[0].blob) tool.media = undefined;
  const image = tool.media?.length === 1 && tool.media[0]?.kind === "image" ? tool.media[0] : undefined;
  if (tool.media && !image) return;
  if (!image && tool.content.length && !tool.content.some(part =>
    part.type === "content" && part.content.type === "text" &&
    /^Showing binary file of type image\//i.test(part.content.text ?? "")
  )) return;
  const path = workspaceImage(tool, cwd);
  if (image?.blob) {
    image.path = path;
    if (path) image.name ??= basename(path);
  } else if (path) {
    tool.media = [{ kind: "image", name: basename(path), path, after: image?.after }];
  }
}

export function mediaText(media: MediaBlock, locale: Locale): string {
  const title = t(locale, `transcript.media.${media.kind}`);
  const description = [media.path ?? media.name, media.mime, media.uri].filter(Boolean).join(" · ");
  const heading = description ? `${title}: ${description}` : title;
  return media.text ? `${heading}\n${media.text}` : heading;
}

function preview(media: MediaBlock, id: string, ctx: TranscriptContext, locale: Locale, thumbnail: boolean): TspNode {
  const title = mediaText(media, locale);
  if (media.blob && ctx.supportsImageKind !== false) {
    const image = {
      blob: media.blob, alt: media.name || title, title,
      ...(media.size ? { w: media.size.width, h: media.size.height } : {}),
    };
    return {
      id, k: "image",
      p: thumbnail ? {
        ...image, role: "omp.reads.image", max: { w: "24ch", h: "8lines" },
        hovercard: { k: "image", p: { ...image, role: "omp.reads.peek", max: { w: "64ch", h: "24lines" } } },
      } : image,
      ...(thumbnail && media.name ? {
        c: [{ id: `${id}.name`, k: "text", p: { spans: [{ t: media.name }], truncate: "middle" } }],
      } : {}),
    };
  }
  if (media.path && ctx.supportsMdKind !== false) {
    const src = `./${media.path.split(sep).map(encodeURIComponent).join("/")}`;
    const alt = t(locale, "transcript.media.image");
    return {
      id, k: "md",
      p: {
        cwd: ctx.cwd, title, text: `<img src="${src}" width="160" height="128" alt="${alt}">`,
        hovercard: { k: "md", p: { cwd: ctx.cwd, text: `<img src="${src}" width="560" alt="${alt}">` } },
      },
    };
  }
  if (media.text !== undefined) return { id, k: "code", p: { text: title, numbers: false } };
  const href = media.uri && /^https?:\/\/[^\s]+$/i.test(media.uri) ? media.uri : undefined;
  return { id, k: "text", p: { spans: [{ t: title, ...(href ? { href } : {}) }] } };
}

export function assistantMediaNode(item: Extract<TranscriptItem, { kind: "media" }>, ctx: TranscriptContext, locale: Locale): TspNode {
  const node = preview(item.data, `main.${item.id}`, ctx, locale, false);
  node.p = { ...node.p, key: item.id, role: "omp.reply.media", chatPart: "reply" };
  return node;
}

/** Keep sibling images together: Tern's built-in lightbox steps through them. */
export function toolGallery(ctx: TranscriptContext, start: number, count: number, seen: Set<string>, locale: Locale): TspNode | undefined {
  const nodes: TspNode[] = [];
  const key = `gallery:${ctx.items[start]!.id}`;
  const id = `main.${key}`;
  for (let i = start; i < start + count; i++) {
    const item = ctx.items[i]!;
    if (item.kind !== "tool" || !item.data.media) continue;
    for (const media of item.data.media) {
      const identity = media.path ?? media.blob;
      if (identity && seen.has(identity)) continue;
      if (identity) seen.add(identity);
      nodes.push(preview(media, `${id}.${nodes.length}`, ctx, locale, true));
    }
  }
  if (!nodes.length) return;
  const row: TspNode = { id: `${id}.images`, k: "row", p: { role: "omp.reads.images", wrap: true, gap: "sm" }, c: nodes };
  const section = ctx.supportsSectionKind !== false;
  return {
    id, k: section ? "section" : "col",
    p: {
      key, role: "omp.reads", chatPart: "note",
      ...(section ? { head: t(locale, "transcript.media.gallery", { count: nodes.length }), collapsible: true } : {}),
    },
    c: [row],
  };
}
