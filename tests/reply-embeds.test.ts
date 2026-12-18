import { expect, test } from "bun:test";
import { lexMarkdown } from "../src/omp/markdown/lexer.ts";
import { holdPartialEmbed, renderEmbed } from "../src/ui/reply-embeds.ts";

function render(source: string, supportsWebKind = true) {
  return renderEmbed(lexMarkdown(source)[0]!, "answer.frame", { cwd: "/work/project", supportsWebKind });
}

test("a standalone page uses the native web caption or an actionable link", () => {
  const source = `<iframe title=' A &amp; B ' src="https://example.org?a=1&amp;b=2"></iframe>`;
  const url = "https://example.org/?a=1&b=2";
  expect(render(source)).toEqual({ id: "answer.frame", k: "web", p: { key: "answer.frame", url, title: "A & B" } });
  expect(render(source, false)).toMatchObject({ k: "text", p: { spans: [{ t: "A & B", href: url }] } });
  expect(render("<IFRAME SRC=http://localhost:3000/app/>")?.p?.url).toBe("http://localhost:3000/app/");
});

test("local previews keep URL semantics relative to the reply workspace", () => {
  const url = "file:///work/project/site/a%20b.html?theme=light#top";
  for (const src of ["./site/a b.html?theme=light#top", "/work/project/site/a%20b.html?theme=light#top", url]) {
    expect(render(`<iframe src="${src}"></iframe>`)?.p?.url).toBe(url);
  }
  expect(render('<iframe src="index.htm" />', false)?.p?.spans).toEqual([
    { t: "index.htm", href: "file:///work/project/index.htm" },
  ]);
});

test("untrusted addresses produce neither a live page nor a clickable fallback", () => {
  for (const src of [
    "javascript:alert(1)", "data:text/html,hello", "ftp://example.org/a.html", "https://", "//other/a.html",
    "\\\\other\\a.html", "file://host/work/project/a.html", "file:///work/project-other/a.html", "/etc/passwd",
    "file:////work/project/a.html", "../a.html", "%2e%2e/a.html", "..%2fa.html", "..%5ca.html", "config.json?name=a.html", "a%00.html",
  ]) {
    const source = `<iframe src="${src}"></iframe>`;
    expect(render(source)).toBeUndefined();
    expect(render(source, false)).toBeUndefined();
  }
});

test("images, examples, inline tags and nonempty frames stay Markdown", () => {
  const frame = '<iframe src="page.html"></iframe>';
  for (const source of [
    '<img src="image.png" width="200">', `See ${frame}`, `\`${frame}\``, `> ${frame}`, `~~~html\n${frame}\n~~~`,
    '<iframe title="fake src=page.html"></iframe>', '<iframe src="page.html">text</iframe>', `${frame}${frame}`,
  ]) expect(render(source)).toBeUndefined();
});

test("streaming holds only the final unfinished embed line", () => {
  const before = "Intro\n\n";
  for (const tag of ['<iframe src="page.html"></iframe>', '  <img src="image.png" />']) {
    expect(holdPartialEmbed(before + tag.slice(0, 12))).toBe(before);
    expect(holdPartialEmbed(before + tag)).toBe(before + tag);
  }
  const prose = "Explain <iframe src=";
  expect(holdPartialEmbed(prose)).toBe(prose);
});
