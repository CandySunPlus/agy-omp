import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { replyFigures, writtenFigure } from "../src/ui/reply-figures.ts";
import type { TranscriptItem } from "../src/ui/transcript.ts";

const workspace = resolve("/workspace");
const context = { cwd: workspace, supportsWebKind: true, supportsStatsKind: true, supportsTreeKind: true };
const table = "| Quarter | Revenue |\n| --- | --- |\n| Q1 | 10 |\n| Q2 | 20 |\n| Q3 | 30 |\n| Q4 | 40 |";

test("incremental charts match a fresh render as tables and later prose arrive", () => {
  const reply: TranscriptItem = { kind: "reply", id: "a", at: 1, live: true, text: "" };
  const document = `Intro.\r\n\n\`\`\`ts\n\tconst x = 1;\n\`\`\`\n\n${table}\n\nBetween.\n\n${table}\n\nClosing words.`;
  for (let i = 1; i <= document.length; i += 3) {
    reply.text = document.slice(0, i);
    expect(replyFigures(reply, context)).toEqual(replyFigures({ ...reply }, context));
  }
  reply.text = document;
  const result = replyFigures(reply, context);
  expect(result.map(n => n.p?.text).filter(t => String(t).startsWith("```svg"))).toHaveLength(2);
  expect(result.at(-1)?.p).toMatchObject({ stream: true, text: expect.stringContaining("Closing words.") });
});

test("only settled media links open, including when host capabilities change after rendering", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agy-media-link-"));
  try {
    writeFileSync(join(cwd, "sample.pdf"), "%PDF-1.7");
    const item: TranscriptItem = { kind: "reply", id: "doc", at: 1, live: true, text: "[Report](sample.pdf)" };
    const render = (supportsMediaKind: boolean) => replyFigures(item, { cwd, supportsMediaKind })[0];
    expect(render(true)?.k).toBe("md");
    item.live = false;
    expect(render(false)?.k).toBe("md");
    expect(render(true)).toMatchObject({ k: "media", p: { path: join(cwd, "sample.pdf") } });
    expect(render(false)).toMatchObject({ k: "md", p: { text: item.text } });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("mixed figures preserve order, links, complete native Markdown and capability fallbacks", () => {
  const text = `\n[Intro][ref]\n\n${table}\n\n:::stats\n- 42 · tests\n:::\n\n<img src="pic.png" width="50%">\n\n<iframe src="demo.html" title="demo"></iframe>\n\n[End][ref]\n\n[ref]: https://example.org`;
  const item: TranscriptItem = { kind: "reply", id: "mixed", at: 1, live: false, text };
  const nodes = replyFigures(item, context);
  expect(nodes.map(n => n.k)).toEqual(["md", "md", "stats", "col", "web", "md"]);
  expect(nodes[0]?.p?.text).toContain("[ref]: https://example.org");
  expect(nodes[0]?.p?.text).toContain("| Q4 | 40 |");
  expect(nodes[2]?.p?.items).toMatchObject([{ label: "tests", value: "42" }]);
  const demoUrl = pathToFileURL(resolve(workspace, "demo.html")).href;
  expect(nodes[3]?.c?.[0]?.p).toMatchObject({ cwd: workspace, text: '<img src="pic.png" width="50%">' });
  expect(nodes[4]?.p?.url).toBe(demoUrl);
  expect(nodes[5]?.p?.text).toContain("[End][ref]");
  expect(new Set(nodes.map(n => n.id)).size).toBe(nodes.length);
  const fallback = replyFigures(item, { cwd: context.cwd, autoGraph: false });
  expect(fallback.some(n => n.k === "stats" || n.k === "web" || String(n.p?.text).startsWith("```svg"))).toBe(false);
  expect(fallback.find(n => n.k === "text")?.p?.spans).toEqual([{ t: "demo", href: demoUrl }]);
});

test("SVG, Mermaid and example code remain literal Markdown; incomplete embed tags are held outside fences", () => {
  const text = '```svg\n<svg viewBox="0 0 200 30"/>\n```\n\n```mermaid\nflowchart LR\n A --> B\n```';
  const item: TranscriptItem = { kind: "reply", id: "f", at: 1, live: true, text: `${text}\n\n<iframe src="` };
  const figures = replyFigures(item, context);
  expect(figures.map(node => node.p?.role)).toEqual(["omp.figure.svg", "omp.figure"]);
  expect(figures.map(node => node.p?.text).join("")).toBe(text);
  item.text = `${text}\n\n\`\`\`html\n<iframe src="`;
  expect(replyFigures(item, context).map(node => node.p?.text).join("")).toBe(item.text);
  item.text += 'demo.html"></iframe>\n```';
  item.live = false;
  expect(replyFigures(item, context).map(node => node.p?.text).join("")).toBe(item.text);
});

test("an SVG holds one slot until its matching fence closes, then stays mounted as prose streams", () => {
  const intro = "A\tB\r\n\r\n";
  const fence = "~~~~ svg\r\n<svg>\r\n\t<text>~~~</text>\r\n~~~\r\n</svg>\r\n~~~~";
  const item: TranscriptItem = { kind: "reply", id: "v", at: 1, live: true, text: intro + fence.slice(0, -1) };
  const pending = replyFigures(item, context);
  expect(pending[0]?.p?.text).toBe(intro);
  expect(pending[1]).toMatchObject({ k: "text", p: { role: "omp.figure.pending", spans: [{ t: "Drawing SVG…", s: "dim" }] } });
  expect(replyFigures(item, { ...context, locale: "zh" })[1]?.p?.spans).toEqual([{ t: "正在绘制 SVG…", s: "dim" }]);
  item.text += "~";
  const ready = replyFigures(item, context);
  expect(ready[1]).toMatchObject({ id: pending[1]!.id, k: "md", p: { text: fence, role: "omp.figure.svg" } });
  for (const suffix of ["\r\n", "\r\n", "more", "\n\n```svg\n<sv"]) {
    item.text += suffix;
    expect(ready).toEqual(replyFigures(item, context).slice(0, 2));
  }
  expect(replyFigures(item, context).at(-1)?.p?.role).toBe("omp.figure.pending");
  item.live = false;
  const final = replyFigures(item, context);
  expect(final.at(-1)?.p?.role).toBe("omp.figure.code");
  expect(final.map(node => node.p?.text).join("")).toBe(item.text);
  item.interrupted = true;
  expect(replyFigures(item, context).map(node => node.p?.text)).toEqual([item.text]);
});

test("examples, unsupported hosts and broken figures retain the original source", () => {
  const example = "````md\n```svg\n<svg/>\n```\n````";
  const item: TranscriptItem = { kind: "reply", id: "fallback", at: 1, live: true, text: example };
  expect(replyFigures(item, context)[0]?.p?.role).toBeUndefined();
  item.text = "```svg\nnot an SVG\n```";
  expect(replyFigures(item, context)[0]?.p).toMatchObject({ role: "omp.figure.code", text: item.text });
  expect(replyFigures(item, { ...context, supportsMdKind: false })[0]).toMatchObject({ k: "text", p: { text: item.text } });
  expect(writtenFigure("bad", "demo.svg", "<svg/>\r```\r<iframe src='demo.html'>")).toBeUndefined();
});

test("the pending chart never renders a partial row or survives a non-chartable result", () => {
  const item: TranscriptItem = { kind: "reply", id: "chart", at: 1, live: true, text: table };
  const pending = replyFigures(item, context);
  expect(pending[0]?.p).toMatchObject({ stream: true, prepared: true });
  expect(pending[0]?.p?.text).not.toContain("Q4");
  expect(pending[1]).toMatchObject({ k: "text", p: { role: "omp.figure.chart.pending" } });
  item.text += "\n\n";
  const closed = replyFigures(item, context);
  expect(closed[1]?.p?.role).toBe("omp.figure.chart");
  item.text += "Done";
  const finished = replyFigures(item, context);
  expect(closed).toEqual(finished.slice(0, 2));
  expect(finished[1]).toMatchObject({ id: pending[1]!.id, k: "md", p: { role: "omp.figure.chart" } });
  expect(finished[0]?.p?.text).toContain("Q4");
  expect(finished[2]?.p?.stream).toBe(true);
  item.text = table;
  expect(replyFigures(item, context)).toEqual(pending);
  expect(replyFigures(item, { ...context, autoGraph: false })).toHaveLength(1);
  item.text = table.replace(/\d0/g, "N/A");
  item.live = false;
  expect(replyFigures(item, context).map(node => node.p?.text)).toEqual([item.text]);
});

test("only standalone images share a native gallery, including successive lines within prose", () => {
  const first = '<img src="a.png" width="75%">';
  const second = '<img src="b.png">';
  const text = `Intro\n${first}\n${second}\nCaption\n\n\`${first}\`\n\nInline ${second}`;
  const item: TranscriptItem = { kind: "reply", id: "images", at: 1, live: false, text };
  const nodes = replyFigures(item, context);
  expect(nodes.map(node => node.p?.role)).toEqual([undefined, "omp.embeds", undefined]);
  expect(nodes[1]?.c?.map(node => node.p?.text)).toEqual([first, second]);
  expect(nodes[2]?.p?.text).toContain(`Caption\n\n\`${first}\`\n\nInline ${second}`);
});
