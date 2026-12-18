import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replyFigures } from "../src/ui/reply-figures.ts";
import type { TranscriptItem } from "../src/ui/transcript.ts";

const context = { cwd: "/workspace", supportsWebKind: true, supportsStatsKind: true, supportsTreeKind: true };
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
  expect(nodes.map(n => n.k)).toEqual(["md", "md", "stats", "md", "web", "md"]);
  expect(nodes[0]?.p?.text).toContain("[ref]: https://example.org");
  expect(nodes[0]?.p?.text).toContain("| Q4 | 40 |");
  expect(nodes[2]?.p?.items).toMatchObject([{ label: "tests", value: "42" }]);
  expect(nodes[3]?.p).toMatchObject({ cwd: "/workspace", text: expect.stringContaining('<img src="pic.png" width="50%">') });
  expect(nodes[4]?.p?.url).toBe("file:///workspace/demo.html");
  expect(nodes[5]?.p?.text).toContain("[End][ref]");
  expect(new Set(nodes.map(n => n.id)).size).toBe(nodes.length);
  const fallback = replyFigures(item, { cwd: context.cwd, autoGraph: false });
  expect(fallback.some(n => n.k === "stats" || n.k === "web" || String(n.p?.text).startsWith("```svg"))).toBe(false);
  expect(fallback.find(n => n.k === "text")?.p?.spans).toEqual([{ t: "demo", href: "file:///workspace/demo.html" }]);
});

test("SVG, Mermaid and example code remain literal Markdown; incomplete embed tags are held outside fences", () => {
  const text = '```svg\n<svg viewBox="0 0 200 30"/>\n```\n\n```mermaid\nflowchart LR\n A --> B\n```';
  const item: TranscriptItem = { kind: "reply", id: "f", at: 1, live: true, text: `${text}\n\n<iframe src="` };
  expect(replyFigures(item, context)[0]?.p?.text).toBe(`${text}\n\n`);
  item.text = `${text}\n\n\`\`\`html\n<iframe src="`;
  expect(replyFigures(item, context)[0]?.p?.text).toBe(item.text);
  item.text += 'demo.html"></iframe>\n```';
  item.live = false;
  expect(replyFigures(item, context).map(n => n.p?.text)).toEqual([item.text]);
});
