import type { AcpInitializeResult } from "./types.ts";

const guidance = [
  "Follow the user's requested format and language. Keep simple answers direct; no boilerplate.",
  "During longer tasks, send a brief user-visible progress message between tool rounds when a finding, blocker or change of plan matters. State the result and next step, not private reasoning or a play-by-play.",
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
  const append = prior ? `${prior}\n\n${guidance}` : guidance;
  return { _meta: { ...meta, antigravity: { ...agy, systemPrompt: { ...prompt, append } } } };
}
