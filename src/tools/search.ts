import { basename, dirname, isAbsolute, posix } from "node:path";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { ompBinary, runOmp } from "../omp/runtime.ts";
import { allowedPath, displayPath, trustedCommands, type Tool, type ToolContext, workspacePath } from "./contract.ts";
import type { FindHit, Match, ToolDetails } from "./results.ts";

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

function scope(ctx: ToolContext, path: unknown, kind: "directory" | "either") {
  ctx.signal.throwIfAborted();
  if (typeof path === "string" && isAbsolute(path)) throw new Error("Expected a workspace-relative path");
  return workspacePath(ctx.cwd, path === undefined ? "." : path, kind);
}

type FindOutput = Pick<ToolDetails["omp_find"], "hits" | "keywords" | "threshold" | "coverage" | "elapsedMs" | "timeout"> & {
  lexicalFallback?: ToolDetails["omp_find"]["lexicalFallback"];
  stats: Record<string, unknown>;
};

const find: Tool<"omp_find"> = {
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
    const { root: cwd, target, rel: scopePath } = await scope(ctx, args.path, "either");
    const raw = await runOmp(["find", "--json", "--quiet", ...flags, "--", query, target],
      { cwd, workspace: cwd, signal: ctx.signal, allowExit1: "nonempty" });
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
    const visible = (rel: string) => allowedPath(rel) &&
      (scopePath === "." || rel === scopePath || rel.startsWith(`${scopePath}/`));
    const hits: FindHit[] = [];
    for (const hit of result.hits) {
      const rel = displayPath(hit.rel);
      if (!visible(rel)) continue;
      const { contentScore, nameScore, linesSeen, truncated, ranges } = hit;
      hits.push({ rel, contentScore, nameScore, linesSeen, truncated,
        ranges: ranges.map(({ start, end, p, snippet }) => ({ start, end, p, snippet: clean(snippet) })) });
    }
    const lexicalFallback: ToolDetails["omp_find"]["lexicalFallback"] = [];
    for (const match of result.lexicalFallback ?? []) {
      const rel = displayPath(match.rel);
      if (visible(rel)) lexicalFallback.push({ rel, line: match.line, snippet: clean(match.snippet) });
    }
    // Keep the actual counters, not raw provider diagnostics, the absolute root or internal rankings.
    const stats = Object.fromEntries(Object.entries(result.stats).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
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
async function* records(rg: string, ctx: ToolContext & { flags: string[] }, delimiter: string) {
  ctx.signal.throwIfAborted();
  const child = Bun.spawn([rg, "--no-config", "--no-follow", "--no-require-git", "--sort=path", "--iglob=!.git", ...ctx.flags, "--", "."], {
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

function pagination(args: Record<string, unknown>) {
  const { limit = 100, offset = 0, hidden = false } = args;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200 ||
      typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof hidden !== "boolean") throw new Error("Invalid search options");
  let seen = 0, remaining = textLimit;
  return {
    limit, offset, hidden,
    next() {
      if (seen++ < offset) return "skip";
      return seen - offset > limit ? "stop" : "take";
    },
    reserve(width: number) {
      if (width > remaining) return false;
      remaining -= width;
      return true;
    },
  };
}

async function localScope(ctx: ToolContext, path: unknown, kind: "directory" | "either", filter: unknown, hidden: boolean) {
  let glob: Bun.Glob | undefined;
  if (filter !== undefined) {
    const value = argument(filter, "glob").replace(/^\.\//, "");
    if (!allowedPath(value) || /^[!~]|^[a-z]:[\\/]/i.test(value)) throw new Error("Expected a relative workspace glob");
    // A positive rg --glob overrides ignore files. Match only the paths rg already admitted instead.
    glob = new Bun.Glob(value.includes("/") ? value : `**/${value}`);
  }
  const { target, rel, isFile } = await scope(ctx, path, kind);
  // Walk only a verified directory. Explicit filenames must still pass its ignore rules.
  const file = isFile ? basename(target) : undefined;
  const prefix = isFile ? posix.dirname(rel) : rel;
  const flags = hidden ? ["--hidden"] : [];
  if (isFile) flags.push("--max-depth=1");
  return {
    cwd: isFile ? dirname(target) : target, signal: ctx.signal, flags, scopePath: rel,
    pathFor(name: string | undefined) {
      if (!name) return;
      const local = displayPath(name).replace(/^\.\//, "");
      if ((file && local !== file) || (glob && !glob.match(local))) return;
      const path = prefix === "." ? local : `${prefix}/${local}`;
      if (allowedPath(path)) return path;
    },
  };
}

function glob(rg: string): Tool<"omp_glob"> {
  return {
    name: "omp_glob",
    description: "Find workspace files by glob. Returns workspace-relative paths in path order. Honors ignore files and skips symlinks.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["pattern"], properties: {
        ...pageSchema, pattern: globSchema, path: { type: "string", description: "Workspace-relative directory (default: workspace root)" },
      },
    },
    async run(args, ctx) {
      const pattern = argument(args.pattern, "pattern");
      const page = pagination(args);
      const local = await localScope(ctx, args.path, "directory", pattern, page.hidden);
      local.flags.push("--files", "--null");
      const files: string[] = [];
      let truncated = false;
      for await (const record of records(rg, local, "\0")) {
        const path = local.pathFor(record);
        if (!path) continue;
        const step = page.next();
        if (step === "skip") continue;
        if (step === "stop" || !page.reserve(path.length + 1)) { truncated = true; break; }
        files.push(path);
      }
      return { text: files.join("\n"), details: { pattern, scopePath: local.scopePath, offset: page.offset, limit: page.limit,
        truncated, files, fileCount: files.length } };
    },
  };
}

function grep(rg: string): Tool<"omp_grep"> {
  return {
    name: "omp_grep",
    description: "Search workspace text with a ripgrep regular expression. Returns line numbers and optional context.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["pattern"], properties: {
        ...pageSchema, pattern: { type: "string", description: "ripgrep regular expression" }, path: pathSchema, glob: globSchema,
        caseSensitive: { type: "boolean", description: "Match case (default true)" },
        context: { type: "integer", minimum: 0, maximum: 10, description: "Lines before and after each match" },
      },
    },
    async run(args, ctx) {
      const pattern = argument(args.pattern, "pattern");
      const page = pagination(args);
      const { context = 0, caseSensitive = true } = args;
      if (typeof context !== "number" || !Number.isInteger(context) || context < 0 || context > 10 ||
          typeof caseSensitive !== "boolean") throw new Error("Invalid search options");
      const local = await localScope(ctx, args.path, "either", args.glob, page.hidden);
      local.flags.push("--json", `--context=${context}`, `--regexp=${pattern}`);
      if (!caseSensitive) local.flags.push("--ignore-case");
      const matches: Match[] = [], surrounding: Match[] = [], pending: Match[] = [];
      const lines: string[] = [];
      let truncated = false;
      for await (const record of records(rg, local, "\n")) {
        const event = JSON.parse(record);
        if (event.type !== "match" && event.type !== "context") continue;
        const path = local.pathFor(event.data.path.text);
        if (!path) continue;
        const isContext = event.type === "context";
        if (!isContext) {
          const step = page.next();
          if (step === "skip") { pending.length = 0; continue; }
          if (step === "stop") { truncated = true; break; }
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
        if (!page.reserve(path.length + row.text.length + 12)) { truncated = true; break; }
        for (const before of pending) {
          if (before.path !== path || line - before.line > context) continue;
          if (!page.reserve(path.length + before.text.length + 12)) { truncated = true; continue; }
          surrounding.push(before);
          lines.push(`${path}-${before.line}-${before.text}`);
        }
        pending.length = 0;
        if (row.text !== text) truncated = true;
        (isContext ? surrounding : matches).push(row);
        lines.push(isContext ? `${path}-${line}-${row.text}` : `${path}:${line}:${row.text}`);
      }
      return { text: lines.join("\n"), details: { pattern, scopePath: local.scopePath, offset: page.offset, limit: page.limit,
        truncated, caseSensitive, matches, context: surrounding, matchCount: matches.length, fileCount: new Set(matches.map(m => m.path)).size } };
    },
  };
}

export function searchTools(options: { find: boolean; tools: boolean }, cwd: string): Tool[] {
  const tools: Tool[] = [];
  if (options.find && ompBinary(cwd)) tools.push(find);
  const rg = options.tools && trustedCommands(cwd)("rg");
  if (rg) tools.push(grep(rg), glob(rg));
  return tools;
}
