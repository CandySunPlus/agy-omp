import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Token } from "../omp/markdown/lexer.ts";
import type { TspNode } from "../tsp/types.ts";
import { replyMedia } from "./media.ts";

const embedLine = /^ {0,3}<(?:img|iframe)\b/i;
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

// OMP's standalone embed grammar. Consume whole attributes so `src` inside a
// quoted title (or srcdoc) cannot turn an example into a live page.
function parseEmbed(source: string) {
  const tag = /^<(img|iframe)(\s[^>]*)?>\s*(<\/iframe>)?$/i.exec(source.trim());
  if (!tag) return;
  const frame = tag[1].toLowerCase() === "iframe";
  if (!frame && tag[3]) return;
  const attrs = tag[2]?.trimEnd() ?? "";
  const attr = /\s*\/$|\s+([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+)))?/gy;
  let src = "";
  let title = "";
  while (attr.lastIndex < attrs.length) {
    const match = attr.exec(attrs);
    if (!match) return;
    if (!match[1]) break;
    const name = match[1].toLowerCase();
    if (name !== "src" && name !== "title") continue;
    const value = (match[2] ?? match[3] ?? match[4] ?? "")
      .replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, key) => entities[key])
      .trim();
    if (name === "src") src ||= value;
    else title ||= value;
  }
  if (src) return { frame, src, title };
}

/** Keep a half-written final embed line out of streaming Markdown. */
export function holdPartialEmbed(text: string): string {
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start);
  if (!embedLine.test(line) || parseEmbed(line)) return text;
  // The opening tag is already a complete preview. Don't unmount it as
  // </iframe> arrives one character at a time.
  const close = line.lastIndexOf("<");
  if (close > 0 && "</iframe>".startsWith(line.slice(close).toLowerCase()) && parseEmbed(line.slice(0, close))?.frame) {
    return text.slice(0, start + close);
  }
  return text.slice(0, start);
}

export function standaloneImage(source: string): boolean {
  return /^<img\b/i.test(source) && parseEmbed(source)?.frame === false;
}

// Resolve addresses only. The Tern host, not this process, loads the page.
function pageUrl(src: string, cwd: string): string | undefined {
  if (/[\\\x00-\x1f\x7f]/.test(src) || src.startsWith("//")) return;
  try {
    if (/^https?:\/\/[^/]/i.test(src)) return new URL(src).href;
    if (!isAbsolute(cwd) || (/^[a-z][\w+.-]*:/i.test(src) && !/^file:\/\//i.test(src))) return;
    const base = cwd.endsWith(sep) ? cwd : cwd + sep;
    const url = new URL(src, pathToFileURL(base));
    if (url.protocol !== "file:" || url.host || url.pathname.startsWith("//") || /%2f|%5c/i.test(url.pathname)) return;
    const file = fileURLToPath(url);
    const path = relative(cwd, file);
    if (!path || path === ".." || isAbsolute(path) || path.startsWith(`..${sep}`)) return;
    if (!/\.html?$/i.test(file) || /[\x00-\x1f\x7f]/.test(file) || (sep === "/" && file.includes("\\"))) return;
    return url.href;
  } catch {
    // Malformed addresses and encoded path separators stay literal Markdown.
    return;
  }
}

export function renderEmbed(
  token: Token,
  id: string,
  ctx: { cwd: string; supportsWebKind?: boolean; supportsMediaKind?: boolean; supportsStatsKind?: boolean; supportsTreeKind?: boolean },
): TspNode | undefined {
  if (ctx.supportsMediaKind && token.type === "paragraph" && token.tokens?.length === 1) {
    const link = token.tokens[0];
    if (link && (link.type === "link" || link.type === "image") && /^!?\[/.test(link.raw)) {
      return replyMedia(link.href, ctx.cwd, id);
    }
  }
  // Tern's md already renders <img> with its original dimensions and cwd.
  if ((token.type !== "html" && token.type !== "paragraph") || !/^ {0,3}<iframe\b/i.test(token.raw)) return;
  const embed = parseEmbed(token.raw);
  if (!embed?.frame) return;
  const url = pageUrl(embed.src, ctx.cwd);
  if (!url) return;
  const { title } = embed;
  return ctx.supportsWebKind
    ? { id, k: "web", p: { key: id, role: "omp.embed", url, ...(title ? { title } : {}) } }
    : { id, k: "text", p: { key: id, role: "omp.embed", spans: [{ t: title || embed.src, href: url }] } };
}
