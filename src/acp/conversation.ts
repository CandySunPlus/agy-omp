import { MAX_DRAFT_BYTES, MAX_DRAFT_FILES, MAX_EDIT_BYTES } from "../tools/draft-contract.ts";
import { withDraftTicket } from "./draft-stream.ts";
import type { AcpInitializeResult } from "./types.ts";
import type { RegisteredTool } from "./omp-tools.ts";

const guidance = [
  "Follow the user's requested format and language. Keep simple answers direct; no boilerplate.",
  "Respect the selected orchestrator and required approvals. Skip optional planning for simple tasks. For required plans or handoffs, give only brief decisions and source references (path:lines or Git refs); leave drafting to the executor unless explicitly requested.",
  "Stop gathering evidence once the requested scope is covered. No unrelated inventories or adjacent configs. Use snippets and previews first; page only for missing evidence. Honor explicit requests for comprehensive coverage.",
  "For Git history or release tags, use focused Git queries (tag, log, show) instead of workspace search. Limit ranges and fields; avoid combining large outputs.",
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
  if (tools.includes("omp_find")) {
    const grep = tools.includes("omp_grep") ? "omp_grep" : "native text search";
    const glob = tools.includes("omp_glob") ? "omp_glob" : "native file search";
    routes.push(
      "Only for broad, unfamiliar questions: start with omp_find (question + likely grep_keywords), not an inventory. Skip for known paths, exact names, Git history or tags.",
      `Use hits and lexicalFallback first. Read missing context from a hit's ranges (rel → path, start, end). On timeout or failure, don't retry Find. For gaps use scoped ${grep} for identifiers or ${glob} for filenames.`,
    );
  }
  if (tools.includes("omp_grep")) routes.push("Exact text, symbols or regex: omp_grep. Expand only matches needing context.");
  if (tools.includes("omp_glob")) routes.push("File names and path patterns: omp_glob.");
  if (tools.includes("omp_read")) routes.push("Known paths: go directly to omp_read with start and end. Reuse snippets; read only missing lines.");
  if (tools.includes("omp_lsp")) routes.push("TS/JS definitions, references or hover at a known position: omp_lsp.");
  if (tools.includes("omp_ast_grep")) routes.push("Structural code patterns: omp_ast_grep.");
  if (routes.length) {
    routes.unshift("Use these read-only MCP tools (server omp) over native or shell lookups:");
    routes.push("For read-only lookups only, merge next into arguments as needed.");
  }
  routes.push(
    "For focused edits, skip inventories and unrelated Git checks. Verify with targeted checks.",
    "Check references and versions at the source. Distinguish defaults from conditional behavior and fallbacks; name their triggers.",
  );
  const write = tools.includes("omp_write");
  const edit = tools.includes("omp_edit");
  if (tools.includes("omp_todo")) {
    routes.push("Use omp_todo instead of update_steps for independent deliverables or explicit tracking requests. Otherwise skip for one deliverable, even a multi-file change plus verification. Initialize once; mark each item done when verified.");
    if (write || edit) routes.push("If tracking tasks, update omp_todo before the first draft frame or after a successful submission. Mark file changes done only after they are saved.");
  }
  if (tools.includes("omp_bash")) {
    routes.push("Use omp_bash (server omp) instead of run_command for non-interactive Git commands, builds and tests. Host Bash runs outside the agy sandbox. Use background=true only for requested background jobs; do not append &.");
    routes.push("If the preview lacks required evidence, call omp_bash with {cursor: next.cursor} alone for the omitted middle only. Stop when sufficient. To reconstruct, replace the preview marker at omitted.start–end (UTF-16) with concatenated pages. Never resend the command to page.");
  }
  if (write || edit) {
    routes.push(
      `Requested local changes in main chat: take T only from ${withDraftTicket("", "T").trim()} on the current prompt's final line. With T, use drafts (server omp) instead of native tools or shell. Keep plans and examples out of drafts.`,
      "Use workspace-relative paths inside the project. For requested destinations outside it, use the same draft tools with absolute local paths or ~/ (never ../). Preserve ~/ rather than guessing the home directory. Repeat paths exactly in the submission.",
      `Batch: one kind, one frame per path, ≤${MAX_DRAFT_FILES} files and ≤${MAX_DRAFT_BYTES / 1024} KiB including markers. After any progress note, stream adjacent frames only in visible assistant text (literal UTF-8, no fences). Substitute T and path. Put markers alone at column zero. Preserve whitespace; LF before a marker is a separator.`,
    );
    if (write) routes.push(
      "New files → omp_write. Defaults: LF, final newline unless empty. Specify exceptions as path arrays crlf and noFinalNewline.\n<<<WRITE T path>>>\nfile contents\n<<<END T>>>",
    );
    if (edit) routes.push(
      `Existing files (≤${MAX_EDIT_BYTES / 1024 / 1024} MiB) → omp_edit. Copy the smallest unique nonempty block of contiguous whole lines verbatim from source, including backslashes. No JSON escaping or line prefixes. For distant regions in one file, use successive successful batches rather than retyping unrelated lines. Only EDIT takes a path; WITH and END take T alone. For deletion put END immediately after WITH. Line endings are preserved.\n<<<EDIT T path>>>\nold lines\n<<<WITH T>>>\nreplacement lines\n<<<END T>>>`,
      "If omp_edit fails, the ticket is spent. Stop and report; do not resubmit, replan or switch tools.",
    );
    routes.push(
      "Immediately submit the batch for approval in one matching tool call, alone: {ticket:T, paths:[...]} in frame order. Keep contents in frames only. On success, use nextTicket as T for the next batch this turn.",
      "For saved locations and links, use resolvedPaths from the successful result when present (same order as paths), otherwise use paths.",
      "Use native tools when the ticket is absent or the operation is unsupported (including binaries, file deletion and renames). On denial, cancellation, draft failure, conflict or workspace restriction, stop and report it. Never bypass with another tool.",
    );
  } else {
    routes.push("Use native edits/writes. Never bypass a denial, cancellation or workspace restriction with another tool.");
  }
  return "\n- " + routes.join("\n- ");
}

export function canAppendGuidance(capabilities: AcpInitializeResult["agentCapabilities"]): boolean {
  return capabilities?._meta?.antigravity?.systemPrompt?.append === true &&
    process.env.AGY_OMP_GUIDANCE !== "0";
}

// agy persists the append. Send it only on session/new, never on replay or user turns.
export function newSessionGuidance(
  capabilities: AcpInitializeResult["agentCapabilities"],
  meta?: SessionMeta,
  interactiveForms = false,
  tools?: readonly RegisteredTool[],
): { _meta?: SessionMeta } {
  if (!canAppendGuidance(capabilities)) return {};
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
