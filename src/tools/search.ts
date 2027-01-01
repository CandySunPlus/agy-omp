import { basename, dirname, isAbsolute, posix } from "node:path";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { ompBinary, runOmp } from "../omp/runtime.ts";
import { allowedPath, displayPath, LocalCommandError, MAX_TOOL_BYTES, toolJSON, trustedCommands, type Tool, type ToolAccess, type ToolContext, utf16Boundary, workspacePath } from "./contract.ts";
import type { FindHit, Match, ToolDetails, ToolName } from "./results.ts";

const pathSchema = { type: "string", description: "Workspace-relative file or directory (default: workspace root)" };
const pageSchema = {
  limit: { type: "integer", minimum: 1, maximum: 200, description: "Maximum matching lines or files (default 100)" },
  offset: { type: "integer", minimum: 0, description: "Skip this many matching lines or files" },
  hidden: { type: "boolean", description: "Include hidden files, still honoring ignore rules and excluding credentials" },
};
const globSchema = { type: "string", description: "Use ./* for top-level files only. Bare patterns like * or *.ts match recursively. Paths with / are relative to the search directory." };

// Charge the envelope once, then only the new array entries and separators.
function room<N extends ToolName>(name: N, details: ToolDetails[N]) {
  return MAX_TOOL_BYTES - Buffer.byteLength(toolJSON(name, { details }));
}

function entryBytes(value: unknown, index: number) {
  return Buffer.byteLength(JSON.stringify(value)) + (index ? 1 : 0);
}

function clip(text: string, bytes: number) {
  if (text.length <= bytes && Buffer.byteLength(JSON.stringify(text)) - 2 <= bytes) return text;
  let lo = 0, hi = Math.min(text.length, bytes - 3);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const end = utf16Boundary(text, mid);
    if (Buffer.byteLength(JSON.stringify(text.slice(0, end))) - 2 + 3 <= bytes) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, utf16Boundary(text, lo)) + "…";
}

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

// Try the full ranked results first. If they overflow, repack the same CLI
// response with short excerpts, never re-running the billable search.
function packFind(query: string, scopePath: string, result: FindOutput, stats: Record<string, number>,
  fallback: string, compact = query.length > MAX_TOOL_BYTES): ToolDetails["omp_find"] {
  const { threshold, coverage, timeout, elapsedMs } = result;
  const warning = coverage === "unavailable" ? "Ranking unavailable. " : coverage === "partial" ? "Partial coverage. " : "";
  // Both sets of paths are relative to the CLI's cwd, not its search root.
  const visible = (rel: string) => allowedPath(rel) &&
    (scopePath === "." || rel === scopePath || rel.startsWith(`${scopePath}/`));
  const followup = warning || !result.hits.some(hit => visible(displayPath(hit.rel)))
    ? `For gaps after checking available matches, ${fallback} ` : "";
  const shortened = compact ? "Results shortened. Only for missing evidence, read matching ranges or narrow the scope." : "";
  const details: ToolDetails["omp_find"] = {
    query: compact ? clip(query, 1024) : query, scopePath, hits: [], lexicalFallback: [], keywords: [],
    threshold, coverage, timeout, stats, elapsedMs, truncated: compact || undefined,
    hint: (warning + followup + shortened).trim() || undefined,
  };
  const { hits, lexicalFallback, keywords } = details;
  let remaining = room("omp_find", details);
  if (remaining < 0) {
    if (!compact) return packFind(query, scopePath, result, stats, fallback, true);
    throw new Error("Find metadata too large; narrow the search");
  }
  function append<T>(rows: T[], row: T) {
    const bytes = entryBytes(row, rows.length);
    if (bytes > remaining) return false;
    remaining -= bytes;
    rows.push(row);
    return true;
  }
  // Reserve a useful preview for each passage before spending the spare
  // bytes on longer ones in rank order. Keep only page-sized candidates.
  const previews: { row: { snippet: string }; full: string }[] = [];
  function passage<T extends { snippet: string }>(rows: T[], row: T) {
    const full = clean(row.snippet);
    row.snippet = compact ? clip(full, 256) : full;
    if (row.snippet.length > remaining || !append(rows, row)) return false;
    if (row.snippet !== full && full.length <= MAX_TOOL_BYTES) previews.push({ row, full });
    return true;
  }
  function pack() {
    for (const source of result.hits) {
      const rel = displayPath(source.rel);
      if (!visible(rel)) continue;
      const { contentScore, nameScore, linesSeen, truncated, ranges } = source;
      const hit: FindHit = { rel, contentScore, nameScore, linesSeen, truncated, ranges: [] };
      if (rel.length > remaining || !append(hits, hit)) return false;
      for (const { start, end, p, snippet } of ranges) {
        if (!passage(hit.ranges, { start, end, p, snippet })) {
          if (!hit.ranges.length) hits.pop();
          return false;
        }
      }
    }
    for (const { rel: path, line, snippet } of result.lexicalFallback ?? []) {
      const rel = displayPath(path);
      if (!visible(rel)) continue;
      if (rel.length > remaining) return false;
      // Charge the label only with the first visible row, including the
      // hint field itself when coverage was complete.
      if (!lexicalFallback.length) {
        const hint = (warning + "Unranked literal matches: lexicalFallback. " + followup + shortened).trim();
        const cost = details.hint ? entryBytes(hint, 0) - entryBytes(details.hint, 0) : entryBytes({ hint }, 1) - 2;
        remaining -= cost;
        if (!passage(lexicalFallback, { rel, line, snippet })) {
          remaining += cost;
          return false;
        }
        details.hint = hint;
      } else if (!passage(lexicalFallback, { rel, line, snippet })) return false;
    }
    return true;
  }
  let complete = pack();
  for (const word of result.keywords ?? []) {
    if (word.length > remaining || !append(keywords, word)) {
      complete = false;
      break;
    }
  }
  for (const { row, full } of previews) {
    const extra = entryBytes(full, 0) - entryBytes(row.snippet, 0);
    if (extra > remaining) continue;
    row.snippet = full;
    remaining -= extra;
  }
  return complete || compact ? details : packFind(query, scopePath, result, stats, fallback, true);
}

function findTool(localSearch: () => boolean): Tool<"omp_find"> {
  const fallback = () => localSearch()
    ? "use omp_grep for identifiers or omp_glob for filenames in the same scope; do not repeat Find."
    : "use native text or filename search in the same scope; do not repeat Find.";
  return {
    name: "omp_find",
    description: "Call first for unfamiliar code, docs, architecture or cross-file behavior. Ask a focused question, not a wildcard inventory. Skip for exact names, known files or Git history and release tags. Use snippets first; if needed, read only relevant ranges (start, end) in rel. OMP's configured model may incur provider charges.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["query"], properties: {
        query: { type: "string", description: "Question about code, architecture or documentation to locate" }, path: pathSchema,
        grep_keywords: { type: "array", items: { type: "string" }, description: "Likely literal identifiers for lexical search; omit if unknown." },
      },
    },
    async run(args, ctx) {
      if (args.offset !== undefined) throw new Error("Find does not paginate; read matching ranges or narrow the path");
      const query = argument(args.query, "query").trim();
      if (!query) throw new Error("A search query is required");
      const keywords = args.grep_keywords === undefined ? [] : args.grep_keywords;
      if (!Array.isArray(keywords)) throw new Error("Expected an array of keywords");
      const flags = keywords.map(word => `--keyword=${argument(word, "keyword")}`);
      // Validate before invoking the provider. A denied scope is not a search failure.
      const { root: cwd, target, rel: scopePath } = await scope(ctx, args.path, "either");
      let result: FindOutput;
      try {
        const raw = await runOmp(["find", "--json", "--quiet", ...flags, "--", query, target],
          { cwd, workspace: cwd, signal: ctx.signal, allowExit1: "nonempty", singleJsonReply: true });
        ctx.signal.throwIfAborted();
        result = JSON.parse(raw);
      } catch (error) {
        if (ctx.signal.reason?.name === "TimeoutError") throw new Error(`Find timed out; ${fallback()}`);
        ctx.signal.throwIfAborted();
        if (error instanceof SyntaxError) throw new Error(`Invalid Find response; ${fallback()}`);
        if (error instanceof LocalCommandError || (error instanceof Error && "code" in error && error.code === "ENOENT")) {
          throw new Error(`Find unavailable; ${fallback()}`);
        }
        throw error;
      }
      if (!Array.isArray(result?.hits) || !result.stats || !["complete", "partial", "unavailable"].includes(result.coverage)) {
        throw new Error(`Unsupported Find result; ${fallback()}`);
      }
      // Keep actual counters, not provider diagnostics or internal rankings.
      const stats = Object.fromEntries(Object.entries(result.stats).filter((entry): entry is [string, number] => typeof entry[1] === "number"));
      return { details: packFind(query, scopePath, result, stats, fallback()) };
    },
  };
}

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

function searchOptions(args: Record<string, unknown>) {
  const pattern = argument(args.pattern, "pattern");
  if (pattern.length > MAX_TOOL_BYTES) throw new Error("Search pattern too long");
  const { limit = 100, offset = 0, hidden = false } = args;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200 ||
      typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof hidden !== "boolean") throw new Error("Invalid search options");
  return { pattern, limit, offset, hidden };
}

async function localScope(ctx: ToolContext, path: unknown, kind: "directory" | "either", filter: unknown, hidden: boolean) {
  let glob: Bun.Glob | undefined;
  let shallow = false;
  if (filter !== undefined) {
    const pattern = argument(filter, "glob");
    const value = pattern.replace(/^\.\//, "");
    shallow = pattern !== value && !value.includes("/") && !value.includes("**");
    if (!allowedPath(value) || /^[!~]|^[a-z]:[\\/]/i.test(value)) throw new Error("Expected a relative workspace glob");
    // A positive rg --glob overrides ignore files. Match only the paths rg already admitted instead.
    glob = new Bun.Glob(pattern.includes("/") ? value : `**/${value}`);
  }
  const { target, rel, isFile } = await scope(ctx, path, kind);
  // Walk only a verified directory. Explicit filenames must still pass its ignore rules.
  const file = isFile ? basename(target) : undefined;
  const prefix = isFile ? posix.dirname(rel) : rel;
  const flags = hidden ? ["--hidden"] : [];
  if (isFile || shallow) flags.push("--max-depth=1");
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
    description: "Find files by name or path, not for broad investigation. For top-level files use ./*, not recursive *. Returns sorted workspace-relative paths. Honors ignore files and skips symlinks.",
    inputSchema: {
      type: "object", additionalProperties: false, required: ["pattern"], properties: {
        ...pageSchema, pattern: globSchema, path: { type: "string", description: "Workspace-relative directory (default: workspace root)" },
      },
    },
    async run(args, ctx) {
      const { pattern, limit, offset, hidden } = searchOptions(args);
      const local = await localScope(ctx, args.path, "directory", pattern, hidden);
      local.flags.push("--files", "--null");
      const files: string[] = [];
      const base = { pattern, scopePath: local.scopePath, offset, limit, files };
      // Reserve the widest counts and cursor before accepting any files.
      let remaining = room("omp_glob", { ...base, fileCount: limit, truncated: false, next: { offset: offset + limit } });
      if (remaining < 0) throw new Error("Search pattern or path too long");
      let seen = 0, next;
      for await (const record of records(rg, local, "\0")) {
        const path = local.pathFor(record);
        if (!path || seen++ < offset) continue;
        const bytes = entryBytes(path, files.length);
        if (files.length === limit || bytes > remaining) {
          if (!files.length) throw new Error("File path too long; shorten the search pattern");
          next = { offset: offset + files.length };
          break;
        }
        remaining -= bytes;
        files.push(path);
      }
      return { details: { ...base, fileCount: files.length, truncated: !!next, next } };
    },
  };
}

function grep(rg: string): Tool<"omp_grep"> {
  const maxContext = 10;
  return {
    name: "omp_grep",
    description: `Search workspace text with a ripgrep regular expression. context: 0–${maxContext} lines per side. If insufficient, use omp_read with start and end close to the matching line.`,
    inputSchema: {
      type: "object", additionalProperties: false, required: ["pattern"], properties: {
        ...pageSchema, pattern: { type: "string", description: "ripgrep regular expression" }, path: pathSchema, glob: globSchema,
        caseSensitive: { type: "boolean", description: "Match case (default true)" },
        context: { type: "integer", minimum: 0, maximum: maxContext, description: `Lines before and after each match (0–${maxContext})` },
      },
    },
    async run(args, ctx) {
      const { pattern, limit, offset, hidden } = searchOptions(args);
      const { context = 0, caseSensitive = true } = args;
      if (typeof context !== "number" || !Number.isInteger(context) || context < 0 || context > maxContext) {
        throw new Error(`context must be an integer from 0 to ${maxContext}. Use omp_read for a wider range.`);
      }
      if (typeof caseSensitive !== "boolean") throw new Error("Invalid search options");
      const local = await localScope(ctx, args.path, "either", args.glob, hidden);
      local.flags.push("--json", `--context=${context}`, `--regexp=${pattern}`);
      if (!caseSensitive) local.flags.push("--ignore-case");
      const matches: Match[] = [], surrounding: Match[] = [];
      const pending: (Match | Pick<Match, "path" | "line">)[] = [];
      const base = { pattern, scopePath: local.scopePath, offset, limit, caseSensitive, matches, context: surrounding };
      const hint = "Some lines or context shortened. If needed, use omp_read with start and end around the matching line.";
      let remaining = room("omp_grep", { ...base, matchCount: limit, fileCount: limit, truncated: false,
        next: { offset: offset + limit }, hint });
      if (remaining < 0) throw new Error("Search pattern or path too long");
      let seen = 0, fileCount = 0, clipped = false, next;
      function add(rows: Match[], row: Match) {
        if (row.text.length > remaining) return false;
        const bytes = entryBytes(row, rows.length);
        if (bytes > remaining) return false;
        remaining -= bytes;
        rows.push(row);
        return true;
      }
      for await (const record of records(rg, local, "\n")) {
        const event = JSON.parse(record);
        if (event.type !== "match" && event.type !== "context") continue;
        const path = local.pathFor(event.data.path.text);
        if (!path) continue;
        const isContext = event.type === "context";
        if (seen < offset) {
          if (!isContext) seen++;
          continue;
        }
        if (!isContext && matches.length === limit) { next = { offset: offset + matches.length }; break; }
        const line: number = event.data.line_number;
        const raw: string = event.data.lines.text ?? Buffer.from(event.data.lines.bytes, "base64").toString("utf8");
        const row = { path, line, text: clean(raw.replace(/\r?\n$/, "")) };
        const previous = matches.at(-1);
        if (isContext) {
          if (path === previous?.path && line <= previous.line + context) {
            if (!add(surrounding, row)) clipped = true;
          } else {
            if (pending.at(-1)?.path !== path) pending.length = 0;
            // Remember oversized context only by location until we know
            // whether its match belongs on this page.
            pending.push(row.text.length > remaining ? { path, line } : row);
            if (pending.length > context) pending.shift();
          }
          continue;
        }
        if (!add(matches, row)) {
          // Defer whole matches to the next page. Only a match that cannot
          // fit by itself needs clipping, and it still advances the cursor.
          if (matches.length) { next = { offset: offset + matches.length }; break; }
          const space = remaining - entryBytes({ path, line, text: "" }, 0);
          if (space < 3) throw new Error("Match path too long; shorten the search pattern");
          row.text = clip(row.text, space);
          add(matches, row);
          clipped = true;
        }
        if (path !== previous?.path) fileCount++;
        for (const before of pending) {
          if (before.path !== path || line - before.line > context) continue;
          if (!("text" in before) || !add(surrounding, before)) clipped = true;
        }
        pending.length = 0;
      }
      return { details: { ...base, matchCount: matches.length, fileCount, truncated: clipped || !!next, next,
        hint: clipped ? hint : undefined } };
    },
  };
}

export function searchTools(access: ToolAccess, cwd: string): Tool[] {
  const tools: Tool[] = [];
  const { ompFind, ompTools } = access();
  const rg = ompTools && trustedCommands(cwd)("rg");
  if (ompFind && ompBinary(cwd)) tools.push(findTool(() => !!rg && !!access().ompTools));
  if (rg) tools.push(grep(rg), glob(rg));
  return tools;
}
