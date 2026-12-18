import { isDirective, lexInline, type DirectiveToken, type Token, type Tokens } from "../omp/markdown/lexer.ts";
import type { TspNode } from "../tsp/types.ts";

interface Context {
  cwd: string;
  definitions?: string;
  supportsWebKind?: boolean;
  supportsStatsKind?: boolean;
  supportsTreeKind?: boolean;
}

function markdown(id: string, source: string, ctx: Context): TspNode {
  const text = ctx.definitions ? `${ctx.definitions}\n\n${source}` : source;
  return { id, k: "md", p: { key: id, cwd: ctx.cwd, text } };
}

function plain(tokens: readonly Token[]): string {
  let text = "";
  for (const token of tokens) {
    if ("tokens" in token && token.tokens && token.type !== "text") text += plain(token.tokens);
    else text += "text" in token && typeof token.text === "string" ? token.text : token.raw;
  }
  return text;
}

const quantity = /^([-+]?\d+(?:\.\d+)?)(.*)$/s;

function stat(item: Tokens.ListItem) {
  const source = item.text.replace(/\s*\n\s*/g, " ").trim();
  const cut = source.lastIndexOf(" · ");
  const label = cut < 0 ? "" : plain(lexInline(source.slice(cut + 3)));
  const values = cut < 0 ? source : source.slice(0, cut);
  const arrow = /\s(?:→|->)\s/.exec(values);
  if (!arrow) return { label, value: plain(lexInline(values)) };

  const before = plain(lexInline(values.slice(0, arrow.index)));
  const value = plain(lexInline(values.slice(arrow.index + arrow[0].length)));
  const from = quantity.exec(before.trim());
  const to = quantity.exec(value.trim());
  let sub = `${before} → ${value}`;
  const base = Number(from?.[1]);
  if (from && to && from[2]!.trim() === to[2]!.trim() && base !== 0) {
    const pct = Math.round(((Number(to[1]) - base) / base) * 100);
    if (pct && Number.isFinite(pct)) sub += ` (${pct < 0 ? "−" : "+"}${Math.abs(pct)}%)`;
  }
  return { label, value, sub };
}

interface TreeItem {
  id: string;
  label: string | { t: string; s: string }[];
  open?: boolean;
  children?: TreeItem[];
}

// Tern tree rows only hold a single label. Keep rich, multi-block entries as Markdown.
function treeItems(list: Tokens.List, parent: string): TreeItem[] | undefined {
  const nodes: TreeItem[] = [];
  for (const item of list.items) {
    const id = `${parent}.${nodes.length}`;
    let label: string | undefined;
    const children: TreeItem[] = [];
    for (const block of item.tokens) {
      if (block.type === "space") continue;
      if (block.type === "list") {
        const nested = treeItems(block as Tokens.List, `${id}.${children.length}`);
        if (!nested) return;
        children.push(...nested);
      } else if ((block.type === "text" || block.type === "paragraph") && !children.length && label === undefined) {
        label = block.tokens ? plain(block.tokens) : block.text;
      } else return;
    }
    if (!label) return;
    const directory = children.length > 0 || label.trimEnd().endsWith("/");
    const node: TreeItem = { id, label: directory ? [{ t: label, s: "strong accent" }] : label };
    if (children.length) {
      node.open = true;
      node.children = children;
    }
    nodes.push(node);
  }
  return nodes;
}

function step(item: Tokens.ListItem, number: number, id: string, ctx: Context): TspNode {
  // The lexer removes GFM task boxes from item.text, but not OMP's other markers.
  const marker = item.task ? null : /^(✓|✔|✗|✘|\[!\]|○)\s+/.exec(item.text);
  const done = item.checked || marker?.[1] === "✓" || marker?.[1] === "✔";
  const failed = marker && marker[1] !== "○" && !done;
  const t = `${done ? "✓" : failed ? "✗" : "○"} ${number}.`;
  const s = done ? "success" : failed ? "error" : "muted";
  const key = `${id}.status`;
  return {
    id, k: "row", p: { key: id, align: "start", gap: "sm" },
    c: [
      { id: key, k: "text", p: { key, spans: [{ t, s }], basis: "content" } },
      markdown(`${id}.body`, marker ? item.text.slice(marker[0].length) : item.text, ctx),
    ],
  };
}

function cards(token: DirectiveToken, id: string, ctx: Context): TspNode {
  const panels: { head: string; body: string }[] = [];
  let prose = token.title ? `${token.title}\n\n` : "";
  for (const block of token.tokens) {
    if (isDirective(block) && block.name === "card") {
      // Leading prose joins the first card; subsequent prose joins the preceding one.
      const body = block.tokens.map(child => child.raw).join("");
      panels.push({ head: plain(block.titleTokens), body: `${prose}${body}\n\n` });
      prose = "";
    } else if (panels.length) panels[panels.length - 1]!.body += block.raw;
    else prose += block.raw;
  }
  if (!panels.length) return markdown(id, prose, ctx);
  const c = panels.map(({ head, body }, i) => {
    const key = `${id}.card${i}`;
    return {
      id: key, k: "card", p: { key, head, basis: 0.45, grow: 1, min: { w: "30ch" }, max: { w: 1 } },
      c: [markdown(`${key}.body`, body, ctx)],
    };
  });
  return { id, k: "row", p: { key: id, wrap: true, align: "stretch", gap: "md" }, c };
}

export function renderDirective(token: Token, id: string, ctx: Context): TspNode | undefined {
  // An incomplete list can still acquire children, prose, or another card.
  // Keep its source in the streaming Markdown until the outer block closes.
  if (!isDirective(token) || !token.closed) return;
  if (token.name === "cards") return cards(token, id, ctx);
  if (token.name !== "stats" && token.name !== "steps" && token.name !== "tree") return;

  const c: TspNode[] = [];
  let number = 0;
  let prose = token.title ? `${token.title}\n\n` : "";
  function flush(): void {
    if (prose.trim()) c.push(markdown(`${id}.md${c.length}`, prose, ctx));
    prose = "";
  }
  for (const block of token.tokens) {
    if (block.type !== "list") {
      prose += block.raw;
      continue;
    }
    const list = block as Tokens.List;
    const key = `${id}.list${c.length}`;
    if (token.name === "steps") {
      flush();
      for (const item of list.items) {
        number++;
        c.push(step(item, number, `${id}.step${number}`, ctx));
      }
    } else if (token.name === "stats" && ctx.supportsStatsKind && list.items.every(item => item.tokens.length === 1)) {
      flush();
      c.push({ id: key, k: "stats", p: { key, items: list.items.map(stat) } });
    } else if (token.name === "tree" && ctx.supportsTreeKind) {
      const nodes = treeItems(list, key);
      if (!nodes) prose += block.raw;
      else {
        flush();
        c.push({ id: key, k: "tree", p: { key, nodes } });
      }
    } else prose += block.raw;
  }
  flush();
  if (c.length === 1) {
    const only = c[0]!;
    only.id = id;
    only.p!.key = id;
    return only;
  }
  return { id, k: "col", p: { key: id, gap: "sm" }, c };
}
