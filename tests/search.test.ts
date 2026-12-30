import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

const tools = searchTools({ find: false, tools: true }, process.cwd());
const grep = tools.find(t => t.name === "omp_grep")!;
const glob = tools.find(t => t.name === "omp_glob")!;
const local = test.skipIf(!Bun.which("rg"));

local("grep preserves UTF-8, line numbers and overlapping context; pagination counts only matching lines", async () => {
  const ctx = workspace();
  const path = "src/-文件 : a.ts";
  writeFileSync(join(ctx.cwd, path), "first\r\n--Hidden 1\r\nshared\r\n--hidden 2\r\nlast\r\n");
  const args = { path: "src", pattern: "--hidden [0-9]", caseSensitive: false, context: 1 };
  const first = { path, line: 2, text: "--Hidden 1" }, second = { path, line: 4, text: "--hidden 2" };
  const before = { path, line: 1, text: "first" }, shared = { path, line: 3, text: "shared" }, after = { path, line: 5, text: "last" };
  expect((await grep.run(args, ctx)).details).toMatchObject({ matches: [first, second], context: [before, shared, after], fileCount: 1, matchCount: 2, truncated: false });
  expect((await grep.run({ ...args, limit: 1 }, ctx)).details).toMatchObject({ matches: [first], context: [before, shared], truncated: true });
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
  expect((await glob.run({ pattern, limit: 2 }, ctx)).details).toMatchObject({ files: ["--help.ts", "src/a.tsx"], truncated: true });
  expect((await glob.run({ pattern, limit: 2, offset: 2 }, ctx)).details).toMatchObject({ files: ["src/b.ts"], truncated: false });
  expect((await glob.run({ pattern: "src/**/*.ts" }, ctx)).details.files).toEqual(["src/b.ts"]);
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
  const stats = { listed: 3, judged: 2, inputTokens: 13, cost: 0.04, failed: 1 };
  const reply = { coverage: "partial", elapsedMs: 128, threshold: 0.2, keywords: ["needle"], stats: { ...stats, failures: ["sensitive provider error"] },
    hits: [hit, { ...hit, rel: "src/.env" }, { ...hit, rel: "../outside" }], timeout: { verified: 1, passages: 2 } };
  // An isolated PATH guarantees this test cannot invoke an installed, billable provider.
  const bin = dirname(cwd);
  writeFileSync(join(bin, "omp"), `#!${process.execPath}\nconst args = process.argv.slice(2);
    const reply = ${JSON.stringify(reply)};
    if (args.at(-2) === 'empty') process.exit(1);
    if (args.at(-2) === 'failure') process.exitCode = 2;
    if (args.at(-2) === 'unavailable') {
      Object.assign(reply, { coverage: 'unavailable', hits: [], lexicalFallback: [${JSON.stringify(fallback)}, {rel:'src/.env',line:2,snippet:'sensitive'}] });
      process.exitCode = 1;
    }
    reply.keywords = args;
    console.log(JSON.stringify(reply));`, { mode: 0o755 });
  const module = new URL("../src/tools/search.ts", import.meta.url).href;
  const child = Bun.spawn([process.execPath, "-e", `
    import { searchTools } from ${JSON.stringify(module)};
    import { ompBinary } from ${JSON.stringify(new URL("../src/omp/runtime.ts", import.meta.url).href)};
    const cwd = process.cwd();
    if (ompBinary(cwd) !== ${JSON.stringify(join(bin, "omp"))}) throw new Error('Expected isolated CLI');
    const [tool] = searchTools({ find:true, tools:false }, cwd);
    const run = (query, path = 'src') => tool.run({ query, path, grep_keywords:['--hidden', 'two words'] }, {cwd, signal:AbortSignal.timeout(3000)});
    console.log(JSON.stringify([await run('--offline'), await run('unavailable'), await run('empty').catch(e => e.message),
      await run('failure').catch(e => e.message), await run('linked scope', 'linked').catch(e => e.message)]));`],
    { cwd, env: { PATH: bin }, stdout: "pipe", stderr: "inherit" });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  const [partial, unavailable, empty, failure, linked] = JSON.parse(output);
  expect(empty).toBe("Command failed (1)");
  expect(failure).toBe("Command failed (2)");
  expect(linked).toContain("Symlinks");
  expect(partial.details).toMatchObject({ query: "--offline", scopePath: "src", hits: [hit], stats, elapsedMs: 128, timeout: reply.timeout, coverage: "partial" });
  expect(partial.details.keywords).toEqual(["find", "--json", "--quiet", "--keyword=--hidden", "--keyword=two words", "--", "--offline", join(cwd, "src")]);
  expect(unavailable.details).toMatchObject({ hits: [], coverage: "unavailable", lexicalFallback: [fallback] });
  expect(unavailable.text).toContain("Unranked");
  expect(output).not.toContain("sensitive");
});
