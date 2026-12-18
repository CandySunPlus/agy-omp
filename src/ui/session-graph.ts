import { type Locale, t } from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";

// OMP session-graph.css: the rail and the right border of a fork land on the same pixel.
const LANES = 16;
const palette = [
  "#3d6fff, #5b8dff", "#a86af4, #b98cff", "#2fae74, #3ecf8e", "#e8552d, #ff7a4d", "#16a3c4, #35c7e6",
  "#d98a0b, #f5b13d", "#e0457b, #ff6b9e", "#5b8c2a, #8fcf4f", "#7c5cff, #9d86ff", "#b0703a, #d99a62",
];
export const SESSION_GRAPH_CSS = `
.sg { display:flex; flex-direction:column; padding:4px 0; font-size:13px; max-height:60vh; overflow-y:auto; }
.sg-row { position:relative; height:26px; flex:none; display:flex; align-items:center; gap:8px; padding:0 10px; border-radius:6px; cursor:pointer; min-width:0; overflow:hidden; }
.sg-row:hover { background:var(--l1, rgb(127 127 127 / 8%)); }
.sg-row.sel { background:rgb(from var(--accent, #5b8dff) r g b / 14%); }
.sg-lanes { position:relative; flex:none; align-self:stretch; }
.sg-bar,.sg-top,.sg-bot,.sg-fork,.sg-node { position:absolute; box-sizing:border-box; }
.sg-bar,.sg-top,.sg-bot { width:2px; border-right:2px solid var(--lc); }
.sg-bar { top:0; bottom:0; }
.sg-top { top:0; height:calc(50% - 7px); }
.sg-bot { top:calc(50% + 7px); bottom:0; }
.sg-fork { top:calc(50% - 1px); bottom:0; border-top:2px solid var(--lc); border-right:2px solid var(--lc); border-top-right-radius:9px; }
.sg-fork.edge { left:-1px; }
.sg-fork.stub { bottom:auto; height:9px; border-right-style:dashed; opacity:0.8; }
.sg-node { top:calc(50% - 7px); width:14px; height:14px; border:2px solid var(--lc); border-radius:50%; z-index:1; }
.sg-node.cur { background:var(--lc); }
.sg-node.split { top:calc(50% - 4px); width:8px; height:8px; margin-left:3px; }
.sg-row.split { cursor:default; }
.sg-row.split:hover { background:none; }
.sg-row.split .sg-name { font-weight:400; color:var(--t2, inherit); }
.sg-badge { flex:none; padding:1px 6px; border-radius:6px; font-size:11px; background:rgb(from var(--lc) r g b / 22%); color:var(--lc); }
.sg-sum { flex:1 1 0; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sg-name { margin-right:6px; font-weight:550; color:var(--t1, inherit); }
.sg-last { color:var(--t3, inherit); }
.sg-when { flex:none; font-size:12px; color:var(--t3, inherit); }
.sg-preview { white-space:pre-wrap; overflow-wrap:anywhere; }
.sg-preview-key { color:var(--t3, inherit); margin-right:6px; }
.sg-hit { color:var(--accent, #5b8dff); background:rgb(from var(--accent, #5b8dff) r g b / 14%); font-weight:600; }
${Array.from({ length: LANES }, (_, i) => `
.sg-lanes.n${i + 1} { width:${16 * (i + 1)}px; }
.sg-bar.l${i},.sg-top.l${i},.sg-bot.l${i} { left:${16 * i + 7}px; }
.sg-fork.l${i} { left:${16 * i + 15}px; }
.sg-node.l${i} { left:${16 * i + 1}px; }
.sg-fork.w${i + 1} { width:${16 * i + 10}px; }`).join("")}
${palette.map((colors, i) => `.sg .c${i} { --lc:var(--lane-${i}, light-dark(${colors})); }`).join("\n")}
`;

export interface Branch {
  id: string;
  nodeId: string;
  children: Branch[];
}

interface LaneRow {
  branch: Branch;
  lane: number;
  split: boolean;
  forks: number[];
}

export interface FamilyLayout {
  rows: LaneRow[];
  width: number;
}

/** OMP's layoutForkTree, iterative for long chains. Store only newly opened lanes, not a rows × lanes matrix. */
export function layoutFamily(root: Branch): FamilyLayout {
  const rows: LaneRow[] = [];
  const stack = [{ branch: root, lane: 0, leaf: false }];
  const running = new Set<number>();
  let width = 1;
  while (stack.length) {
    const { branch, lane, leaf } = stack.pop()!;
    const forks: number[] = [];
    const split = !leaf && branch.children.length > 0;
    rows.push({ branch, lane, split, forks });
    if (!split) {
      running.delete(lane);
      continue;
    }
    // The fork point is context, not a resumable id. Keep the parent's own session as a leaf,
    // then visit side branches before continuing down the first child's lane.
    running.add(lane);
    stack.push({ branch: branch.children[0]!, lane, leaf: false });
    let next = lane;
    for (let i = 0; i < branch.children.length; i++) {
      do next++; while (running.has(next));
      running.add(next);
      forks.push(next);
    }
    width = Math.max(width, next + 1);
    for (let i = forks.length - 1; i >= 0; i--) {
      stack.push({ branch: i ? branch.children[i]! : branch, lane: forks[i]!, leaf: !i });
    }
  }
  return { rows, width };
}

function span(id: string, key: string, cls: string, text: string): TspNode {
  return { id: `${id}.${key}`, k: "el", p: { key, tag: "span", class: cls, text } };
}

function highlighted(id: string, key: string, cls: string, text: string, query: string): TspNode {
  if (!query) return span(id, key, cls, text);
  const parts: TspNode[] = [];
  const nodeId = `${id}.${key}`;
  let from = 0;
  for (const m of text.matchAll(new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu"))) {
    if (m.index > from) parts.push(span(nodeId, `t${from}`, "", text.slice(from, m.index)));
    parts.push(span(nodeId, `h${m.index}`, "sg-hit", m[0]));
    from = m.index + m[0].length;
  }
  if (!from) return span(id, key, cls, text);
  if (from < text.length) parts.push(span(nodeId, `t${from}`, "", text.slice(from)));
  return { id: nodeId, k: "el", p: { key, tag: "span", class: cls }, c: parts };
}

export function highlightedPreview(items: { k: string; v: string }[], query: string): TspNode[] {
  return items.map(({ k, v }, i) => {
    const id = `layer.sessions.pv.hit${i}`;
    return { id, k: "el", p: { key: `hit${i}`, tag: "div", class: "sg-preview" }, c: [
      span(id, "key", "sg-preview-key", k), highlighted(id, "value", "", v, query),
    ] };
  });
}

const color = (lane: number) => `c${lane % palette.length}`;

export function buildSessionGraph(
  graph: FamilyLayout, selected: string, current: string | null, head: string,
  query: string, locale: Locale, supportsButtonKind: boolean | undefined,
  describe: (id: string, split: boolean) => { title: string; detail?: string; badge?: string; age: string },
): TspNode {
  const root = "layer.sessions.graph";
  const focus = graph.rows.find(row => !row.split && row.branch.id === selected)?.lane ?? 0;
  const start = Math.max(0, Math.min(graph.width - LANES, focus - Math.floor((LANES - 1) / 2)));
  const end = Math.min(graph.width, start + LANES);
  const rails = new Set<number>();
  const rows = graph.rows.map(({ branch, lane, split, forks }, index): TspNode => {
    const id = split ? `${branch.nodeId}.split` : branch.nodeId;
    const { title, detail, badge, age } = describe(branch.id, split);
    const parts: TspNode[] = [];
    const part = (key: string, cls: string) => parts.push({ id: `${id}.lanes.${key}`, k: "el", p: { key, tag: "div", class: cls } });
    const at = lane - start;
    for (const rail of rails) {
      if (rail !== lane) part(`bar${rail}`, `sg-bar l${rail - start} ${color(rail)}`);
    }
    for (const fork of forks) {
      if (fork >= end) {
        if (at >= 0 && lane < end - 1) part("cut", `sg-fork stub l${at} w${end - 1 - lane} ${color(end)}`);
        break;
      }
      if (fork < start) continue;
      part(`fork${fork}`, `sg-fork ${at < 0 ? `edge w${fork - start + 1}` : `l${at} w${fork - lane}`} ${color(fork)}`);
      rails.add(fork);
    }
    if (at >= 0 && lane < end) {
      const pos = `l${at} ${color(lane)}`;
      if (index) part("top", `sg-top ${pos}`);
      if (split) {
        part("bot", `sg-bot ${pos}`);
        rails.add(lane);
      } else rails.delete(lane);
      part("node", `sg-node ${pos}${split ? " split" : branch.id === current ? " cur" : ""}`);
    }
    return { id, k: "el", p: {
      key: id, tag: "div", class: `sg-row ${color(lane)}${split ? " split" : branch.id === selected ? " sel" : ""}`,
      title: detail ? `${title} · ${detail}` : title,
      ...(!split ? { actions: { click: "pick-branch", dblclick: "resume-branch" } } : {}),
    }, c: [
      { id: `${id}.lanes`, k: "el", p: { key: "lanes", tag: "div", class: `sg-lanes n${end - start}` }, c: parts },
      ...(badge ? [span(id, "badge", "sg-badge", badge)] : []),
      { id: `${id}.sum`, k: "el", p: { key: "sum", tag: "span", class: "sg-sum" }, c: [
        highlighted(`${id}.sum`, "name", "sg-name", title, query),
        ...(detail ? [highlighted(`${id}.sum`, "last", "sg-last", detail, query)] : []),
      ] },
      span(id, "when", "sg-when", age),
    ] };
  });
  return { id: root, k: "overlay", p: {
    key: "session-forks", anchor: "center", size: "lg", modal: true, role: "omp.overlay.sessions.graph", head,
    actions: { outside: "back" },
  }, c: [
    { id: `${root}.rows`, k: "el", p: { key: "graph-rows", tag: "div", class: "sg", role: "omp.picker.sessions.graph" }, c: rows },
    { id: `${root}.actions`, k: "row", p: { key: "graph-actions", gap: "sm", justify: "end" }, c: [
      buildActionButton({ id: `${root}.back`, key: "back", act: "back", label: t(locale, "picker.sessions.graphBack"), keys: ["alt+e"], supportsButtonKind }),
      buildActionButton({ id: `${root}.resume`, key: "resume", act: "resume", label: t(locale, "picker.action.resume"), keys: ["enter"], tone: "accent", supportsButtonKind }),
    ] },
  ] };
}
