import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { lexMarkdown } from "../src/omp/markdown/lexer.ts";
import { holdPartialEmbed, renderEmbed } from "../src/ui/reply-embeds.ts";

const project = resolve("/work/project");

function render(source: string, supportsWebKind = true) {
  return renderEmbed(lexMarkdown(source)[0]!, "answer.frame", { cwd: project, supportsWebKind });
}

test("a standalone page uses the native web caption or an actionable link", () => {
  const source = `<iframe title=' A &amp; B ' src="https://example.org?a=1&amp;b=2"></iframe>`;
  const url = "https://example.org/?a=1&b=2";
  expect(render(source)).toEqual({ id: "answer.frame", k: "web", p: { key: "answer.frame", role: "omp.embed", url, title: "A & B" } });
  expect(render(source, false)).toMatchObject({ k: "text", p: { spans: [{ t: "A & B", href: url }] } });
  expect(render("<IFRAME SRC=http://localhost:3000/app/>")?.p?.url).toBe("http://localhost:3000/app/");
});

test("local previews keep URL semantics relative to the reply workspace", () => {
  const url = `${pathToFileURL(resolve(project, "site", "a b.html")).href}?theme=light#top`;
  const sources = ["./site/a b.html?theme=light#top", url];
  if (process.platform !== "win32") sources.push("/work/project/site/a%20b.html?theme=light#top");
  for (const src of sources) {
    expect(render(`<iframe src="${src}"></iframe>`)?.p?.url).toBe(url);
  }
  expect(render('<iframe src="index.htm" />', false)?.p?.spans).toEqual([
    { t: "index.htm", href: pathToFileURL(resolve(project, "index.htm")).href },
  ]);
});

test("untrusted addresses produce neither a live page nor a clickable fallback", () => {
  for (const src of [
    "javascript:alert(1)", "data:text/html,hello", "ftp://example.org/a.html", "https://", "//other/a.html",
    "\\\\other\\a.html", "file://host/work/project/a.html", pathToFileURL(resolve(`${project}-other`, "a.html")).href, "/etc/passwd",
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

test("only standalone workspace media links become native viewers", () => {
  const cwd = mkdtempSync(join(tmpdir(), "agy-embed-"));
  try {
    const path = join(cwd, "sample 1.pdf");
    writeFileSync(path, "%PDF-1.7");
    const link = "[Report](./sample%201.pdf)";
    const embed = (source: string, supportsMediaKind = true) =>
      renderEmbed(lexMarkdown(source)[0]!, "reply.page", { cwd, supportsMediaKind });
    for (const source of [link, `!${link}`]) {
      expect(embed(source)).toMatchObject({ k: "media", p: { path } });
      expect(embed(source, false)).toBeUndefined();
    }
    for (const source of [`See ${link}`, `\`${link}\``, `> ${link}`, "[Report](https://example.org/report.pdf)"]) {
      expect(embed(source)).toBeUndefined();
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("streaming holds only the final unfinished embed line", () => {
  const before = "Intro\n\n";
  for (const tag of ['<iframe src="page.html"></iframe>', '  <img src="image.png" />']) {
    expect(holdPartialEmbed(before + tag.slice(0, 12))).toBe(before);
    expect(holdPartialEmbed(before + tag)).toBe(before + tag);
  }
  const frame = before + '<iframe src="page.html">';
  for (let i = 1; i < "</iframe>".length; i++) {
    expect(holdPartialEmbed(frame + "</iframe>".slice(0, i))).toBe(frame);
  }
  expect(holdPartialEmbed(frame + "not a standalone frame")).toBe(before);
  const prose = "Explain <iframe src=";
  expect(holdPartialEmbed(prose)).toBe(prose);
});
