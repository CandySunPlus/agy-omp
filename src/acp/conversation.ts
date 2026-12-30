import type { AcpInitializeResult } from "./types.ts";
import type { ToolName } from "../tools/results.ts";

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

// agy persists the append. Send it only on session/new, never on replay or user turns.
export function newSessionGuidance(
  capabilities: AcpInitializeResult["agentCapabilities"],
  meta?: SessionMeta,
  interactiveForms = false,
  tools?: readonly ToolName[],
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
  if (tools?.length) {
    append += `\n- Prefer these read-only workspace MCP tools to shell commands when available: ${tools.join(", ")}.`;
    if (tools.includes("omp_find")) append += " For behavior or implementation questions start with omp_find and a natural-language query.";
    if (tools.includes("omp_grep")) append += " Use omp_grep for exact strings or regex.";
    if (tools.includes("omp_glob")) append += " Use omp_glob for file names.";
    if (tools.includes("omp_read")) append += " Use omp_read for targeted line ranges.";
    append += " For more results, apply next to the same arguments instead of repeating ranges. Do not bypass a denial with another tool.";
  }
  return { _meta: { ...meta, antigravity: {
    ...agy, ...(tools?.length ? { eagerMcpServers: ["omp"] } : {}), systemPrompt: { ...prompt, append },
  } } };
}
