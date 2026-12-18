import type { TspNode } from "../tsp/types.ts";

// Only lift small category/value comparisons. Leave ambiguous Markdown, mixed
// units, identifiers and tables inside examples to Tern's Markdown renderer.
function cells(line: string): [string, string] | undefined {
  const parts = line.trim().replace(/^\||\|$/g, "").split("|");
  if (parts.length !== 2 || line.includes("\\|")) return;
  return [parts[0]!.trim(), parts[1]!.trim()];
}

function plainLabel(cell: string): string {
  return cell.replace(/^\[([^\]]+)\]\([^)]*\)$/, "$1").replace(/^(`|\*\*)(.+)\1$/, "$2");
}

function comparison(lines: string[], start: number, end: number, base: string): TspNode | undefined {
  const header = cells(lines[start]!);
  if (!header?.[0] || !header[1] || /^(id|编号|序号|端口|port|year|年份|版本|version)$/i.test(header[1])) return;
  const series = [];
  let unit: string | undefined;
  let max = 0;
  const labels = new Set<string>();
  for (let i = start + 2; i < end; i++) {
    const row = cells(lines[i]!);
    if (!row) return;
    const label = plainLabel(row[0]);
    if (!label || label.length > 48 || labels.has(label)) return;
    labels.add(label);
    const match = /^(\d+(?:\.\d+)?)\s*(%|[mµμn]?s|[KMGT]i?B|B|秒|毫秒|次|个)?$/.exec(plainLabel(row[1]));
    if (!match || (unit !== undefined && unit !== (match[2] ?? ""))) return;
    unit = match[2] ?? "";
    const value = Number(match[1]);
    if (value > Number.MAX_SAFE_INTEGER) return;
    max = Math.max(max, value);
    series.push({ label, value, title: `${label} · ${row[1]}` });
  }
  if (!max || series.every(point => point.value === max)) return;
  return {
    id: `${base}.chart${start}`,
    k: "chart",
    p: { key: `chart${start}`, kind: "bars", size: "md", min: 0, max, series, summary: header[1] },
  };
}

/** Preserve the source verbatim, inserting charts only at top-level block boundaries. */
export function chartedReply(text: string, base: string): TspNode[] | undefined {
  if (!text.includes("---") || /^ {0,3}\[[^\]]+\]:/m.test(text)) return;
  const lines = text.split("\n");
  const nodes: TspNode[] = [];
  let from = 0;
  let fence = "";
  let directiveDepth = 0;
  function prose(end: number): void {
    const key = from === 0 ? "body" : `body${from}`;
    const source = lines.slice(from, end).join("\n");
    if (source.trim()) nodes.push({ id: `${base}.${key}`, k: "md", p: { key, text: source } });
    from = end;
  }
  for (let i = 0; i < lines.length - 3; i++) {
    const line = lines[i]!;
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1]!;
      else if (marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = "";
      continue;
    }
    if (fence) continue;
    if (/^ {0,3}:{3,}\w/.test(line)) directiveDepth++;
    else if (directiveDepth && /^ {0,3}:{3,}\s*$/.test(line)) directiveDepth--;
    if (directiveDepth || !line.includes("|") || /^[\s>]/.test(line) || (i && lines[i - 1]!.trim())) continue;
    const divider = cells(lines[i + 1]!);
    if (!divider?.every(cell => /^:?-{3,}:?$/.test(cell))) continue;
    let end = i + 2;
    while (end < lines.length && lines[end]!.trim()) end++;
    const count = end - i - 2;
    if (count < 2 || count > 12) continue;
    const chart = comparison(lines, i, end, base);
    if (!chart) continue;
    prose(end);
    nodes.push(chart);
    i = end - 1;
  }
  if (!nodes.length) return;
  prose(lines.length);
  return nodes;
}
