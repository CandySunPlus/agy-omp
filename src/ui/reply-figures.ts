import { localeFromSettings, t } from "../i18n/index.ts";
import { buildChart, planChart, worthCharting } from "../omp/auto-graph/chart-plan.ts";
import { renderChartSvg } from "../omp/auto-graph/chart-svg.ts";
import { analyzeTable } from "../omp/auto-graph/table-data.ts";
import { isDirective, lexMarkdown, linkDefinitions, type Token, type Tokens } from "../omp/markdown/lexer.ts";
import { endsInsideOpenFence, holdPartialTableRow, speculativeStreamingSource } from "../omp/markdown/stream.ts";
import type { TspNode } from "../tsp/types.ts";
import { renderDirective } from "./reply-directives.ts";
import { holdPartialEmbed, renderEmbed, standaloneImage } from "./reply-embeds.ts";
import type { TranscriptContext, TranscriptItem } from "./transcript.ts";

// Use the transcript snapshot, not a potentially different file on disk.
// Never allow file contents to terminate the fence and inject more blocks.
export function writtenFigure(id: string, path: string, source: string): TspNode | undefined {
  const ext = /\.(svg|mmd|mermaid|obj|ply|wrl|vrml|x3dv|stl|gltf|usda|usd)$/i.exec(path)?.[1]?.toLowerCase();
  if (!ext || source.length > 512 * 1024 || !source.trim() || source.includes("\0")) return;
  source = source.replace(/\r\n?/g, "\n");
  if (/^ {0,3}```/m.test(source)) return;
  const lang = ext === "mmd" ? "mermaid" : ext;
  return {
    id, k: "md", p: {
      key: id, role: "omp.tool.write.figure",
      text: `\`\`\`${lang}\n${source}${source.endsWith("\n") ? "" : "\n"}\`\`\``,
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
type Context = Pick<TranscriptContext, "cwd" | "autoGraph" | "supportsStatsKind" | "supportsTreeKind" | "supportsWebKind" | "supportsMediaKind" | "supportsMdKind" | "locale">
  & Partial<Pick<TranscriptContext, "settings">>;
interface CachedReply {
  context: Context;
  text: string;
  live: boolean;
  nodes: TspNode[];
  // A blank line ends a table even if no following prose has arrived.
  prefix?: { source: string; count: number };
}
const cache = new WeakMap<Reply, CachedReply>();
const TABLE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*\|/m;
const RICH_BLOCK = /^ {0,3}(?::{3,}(?:stats|metrics|steps|timeline|tree|cards?|grid)\b|<(?:iframe|img)\b)/im;
const FIGURE = /^ {0,3}(`{3,}|~{3,})[ \t]*(svg|mermaid|obj|ply|wrl|vrml|x3dv|stl|gltf|usda|usd)[ \t]*$/im;

// The lexer measures offsets after expanding tabs and normalizing newlines.
// Translate increasing token boundaries back into the actual message so native
// source views and streaming text appends keep the exact original bytes.
function sourceOffsets(source: string) {
  const special = /\r\n?|\t/g;
  let next = special.exec(source);
  let delta = 0;
  return (offset: number) => {
    while (next && next.index < offset + delta) {
      delta += next[0] === "\t" ? -3 : next[0].length - 1;
      next = special.exec(source);
    }
    return offset + delta;
  };
}

export function replyFigures(item: Reply, ctx: Context): readonly TspNode[] {
  const { cwd, autoGraph, supportsStatsKind, supportsTreeKind, supportsWebKind } = ctx;
  const base = `main.${item.id}`;
  if (ctx.supportsMdKind === false) {
    return [{ id: `${base}.body`, k: "text", p: { key: "body", text: item.text } }];
  }
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const live = item.live;
  // Never open a partially streamed filename.
  const supportsMediaKind = !live && ctx.supportsMediaKind;
  const markdown = (text: string, index: number, stream = false): TspNode => {
    const key = index ? `body${index}` : "body";
    return {
      id: `${base}.${key}`, k: "md",
      p: { key, cwd, text: stream ? speculativeStreamingSource(text) : text, ...(stream ? { stream: true, prepared: true } : {}) },
    };
  };
  if (item.interrupted) return [markdown(item.text, 0)];
  let prev = cache.get(item);
  if (prev && (prev.context.cwd !== cwd || prev.context.locale !== locale || prev.context.autoGraph !== autoGraph ||
    prev.context.supportsStatsKind !== supportsStatsKind || prev.context.supportsTreeKind !== supportsTreeKind ||
    prev.context.supportsWebKind !== supportsWebKind || prev.context.supportsMediaKind !== supportsMediaKind)) prev = undefined;
  if (prev && prev.text === item.text && prev.live === live) return prev.nodes;

  let source = item.text;
  if (live) {
    source = holdPartialTableRow(source);
    if (source.includes("<") && !endsInsideOpenFence(source)) source = holdPartialEmbed(source);
  }
  const chartable = autoGraph !== false && source.includes("|") && TABLE.test(source);
  const context = { cwd, locale, autoGraph, supportsStatsKind, supportsTreeKind, supportsWebKind, supportsMediaKind };
  const result: CachedReply = { context, text: item.text, live, nodes: [] };
  if (!chartable && !FIGURE.test(source) && !RICH_BLOCK.test(source) && !(supportsMediaKind && /^ {0,3}!?\[/m.test(source))) {
    result.nodes.push(markdown(source, 0, live));
    cache.set(item, result);
    return result.nodes;
  }

  const prefix = live && prev?.live && prev.prefix && item.text.startsWith(prev.text) ? prev.prefix : undefined;
  if (prefix && prev) {
    result.nodes = prev.nodes.slice(0, prefix.count);
    result.prefix = prefix;
  }
  const nodes = result.nodes;
  const tail = source.slice(prefix?.source.length ?? 0);
  const offset = sourceOffsets(tail);
  const tokens = lexMarkdown(tail);
  const definitions = live ? "" : linkDefinitions(tokens);
  const options = { ...context, definitions };
  let from = 0;
  let at = 0;
  const flush = (to: number, stream = false) => {
    const part = tail.slice(from, to);
    from = to;
    if (!part.trim()) return;
    const text = definitions && !part.includes(definitions) ? `${definitions}\n\n${part}` : part;
    nodes.push(markdown(text, nodes.length, stream));
  };
  for (const [i, token] of tokens.entries()) {
    // The lexer omits a single leading blank line from its token stream.
    if (!i && /^[\r\n]/.test(tail) && !token.raw.startsWith("\n")) at++;
    const start = offset(at);
    const tokenAt = at;
    at += token.raw.length;
    if (token.type === "paragraph" && token.tokens && /<img\b/i.test(token.raw)) {
      // Only lift standalone inline HTML, never a code span or surrounding prose.
      let pos = 0;
      for (const inline of token.tokens) {
        const left = pos;
        pos += inline.raw.length;
        if (inline.type !== "html" || !standaloneImage(inline.raw) ||
          !/^ {0,3}$/.test(token.raw.slice(token.raw.lastIndexOf("\n", left - 1) + 1, left)) ||
          !/^[ \t]*(?:\n|$)/.test(token.raw.slice(pos))) continue;
        const begin = offset(tokenAt + left);
        flush(begin);
        const previous = nodes.at(-1);
        const id = `${base}.embeds${nodes.length}`;
        const group = previous?.p?.role === "omp.embeds" ? previous
          : { id, k: "col", p: { key: id, role: "omp.embeds" }, c: [] as TspNode[] };
        if (group !== previous) nodes.push(group);
        const key = `${group.id}.image${group.c!.length}`;
        from = offset(tokenAt + pos);
        group.c!.push({ id: key, k: "md", p: { key, role: "omp.embed", cwd, text: tail.slice(begin, from) } });
      }
    }
    const end = offset(at);
    if (token.type === "code" && token.lang) {
      const fence = FIGURE.exec(token.raw);
      if (!fence || fence.index !== 0) continue;
      const opener = fence[1]!;
      const closer = /\n {0,3}(`{3,}|~{3,})[ \t]*\n?$/.exec(token.raw)?.[1];
      const closed = closer && closer[0] === opener[0] && closer.length >= opener.length;
      const svg = fence[2]!.toLowerCase() === "svg";
      // The lexer moves trailing newlines between code and space tokens
      // as more lines arrive. Keep them out of an already mounted preview.
      const begin = tail.slice(from, start).trim() ? start : from;
      const finish = closed && token.raw.endsWith("\n") ? end - (tail.endsWith("\r\n", end) ? 2 : 1) : end;
      flush(begin);
      if (live && svg && !closed) {
        const key = nodes.length ? `body${nodes.length}` : "body";
        nodes.push({ id: `${base}.${key}`, k: "text", p: {
          key, role: "omp.figure.pending", spans: [{ t: t(locale, "transcript.figure.drawing"), s: "dim" }],
        } });
      } else {
        // Keep the actual fence: Tern owns the palette, preview/source toggle
        // and code fallback when the diagram cannot be drawn.
        const figure = markdown(tail.slice(begin, finish), nodes.length, live && !closed);
        const drawable = closed && (svg ? /<svg[\s>/]/i.test(token.text) : token.text.trim());
        figure.p!.role = !drawable ? "omp.figure.code" : svg ? "omp.figure.svg" : "omp.figure";
        nodes.push(figure);
      }
      from = finish;
      continue;
    }
    if (chartable && isTable(token)) {
      if (live && i === tokens.length - 1) {
        // Reserve the chart's slot without planning a different SVG on every row.
        flush(tail.length, true);
        const key = `body${nodes.length}`;
        nodes.push({ id: `${base}.${key}`, k: "text", p: { key, role: "omp.figure.chart.pending" } });
        break;
      }
      const chart = chartFence(token);
      if (!chart) continue;
      flush(end);
      const graph = markdown(chart, nodes.length);
      graph.p!.role = "omp.figure.chart";
      nodes.push(graph);
      if (live && tokens[i + 1]?.type === "space") {
        result.prefix = { source: source.slice(0, (prefix?.source.length ?? 0) + end), count: nodes.length };
      }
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
