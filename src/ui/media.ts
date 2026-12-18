import { statSync } from "node:fs";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AcpContentBlock, AcpToolCallContent } from "../acp/types.ts";
import { getImageDimensions, sniffImageMime } from "../editor/clipboard.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { extractToolExitCode } from "./activity.ts";
import { canonicalPath } from "./review-path.ts";
import { isWebTool, mcpCall, readHeader, readLocation, record } from "./tool-input.ts";
import type { ToolBlock, TranscriptContext, TranscriptItem } from "./transcript.ts";

export interface MediaBlock {
  kind: "image" | "audio" | "resource" | "terminal";
  name?: string;
  mime?: string;
  uri?: string;
  text?: string;
  blob?: string;
  size?: { width: number; height: number };
  /** Canonical workspace-relative file; never a URI or a display name. */
  path?: string;
  /** Synthetic preview, replaced when a tool's status or locations change. */
  derived?: boolean;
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
export function captureMedia(block: AcpContentBlock, host: BlobHost, cwd?: string): MediaBlock | undefined {
  if (block.type === "text") return;
  const resource = block.resource;
  const mime = label(resource?.mimeType ?? block.mimeType)?.split(";", 1)[0]?.trim().toLowerCase();
  const address = resource?.uri ?? block.uri;
  const uri = address && address.length <= 1024 ? label(address) : undefined;
  const name = label(block.name);
  if (resource?.text !== undefined) return { kind: "resource", name, uri, mime, text: resource.text };
  const data = resource?.blob ?? block.data;
  const kind = block.type === "audio" || block.type === "image" ? block.type
    : mime?.startsWith("audio/") ? "audio" : data && mime?.startsWith("image/") ? "image" : "resource";
  const image: MediaBlock = { kind, name, uri, mime };
  if (cwd && uri && host.hasKind("media")) image.path = resourcePath(image, cwd);
  if (kind !== "image") return image;
  const limit = mime === "image/svg+xml" ? SVG_LIMIT : BLOB_LIMIT;
  if (!data || data.length > Math.ceil(limit / 3) * 4 || !host.hasKind("image")) return image;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length || bytes.length > limit) return image;
  const type = sniffImageMime(bytes) ?? (mime === "image/svg+xml" ? mime : undefined);
  if (!type || type === "image/bmp" || (mime && mime !== type && mime !== "application/octet-stream")) return image;
  image.mime = type;
  image.size = getImageDimensions(bytes, type);
  if (image.size && Math.max(image.size.width, image.size.height) > 4096) return image;
  image.blob = host.sendBlob(type, bytes);
  return image;
}

function outside(path: string): boolean {
  return isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`);
}

// OMP tools/tern-media.ts mirrors Tern's viewer. Only the model subset below
// accepts a second .gz suffix. Sidecars are not independently viewable.
const formats: Record<string, string> = {
  png: "image/png", apng: "image/apng image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  jpe: "image/jpeg", jfif: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  pdf: "application/pdf", mp4: "video/mp4", m4v: "video/mp4 video/x-m4v", mov: "video/quicktime",
  webm: "video/webm audio/webm", mp3: "audio/mpeg audio/mp3", m4a: "audio/mp4 audio/x-m4a",
  wav: "audio/wav audio/x-wav audio/wave audio/vnd.wave", aac: "audio/aac audio/x-aac",
  flac: "audio/flac audio/x-flac", ogg: "audio/ogg application/ogg", oga: "audio/ogg",
  opus: "audio/opus audio/ogg", obj: "model/obj", ply: "model/ply", wrl: "model/vrml",
  vrml: "model/vrml", x3dv: "model/x3d+vrml", stl: "model/stl application/sla",
  gltf: "model/gltf+json", glb: "model/gltf-binary", fbx: "model/fbx application/vnd.autodesk.fbx",
  usd: "model/vnd.usd", usda: "model/vnd.usda model/vnd.usd", usdc: "model/vnd.usdc model/vnd.usd",
  "3ds": "model/3ds image/x-3ds", wrz: "model/vrml", x3dvz: "model/x3d+vrml", usdz: "model/vnd.usdz+zip",
};
const gzipModels = new Set("obj ply wrl vrml x3dv stl gltf glb fbx usd usda usdc 3ds".split(" "));

export function mediaFormat(path: string, mime?: string): string | undefined {
  const gzip = /\.gz$/i.test(path);
  const ext = extname(gzip ? path.slice(0, -3) : path).slice(1).toLowerCase();
  if (!Object.hasOwn(formats, ext) || (gzip && !gzipModels.has(ext))) return;
  const types = formats[ext]!;
  if (mime && mime !== "application/octet-stream" && !(gzip && mime === "application/gzip") &&
    !types.split(" ").includes(mime)) return;
  return types;
}

function unsafePathChars(path: string, allowWinDrive = false): boolean {
  if (path.startsWith("//") || path.startsWith("\\\\")) return true;
  const rest = allowWinDrive && sep === "\\" && /^[a-zA-Z]:[\\/]/.test(path) ? path.slice(2) : path;
  return /[%:?#\x00-\x1f\x7f]/.test(rest) || (sep === "/" && rest.includes("\\"));
}

// Resolve before handing a path to Tern. The host loads the file itself, not
// this process. Reject ambiguous URI syntax both before and after decoding.
function workspaceFile(source: string, cwd: string, mime?: string, uri = false): string | undefined {
  if (!isAbsolute(cwd) || source.startsWith("//") || source.startsWith("\\\\")) return;
  if (uri) {
    if (/[\\?#\x00-\x1f\x7f]|%2f|%5c/i.test(source)) return;
    if (/^[a-z][\w+.-]*:/i.test(source) && !/^file:\/\/\/(?!\/)/i.test(source)) return;
  } else if (/[?#\x00-\x1f\x7f]/.test(source) || (sep === "/" && source.includes("\\"))) {
    return;
  }
  try {
    const fileUri = uri && /^file:\/\/\/(?!\/)/i.test(source);
    const file = fileUri ? fileURLToPath(source) : uri ? decodeURIComponent(source) : source;
    if (unsafePathChars(file, !uri || fileUri)) return;
    const type = mediaFormat(file, mime);
    if (!type) return;
    const realCwd = canonicalPath(cwd);
    const absolute = resolve(cwd, file);
    if (outside(relative(cwd, absolute)) && outside(relative(realCwd, absolute))) return;
    const target = canonicalPath(absolute);
    const path = relative(realCwd, target);
    if (!path || outside(path) || unsafePathChars(path) || mediaFormat(path, mime) !== type) return;
    const stat = statSync(target);
    if (!stat.isFile()) return;
    if (type.startsWith("image/") && stat.size > (type === "image/svg+xml" ? SVG_LIMIT : BLOB_LIMIT)) return;
    return path;
  } catch {
    // Unavailable files and malformed local references keep their original label.
    return;
  }
}

function resourcePath(media: MediaBlock, cwd: string): string | undefined {
  if (!media.uri || media.text !== undefined) return;
  const path = workspaceFile(media.uri, cwd, media.mime, true);
  if (!path || media.kind === "resource") return path;
  return mediaFormat(path)?.includes(`${media.kind}/`) ? path : undefined;
}

function nativeMedia(path: string, cwd: string, id: string): TspNode {
  // `rev` requests Git content, not a cache version. ACP describes disk files.
  return { id, k: "media", p: { key: id, path: resolve(cwd, path), max: { h: "20lines" } } };
}

export function replyMedia(source: string, cwd: string, id: string): TspNode | undefined {
  const path = workspaceFile(source, cwd, undefined, true);
  // Tern Markdown already renders pictures and preserves their alt text.
  if (path && !mediaFormat(path)?.startsWith("image/")) return nativeMedia(path, cwd, id);
}

function successfulFileTool(tool: ToolBlock): boolean {
  if (tool.status !== "completed" || tool.pendingApproval || tool.approved === "denied" || extractToolExitCode(tool)) return false;
  const out = record(tool.rawOutput);
  if (out?.isError || out?.error || out?.success === false || isWebTool(tool) || mcpCall(tool)) return false;
  return tool.kind === "read" || tool.kind === "edit" || (tool.kind === "other" &&
    /^(read|read_file|view_file|edit_file|write_file|write_to_file|(?:multi_)?replace_file_content)$/i.test(tool.name));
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
  if (tool.media?.[0]?.derived) tool.media = undefined;
  const successful = successfulFileTool(tool);
  const native = successful && host.hasKind("media");
  if (tool.media) {
    for (const media of tool.media) media.path = native ? resourcePath(media, cwd) : undefined;
    if (tool.media.length !== 1 || tool.media[0]?.kind !== "image" || tool.media[0].uri) return;
  }
  if (!successful || tool.locations.length > 1) return;
  const edit = tool.kind === "edit" || (tool.kind === "other" && !/^(read|read_file|view_file)$/i.test(tool.name));
  const location = readLocation(tool);
  const first = tool.content[0];
  const text = first?.type === "content" ? first.content.text : tool.rawOutput;
  if (!edit && location?.selector) {
    const lines = typeof text === "string" && readHeader.exec(text);
    if (!lines || lines[1] !== "1" || lines[2] !== lines[3]) return;
  }
  const diff = edit && !location ? tool.content.find(part => part.type === "diff") : undefined;
  const file = location?.path ?? diff?.path;
  if (!file || (!native && (edit || !mediaFormat(file)?.startsWith("image/")))) return;
  const image = tool.media?.[0];
  const declared = record(tool.rawOutput)?.mimeType;
  let mime = image?.mime ?? (typeof declared === "string" ? declared.split(";", 1)[0].trim().toLowerCase() : undefined);
  if (!edit && !image) {
    const notice = typeof text === "string" && /^Showing binary file of type ([^\s;]+)/i.exec(text);
    if (notice) {
      if (mime && !mediaFormat(file, mime)) return;
      mime = notice[1].toLowerCase();
    } else if (!native && tool.content.length) return;
  }
  const path = workspaceFile(file, cwd, mime);
  if (!path) return;
  const types = mediaFormat(path)!;
  if (image) {
    if (types.startsWith("image/")) {
      image.path = path;
      image.name ??= basename(path);
    }
    return;
  }
  const kind = types.startsWith("image/") ? "image" : types.startsWith("audio/") ? "audio" : "resource";
  tool.media = [{ kind, name: basename(path), path, derived: true }];
}

export function mediaText(media: MediaBlock, locale: Locale): string {
  const title = t(locale, `transcript.media.${media.kind}`);
  const description = [media.path ?? media.name, media.mime, media.uri].filter(Boolean).join(" · ");
  const heading = description ? `${title}: ${description}` : title;
  return media.text ? `${heading}\n${media.text}` : heading;
}

function preview(media: MediaBlock, id: string, ctx: TranscriptContext, locale: Locale, thumbnail: boolean): TspNode {
  if (media.path && ctx.supportsMediaKind && !(media.blob && ctx.supportsImageKind !== false)) {
    return nativeMedia(media.path, ctx.cwd, id);
  }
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
  if (media.path && media.kind === "image" && ctx.supportsMdKind !== false) {
    const src = `./${media.path.split(sep).map(encodeURIComponent).join("/")}`;
    const alt = t(locale, "transcript.media.image");
    return {
      id, k: "md",
      p: {
        role: "omp.tool.read.image", cwd: ctx.cwd, title, text: `<img src="${src}" width="160" height="128" alt="${alt}">`,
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
  const images: TspNode[] = [];
  const files: TspNode[] = [];
  const key = `gallery:${ctx.items[start]!.id}`;
  const id = `main.${key}`;
  for (let i = start; i < start + count; i++) {
    const item = ctx.items[i]!;
    if (item.kind !== "tool" || !item.data.media) continue;
    for (const media of item.data.media) {
      const identity = media.path ?? media.blob;
      if (identity && seen.has(identity)) continue;
      if (identity) seen.add(identity);
      const node = preview(media, `${id}.${images.length + files.length}`, ctx, locale, true);
      if (media.kind === "image") images.push(node);
      else files.push(node);
    }
  }
  const total = images.length + files.length;
  if (!total) return;
  const rows: TspNode[] = [];
  if (images.length) rows.push({ id: `${id}.images`, k: "row", p: { role: "omp.reads.images", wrap: true, gap: "sm" }, c: images });
  if (files.length) rows.push({ id: `${id}.files`, k: "row", p: { role: "omp.reads.files", wrap: true, gap: "sm" }, c: files });
  const section = ctx.supportsSectionKind !== false;
  return {
    id, k: section ? "section" : "col",
    p: {
      key, role: "omp.reads", chatPart: "note",
      ...(section ? { head: t(locale, "transcript.media.gallery", { count: total }), collapsible: true } : {}),
    },
    c: rows,
  };
}
