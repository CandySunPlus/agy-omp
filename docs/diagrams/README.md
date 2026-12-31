# agy-omp Diagrams

Standalone SVG figures exported for direct rendering on GitHub, alongside the source HTML editorial pages (authored in Simplified Chinese, `agy-omp · c6b7861`).

| Diagram | Standalone SVG (GitHub) | Full HTML Editorial Page |
| --- | --- | --- |
| System Architecture & Runtime Boundaries | [architecture.svg](architecture.svg) | [architecture.html](architecture.html) |
| Core Module Layers & Dependencies | [modules.svg](modules.svg) | [modules.html](modules.html) |
| User Request to TSP Render Flow | [flow.svg](flow.svg) | [flow.html](flow.html) |

## System Architecture & Runtime Boundaries

![agy-omp System Architecture](architecture.svg)

- **Dual Runtime, Shared Core:** `agy-omp` (standalone TSP rich terminal client with child-agent task cards, `/btw` `/tan` side turns, `/review`, inline media preview, and optional OMP prompt prediction, read-only lookup cards, phased `omp_todo`, streamed `omp_write`/`omp_edit` draft review, and host `omp_bash`) and `agy-acp-omp` (transparent ACP proxy) share `src/acp/*`, `src/commands/*`, and `src/tsp/resume.ts` to synchronize Orchestrator models, execution modes (including YOLO and terminal sandbox), and project-level MCP settings.
- **Protocol Boundaries, Local MCP & Optional Tools:** Upstream drives `agy acp --process-per-session` over JSON-RPC stdio (including isolated side turns and child-agent follow-up sessions). Standalone mode hosts the shared loopback `LocalMcp` HTTP server (`127.0.0.1` random path) serving `agy_ask` forms and opt-in per-session `omp` tools: read-only lookup (`omp_find`, `omp_read`, `omp_grep`, `omp_glob`, `omp_ast_grep`, `omp_lsp`), phased `omp_todo`, streamed `omp_write`/`omp_edit` drafts, and `omp_bash`. Optional `omp`, `rg`, `ast-grep`, `tsserver`, and `/bin/bash` run locally outside `agy`'s terminal sandbox; drafts and host Bash are skipped when terminal sandbox is enabled at launch and use unified one-shot host approval (auto-approved in YOLO), while native tools keep their usual approvals for all other operations.
- **Local State, Plugin & Native Recovery:** `agy-omp` emits signed OSC 7577 resume reports directly to Tern for native restart recovery and hibernation (replacing legacy `panes/*.json`). `host.luau` polls `agy-omp usage --json` to drive the concentric 5h/7d quota widget (`widget.css`), and syncs UI locale with `window.luau` via `tern-locale.json`. Local persistence covers `settings.json`, `forks.sqlite`, `usage.sqlite`, and read-only `brain/*/transcript.jsonl`.

## Core Module Layers & Dependencies

![agy-omp Core Module Dependency Graph](modules.svg)

- **Cross-Layer Cycle & Secondary Back-Edges:** `src/ui/git-review.ts` consumes `src/git/client.ts`, while `src/git/client.ts` imports `src/ui/diff-util.ts`, `src/ui/media.ts`, `src/ui/review-path.ts`, and `src/ui/transcript.ts`, forming the highlighted `CYCLE`. Two categories of secondary back-edges are omitted from highlight under the single-cycle budget: `src/acp/jobs.ts` importing `src/ui/shell.ts` and `src/ui/tool-input.ts`, and `src/tools/search.ts` importing `src/omp/runtime.ts` plus `src/tools/bash.ts` importing `src/ui/shell.ts`.
- **High Fan-In Convergence (`5 IN` / `3 IN`):**
  - `共享叶层（+3 叶模块）` (`5 IN`) aggregates the three zero-out-degree leaf directories to stay within the 14-edge budget: `src/editor/*` (`4 IN` core / `5 IN` including `usage-history.ts`), `src/tsp/*` (`3 IN` via `tsp/resume.ts` reused by both entrypoints and `acp/client.ts`), and `src/commands/registry.ts` (`2 IN`).
  - `src/acp/*` (`3 IN`) aggregates the ACP client, `LocalMcp`, `AskServer`, `OmpTools`, `bash`, `todo`, `draft-stream`, `drafts`, config sync, `jobs`, `side-turns`, and session history.
  - `src/tools/*` (`2 IN`) covers read-only lookup (`read`/`search`/`advanced`), host Bash (`bash`), and draft staging (`draft-contract`/`draft-edit`/`draft-files`), consumed by `src/acp/omp-tools.ts`, `src/acp/bash.ts`, `src/acp/drafts.ts`, `src/acp/draft-stream.ts`, `src/acp/conversation.ts`, `src/ui/omp-tools.ts`, `src/ui/usage-dashboard.ts`, and `src/omp/runtime.ts`.
- **Grouping & Omissions:** `src/index.ts`, `src/app.ts`, and `src/usage-cli.ts` are grouped into `独立 TSP 应用`; `src/omp/*` is grouped into `UI 与 OMP 引擎`; cross-cutting/single-file modules (`i18n/`, `diagnostics/`, `updater.ts`, `version.ts`, `usage-history.ts`) and type-only imports (`ui/* -[type]-> tsp/types.ts`) are not expanded individually.

## User Request to TSP Render Flow

![agy-omp Core Interaction Flow](flow.svg)

- **Streaming Render, Turn Finish & Prediction:** Regular main-chat prompts can attach a single-use draft ticket; incoming `session/update` events flow through `src/ui/transcript`, `src/ui/task-batch`, `src/ui/omp-tools` (replayable tool cards), `src/ui/draft` (live streamed code/diff preview and read-only replay), `src/ui/todo` (phased checklist shared between transcript and composer HUD), `src/ui/media`, and `src/omp/*` (Markdown and auto-graph) before `src/tsp/differ` emits incremental frames and OSC 7577 resume reports. Turn completion closes or cancels active `askServer`/`ompServer`/draft state, records `usage.sqlite`, drains queued prompts, and—when idle with an empty draft—optionally triggers `omp/prediction` (typing hides the suggestion, clearing the draft restores the same choice without another request, `Esc` dismisses, `Tab`/`→` fills without sending).
- **Local Dispatch, Side Turns & Queue Control:** `/review`, `/plan-review`, `/sessions`, `/agents`, `/jobs` (pressing `x` stops a selected local `omp_bash` job), `/mcp`, `/usage`, and `/settings omp` execute locally with zero tokens, `Ctrl+T` expands or collapses the phased task checklist, alongside upward `@`/path completion. `/btw` and `/tan` run in isolated side ACP sessions (no tool permissions, non-blocking to the main turn), while idle linked child agents accept `ChildTurn` follow-ups. While the main turn is busy, prompts `Queue` or `Steer` per settings (forced `Queue` during permissions, `askState`, `pendingQuestion`, or `ChildTurn`, with automatic queue draining paused while `pendingQuestion` is active).
- **Permissions & Local HTTP MCP:** On `session/request_permission` or unified host approval (`bash` / `draft`), YOLO auto-approves once (never saving permanent permission) unless suppressed by a disabled terminal sandbox; otherwise an approval overlay opens. Loopback `agy_ask` renders choice, form, or swipe-card overlays, while opt-in per-session `omp` tools provide bounded paginated read-only lookup (`next` continuation args), phased `omp_todo`, streamed `omp_write`/`omp_edit` batch drafts (conflict checks and atomic rollback), and streaming `omp_bash` command cards, reporting per-tool call counts, bytes, and separate `omp_find` provider tokens in `/usage` Details (immediately revocable on toggle-off).

## Regenerating Standalone SVGs

The `.svg` files are generated from the `.html` sources with `--system-fonts` so they make no external font requests when rendered on GitHub:

```sh
python3 /path/to/diagram-design/scripts/export_svg.py docs/diagrams/architecture.html docs/diagrams/architecture.svg --system-fonts
python3 /path/to/diagram-design/scripts/export_svg.py docs/diagrams/modules.html docs/diagrams/modules.svg --system-fonts
python3 /path/to/diagram-design/scripts/export_svg.py docs/diagrams/flow.html docs/diagrams/flow.svg --system-fonts
```
