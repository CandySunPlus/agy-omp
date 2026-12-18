import { detectSecretsInText } from "../editor/secrets.ts";

export interface AskOption {
  label: string;
  value: string;
  checked: boolean;
}
export interface AskField {
  kind: "text" | "textarea" | "number" | "email" | "url" | "choice" | "card";
  name: string;
  question: string;
  group: string;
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
    if (!/^(form|fieldset|group|legend|label|input|textarea|select|option|optgroup|other|booldeck|card|bool|figure|img|figcaption|p|h[1-6]|div|section|span|b|i|strong|em|br|hr|code|pre|ul|ol|li|small|a|button|title)$/.test(tag)) invalid();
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
function bound(value?: string): number | undefined {
  if (value === undefined) return;
  if (!value.trim() || !Number.isFinite(Number(value))) invalid();
  return Number(value);
}

export function parseAskForm(html: string): AskForm {
  if (!html || html.length > 32768 || detectSecretsInText(html).length) invalid();
  const root = parseTags(html);
  const labels = new Map<string, string>();
  const fields = new Map<string, AskField>();
  const nodes: Tag[] = [];
  function collect(node: Tag) {
    if ("disabled" in node.attrs) return;
    nodes.push(node);
    if (node.tag === "label" && node.attrs.for) labels.set(node.attrs.for, content(node, labelOmit));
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
    const caption = a["aria-label"] || a.label || labels.get(a.id) || (label && content(label, labelOmit)) || a.title;
    const multi = type === "checkbox" || "multiple" in a;
    const groupText = group ? [group.attrs.label || group.attrs.title, ...group.children.map(c => typeof c === "string" ? c.trim() : content(c, copyOmit))].filter(Boolean).join(" ") : "";
    const grouped = type === "radio" || type === "checkbox";
    const previous = fields.get(name);
    if (previous && (!grouped || previous.kind !== "choice" || previous.multi !== multi)) invalid();
    const field: AskField = previous ?? {
      kind, name, multi, options: [], other: false, required: false,
      group: grouped ? "" : groupText,
      question: (grouped ? groupText : kind === "card" ? [caption, content(node, labelOmit)].filter(Boolean).join(" · ") : caption) || a.placeholder || name,
      initial: kind === "textarea" ? node.children.filter(c => typeof c === "string").join("") : a.value ?? "",
      min: bound(kind === "number" ? a.min : a.minlength), max: bound(kind === "number" ? a.max : a.maxlength),
      placeholder: a.placeholder ?? "", yes: a.yes || deck?.attrs.yes, no: a.no || deck?.attrs.no,
    };
    fields.set(name, field);
    field.required ||= "required" in a || !!group && "required" in group.attrs;
    field.other ||= "other" in a || "data-other" in a || others.has(name) || !!group && ("other" in group.attrs || "data-other" in group.attrs || group.children.some(c => typeof c !== "string" && c.tag === "other"));
    if (kind === "choice") {
      function addOption(option: Tag, text: string) {
        const attrs = option.attrs;
        if ("disabled" in attrs) return;
        if (option.tag === "optgroup") {
          for (const c of option.children) if (typeof c !== "string" && c.tag === "option") addOption(c, content(c, labelOmit));
          return;
        }
        const value = attrs.value ?? text;
        if (field.options.length >= 64 || field.options.some(item => item.value === value)) invalid();
        field.options.push({ label: attrs.label || text || value, value, checked: "checked" in attrs || "selected" in attrs });
      }
      if (grouped) addOption(node, caption || a.value || name);
      else for (const c of node.children) if (typeof c !== "string" && /^(option|optgroup)$/.test(c.tag)) addOption(c, content(c, labelOmit));
    }
  }
  walk(root);
  if (!fields.size || fields.size > 32) invalid();
  for (const field of fields.values()) {
    if (field.kind === "choice" && !field.options.length) invalid();
    if (field.min !== undefined && field.max !== undefined && field.max < field.min) invalid();
  }
  return { fields: [...fields.values()], intro: content(root, copyOmit) };
}
