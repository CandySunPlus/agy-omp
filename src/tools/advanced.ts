import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, parse, relative, resolve } from "node:path";
import { detectSecretsInText } from "../editor/secrets.ts";
import { allowedPath, displayPath, fitsTool, MAX_TOOL_BYTES, outside, runLocal, trustedCommands, type Tool, type ToolContext, type ToolResult, workspacePath } from "./contract.ts";
import type { Match } from "./results.ts";

const MAX_RESULTS = 100;
const offsetSchema = { type: "integer", minimum: 0 };

function checkOffset(offset: unknown): asserts offset is number {
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid offset");
}

// Try the entire page first. Only search for a smaller prefix on overflow,
// including the actual cursor and JSON escapes in each size check.
function fitPage<N extends "omp_ast_grep" | "omp_lsp">(name: N, count: number, build: (size: number) => ToolResult<N>) {
  let best: ToolResult<N> | undefined;
  let low = 1;
  let high = count;
  let size = high;
  while (low <= high) {
    const result = build(size);
    if (fitsTool(name, result)) {
      best = result;
      low = size + 1;
    } else {
      high = size - 1;
    }
    size = Math.floor((low + high) / 2);
  }
  return best;
}

function continuation(offset: number, more: boolean) {
  return more ? { truncated: true, next: { offset } } : {};
}

function prefix(text: string, size: number) {
  // Never split a UTF-16 surrogate pair across pages.
  if (size < text.length && /[\uDC00-\uDFFF]/.test(text[size])) size--;
  return text.slice(0, size);
}

export function advancedTools(cwd: string): Tool[] {
  const root = realpathSync(cwd);
  const trusted = trustedCommands(cwd);
  const astGrep = trusted("ast-grep");
  const server = trusted("tsserver");
  const library = server && resolve(dirname(server), "../lib/typescript.js");
  const rg = library && existsSync(library) && realpathSync(library) === library && outside(root, library) && trusted("rg");
  const tools: Tool[] = [];
  if (astGrep) tools.push(astSearch(astGrep));
  if (rg && library) tools.push(navigation(library, rg));
  return tools;
}

function astSearch(binary: string): Tool<"omp_ast_grep"> {
  return {
    name: "omp_ast_grep",
    description: "Search non-ignored workspace code by structural pattern, e.g. console.log($ARG). Optional lang such as ts, tsx or python. Resume with next.offset (zero-based matches). No rewrites.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, maxLength: 4096 },
        lang: { type: "string", pattern: "^[a-zA-Z0-9_+#-]{1,32}$" },
        limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS },
        offset: offsetSchema,
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    async run({ pattern, lang, limit = MAX_RESULTS, offset = 0 }, { cwd, signal }) {
      signal.throwIfAborted();
      checkOffset(offset);
      if (typeof pattern !== "string" || !pattern.trim() || pattern.includes("\0") || pattern.length > 4096) throw new Error("Invalid AST pattern");
      if (lang !== undefined && (typeof lang !== "string" || !/^[a-zA-Z0-9_+#-]{1,32}$/.test(lang))) throw new Error("Invalid AST language");
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) throw new Error("Invalid match limit");
      const root = realpathSync(cwd);
      // ast-grep discovers sgconfig.yml (including native custom grammars) from the process cwd.
      const args = ["run", "--json=stream", "--threads=2", "--globs=!node_modules", `--pattern=${pattern}`];
      if (lang) args.push(`--lang=${lang}`);
      const output = await runLocal(binary, [...args, "--", root], { cwd: parse(root).root, signal, allowExit1: "always" });
      const rows: { match: Match; column: number }[] = [];
      for (const [record] of output.matchAll(/[^\n]+/g)) {
        const { file, range, text } = JSON.parse(record);
        const path = displayPath(relative(root, file));
        if (!allowedPath(path) || detectSecretsInText(text).length) continue;
        rows.push({ match: { path, line: range.start.line + 1, text }, column: range.start.column });
      }
      // Workers can finish files in any order. Only visible hits count toward offset.
      rows.sort((a, b) => a.match.path < b.match.path ? -1 : a.match.path > b.match.path ? 1 :
        a.match.line - b.match.line || a.column - b.column);
      const count = Math.min(limit, rows.length - offset);
      if (count <= 0) {
        const empty = { details: { pattern, matches: [], truncated: false } };
        if (!fitsTool("omp_ast_grep", empty)) throw new Error("Pattern too large; shorten the pattern");
        return empty;
      }
      const page = fitPage("omp_ast_grep", count, size => {
        const end = offset + size;
        const matches = rows.slice(offset, end).map(row => row.match);
        return { details: { pattern, matches, truncated: false, ...continuation(end, end < rows.length) } };
      });
      if (page) return page;

      // A single oversized match still consumes one offset, even on the last page.
      const { match } = rows[offset];
      const clipped = fitPage("omp_ast_grep", Math.min(match.text.length, MAX_TOOL_BYTES), size => ({
        details: {
          pattern, matches: [{ ...match, text: prefix(match.text, size) }], truncated: true,
          hint: "Match clipped. Use omp_read with the match path and start set to its line.",
          ...continuation(offset + 1, offset + 1 < rows.length),
        },
      }));
      if (!clipped) throw new Error("Match metadata too large; shorten the pattern");
      return clipped;
    },
  };
}

const SOURCE = /\.[cm]?[jt]sx?$/i;
const FILE_LIMIT = 1024 * 1024;
const operations = ["definition", "references", "hover"];

type Location = { fileName: string; textSpan: { start: number } };

// Use the installed compiler's classic language service directly. The host exposes
// only the enumerated source files and the compiler's own standard declarations;
// tsconfig, plugins, package scripts, typings installers and watchers aren't used.
async function navigate(library: string, rg: string, ctx: ToolContext, operation: string, file: string, line: number, column: number, offset: number): Promise<ToolResult<"omp_lsp">> {
  const { cwd, signal } = ctx;
  const details = { operation, path: displayPath(relative(cwd, file)) };
  const listing = await runLocal(rg, ["--no-config", "--files", "--sort", "path", "--null", "--no-require-git", "--glob", "!node_modules", "--max-filesize", String(FILE_LIMIT)], { ...ctx, allowExit1: "always" });
  const files = new Set<string>();
  for (const [path] of listing.matchAll(/[^\0]+/g)) {
    if (SOURCE.test(path) && allowedPath(path)) files.add(resolve(cwd, path));
  }
  if (!files.has(file)) throw new Error("Expected a non-ignored TS or JS file of at most 1 MiB");
  const ts = require(library);
  const options = { allowJs: true, jsx: ts.JsxEmit.Preserve, moduleResolution: ts.ModuleResolutionKind.NodeJs, target: ts.ScriptTarget.ES2022, types: [], noEmit: true };
  const lib = dirname(library);
  const known = (name: string) => files.has(resolve(name)) || (dirname(name) === lib && /^lib[.\w-]*\.d\.ts$/.test(relative(lib, name)) && existsSync(name));
  let remaining = 8 * FILE_LIMIT;
  function readFile(name: string) {
    signal.throwIfAborted();
    if (!known(name) || realpathSync(name) !== resolve(name)) return;
    const stat = statSync(name);
    if (!stat.isFile()) return;
    if (!files.has(resolve(name))) return readFileSync(name, "utf8");
    remaining -= stat.size;
    if (stat.size > FILE_LIMIT || remaining < 0) throw new Error("Navigation exceeds the 8 MiB workspace source limit");
    const text = readFileSync(name, "utf8");
    if (!detectSecretsInText(text).length) return text;
  }
  const service = ts.createLanguageService({
    getCompilationSettings: () => options,
    getCurrentDirectory: () => cwd,
    getDefaultLibFileName: () => ts.getDefaultLibFilePath(options),
    getScriptFileNames: () => operation === "references" ? [...files] : [file],
    getScriptVersion: () => "1",
    getScriptSnapshot(name: string) {
      const text = readFile(name);
      if (text !== undefined) return ts.ScriptSnapshot.fromString(text);
    },
    fileExists: known,
    readFile,
  });
  try {
    const program = service.getProgram();
    const source = program.getSourceFile(file);
    if (!source) throw new Error("Source unavailable for navigation");
    const start = source.getLineStarts()[line - 1];
    const position = start + column - 1;
    if (start === undefined || position > source.getLineEndOfPosition(start)) throw new Error("Position outside file");
    if (operation === "hover") {
      const info = service.getQuickInfoAtPosition(file, position);
      const hover = info && [info.displayParts, info.documentation].map(parts => ts.displayPartsToString(parts)).filter(Boolean).join("\n");
      if (!hover || offset >= hover.length) return { details, text: "No hover information" };
      if (/[\uDC00-\uDFFF]/.test(hover[offset])) throw new Error("Invalid offset inside surrogate pair");
      const rest = hover.slice(offset);
      const page = fitPage("omp_lsp", Math.min(rest.length, MAX_TOOL_BYTES), size => {
        const text = prefix(rest, size);
        return { text, details: { ...details, ...continuation(offset + text.length, text.length < rest.length) } };
      });
      if (!page?.text) throw new Error("Hover exceeds response budget");
      return page;
    }
    const locations: Location[] = operation === "definition"
      ? service.getDefinitionAtPosition(file, position) ?? []
      : service.getReferencesAtPosition(file, position) ?? [];
    const lines: string[] = [];
    let seen = 0;
    for (const { fileName, textSpan } of locations) {
      if (!files.has(resolve(fileName))) continue;
      if (seen++ < offset) continue;
      if (lines.length === MAX_RESULTS) break;
      const loc = program.getSourceFile(fileName).getLineAndCharacterOfPosition(textSpan.start);
      lines.push(`${displayPath(relative(cwd, fileName))}:${loc.line + 1}:${loc.character + 1}`);
    }
    if (!lines.length) return { details, text: "No workspace locations" };
    const page = fitPage("omp_lsp", lines.length, size => ({
      text: lines.slice(0, size).join("\n"),
      details: { ...details, ...continuation(offset + size, offset + size < seen) },
    }));
    if (!page) throw new Error("Location exceeds response budget");
    return page;
  } finally {
    service.dispose();
  }
}

function navigation(library: string, rg: string): Tool<"omp_lsp"> {
  return {
    name: "omp_lsp",
    description: "Navigate workspace TS/JS sources with the TypeScript language service. Use 1-based lines and UTF-16 columns. Resume with next.offset (zero-based locations or hover UTF-16 units). No project plugins, config or dependencies.",
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: operations },
        path: { type: "string", minLength: 1 },
        line: { type: "integer", minimum: 1 },
        column: { type: "integer", minimum: 1 },
        offset: offsetSchema,
      },
      required: ["operation", "path", "line", "column"],
      additionalProperties: false,
    },
    async run({ operation, path, line, column, offset = 0 }, { cwd, signal }) {
      signal.throwIfAborted();
      checkOffset(offset);
      if (typeof operation !== "string" || !operations.includes(operation)) throw new Error("Unsupported navigation operation");
      if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 || typeof column !== "number" || !Number.isSafeInteger(column) || column < 1) throw new Error("Invalid position");
      if (typeof path !== "string" || !SOURCE.test(path)) throw new Error("Expected a TS or JS path");
      const { root, target } = await workspacePath(cwd, path, "file");
      return navigate(library, rg, { cwd: root, signal }, operation, target, line, column, offset);
    },
  };
}
