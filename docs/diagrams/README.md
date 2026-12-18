# agy-omp Diagrams

Standalone SVG figures exported for direct rendering on GitHub, alongside the source HTML editorial pages (authored in Simplified Chinese, `agy-omp v1.1.0`).

| Diagram | Standalone SVG (GitHub) | Full HTML Editorial Page |
| --- | --- | --- |
| System Architecture & Runtime Boundaries | [architecture.svg](architecture.svg) | [architecture.html](architecture.html) |
| Core Module Layers & Dependencies | [modules.svg](modules.svg) | [modules.html](modules.html) |
| User Request to TSP Render Flow | [flow.svg](flow.svg) | [flow.html](flow.html) |

## System Architecture & Runtime Boundaries

![agy-omp System Architecture](architecture.svg)

- **Dual Runtime, Shared Core:** `agy-omp` (standalone TSP rich terminal client with child-agent task cards, `/btw` `/tan` side turns, `/review`, and inline media preview) and `agy-acp-omp` (transparent ACP proxy) share `src/acp/*` and `src/commands/*` to synchronize Orchestrator models, execution modes (including YOLO and terminal sandbox), and project-level MCP settings.
- **Protocol Boundaries & Local Callback:** Upstream drives `agy acp --process-per-session` over JSON-RPC stdio (including isolated side turns and child-agent follow-up sessions). Standalone mode hosts the loopback `agy_ask` HTTP MCP server (`127.0.0.1` random path) for model-initiated choices and forms, and renders to Tern via TSP APC incremental tree diffs and OSC status sequences.
- **Local State & Session Recovery:** `host.luau` and `window.luau` read `panes/*.json` for restart auto-resume. Standalone mode combines `forks.sqlite`, `usage.sqlite`, and read-only `brain/*/transcript.jsonl` to power the branch graph, activity heatmap, and child-agent history playback.

## Core Module Layers & Dependencies

![agy-omp Core Module Dependency Graph](modules.svg)

- **Cross-Layer Cycle & Secondary Back-Edge:** `src/ui/git-review.ts` consumes `src/git/client.ts`, while `src/git/client.ts` imports `src/ui/diff-util.ts`, `src/ui/media.ts`, `src/ui/review-path.ts`, and `src/ui/transcript.ts`, forming the highlighted cycle. A secondary back-edge exists from `src/acp/jobs.ts` to `src/ui/shell.ts` and `src/ui/tool-input.ts` (omitted from highlight under the single-cycle budget); extracting pure text, media, and diff helpers into a standalone leaf layer removes both couplings.
- **Dual Core Fan-In Hubs (`3 IN`):**
  - `src/acp/*` (`3 IN`) aggregates the ACP client, config sync, `agy_ask`, `jobs`, `side-turns`, and session history.
  - `src/editor/*` (`3 IN` among core modules; `4 IN` including `usage-history.ts`) serves as a shared leaf layer due to secret redaction in `src/editor/secrets.ts`.
  - `src/commands/registry.ts` has no runtime core outgoing edges (only `import type` referencing `src/acp/types.ts`) and is reused as a leaf module by both entrypoints.
- **Grouping & Omissions:** `src/index.ts` and its exclusive dependency `src/app.ts` are grouped into the standalone TSP app node; `src/omp/*` (imported by four `src/ui/*` files and `src/app.ts`) is grouped into the UI & render engine node; cross-cutting/single-file modules (`i18n/`, `diagnostics/`, `updater.ts`, `version.ts`, `usage-history.ts`) and type-only imports are not expanded individually.

## User Request to TSP Render Flow

![agy-omp Core Interaction Flow](flow.svg)

- **Streaming Render & Task Loop:** Incoming `session/update` events flow through `src/ui/transcript`, `src/ui/task-batch` (parallel subagent task cards), `src/ui/media`, and `src/omp/*` (Markdown and auto-graph), paired with 30s local progress and 20s stall monitoring, before `src/tsp/differ` emits incremental terminal frames and turn completion updates `usage.sqlite`.
- **Local Dispatch, Side Turns & Queue Control:** `/review`, `/plan-review`, `/sessions`, `/agents`, `/jobs`, `/mcp`, and `/usage` execute locally with zero tokens to open native overlays. `/btw` and `/tan` run in isolated side ACP sessions (no tool permissions, non-blocking to the main turn), while idle linked child agents accept `ChildTurn` follow-ups. When the main turn is busy, prompts `Queue` or `Steer` per settings (forced `Queue` during permission prompts or child-agent follow-ups).
- **Permissions & `agy_ask` Interaction:** On `session/request_permission`, YOLO auto-approves unless suppressed by a disabled terminal sandbox; otherwise an approval overlay opens. Loopback `agy_ask` HTTP calls render native choice, swipe-card, or form overlays and return structured responses.

## Regenerating Standalone SVGs

The `.svg` files are generated from the `.html` sources with `--system-fonts` so they make no external font requests when rendered on GitHub:

```sh
python3 /path/to/diagram-design/scripts/export_svg.py docs/diagrams/architecture.html docs/diagrams/architecture.svg --system-fonts
python3 /path/to/diagram-design/scripts/export_svg.py docs/diagrams/modules.html docs/diagrams/modules.svg --system-fonts
python3 /path/to/diagram-design/scripts/export_svg.py docs/diagrams/flow.html docs/diagrams/flow.svg --system-fonts
```
