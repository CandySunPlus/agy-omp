import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MAX_TOOL_BYTES, toolJSON } from "../src/tools/contract.ts";
import { searchTools } from "../src/tools/search.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function workspace() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "agy-search-")));
  dirs.push(base);
  const cwd = join(base, "work space");
  mkdirSync(join(cwd, "src"), { recursive: true });
  return { cwd, signal: AbortSignal.timeout(5000) };
}

const tools = searchTools(() => ({ ompTools: true }), process.cwd());
const grep = tools.find(t => t.name === "omp_grep")!;
const glob = tools.find(t => t.name === "omp_glob")!;
const local = test.skipIf(!Bun.which("rg"));

local("grep returns ten lines on either side and tells callers how to correct excessive context", async () => {
  const ctx = workspace();
  const path = "src/example.ts";
  writeFileSync(join(ctx.cwd, path), Array.from({ length: 23 }, (_, i) => i === 11 ? "needle" : `line ${i + 1}`).join("\n"));
  const args = { path, pattern: "needle" };
  const result = await grep.run({ ...args, context: 10 }, ctx);
  expect(result.details.context.map(row => row.line)).toEqual([
    2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22,
  ]);
  await expect(grep.run({ ...args, context: 12 }, ctx)).rejects.toThrow(/context.*0.*10/i);
});

local("grep preserves UTF-8, line numbers and overlapping context; pagination counts only matching lines", async () => {
  const ctx = workspace();
  const path = "src/-文件 : a.ts";
  writeFileSync(join(ctx.cwd, path), "first\r\n--Hidden 1\r\nshared\r\n--hidden 2\r\nlast\r\n");
  const args = { path: "src", pattern: "--hidden [0-9]", caseSensitive: false, context: 1 };
  const first = { path, line: 2, text: "--Hidden 1" }, second = { path, line: 4, text: "--hidden 2" };
  const before = { path, line: 1, text: "first" }, shared = { path, line: 3, text: "shared" }, after = { path, line: 5, text: "last" };
  expect((await grep.run(args, ctx)).details).toMatchObject({ matches: [first, second], context: [before, shared, after], fileCount: 1, matchCount: 2, truncated: false });
  expect((await grep.run({ ...args, limit: 1 }, ctx)).details).toMatchObject({ matches: [first], context: [before, shared], truncated: true, next: { offset: 1 } });
  expect((await grep.run({ ...args, limit: 1, offset: 1 }, ctx)).details).toMatchObject({ matches: [second], context: [shared, after], truncated: false });
  expect((await grep.run({ ...args, path, caseSensitive: true }, ctx)).details.matches).toEqual([second]);
});

local("glob and grep cannot override ignore files or disclose hidden credentials, linked files or linked parents", async () => {
  const ctx = workspace();
  const { cwd } = ctx;
  writeFileSync(join(cwd, ".gitignore"), "skip.ts\n");
  writeFileSync(join(cwd, "src/.ignore"), "omit.ts\n");
  mkdirSync(join(cwd, "src/.git"));
  for (const file of ["skip.ts", "omit.ts", ".env.local", "credentials.json", "private.key", ".git/private.ts"]) {
    writeFileSync(join(cwd, "src", file), "needle private");
  }
  writeFileSync(join(cwd, "src/.visible.ts"), "needle visible");
  writeFileSync(join(cwd, "../outside.ts"), "needle private");
  symlinkSync(join(cwd, "../outside.ts"), join(cwd, "src/link.ts"));
  symlinkSync(join(cwd, ".."), join(cwd, "src/escape"));
  const args = { path: "src", hidden: true };
  const listed = await glob.run({ ...args, pattern: "**/*" }, ctx);
  expect(listed.details.files).toEqual(["src/.ignore", "src/.visible.ts"]);
  expect((await grep.run({ path: "src/skip.ts", pattern: "needle" }, ctx)).details.matches).toEqual([]);
  for (const filter of [undefined, "*.ts"]) {
    const found = await grep.run({ ...args, pattern: "needle", glob: filter }, ctx);
    expect(found.details.matches).toEqual([{ path: "src/.visible.ts", line: 1, text: "needle visible" }]);
    expect(JSON.stringify(found)).not.toContain("private");
  }
  for (const path of ["src/.env.local", "src/escape", "src/link.ts", "../outside.ts", "src/../src"]) {
    await expect(grep.run({ pattern: "needle", path }, ctx)).rejects.toThrow();
  }
  for (const pattern of ["../*.ts", "/tmp/**/*.ts", "x/../../*.ts", "..\\*.ts"]) {
    await expect(glob.run({ pattern }, ctx)).rejects.toThrow();
  }
});

local("search rejects internal file and directory symlinks as explicit scopes", async () => {
  const ctx = workspace();
  const { cwd } = ctx;
  writeFileSync(join(cwd, "src/a.ts"), "needle");
  symlinkSync("src", join(cwd, "linked"), "dir");
  symlinkSync("src/a.ts", join(cwd, "linked.ts"));
  for (const path of ["linked", "linked/a.ts", "linked.ts"]) {
    await expect(grep.run({ path, pattern: "needle" }, ctx)).rejects.toThrow("Symlinks");
  }
  await expect(glob.run({ path: "linked", pattern: "*.ts" }, ctx)).rejects.toThrow("Symlinks");
  await expect(glob.run({ path: join(cwd, "src"), pattern: "*.ts" }, ctx)).rejects.toThrow("workspace-relative");
  expect((await glob.run({ path: "./src/", pattern: "*.ts" }, ctx)).details).toMatchObject({ scopePath: "src", files: ["src/a.ts"] });
});

local("bare and directory globs paginate deterministically and never interpret filenames as flags", async () => {
  const ctx = workspace();
  for (const f of ["--help.ts", "src/a.tsx", "src/b.ts", "src/c.txt"]) writeFileSync(join(ctx.cwd, f), "");
  const pattern = "*.{ts,tsx}";
  expect((await glob.run({ pattern, limit: 2 }, ctx)).details).toMatchObject({ files: ["--help.ts", "src/a.tsx"], truncated: true, next: { offset: 2 } });
  expect((await glob.run({ pattern, limit: 2, offset: 2 }, ctx)).details).toMatchObject({ files: ["src/b.ts"], truncated: false });
  expect((await glob.run({ pattern: "src/**/*.ts" }, ctx)).details.files).toEqual(["src/b.ts"]);
});

local("explicit ./ globs stay at the search root while bare names still recurse", async () => {
  const ctx = workspace();
  mkdirSync(join(ctx.cwd, "src/sub"));
  for (const path of ["top.ts", "src/a.ts", "src/sub/b.ts"]) writeFileSync(join(ctx.cwd, path), "needle");
  expect((await glob.run({ pattern: "./*", limit: 1 }, ctx)).details).toMatchObject({ files: ["top.ts"], truncated: false });
  expect((await glob.run({ path: "src", pattern: "./*.ts" }, ctx)).details.files).toEqual(["src/a.ts"]);
  expect((await glob.run({ path: "src", pattern: "*" }, ctx)).details.files).toEqual(["src/a.ts", "src/sub/b.ts"]);
  expect((await glob.run({ pattern: "./**/*.ts" }, ctx)).details.files).toEqual(["src/a.ts", "src/sub/b.ts", "top.ts"]);
  expect((await grep.run({ pattern: "needle", glob: "./*.ts" }, ctx)).details.matches.map(m => m.path)).toEqual(["top.ts"]);
});

local("glob's byte-limited pages preserve sorted, escaped Unicode paths exactly once", async () => {
  const ctx = workspace();
  const paths = Array.from({ length: 80 }, (_, i) => `src/${String(i).padStart(2, "0")}-${'字"'.repeat(45)}.ts`);
  for (const path of paths) writeFileSync(join(ctx.cwd, path), "");
  const files: string[] = [];
  do {
    const result = await glob.run({ pattern: "*.ts", offset: files.length }, ctx);
    const { details } = result;
    expect(result.text).toBeUndefined();
    expect(Buffer.byteLength(toolJSON("omp_glob", result))).toBeLessThanOrEqual(MAX_TOOL_BYTES);
    expect(details.fileCount).toBeGreaterThan(0);
    files.push(...details.files);
    if (!details.next) {
      expect(details.truncated).toBe(false);
      break;
    }
    expect(details).toMatchObject({ truncated: true, next: { offset: files.length } });
  } while (files.length <= paths.length);
  expect(files).toEqual(paths);
});

local("grep defers whole matches when a page fills and never advances for context", async () => {
  const ctx = workspace();
  const path = "src/unicode.ts";
  const matches = Array.from({ length: 16 }, (_, i) => `needle ${i}: ${'𐐀字"\\\t'.repeat(90)}`);
  writeFileSync(join(ctx.cwd, path), matches.map((text, i) => `before ${i}\n${text}\nafter ${i}\n`).join(""));
  const found: string[] = [];
  do {
    const result = await grep.run({ pattern: "needle", context: 1, offset: found.length }, ctx);
    const { details } = result;
    expect(result.text).toBeUndefined();
    expect(Buffer.byteLength(toolJSON("omp_grep", result))).toBeLessThanOrEqual(MAX_TOOL_BYTES);
    expect(details.matchCount).toBeGreaterThan(0);
    expect(details.fileCount).toBe(1);
    expect(details.context.map(row => row.text)).toEqual(details.matches.flatMap(row => {
      const i = (row.line - 2) / 3;
      return [`before ${i}`, `after ${i}`];
    }));
    found.push(...details.matches.map(row => row.text));
    if (!details.next) {
      expect(details.truncated).toBe(false);
      break;
    }
    expect(details).toMatchObject({ truncated: true, next: { offset: found.length } });
  } while (found.length <= matches.length);
  expect(found).toEqual(matches);
});

local("oversized matches still advance and a clipped final line or missing context has no phantom page", async () => {
  const ctx = workspace();
  const large = '𐐀"\\字\t'.repeat(10_000);
  writeFileSync(join(ctx.cwd, "src/long"), `needle ${large}\nneedle ${large}\nsmall\n`);
  const args = { pattern: "needle" };
  const first = await grep.run(args, ctx);
  expect(first.details.next).toEqual({ offset: 1 });
  const last = await grep.run({ ...args, ...first.details.next }, ctx);
  expect(last.details.next).toBeUndefined();
  for (const [i, result] of [first, last].entries()) {
    expect(Buffer.byteLength(toolJSON("omp_grep", result))).toBeLessThanOrEqual(MAX_TOOL_BYTES);
    expect(result.details).toMatchObject({ matchCount: 1, truncated: true, matches: [{ line: i + 1 }] });
    expect(result.details.hint).toMatch(/If needed.*omp_read.*start and end.*matching line/);
    const { text } = result.details.matches[0];
    expect(text).toMatch(/^needle .+…$/);
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
  }
  const small = await grep.run({ pattern: "small", context: 1 }, ctx);
  expect(small.details).toMatchObject({ matches: [{ line: 3, text: "small" }], truncated: true });
  expect(small.details.hint).toContain("context");
  expect(small.details.next).toBeUndefined();
});

local("grep distinguishes no matches from invalid regex, redacts tokens, and stops large results early", async () => {
  const ctx = workspace();
  const key = "ghp_" + "Ab12".repeat(9);
  writeFileSync(join(ctx.cwd, "large"), `token ${key}\n` + "many\n".repeat(50_000));
  const found = await grep.run({ pattern: "token|many", limit: 2 }, ctx);
  expect(JSON.stringify(found)).not.toContain(key);
  expect(found.details).toMatchObject({ matchCount: 2, truncated: true });
  expect((await grep.run({ pattern: "missing" }, ctx)).details).toMatchObject({ matches: [], truncated: false });
  await expect(grep.run({ pattern: "[" }, ctx)).rejects.toThrow(/ripgrep/);
  await expect(grep.run({ pattern: "many" }, { ...ctx, signal: AbortSignal.abort() })).rejects.toThrow();
});

test.skipIf(process.platform === "win32")("find keeps CLI scores, scope, fallback and real counters when the judge exits unavailable", async () => {
  const { cwd } = workspace();
  const rel = "src/a.ts";
  writeFileSync(join(cwd, rel), "const needle = 1;");
  symlinkSync("src", join(cwd, "linked"), "dir");
  const hit = { rel, contentScore: 0.9, linesSeen: 1, truncated: false, ranges: [{ start: 1, end: 1, p: 0.9, snippet: "const needle = 1;" }] };
  const fallback = { rel, line: 1, snippet: "const needle = 1;" };
  const stats = { listed: 3, judged: 2, inputTokens: 13, outputTokens: 5, requests: 3, cost: 0.04, failed: 1 };
  const reply = { coverage: "partial", elapsedMs: 128, threshold: 0.2, keywords: ["needle"], stats: { ...stats, failures: ["sensitive provider error"] },
    hits: [hit, { ...hit, rel: "src/.env" }, { ...hit, rel: "../outside" }], timeout: { verified: 1, passages: 2 } };
  // An isolated PATH guarantees this test cannot invoke an installed, billable provider.
  const bin = dirname(cwd);
  writeFileSync(join(bin, "omp"), `#!${process.execPath}\nconst args = process.argv.slice(2);
    const reply = ${JSON.stringify(reply)};
    if (args.at(-2) === 'empty') process.exit(1);
    if (args.at(-2) === 'failure') process.exitCode = 2;
    if (args.at(-2) === 'lingering') {
      // Exercise real pipe inactivity in a separate process: first a pause
      // inside the document, then a helper keeping the finished CLI alive.
      const json = JSON.stringify(reply, null, 2);
      const split = json.indexOf('}') + 1;
      process.stdout.write(json.slice(0, split));
      await Bun.sleep(400);
      process.stdout.write(json.slice(split) + '\\n');
      await Bun.sleep(10000);
      process.exit(2);
    }
    if (args.at(-2) === 'unavailable') {
      Object.assign(reply, { coverage: 'unavailable', hits: [], lexicalFallback: [${JSON.stringify(fallback)}, {rel:'src/.env',line:2,snippet:'sensitive'}] });
      process.exitCode = 1;
    }
    if (args.at(-2) === 'filtered') {
      reply.coverage = 'unavailable';
      reply.hits = [];
      reply.lexicalFallback = ['other/a.ts', 'src/.env'].map(rel => ({rel, line:1, snippet:'sensitive'}));
    }
    if (args.at(-2) === 'many') {
      const range = reply.hits[0].ranges[0];
      reply.lexicalFallback = [${JSON.stringify(fallback)}];
      const snippet = '𐐀字"\\\\\\t'.repeat(2500);
      reply.hits = Array.from({length: 70}, (_, i) => ({
        ...reply.hits[0], rel: 'src/' + i + '.ts', ranges: [{...range, snippet: i === 1 ? range.snippet : snippet}]
      }));
    }
    if (args.at(-2) === 'literal') {
      reply.coverage = 'unavailable';
      reply.hits = [];
      reply.lexicalFallback = Array.from({length: 100}, (_, i) => ({
        rel:'src/a.ts', line:i+1, snippet:'字'.repeat(1000)
      }));
    }
    reply.keywords = args;
    console.log(JSON.stringify(reply));`, { mode: 0o755 });
  const module = new URL("../src/tools/search.ts", import.meta.url).href;
  const child = Bun.spawn([process.execPath, "-e", `
    import { searchTools } from ${JSON.stringify(module)};
    import { ompBinary } from ${JSON.stringify(new URL("../src/omp/runtime.ts", import.meta.url).href)};
    const cwd = process.cwd();
    if (ompBinary(cwd) !== ${JSON.stringify(join(bin, "omp"))}) throw new Error('Expected isolated CLI');
    const [tool] = searchTools(() => ({ ompFind: true }), cwd);
    const run = (query, path = 'src') => tool.run({ query, path, grep_keywords:['--hidden', 'two words'] }, {cwd, signal:AbortSignal.timeout(3000)});
    console.log(JSON.stringify([await run('--offline'), await run('unavailable'), await run('empty').catch(e => e.message),
      await run('failure').catch(e => e.message), await run('linked scope', 'linked').catch(e => e.message),
      await run('many'), await run('literal'), await run('filtered'), await run('lingering'),
      await tool.run({query:'empty', offset:1}, {cwd, signal:AbortSignal.timeout(3000)}).catch(e => e.message)]));`],
    { cwd, env: { PATH: bin }, stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  const [partial, unavailable, empty, failure, linked, many, literal, filtered, lingering, continuation] = JSON.parse(output);
  expect(lingering.details).toMatchObject({ hits: [hit], stats, coverage: "partial", timeout: reply.timeout });
  for (const error of [empty, failure]) {
    expect(error).toContain("native text or filename search");
    expect(error).not.toMatch(/omp_grep|omp_glob/);
  }
  expect(linked).toContain("Symlinks");
  expect(partial.details).toMatchObject({ query: "--offline", scopePath: "src", hits: [hit], stats, elapsedMs: 128, timeout: reply.timeout, coverage: "partial" });
  expect(partial.details.keywords).toEqual(["find", "--json", "--quiet", "--keyword=--hidden", "--keyword=two words", "--", "--offline", join(cwd, "src")]);
  expect(unavailable.details).toMatchObject({ hits: [], coverage: "unavailable", lexicalFallback: [fallback] });
  expect(unavailable.details.hint).toContain("Unranked");
  expect(continuation).toContain("does not paginate");
  for (const result of [partial, unavailable, many, literal, filtered]) {
    expect(result.text).toBeUndefined();
    expect(result.details).not.toHaveProperty("next");
    expect(Buffer.byteLength(toolJSON("omp_find", result))).toBeLessThanOrEqual(MAX_TOOL_BYTES);
  }
  expect(filtered.details).toMatchObject({ hits: [], stats, coverage: "unavailable" });
  expect(filtered.details.hint).toMatch(/Ranking unavailable.*native text or filename search/);
  for (const result of [filtered, many]) {
    expect(result.details.lexicalFallback).toEqual([]);
    expect(result.details.hint).not.toMatch(/Unranked|lexicalFallback/);
  }
  expect(many.details).toMatchObject({ truncated: true, stats, timeout: reply.timeout, coverage: "partial" });
  expect(many.details.hint).toMatch(/Partial.*native text or filename search.*narrow/);
  expect(many.details.hits.length).toBeGreaterThan(2);
  for (const [i, ranked] of many.details.hits.entries()) {
    expect(ranked.rel).toBe(`src/${i}.ts`);
    expect(ranked.ranges[0]).toMatchObject({ start: 1, end: 1, p: 0.9 });
    if (i === 1) expect(ranked.ranges[0].snippet).toBe(hit.ranges[0].snippet);
    else expect(ranked.ranges[0].snippet).toMatch(/^𐐀字.*…$/);
  }
  expect(literal.details).toMatchObject({ truncated: true, stats, coverage: "unavailable", hits: [] });
  expect(literal.details.hint).toMatch(/Unranked.*missing evidence.*read matching ranges/);
  expect(literal.details.lexicalFallback[0]).toMatchObject({ rel, line: 1 });
  expect(output).not.toContain("sensitive");
});
