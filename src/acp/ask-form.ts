import { detectSecretsInText } from "../editor/secrets.ts";

export interface AskSpan {
  t: string;
  s?: "code" | "strong" | "em" | "mark";
}
export type AskBlock =
  | { kind: "text"; spans: AskSpan[]; heading?: boolean; legend?: boolean }
  | { kind: "list"; ordered: boolean; items: AskSpan[][] }
  | { kind: "pre"; text: string }
  | { kind: "table"; rows: AskSpan[][][]; header: boolean }
  | { kind: "image"; alt: string; media?: { mime: "image/png" | "image/svg+xml"; bytes: Uint8Array; w: number; h: number } };

export interface AskOption {
  label: string;
  value: string;
  checked: boolean;
  spans?: AskSpan[];
  detail?: string;
  preview?: string;
  recommended?: boolean;
  disabled?: boolean;
}
export interface AskField {
  kind: "text" | "textarea" | "number" | "email" | "url" | "choice" | "card";
  name: string;
  question: string;
  group: string;
  blocks?: AskBlock[];
  groupId?: number;
  dropdown?: boolean;
  label?: AskSpan[];
  required: boolean;
  placeholder: string;
  initial: string;
  min?: number;
  max?: number;
  multi: boolean;
  other: boolean;
  options: AskOption[];
  yes?: string;
  no?: string;
}
export interface AskForm {
  intro: string;
  blocks?: AskBlock[];
  fields: AskField[];
}
export interface AskResult {
  data: Record<string, string | string[] | boolean | number>;
  notes?: { name: string; question: string; option: string; value?: string | boolean; text: string }[];
}

interface Tag {
  tag: string;
  attrs: Record<string, string>;
  children: (Tag | string)[];
}

export function safeAskText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(source: string): string {
  return safeAskText(source.replace(/&(#[0-9]{1,7}|#x[\da-f]{1,6}|\w{1,8});/gi, (raw, id: string) => {
    if (!id.startsWith("#")) return Object.hasOwn(entities, id) ? entities[id] : raw;
    const n = Number(id.slice(1).replace(/^x/i, "0x"));
    return n <= 0x10ffff ? String.fromCodePoint(n) : "";
  }));
}

function invalid(): never {
  throw new Error("Invalid or unsupported ask form");
}

// Deliberately not a browser DOM. Only balanced, bounded markup is accepted;
// neither URLs nor event handlers ever become TSP props or actions.
function parseTags(html: string): Tag {
  const root: Tag = { tag: "root", attrs: Object.create(null), children: [] };
  const stack = [root];
  const open = /<([a-z][\w-]*)/iy;
  const close = /<\/([a-z][\w-]*)\s*>/iy;
  const attr = /\s+([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/y;
  const end = /\s*(\/?)>/y;
  let count = 0;
  for (let i = 0; i < html.length;) {
    if (html[i] !== "<") {
      const at = html.indexOf("<", i);
      const stop = at < 0 ? html.length : at;
      stack.at(-1)!.children.push(decode(html.slice(i, stop)));
      i = stop;
      continue;
    }
    if (html.startsWith("<!--", i)) {
      const at = html.indexOf("-->", i + 4);
      if (at < 0) invalid();
      i = at + 3;
      continue;
    }
    close.lastIndex = i;
    const closing = close.exec(html);
    if (closing) {
      if (stack.length < 2 || stack.pop()!.tag !== closing[1].toLowerCase()) invalid();
      i = close.lastIndex;
      continue;
    }
    open.lastIndex = i;
    const opening = open.exec(html);
    if (!opening || ++count > 512 || stack.length > 24) invalid();
    const tag = opening[1].toLowerCase();
    const svg = stack.at(-1)!.tag === "svg" || stack.at(-1)!.tag === "g";
    if (svg ? !/^(g|title|desc|rect|circle|ellipse|line|path|polyline|polygon|text)$/.test(tag)
      : !/^(form|fieldset|group|legend|label|input|textarea|select|option|optgroup|other|booldeck|card|bool|figure|img|svg|figcaption|p|h[1-6]|div|section|span|b|i|strong|em|mark|br|hr|code|pre|ul|ol|li|small|a|button|title|table|caption|thead|tbody|tfoot|tr|th|td)$/.test(tag)) invalid();
    if (/^(title|desc|rect|circle|ellipse|line|path|polyline|polygon|text)$/.test(stack.at(-1)!.tag)) invalid();
    const attrs: Record<string, string> = Object.create(null);
    i = open.lastIndex;
    for (;;) {
      attr.lastIndex = i;
      const match = attr.exec(html);
      if (!match) break;
      const key = match[1].toLowerCase();
      if (key in attrs || key.startsWith("on")) invalid();
      attrs[key] = decode(match[2] ?? match[3] ?? match[4] ?? "");
      i = attr.lastIndex;
    }
    end.lastIndex = i;
    const ending = end.exec(html);
    if (!ending) invalid();
    i = end.lastIndex;
    const node = { tag, attrs, children: [] };
    stack.at(-1)!.children.push(node);
    if (!ending[1] && !/^(input|br|hr|img)$/.test(tag)) stack.push(node);
  }
  if (stack.length !== 1) invalid();
  return root;
}

function content(node: Tag, omit: RegExp): string {
  if (omit.test(node.tag)) return "";
  if (node.tag === "img") return node.attrs.alt || node.attrs.title || "";
  return node.children.map(child => typeof child === "string" ? child : content(child, omit)).join(" ").replace(/\s+/g, " ").trim();
}
const copyOmit = /^(input|select|textarea|label|button|fieldset|group|card|bool|other)$/;
const labelOmit = /^(input|select|textarea|button|other)$/;

// Only project text runs, never links, event handlers, CSS or agent-provided TSP properties.
function runs(children: Tag["children"], omit = labelOmit): AskSpan[] {
  const result: AskSpan[] = [];
  function visit(child: Tag | string, style?: AskSpan["s"]) {
    if (typeof child === "string") {
      const prev = result.at(-1);
      let t = child.replace(/\s+/g, " ");
      if (!prev || /[\n ]$/.test(prev.t)) t = t.trimStart();
      if (!t) return;
      if (prev && prev.s === style) prev.t += t;
      else result.push(style ? { t, s: style } : { t });
      return;
    }
    const { tag } = child;
    if (omit.test(tag) || "disabled" in child.attrs) return;
    if (tag === "br") { result.push({ t: "\n" }); return; }
    if (tag === "img") return visit(content(child, omit), style);
    const next = tag === "b" || tag === "strong" ? "strong" : tag === "em" || tag === "i" ? "em"
      : tag === "code" || tag === "mark" ? tag : style;
    for (const part of child.children) visit(part, next);
  }
  for (const child of children) visit(child);
  const last = result.at(-1);
  if (last) {
    last.t = last.t.trimEnd();
    if (!last.t) result.pop();
  }
  return result;
}

// Rebuild simple diagrams from primitives. Never pass the input SVG through, even
// for trusted agents: no links, styles, namespaces, entities, filters or transforms.
function diagram(node: Tag): AskBlock {
  const alt = node.attrs["aria-label"] || content(node, copyOmit) || "▣";
  const box = node.attrs.viewbox?.trim().split(/[\s,]+/).map(Number) ?? [0, 0, Number(node.attrs.width), Number(node.attrs.height)];
  if (box.length !== 4 || !box.every(n => Number.isFinite(n) && Math.abs(n) <= 8192) || box[2] <= 0 || box[3] <= 0) {
    return { kind: "image", alt };
  }
  const scale = Math.min(1, 1024 / Math.max(box[2], box[3]));
  const w = Math.ceil(box[2] * scale);
  const h = Math.ceil(box[3] * scale);
  function shape(child: Tag | string): string {
    if (typeof child === "string" || child.tag === "title" || child.tag === "desc") return "";
    let attrs = "";
    for (const [name, value] of Object.entries(child.attrs)) {
      const safe = /^(x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|stroke-width|font-size|opacity)$/.test(name)
        ? /^-?\d{1,4}(?:\.\d+)?$/.test(value)
        : name === "fill" || name === "stroke" ? /^(?:#[0-9a-f]{3,8}|[a-z]{1,24})$/i.test(value)
        : name === "d" ? /^[MmLlHhVvCcSsQqTtAaZz\d ,.+-]+$/.test(value)
        : name === "points" ? /^[\d ,.+-]+$/.test(value)
        : name === "text-anchor" && /^(start|middle|end)$/.test(value);
      if (safe) attrs += ` ${name}="${value}"`;
    }
    const inner = child.tag === "g" ? child.children.map(shape).join("")
      : child.tag === "text" ? content(child, copyOmit).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") : "";
    return `<${child.tag}${attrs}>${inner}</${child.tag}>`;
  }
  const body = node.children.map(shape).join("");
  if (!body) return { kind: "image", alt };
  const bytes = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${box.join(" ")}">${body}</svg>`);
  return { kind: "image", alt, media: { mime: "image/svg+xml", bytes, w, h } };
}

// The only accepted img source is a small, static inline PNG without animation
// or compressed metadata. Paths and external URLs never cross the boundary.
function picture(node: Tag): AskBlock {
  const alt = node.attrs.alt || node.attrs.title || "▣";
  const fallback: AskBlock = { kind: "image", alt };
  const encoded = /^data:image\/png;base64,([a-zA-Z0-9+/]+={0,2})$/.exec(node.attrs.src)?.[1];
  if (!encoded || encoded.length % 4) return fallback;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < 57 || bytes.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452") return fallback;
  const w = bytes.readUInt32BE(16);
  const h = bytes.readUInt32BE(20);
  if (!w || !h || w > 2048 || h > 2048 || w * h > 1048576) return fallback;
  let pixels = false;
  for (let at = 33; at + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(at);
    const kind = bytes.toString("latin1", at + 4, at + 8);
    at += 12 + size;
    if (kind === "IEND" && !size && pixels && at === bytes.length) return { kind: "image", alt, media: { mime: "image/png", w, h, bytes } };
    if (kind === "IDAT") pixels ||= size > 0;
    else if (!/^(PLTE|tRNS|sRGB|gAMA|pHYs|cHRM)$/.test(kind)) break;
  }
  return fallback;
}

function blocks(parent: Tag, anchors?: Map<Tag, AskField>): AskBlock[] {
  const out: AskBlock[] = [];
  let previous: AskField | undefined;
  let introEnd = 0;
  const tags = (node: Tag) => node.children.filter((c): c is Tag => typeof c !== "string" && !("disabled" in c.attrs));
  function raw(node: Tag): string {
    return node.children.map(c => typeof c === "string" ? c : c.tag === "br" ? "\n" : copyOmit.test(c.tag) ? "" : raw(c)).join("");
  }
  function visit(node: Tag) {
    let inline: Tag["children"] = [];
    function flush() {
      if (!inline.length) return;
      const spans = runs(inline, copyOmit);
      inline = [];
      if (spans.length) out.push({ kind: "text", spans, heading: /^(h[1-6]|title)$/.test(node.tag), legend: node.tag === "legend" });
    }
    for (const c of node.children) {
      if (typeof c === "string") { inline.push(c); continue; }
      const { tag } = c;
      if ("disabled" in c.attrs || copyOmit.test(tag)) {
        flush();
        const field = anchors?.get(c);
        if (field && field !== previous) {
          if (!previous) introEnd = out.length;
          else if (out.length > introEnd) field.blocks = out.splice(introEnd).concat(field.blocks ?? []);
          previous = field;
        }
        continue;
      }
      if (/^(span|strong|b|i|em|mark|code|small|a|br)$/.test(tag)) { inline.push(c); continue; }
      flush();
      if (tag === "img") out.push(picture(c));
      else if (tag === "svg") out.push(diagram(c));
      else if (tag === "pre") out.push({ kind: "pre", text: raw(c).replaceAll("\t", "   ") });
      else if (tag === "ul" || tag === "ol") {
        const items = tags(c).filter(item => item.tag === "li").map(item => runs(item.children, copyOmit));
        if (items.length) out.push({ kind: "list", ordered: tag === "ol", items });
      } else if (tag === "table") {
        const rows: AskSpan[][][] = [];
        let header = false;
        for (const part of tags(c)) {
          if (part.tag === "caption") visit(part);
          for (const row of part.tag === "tr" ? [part] : tags(part)) {
            if (row.tag !== "tr") continue;
            const cells = tags(row).filter(cell => cell.tag === "td" || cell.tag === "th");
            if (!cells.length) continue;
            if (!rows.length) header = part.tag === "thead" || cells.every(cell => cell.tag === "th");
            rows.push(cells.map(cell => runs(cell.children, copyOmit)));
          }
        }
        if (rows.length) out.push({ kind: "table", rows, header });
      } else visit(c);
    }
    flush();
  }
  visit(parent);
  if (previous && out.length > introEnd) previous.blocks = [...previous.blocks ?? [], ...out.splice(introEnd)];
  return out;
}

function bound(value?: string): number | undefined {
  if (value === undefined) return;
  if (!value.trim() || !Number.isFinite(Number(value))) invalid();
  return Number(value);
}

export function parseAskForm(html: string): AskForm {
  if (!html || html.length > 32768 || detectSecretsInText(html).length) invalid();
  if (html.includes("&") && detectSecretsInText(decode(html)).length) invalid();
  const root = parseTags(html);
  const labels = new Map<string, Tag>();
  const groups = new Map<Tag, { groupId: number; blocks: AskBlock[]; text: string }>();
  const fields = new Map<string, AskField>();
  const anchors = new Map<Tag, AskField>();
  const nodes: Tag[] = [];
  function collect(node: Tag) {
    if ("disabled" in node.attrs) return;
    nodes.push(node);
    if (node.tag === "label" && node.attrs.for) labels.set(node.attrs.for, node);
    for (const child of node.children) if (typeof child !== "string") collect(child);
  }
  collect(root);
  const deck = nodes.find(n => n.tag === "booldeck");
  const others = new Set(nodes.filter(n => n.tag === "other").map(n => n.attrs.name));
  function walk(node: Tag, group?: Tag, label?: Tag) {
    const { attrs: a, tag } = node;
    if ("disabled" in a) return;
    if (tag === "label") label = node;
    if (tag === "fieldset" || tag === "group") group = node;
    if (!/^(input|select|textarea|card|bool)$/.test(tag)) {
      for (const child of node.children) if (typeof child !== "string") walk(child, group, label);
      return;
    }
    const type = tag === "input" ? (a.type || "text").toLowerCase() : tag;
    if (type === "submit" || type === "button") return;
    const kind = /^(checkbox|radio|select)$/.test(type) ? "choice" : /^(card|bool)$/.test(type) ? "card" : type;
    if (kind !== "text" && kind !== "textarea" && kind !== "number" && kind !== "email" && kind !== "url" && kind !== "choice" && kind !== "card") invalid();
    const name = a.name || group?.attrs.name;
    if (!name || name.length > 96 || name in Object.prototype || name === "prototype" || !!deck !== (kind === "card")) invalid();
    const source = labels.get(a.id) ?? label;
    const rich = source && !a["aria-label"] && !a.label ? runs(source.children) : undefined;
    const caption = a["aria-label"] || a.label || rich?.map(span => span.t).join("") || a.title;
    const multi = type === "checkbox" || "multiple" in a;
    if (group && !groups.has(group)) {
      const title = group.attrs.label || group.attrs.title;
      const context = blocks(group);
      if (title) context.unshift({ kind: "text", legend: true, spans: [{ t: title }] });
      const text = [title, ...group.children.map(c => typeof c === "string" ? c.trim() : content(c, copyOmit))].filter(Boolean).join(" ");
      groups.set(group, { groupId: groups.size, blocks: context, text });
    }
    const context = group && groups.get(group);
    const groupText = context?.text ?? "";
    const grouped = type === "radio" || type === "checkbox";
    const previous = fields.get(name);
    if (previous && (!grouped || previous.kind !== "choice" || previous.multi !== multi)) invalid();
    const field: AskField = previous ?? {
      kind, name, multi, options: [], other: false, required: false,
      group: grouped ? "" : groupText,
      groupId: context?.groupId, blocks: kind === "card" ? blocks(node) : context?.blocks,
      label: grouped ? undefined : rich,
      dropdown: type === "select" && !multi,
      question: (grouped ? groupText : kind === "card" ? [caption, content(node, labelOmit)].filter(Boolean).join(" · ") : caption) || a.placeholder || name,
      initial: kind === "textarea" ? node.children.filter(c => typeof c === "string").join("") : a.value ?? "",
      min: bound(kind === "number" ? a.min : a.minlength), max: bound(kind === "number" ? a.max : a.maxlength),
      placeholder: a.placeholder ?? "", yes: a.yes || deck?.attrs.yes, no: a.no || deck?.attrs.no,
    };
    if (!previous && fields.size >= 32) invalid();
    if (kind !== "choice" && kind !== "card" && field.initial.length > 4096) invalid();
    if (kind === "card" && caption) field.blocks!.unshift({ kind: "text", heading: true, spans: [{ t: caption }] });
    fields.set(name, field);
    const anchor = group ?? label ?? node;
    if (!deck && !previous && !anchors.has(anchor)) anchors.set(anchor, field);
    field.required ||= "required" in a || !!group && "required" in group.attrs;
    field.other ||= "other" in a || "data-other" in a || others.has(name) || !!group && ("other" in group.attrs || "data-other" in group.attrs || group.children.some(c => typeof c !== "string" && c.tag === "other"));
    if (kind === "choice") {
      function addOption(option: Tag, text: string) {
        const attrs = option.attrs;
        if (option.tag === "optgroup") {
          if ("disabled" in attrs) return;
          for (const c of option.children) if (typeof c !== "string" && c.tag === "option") addOption(c, content(c, labelOmit));
          return;
        }
        const value = attrs.value ?? text;
        if (field.options.length >= 64 || field.options.some(item => item.value === value)) invalid();
        const disabled = "disabled" in attrs;
        field.options.push({
          label: attrs.label || text || value, value, checked: !disabled && ("checked" in attrs || "selected" in attrs),
          spans: grouped ? rich : attrs.label ? undefined : runs(option.children),
          detail: attrs.description || attrs["data-description"], preview: attrs.preview || attrs["data-preview"],
          recommended: "recommended" in attrs || "data-recommended" in attrs, disabled,
        });
      }
      if (grouped) addOption(node, caption || a.value || name);
      else for (const c of node.children) if (typeof c !== "string" && /^(option|optgroup)$/.test(c.tag)) addOption(c, content(c, labelOmit));
    }
  }
  walk(root);
  if (!fields.size) invalid();
  for (const field of fields.values()) {
    if (field.kind === "choice" && !field.options.some(o => !o.disabled)) invalid();
    if (field.dropdown && field.other) field.dropdown = false;
    if (field.min !== undefined && field.max !== undefined && field.max < field.min) invalid();
  }
  return { fields: [...fields.values()], intro: content(root, copyOmit), blocks: blocks(root, anchors) };
}
