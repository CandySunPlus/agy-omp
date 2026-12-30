import { realpath, stat } from "node:fs/promises";
import { basename, dirname, relative, sep } from "node:path";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { ompBinary, runOmp } from "../omp/runtime.ts";
import { allowedPath, trustedCommands, type Tool, type ToolContext, workspacePath } from "./contract.ts";

const pathSchema = { type: "string", description: "Workspace-relative file or directory (default: workspace root)" };
const pageSchema = {
  limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum matching lines or files (default 100)" },
  offset: { type: "integer", minimum: 0, description: "Skip this many matching lines or files" },
  hidden: { type: "boolean", description: "Include hidden files, still honoring ignore rules and excluding credentials" },
};
const globSchema = { type: "string", description: "Glob relative to the search directory, e.g. **/*.{ts,tsx}. Bare names match at any depth." };
const textLimit = 32_768;

function argument(value: unknown, name: string): string {
  if (typeof value !== "string" || !value || value.includes("\0")) throw new Error(`Invalid ${name}`);
  return value;
}

function clean(text: string): string {
  return redactSecretsInText(text, detectSecretsInText(text));
}

async function scope(ctx: ToolContext, path: unknown, kind: "directory" | "either") {
  ctx.signal.throwIfAborted();
  const requested = path === undefined ? "." : argument(path, "path");
  if (!allowedPath(requested)) throw new Error("Expected a workspace-relative path");
  const cwd = await realpath(ctx.cwd);
  const target = await workspacePath(cwd, requested, kind);
  return { cwd, target, scopePath: relative(cwd, target).split(sep).join("/") || "." };
}

type Hit = {
  rel: string; contentScore: number; nameScore?: number; linesSeen: number; truncated: boolean;
  ranges: { start: number; end: number; p: number; snippet: string }[];
};
type FindOutput = {
  hits: Hit[]; lexicalFallback?: { rel: string; line: number; snippet: string }[];
  keywords: string[]; threshold: number; coverage: string; elapsedMs: number;
  timeout?: { verified: number; passages: number }; stats: Record<string, unknown>;
};

const find: Tool = {
  name: "omp_find",
  description: "Find code by describing its behavior in plain language. Uses OMP's configured model and may incur provider charges. For literal or regex searches prefer omp_grep.",
  inputSchema: {
    type: "object", additionalProperties: false, required: ["query"], properties: {
      query: { type: "string", description: "Behavior or implementation to locate" }, path: pathSchema,
      grep_keywords: { type: "array", items: { type: "string" }, description: "Optional lexical keywords, e.g. identifiers" },
    },
  },
  async run(args, ctx) {
    const query = argument(args.query, "query").trim();
    if (!query) throw new Error("A search query is required");
    const keywords = args.grep_keywords === undefined ? [] : args.grep_keywords;
    if (!Array.isArray(keywords)) throw new Error("Expected an array of keywords");
    const flags = keywords.map(word => `--keyword=${argument(word, "keyword")}`);
    const { cwd, target, scopePath } = await scope(ctx, args.path, "either");
    const raw = await runOmp(["find", "--json", "--quiet", ...flags, "--", query, target], { cwd, signal: ctx.signal });
    let result: FindOutput;
    try {
      result = JSON.parse(raw);
    } catch {
      throw new Error("OMP find did not return JSON");
    }
    if (!Array.isArray(result?.hits) || !result.stats || !["complete", "partial", "unavailable"].includes(result.coverage)) {
      throw new Error("Unsupported OMP find result");
    }
    // The CLI already rebases both sets of paths to its cwd, not its search root.
    const visible = ({ rel }: { rel: string }) => allowedPath(rel) &&
      (scopePath === "." || rel === scopePath || rel.startsWith(`${scopePath}/`));
    const hits = result.hits.filter(visible).map(({ rel, contentScore, nameScore, linesSeen, truncated, ranges }) => ({
      rel, contentScore, nameScore, linesSeen, truncated,
      ranges: ranges.map(({ start, end, p, snippet }) => ({ start, end, p, snippet: clean(snippet) })),
    }));
    const lexicalFallback = (result.lexicalFallback ?? []).filter(visible).map(({ rel, line, snippet }) => ({ rel, line, snippet: clean(snippet) }));
    // Keep the actual counters, not raw provider diagnostics, the absolute root or internal rankings.
    const stats = Object.fromEntries(Object.entries(result.stats).filter(([, value]) => typeof value === "number"));
    const { threshold, coverage, timeout, elapsedMs } = result;
    const lines = [`${hits.length} hits · coverage: ${coverage}${timeout ? ` · timed out (${timeout.verified}/${timeout.passages} verified)` : ""}`];
    for (const { rel, ranges } of hits) {
      for (const { start, end, p, snippet } of ranges) lines.push(`${rel}:${start}-${end} ${p.toFixed(2)} ${snippet}`);
    }
    if (lexicalFallback.length) lines.push("Unranked literal matches:", ...lexicalFallback.map(m => `${m.rel}:${m.line} ${m.snippet}`));
    return { text: lines.join("\n"), details: { query, scopePath, hits, lexicalFallback, keywords: result.keywords, threshold, coverage, timeout, stats, elapsedMs } };
  },
};

// Stream records so a broad query can stop at its page limit without buffering the whole repository.
async function* records(rg: string, ctx: ToolContext, args: string[], delimiter: string) {
  ctx.signal.throwIfAborted();
  const child = Bun.spawn([rg, "--no-config", "--no-follow", "--no-require-git", "--sort=path", "--iglob=!.git", ...args], {
    cwd: ctx.cwd, signal: ctx.signal, stdin: "ignore", stdout: "pipe", stderr: "ignore",
  });
  try {
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of child.stdout) {
      ctx.signal.throwIfAborted();
      pending += decoder.decode(chunk, { stream: true });
      let start = 0;
      for (let end = pending.indexOf(delimiter); end >= 0; end = pending.indexOf(delimiter, start)) {
        yield pending.slice(start, end);
        start = end + 1;
      }
      pending = pending.slice(start);
      if (pending.length > 4 * 1024 * 1024) throw new Error("Search record too large; narrow the search");
    }
    const code = await child.exited;
    ctx.signal.throwIfAborted();
    if (code !== 0 && code !== 1) throw new Error("ripgrep failed; check the pattern and search path");
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
}

type Row = { path: string; line: number; text: string };

function localSearch(rg: string, grep: boolean): Tool {
  return {
    name: grep ? "omp_grep" : "omp_glob",
    description: grep ? "Search workspace text with a ripgrep regular expression. Returns line numbers and optional context."
      : "Find workspace files by glob. Returns workspace-relative paths in path order. Honors ignore files and skips symlinks.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["pattern"], properties: {
        ...pageSchema, ...(grep ? {
          pattern: { type: "string", description: "ripgrep regular expression" }, path: pathSchema, glob: globSchema,
          caseSensitive: { type: "boolean", description: "Match case (default true)" },
          context: { type: "integer", minimum: 0, maximum: 10, description: "Lines before and after each match" },
        } : { pattern: globSchema, path: { type: "string", description: "Workspace-relative directory (default: workspace root)" } }),
      },
    },
    async run(args, ctx) {
      const pattern = argument(args.pattern, "pattern");
      const { limit = 100, offset = 0, hidden = false, context = 0, caseSensitive = true } = args;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200 ||
          typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
          typeof context !== "number" || !Number.isInteger(context) || context < 0 || context > 10 ||
          typeof hidden !== "boolean" || typeof caseSensitive !== "boolean") throw new Error("Invalid search options");
      const filter = grep ? args.glob : pattern;
      let glob: Bun.Glob | undefined;
      if (filter !== undefined) {
        const value = argument(filter, "glob").replace(/^\.\//, "");
        if (!allowedPath(value) || /^[!~]|^[a-z]:[\\/]/i.test(value)) throw new Error("Expected a relative workspace glob");
        // A positive rg --glob overrides ignore files. Match only the paths rg already admitted instead.
        glob = new Bun.Glob(value.includes("/") ? value : `**/${value}`);
      }
      const { target, scopePath } = await scope(ctx, args.path, grep ? "either" : "directory");
      const file = grep && (await stat(target)).isFile() ? basename(target) : undefined;
      const dir = file ? dirname(target) : target;
      const prefix = file ? dirname(scopePath) : scopePath;
      const flags = hidden ? ["--hidden"] : [];
      if (file) flags.push("--max-depth=1");
      if (grep) {
        flags.push("--json", `--context=${context}`, `--regexp=${pattern}`);
        if (!caseSensitive) flags.push("--ignore-case");
      } else flags.push("--files", "--null");
      // Only a verified directory is ever walked. Even explicit filenames must pass its ignore rules.
      flags.push("--", ".");
      const files: string[] = [], matches: Row[] = [], surrounding: Row[] = [], pending: Row[] = [];
      const lines: string[] = [];
      let skipped = 0, size = 0, truncated = false;
      for await (const record of records(rg, { cwd: dir, signal: ctx.signal }, flags, grep ? "\n" : "\0")) {
        const event = grep ? JSON.parse(record) : undefined;
        if (grep && event.type !== "match" && event.type !== "context") continue;
        const name: string | undefined = grep ? event.data.path.text : record;
        if (!name) continue;
        const local = (sep === "/" ? name : name.replaceAll(sep, "/")).replace(/^\.\//, "");
        if ((file && local !== file) || (glob && !glob.match(local))) continue;
        const path = prefix === "." ? local : `${prefix}/${local}`;
        if (!allowedPath(path)) continue;
        const isContext = event?.type === "context";
        if (!isContext) {
          if (skipped < offset) { skipped++; pending.length = 0; continue; }
          if ((grep ? matches : files).length === limit) { truncated = true; break; }
        }
        if (!grep) {
          size += path.length + 1;
          if (size > textLimit) { truncated = true; break; }
          files.push(path);
          continue;
        }
        const line: number = event.data.line_number;
        const raw: string = event.data.lines.text ?? Buffer.from(event.data.lines.bytes, "base64").toString("utf8");
        const text = clean(raw.replace(/\r?\n$/, ""));
        const row = { path, line, text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text };
        const previous = matches.at(-1);
        if (isContext && (path !== previous?.path || line > previous.line + context)) {
          if (pending.at(-1)?.path !== path) pending.length = 0;
          pending.push(row);
          if (pending.length > context) pending.shift();
          continue;
        }
        // Do not emit orphaned leading context if the next match won't fit this page.
        size += path.length + row.text.length + 12;
        if (size > textLimit) { truncated = true; break; }
        for (const before of pending) {
          if (before.path !== path || line - before.line > context) continue;
          const width = path.length + before.text.length + 12;
          if (size + width > textLimit) { truncated = true; continue; }
          size += width;
          surrounding.push(before);
          lines.push(`${path}-${before.line}-${before.text}`);
        }
        pending.length = 0;
        if (row.text !== text) truncated = true;
        (isContext ? surrounding : matches).push(row);
        lines.push(isContext ? `${path}-${line}-${row.text}` : `${path}:${line}:${row.text}`);
      }
      const details = { pattern, scopePath, offset, limit, truncated };
      if (!grep) return { text: files.join("\n"), details: { ...details, files, fileCount: files.length } };
      return { text: lines.join("\n"), details: { ...details, caseSensitive, matches, context: surrounding,
        matchCount: matches.length, fileCount: new Set(matches.map(m => m.path)).size } };
    },
  };
}

export function searchTools(options: { find: boolean; tools: boolean }, cwd = process.cwd()): Tool[] {
  const tools: Tool[] = [];
  if (options.find && ompBinary(cwd)) tools.push(find);
  const rg = options.tools && trustedCommands(cwd)("rg");
  if (rg) tools.push(localSearch(rg, true), localSearch(rg, false));
  return tools;
}
