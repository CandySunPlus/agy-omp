import { buildChart, planChart, worthCharting } from "../omp/auto-graph/chart-plan.ts";
import { renderChartSvg } from "../omp/auto-graph/chart-svg.ts";
import { analyzeTable } from "../omp/auto-graph/table-data.ts";
import { isDirective, lexMarkdown, linkDefinitions, type Token, type Tokens } from "../omp/markdown/lexer.ts";
import { endsInsideOpenFence, holdPartialTableRow, speculativeStreamingSource } from "../omp/markdown/stream.ts";
import type { TspNode } from "../tsp/types.ts";
import { renderDirective } from "./reply-directives.ts";
import { holdPartialEmbed, renderEmbed } from "./reply-embeds.ts";
import type { TranscriptContext, TranscriptItem } from "./transcript.ts";

// Use the transcript snapshot, not a potentially different file on disk.
// Never allow file contents to terminate the fence and inject more blocks.
export function writtenFigure(id: string, path: string, source: string): TspNode | undefined {
  const ext = /\.(svg|mmd|mermaid|obj|ply|wrl|vrml|x3dv|stl|gltf|usda|usd)$/i.exec(path)?.[1]?.toLowerCase();
  if (!ext || source.length > 512 * 1024 || !source.trim() || source.includes("\0") || /^ {0,3}```/m.test(source)) return;
  const lang = ext === "mmd" ? "mermaid" : ext;
  return {
    id, k: "md", p: {
      key: id, role: "omp.tool.write.figure",
      text: `\`\`\`${lang}\n${source.replace(/\r/g, "")}${source.endsWith("\n") ? "" : "\n"}\`\`\``,
    },
  };
}

function isTable(token: Token): token is Tokens.Table {
  return token.type === "table";
}

// OMP's local `always` planner. The chart is its own Markdown node so Tern
// resolves the SVG palette on theme changes, without changing the ACP message.
const charts = new Map<string, string | null>();
function chartFence(table: Tokens.Table): string | null {
  const cached = charts.get(table.raw);
  if (cached !== undefined) {
    charts.delete(table.raw);
    charts.set(table.raw, cached);
    return cached;
  }
  const analysis = analyzeTable(
    table.header.map(cell => cell.text),
    table.rows.map(row => row.map(cell => cell.text)),
  );
  const plan = planChart(analysis);
  const spec = plan && buildChart(analysis, plan);
  const svg = spec && worthCharting(spec) ? renderChartSvg(spec) : undefined;
  const fence = svg ? `\`\`\`svg\n${svg}\n\`\`\`` : null;
  if (charts.size >= 256) charts.delete(charts.keys().next().value!);
  charts.set(table.raw, fence);
  return fence;
}

type Reply = Extract<TranscriptItem, { kind: "reply" }>;
type Context = Pick<TranscriptContext, "cwd" | "autoGraph" | "supportsStatsKind" | "supportsTreeKind" | "supportsWebKind" | "supportsMediaKind">;
interface CachedReply {
  context: Context;
  text: string;
  live: boolean;
  nodes: TspNode[];
  // Only the prefix through a table followed by a new block is immutable.
  prefix?: { source: string; count: number };
}
const cache = new WeakMap<Reply, CachedReply>();
const TABLE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*\|/m;
const RICH_BLOCK = /^ {0,3}(?::{3,}(?:stats|metrics|steps|timeline|tree|cards?|grid)\b|<iframe\b)/im;

export function replyFigures(item: Reply, ctx: Context): readonly TspNode[] {
  const { cwd, autoGraph, supportsStatsKind, supportsTreeKind, supportsWebKind } = ctx;
  const base = `main.${item.id}`;
  const live = item.live;
  // Never open a partially streamed filename.
  const supportsMediaKind = !live && ctx.supportsMediaKind;
  const markdown = (text: string, index: number, stream = false): TspNode => {
    const key = index ? `body${index}` : "body";
    return {
      id: `${base}.${key}`, k: "md",
      p: { key, cwd, text: stream ? speculativeStreamingSource(text) : text, ...(stream ? { stream: true } : {}) },
    };
  };
  if (item.interrupted) return [markdown(item.text, 0)];
  let prev = cache.get(item);
  if (prev && (prev.context.cwd !== cwd || prev.context.autoGraph !== autoGraph ||
    prev.context.supportsStatsKind !== supportsStatsKind || prev.context.supportsTreeKind !== supportsTreeKind ||
    prev.context.supportsWebKind !== supportsWebKind || prev.context.supportsMediaKind !== supportsMediaKind)) prev = undefined;
  if (prev && prev.text === item.text && prev.live === live) return prev.nodes;

  let source = item.text;
  if (live) {
    source = holdPartialTableRow(source);
    if (source.includes("<") && !endsInsideOpenFence(source)) source = holdPartialEmbed(source);
  }
  const chartable = autoGraph !== false && source.includes("|") && TABLE.test(source);
  const context = { cwd, autoGraph, supportsStatsKind, supportsTreeKind, supportsWebKind, supportsMediaKind };
  const result: CachedReply = { context, text: item.text, live, nodes: [] };
  if (!chartable && !RICH_BLOCK.test(source) && !(supportsMediaKind && /^ {0,3}!?\[/m.test(source))) {
    const body = markdown(source, 0, live);
    // Tern draws the original code fences itself; never re-lex their payload.
    const fence = /^ {0,3}(?:`{3,}|~{3,})(svg|mermaid|obj|ply|wrl|vrml|x3dv|stl|gltf|usda|usd)\s*$/im.exec(source);
    if (fence) body.p!.role = fence[1]!.toLowerCase() === "svg" ? "omp.figure.svg" : "omp.figure";
    result.nodes.push(body);
    cache.set(item, result);
    return result.nodes;
  }

  const normalized = source.replace(/\r\n?/g, "\n").replaceAll("\t", "    ");
  const prefix = live && prev?.live && prev.prefix && normalized.startsWith(prev.prefix.source) ? prev.prefix : undefined;
  if (prefix && prev) {
    result.nodes = prev.nodes.slice(0, prefix.count);
    result.prefix = prefix;
  }
  const nodes = result.nodes;
  const tail = normalized.slice(prefix?.source.length ?? 0);
  const tokens = lexMarkdown(tail);
  const definitions = live ? "" : linkDefinitions(tokens);
  const options = { ...context, definitions };
  let from = 0;
  let end = 0;
  const flush = (to: number, stream = false) => {
    const part = tail.slice(from, to);
    from = to;
    if (!part.trim()) return;
    const text = definitions && !part.includes(definitions) ? `${definitions}\n\n${part}` : part;
    nodes.push(markdown(text, nodes.length, stream));
  };
  let last = tokens.length - 1;
  while (last >= 0 && tokens[last]!.type === "space") last--;
  for (const [i, token] of tokens.entries()) {
    const start = end;
    // The lexer omits a single leading blank line from its token stream.
    if (!i && tail.startsWith("\n") && !token.raw.startsWith("\n")) end++;
    end += token.raw.length;
    if (chartable && isTable(token) && (!live || i < last)) {
      const chart = chartFence(token);
      if (!chart) continue;
      flush(end);
      const graph = markdown(chart, nodes.length);
      graph.p!.role = "omp.figure.chart";
      nodes.push(graph);
      if (live) result.prefix = { source: normalized.slice(0, (prefix?.source.length ?? 0) + end), count: nodes.length };
      continue;
    }
    const id = `${base}.figure${nodes.length}`;
    const figure = isDirective(token) ? renderDirective(token, id, options)
      : token.type === "html" || token.type === "paragraph" ? renderEmbed(token, id, options) : undefined;
    if (!figure) continue;
    flush(start);
    nodes.push(figure);
    from = end;
  }
  if (nodes.length) flush(tail.length, live);
  else nodes.push(markdown(source, 0, live));
  cache.set(item, result);
  return nodes;
}
