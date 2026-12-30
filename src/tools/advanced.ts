import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { detectSecretsInText } from "../editor/secrets.ts";
import { allowedPath, outside, runLocal, trustedCommands, type Tool, type ToolContext, workspacePath } from "./contract.ts";

const MAX_RESULTS = 100;
const MAX_TEXT = 32 * 1024;

function dependencies(cwd: string) {
  const root = realpathSync(cwd);
  const trusted = trustedCommands(cwd);
  const astGrep = trusted("ast-grep");
  const server = trusted("tsserver");
  const library = server && resolve(dirname(server), "../lib/typescript.js");
  const rg = library && existsSync(library) && realpathSync(library) === library && outside(root, library) && trusted("rg");
  return { astGrep, lsp: rg && library ? { library, rg } : undefined };
}

export function advancedAvailability(cwd: string) {
  const { astGrep, lsp } = dependencies(cwd);
  return { astGrep: !!astGrep, lsp: !!lsp };
}

export function advancedTools(cwd: string): Tool[] {
  const { astGrep, lsp } = dependencies(cwd);
  const tools: Tool[] = [];
  if (astGrep) tools.push(astSearch(astGrep));
  if (lsp) tools.push(navigation(lsp.library, lsp.rg));
  return tools;
}

function astSearch(binary: string): Tool {
  return {
    name: "omp_ast_grep",
    description: "Search non-ignored workspace code by structural pattern, e.g. console.log($ARG). Optional lang such as ts, tsx or python. No rewrites.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", minLength: 1, maxLength: 4096 },
        lang: { type: "string", pattern: "^[a-zA-Z0-9_+#-]{1,32}$" },
        limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    async run({ pattern, lang, limit = MAX_RESULTS }, { cwd, signal }) {
      signal.throwIfAborted();
      if (typeof pattern !== "string" || !pattern.trim() || pattern.includes("\0") || pattern.length > 4096) throw new Error("Invalid AST pattern");
      if (lang !== undefined && (typeof lang !== "string" || !/^[a-zA-Z0-9_+#-]{1,32}$/.test(lang))) throw new Error("Invalid AST language");
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) throw new Error("Invalid match limit");
      const root = realpathSync(cwd);
      // ast-grep discovers sgconfig.yml (including native custom grammars) from the process cwd.
      const args = ["run", "--json=stream", "--threads=2", "--globs=!node_modules", `--pattern=${pattern}`];
      if (lang) args.push(`--lang=${lang}`);
      const output = await runLocal(binary, [...args, "--", root], { cwd: parse(root).root, signal });
      const matches: { path: string; line: number; text: string }[] = [];
      let truncated = false;
      let bytes = 0;
      for (const [record] of output.matchAll(/[^\n]+/g)) {
        const { file, range, text } = JSON.parse(record);
        const path = relative(root, file);
        if (!allowedPath(path) || detectSecretsInText(text).length) continue;
        const line = range.start.line + 1;
        bytes += Buffer.byteLength(path) + Buffer.byteLength(text) + 16;
        if (matches.length === limit || bytes > MAX_TEXT) {
          truncated = true;
          break;
        }
        matches.push({ path, line, text });
      }
      return {
        text: matches.map(m => `${m.path}:${m.line}: ${m.text}`).join("\n"),
        details: { pattern, matches, truncated },
      };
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
async function navigate(library: string, rg: string, ctx: ToolContext, operation: string, file: string, line: number, column: number) {
  const { cwd, signal } = ctx;
  const listing = await runLocal(rg, ["--no-config", "--files", "--null", "--no-require-git", "--glob", "!node_modules", "--max-filesize", String(FILE_LIMIT)], ctx);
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
      if (!info) return "No hover information";
      return [info.displayParts, info.documentation].map(parts => ts.displayPartsToString(parts)).filter(Boolean).join("\n").slice(0, MAX_TEXT);
    }
    const locations: Location[] = operation === "definition"
      ? service.getDefinitionAtPosition(file, position) ?? []
      : service.getReferencesAtPosition(file, position) ?? [];
    const lines: string[] = [];
    for (const { fileName, textSpan } of locations) {
      if (!files.has(resolve(fileName))) continue;
      if (lines.length === MAX_RESULTS) {
        lines.push("Results truncated");
        break;
      }
      const loc = program.getSourceFile(fileName).getLineAndCharacterOfPosition(textSpan.start);
      lines.push(`${relative(cwd, fileName)}:${loc.line + 1}:${loc.character + 1}`);
    }
    return lines.join("\n") || "No workspace locations";
  } finally {
    service.dispose();
  }
}

function navigation(library: string, rg: string): Tool {
  return {
    name: "omp_lsp",
    description: "Navigate workspace TS/JS sources with the TypeScript language service. Use 1-based lines and UTF-16 columns. No project plugins, config or dependencies.",
    inputSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: operations },
        path: { type: "string", minLength: 1 },
        line: { type: "integer", minimum: 1 },
        column: { type: "integer", minimum: 1 },
      },
      required: ["operation", "path", "line", "column"],
      additionalProperties: false,
    },
    async run({ operation, path, line, column }, { cwd, signal }) {
      signal.throwIfAborted();
      if (typeof operation !== "string" || !operations.includes(operation)) throw new Error("Unsupported navigation operation");
      if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 || typeof column !== "number" || !Number.isSafeInteger(column) || column < 1) throw new Error("Invalid position");
      if (typeof path !== "string" || !SOURCE.test(path)) throw new Error("Expected a TS or JS path");
      const root = realpathSync(cwd);
      const file = await workspacePath(root, path, "file");
      if (file !== resolve(root, path)) throw new Error("Symlinks are not allowed");
      const text = await navigate(library, rg, { cwd: root, signal }, operation, file, line, column);
      return { text, details: { operation, path: relative(root, file) } };
    },
  };
}
