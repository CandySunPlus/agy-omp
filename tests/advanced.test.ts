import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advancedTools } from "../src/tools/advanced.ts";
import { runLocal } from "../src/tools/contract.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "agy-advanced-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const cwd = join(base, "workspace");
mkdirSync(cwd);
mkdirSync(join(cwd, ".git"));
mkdirSync(join(cwd, "lib"));
writeFileSync(join(cwd, "lib/typescript.js"), "throw Error('local compiler');");
writeFileSync(join(cwd, "math.ts"), "export function twice(n: number) { return n * 2; }\n");
writeFileSync(join(cwd, ".gitignore"), "ignored.ts\n");
writeFileSync(join(cwd, "ignored.ts"), "report(99);");
writeFileSync(join(base, "outside.ts"), "export const hidden = 99; report(hidden);");
symlinkSync(join(base, "outside.ts"), join(cwd, "link.ts"));
symlinkSync("math.ts", join(cwd, "internal.ts"));
const tools = advancedTools(cwd);
const ast = tools.find(t => t.name === "omp_ast_grep")!;
const lsp = tools.find(t => t.name === "omp_lsp")!;
const ctx = { cwd, signal: new AbortController().signal };

function withPath(path: string) {
  const original = process.env.PATH;
  try {
    process.env.PATH = path;
    return advancedTools(cwd);
  } finally {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
  }
}

test("never registers binaries from the workspace, even through PATH aliases", () => {
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  for (const command of ["rg", "ast-grep", "tsserver"]) writeFileSync(join(bin, command), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const alias = join(base, "alias");
  symlinkSync(bin, alias, "dir");
  for (const path of [bin, alias, "."]) expect(withPath(path)).toEqual([]);
});

test.skipIf(process.platform === "win32")("no-match exits follow the tool policy, not the executable's real name", async () => {
  const bin = join(base, "external");
  mkdirSync(bin);
  const executable = join(bin, "matcher-v2");
  writeFileSync(executable, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  for (const name of ["ast-grep", "rg"]) symlinkSync(executable, join(bin, name));
  const aliases = withPath(`${bin}:${process.env.PATH ?? ""}`);
  const matcher = aliases.find(t => t.name === "omp_ast_grep")!;
  expect((await matcher.run({ pattern: "missing($A)" }, ctx)).details.matches).toEqual([]);
  if (lsp) {
    const nav = aliases.find(t => t.name === "omp_lsp")!;
    await expect(nav.run({ operation: "hover", path: "math.ts", line: 1, column: 1 }, ctx)).rejects.toThrow("non-ignored");
  }
  await expect(runLocal(join(bin, "rg"), [], ctx)).rejects.toThrow("Command failed (1)");
});

describe.skipIf(!ast)("omp_ast_grep", () => {
  test("uses real syntax, ignores config, ignored files and symlinks, and caps matches", async () => {
    const code = "// report(0)\nreport(1); report(2);\nreport(\n  3\n);";
    writeFileSync(join(cwd, "calls.ts"), code);
    writeFileSync(join(cwd, "sgconfig.yml"), "invalid: [");
    const args = { pattern: "report($ARG)", lang: "ts" };
    const { details } = await ast.run(args, ctx);
    expect(details).toEqual({ pattern: args.pattern, truncated: false, matches: [
      { path: "calls.ts", line: 2, text: "report(1)" },
      { path: "calls.ts", line: 2, text: "report(2)" },
      { path: "calls.ts", line: 3, text: "report(\n  3\n)" },
    ] });
    const capped = await ast.run({ ...args, limit: 1 }, ctx);
    expect(capped.details.truncated).toBe(true);
    expect(capped.text).toBe("calls.ts:2: report(1)");
    expect(readFileSync(join(cwd, "calls.ts"), "utf8")).toBe(code);
  });

  test("no matches is an empty search, and language cannot supply flags", async () => {
    const args = { pattern: "absent($A)", lang: "ts" };
    expect((await ast.run(args, ctx)).details.matches).toEqual([]);
    await expect(ast.run({ ...args, lang: "ts --update-all" }, ctx)).rejects.toThrow("language");
  });
});

describe.skipIf(!lsp)("omp_lsp", () => {
  const pos = { path: "caller.js", line: 2, column: 2 };
  test("navigates between JS and TS without reading project plugins or following escaping imports", async () => {
    writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions: { plugins: [{ name: "./lib/typescript.js" }] } }));
    writeFileSync(join(cwd, "caller.js"), 'import { twice } from "./math";\ntwice(1);\nimport { hidden } from "../outside";\nhidden;\n');
    const def = await lsp.run({ ...pos, operation: "definition" }, ctx);
    expect(def.details).toEqual({ operation: "definition", path: "caller.js" });
    expect(def.text).toBe("math.ts:1:17");
    const refs = await lsp.run({ operation: "references", path: "math.ts", line: 1, column: 17 }, ctx);
    expect(refs.text).toContain("caller.js:2:1");
    const hover = await lsp.run({ ...pos, operation: "hover" }, ctx);
    expect(hover.text).toContain("twice(n: number): number");
    const outside = await lsp.run({ ...pos, operation: "definition", line: 4 }, ctx);
    // With no access to the imported source, TypeScript resolves the local alias.
    expect(outside.text).toBe("caller.js:3:10");
  });

  test("rejects out-of-scope files, invalid operations and out-of-range positions", async () => {
    const args = { operation: "hover", path: "math.ts", line: 1, column: 1 };
    for (const path of ["ignored.ts", "link.ts", "internal.ts", "../outside.ts", "lib/../math.ts", "tsconfig.json"]) {
      await expect(lsp.run({ ...args, path }, ctx)).rejects.toThrow();
    }
    await expect(lsp.run({ ...args, operation: "rename" }, ctx)).rejects.toThrow("operation");
    await expect(lsp.run({ ...args, column: 500 }, ctx)).rejects.toThrow("outside file");
  });
});
