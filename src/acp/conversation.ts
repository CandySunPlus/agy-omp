import type { AcpInitializeResult } from "./types.ts";
import type { RegisteredTool } from "./omp-tools.ts";

const guidance = [
  "Follow the user's requested format and language. Keep simple answers direct; no boilerplate.",
  "For a task that needs multiple tool rounds, give the user a short progress message in their language BEFORE the first tool call, then after each 2-3 rounds of work and before starting a new phase.",
  "Put each update in normal assistant response text visible to the user, followed by the next tool call in the same turn. Do not put updates in thoughts, tool descriptions or files. State a concrete finding and what comes next, in one sentence. Do not wait for a reply.",
  "Skip updates for simple single-step tasks or when the user requests only the result, a strict output format, or silence. Never expose private reasoning.",
  "Use visuals only when clearer than prose. Show each idea once:",
  "- Compare numbers in a compact Markdown table with meaningful row labels, separate numeric columns and units. Don't repeat the data in a chart.",
  "- Use a fenced `mermaid` block for flows, sequences or dependencies. For layouts or geometry use a fenced `svg` block with a viewBox, readable labels and theme colors (currentColor, var(--fg), var(--accent), var(--c1) through var(--c6)). Keep SVG static and self-contained: no scripts, event handlers, animation, foreignObject or external resources.",
  "- To show an existing picture or a requested page preview, put <img src=\"…\" alt=\"…\"> or <iframe src=\"…\" title=\"…\"></iframe> on its own line surrounded by blank lines. Use real workspace paths or user-requested HTTP(S) addresses only.",
  "- For long evidence use :::details Title, for a key caution :::warning Title. Close on a separate ::: line. Use ::::columns with :::column Title for short comparisons or ::::tabs with :::tab Title for alternatives; close outer blocks with ::::.",
  "- For a few headline measurements use :::stats with bullets like '- 8 ms · latency'; for a checklist :::steps with ✓, ✗ or ○ bullets; for directories :::tree with a nested list; for related options ::::cards containing :::card Title blocks. Close each block as above.",
].join("\n");

interface SessionMeta extends Record<string, unknown> {
  antigravity?: { systemPrompt?: { append?: string } };
}

function workspaceGuidance(tools: readonly RegisteredTool[]): string {
  const routes: string[] = [];
  if (tools.some(name => name !== "omp_bash" && name !== "omp_todo")) {
    routes.push("Workspace lookup: use these read-only MCP tools (server omp) instead of native lookups or shell (cat, rg, find) when available.");
  }
  if (tools.includes("omp_find")) {
    const grep = tools.includes("omp_grep") ? "omp_grep" : "native text search";
    const glob = tools.includes("omp_glob") ? "omp_glob" : "native file search";
    routes.push(
      "Locating behavior, architecture or cross-file flows: call omp_find FIRST, before listing files. Describe behavior; pass likely identifiers as grep_keywords. Skip for known locations or exact lookups.",
      `Find unavailable, timeout, failure or no useful hits: switch to ${grep} for identifiers or ${glob} for filenames in scope. Use hits and lexicalFallback first; only fill gaps in partial results. Never repeat the same Find.`,
    );
  }
  if (tools.includes("omp_grep")) routes.push("Exact text, symbol names or regex: omp_grep.");
  if (tools.includes("omp_glob")) routes.push("File names and path patterns: omp_glob.");
  if (tools.includes("omp_read")) routes.push("Known files: omp_read on targeted line ranges.");
  if (tools.includes("omp_lsp")) routes.push("TS/JS definitions, references or hover at a known position: omp_lsp.");
  if (tools.includes("omp_ast_grep")) routes.push("Structural code patterns: omp_ast_grep.");
  if (routes.length) routes.push("Merge next into the original arguments to continue.");
  if (tools.includes("omp_todo")) {
    routes.push("For 3+ steps or multiple requested tasks, use omp_todo (server omp) instead of update_steps. Initialize before work, list each requested item separately, and mark each done immediately before moving on. Verify completion before finishing. Skip trivial requests.");
  }
  if (tools.includes("omp_bash")) {
    routes.push("Use omp_bash (server omp) instead of run_command for non-interactive Git commands, builds and tests. Host Bash runs outside the agy sandbox. Use background=true only for requested background jobs; do not append &.");
  }
  routes.push("Use native edits/writes. Never bypass a denial, cancellation or workspace restriction with another tool.");
  return "\n- " + routes.join("\n- ");
}

// agy persists the append. Send it only on session/new, never on replay or user turns.
export function newSessionGuidance(
  capabilities: AcpInitializeResult["agentCapabilities"],
  meta?: SessionMeta,
  interactiveForms = false,
  tools?: readonly RegisteredTool[],
): { _meta?: SessionMeta } {
  if (
    capabilities?._meta?.antigravity?.systemPrompt?.append !== true ||
    process.env.AGY_OMP_GUIDANCE === "0"
  ) return {};
  const agy = meta?.antigravity ?? {};
  if (typeof agy !== "object" || Array.isArray(agy)) return {};
  const prompt = agy.systemPrompt ?? {};
  if (typeof prompt !== "object" || Array.isArray(prompt)) return {};
  const prior = prompt.append ?? "";
  if (typeof prior !== "string" || prior.includes(guidance)) return {};
  const base = prior ? `${prior}\n\n${guidance}` : guidance;
  let append = interactiveForms
    ? `${base}\n- For a consequential choice only the user can make, use the agy_ask MCP tool ask with {html: "<form>…</form>"}. Use labelled inputs, fieldset/legend, select, textarea or a booldeck of cards. Never ask for secrets. Respect cancellation.`
    : base;
  if (tools?.length) append += workspaceGuidance(tools);
  return { _meta: { ...meta, antigravity: {
    ...agy, ...(tools?.length ? { eagerMcpServers: ["omp"] } : {}), systemPrompt: { ...prompt, append },
  } } };
}
