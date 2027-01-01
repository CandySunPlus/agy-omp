# agy-omp

English | [简体中文](README.zh-CN.md)

Use **Google Antigravity** inside **Tern**. Start a dedicated surface to fold tool output, review changes line by line and resume a session. Or add `agy-acp-omp` as a custom agent to switch planner and worker models in Tern’s built-in chat.

[Install](#installation) · [Two ways to use](#two-ways-to-use) · [Conversation display](#conversation-display) · [Website](https://candysunplus.github.io/agy-omp/)

![agy-omp welcome surface in Tern](site/welcome.png)

*Native Tern 1.0.2 capture · agy-omp 1.3.1 · A local ACP fixture supplies an empty session and the “Local fixture” model label. No live model is connected.*

## Prerequisites

- [Bun](https://bun.sh/) on `PATH`
- Google Antigravity CLI (`agy`) on `PATH`
- [Tern](https://stencil.so/tern) terminal

## Quick start

After installation, open your project directory in Tern with Native Program Surfaces enabled.

```sh
agy-omp              # Start a session
agy-omp --continue   # Or continue the latest session
```

Use `/review` to inspect changes or `/btw question` to ask a separate question. From the shell, run `agy-omp mcp list` to inspect MCP configuration or `agy-omp usage` to check quota and local usage.

<details>
<summary>See startup and the slash command menu in Tern (same local fixture)</summary>

![Starting Antigravity in Tern](site/startup.png)

![Available commands after typing /](site/commands.png)

</details>

<details>
<summary>Inspect CLI options and subcommands (<code>agy-omp --help</code>)</summary>

```text
agy-omp — OMP-style Tern Surface Protocol UI for Google Antigravity

Usage: agy-omp [options] [initial prompt]

Options:
  -c, --continue                  Continue most recent Antigravity session
  -r, --resume <id>               Resume a specific Antigravity session ID
  --model <id>                    Initial model ID
  --mode <id>                     Initial execution mode (default|plan|accept-edits|auto|yolo)
  --lang <lang>                   UI language (auto|en|zh)
  --cwd <dir>                     Workspace directory (default: current directory)
  --add-dir <dir>                 Add extra workspace directory (repeatable)
  --mcp-config <path>             Load extra MCP config JSONC file (repeatable)
  --no-project-mcp                Disable auto-discovery of project .agents/mcp_config*.json files
  --agent <name>                  Antigravity agent profile
  --sandbox                       Run Antigravity with terminal sandbox enabled
  --dangerously-skip-permissions  Auto-approve tool permission requests
  --no-splash                     Skip the animated startup splash screen
  -v, --version                   Show version
  -h, --help                      Show this help

Commands:
  mcp [list] [options]            Inspect project, global, and plugin MCP server status
  usage [options]                 Show Antigravity quota and local usage history summary
  update [check] [options]        Check for updates and install the latest release + Tern plugin
```

```text
agy-omp mcp — Inspect project, global, and plugin MCP servers

Usage: agy-omp mcp [list] [options]

Options:
  --cwd <dir>                     Workspace directory (default: current directory)
  --mcp-config <path>             Load extra MCP config JSONC file (repeatable)
  --no-project-mcp                Disable auto-discovery of project .agents/mcp_config*.json files
  --json                          Print machine-readable JSON output
  -h, --help                      Show this help
```

```text
agy-omp usage — Antigravity quota and local usage history

Usage: agy-omp usage [options]

Options:
  --model <id>                    Initial model ID
  --lang <lang>                   UI language (auto|en|zh)
  --agy-bin <path>                Override path to agy binary
  --json                          Print machine-readable JSON output
  -h, --help                      Show this help
```

```text
agy-omp update — Check for and install agy-omp + Tern plugin updates

Usage: agy-omp update [check] [options]

Options:
  check, -c, --check              Check for updates without installing
  -v, --version <ver>             Target release version or tag (default: latest)
  -f, --force                     Reinstall even if already up to date or in source checkout
  --no-plugin                     Skip updating the Tern Luau plugin
  --plugin-only                   Update only the Tern Luau plugin
  --bin-dir <dir>                 Override launcher directory
  --install-dir <dir>             Override installation directory
  --tern-plugin-dir <dir>         Copy Tern plugin directly into <dir>/agy-omp
  --repo <owner/repo>             GitHub repository (default: CandySunPlus/agy-omp)
  --archive <path>                Install update from a local release archive
  --json                          Print machine-readable JSON output
  -h, --help                      Show this help
```

</details>

## Installation

### Quick Install (Release)

> Requires [Bun](https://bun.sh/) on your machine. If `bun` is not installed yet, the installer will prompt you with the Bun install command (`curl -fsSL https://bun.sh/install | bash` on Linux/macOS or `powershell -c "irm bun.sh/install.ps1 | iex"` on Windows).

#### Linux / macOS

```sh
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash
```

Or install directly from the latest GitHub Release asset:

```sh
curl -fsSL https://github.com/CandySunPlus/agy-omp/releases/latest/download/install.sh | bash
```

Install a specific version, skip the Tern plugin, or uninstall:

```sh
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- --version v1.0.0
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- --no-plugin
curl -fsSL https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.sh | bash -s -- --uninstall
```

#### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1 | iex
```

With options (pinned version, skip plugin, or uninstall):

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1))) -Version v1.0.0
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1))) -NoPlugin
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/CandySunPlus/agy-omp/main/install.ps1))) -Uninstall
```

Both installers set up `agy-omp`, `agy-acp-omp`, and the Tern Luau plugin (`plugin/`).

### Updating

Check whether a newer release is available or update your installation (bundles + Tern plugin) directly via CLI:

```sh
agy-omp update --check
agy-omp update
```

Or run `/update` (checks for updates) / `/update apply` inside the `agy-omp` TUI.

### Install from Source (Development)

```sh
git clone https://github.com/CandySunPlus/agy-omp.git
cd agy-omp
bun link
```

This exposes both `agy-omp` (standalone TSP frontend) and `agy-acp-omp` (transparent ACP stdio proxy) on your `PATH`.

## Two Ways to Use

OMP-style **Tern Surface Protocol (TSP)** UI and transparent **ACP stdio proxy** for **Google Antigravity** (`agy acp --process-per-session`).

Uses Tern's native `omp.editor`, `omp.working`, `omp.welcome`, `omp.user`, `omp.assistant`, `omp.thinking`, `omp.run`, `omp.overlay.permission`, `omp.autocomplete`, and `omp.overlay.hotkeys` TSP roles (matching `tern acp` layout, Fold Work, Fold Thinking, `+A -R` diff review, composer-anchored pickers, OSC 7501/9;4 status, SVG logo blob upload, and native IME editing).

### 1. Transparent ACP Proxy (`agy-acp-omp`) for Tern's Built-in ACP Chat

Use `agy-acp-omp` as a Custom Agent in Tern (**Settings › Agents › Custom agents**, or `settings.json`):

```json
{
  "agents": {
    "custom": [
      {
        "id": "agy-omp",
        "name": "Antigravity (OMP)",
        "command": "agy-acp-omp",
        "args": []
      }
    ]
  }
}
```

Or invoke directly without linking:

```json
{
  "agents": {
    "custom": [
      {
        "id": "agy-omp",
        "name": "Antigravity (OMP)",
        "command": "bun",
        "args": ["run", "/path/to/agy-omp/src/acp-proxy.ts"]
      }
    ]
  }
}
```

What the proxy adds on top of `agy acp`:
- **Orchestrator config dropdowns** (`Planner`, `Worker / Executor`, and `Presets`) surfaced natively in Tern's ACP UI, synced atomically with `~/.gemini/antigravity-cli/settings.json` with transparent worker reload.
- **Default model & mode auto-sync**: syncs default model with `agy` `settings.json` on `session/new` and remembers your selected execution `defaultMode` (including virtual `YOLO` mode) in `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json` across new/resumed sessions.
- **Virtual YOLO mode**: surfaces `YOLO` in Tern's Mode dropdown and adds `/yolo` (`[on | off | status]`), switching the backing ACP mode to `auto` and auto-approving `session/request_permission` prompts in the proxy.
- **Clean `/` autocomplete**: deduplicates `ck:*` / `ck-*` skills, trims multi-line descriptions to single-line hints, adds `--flag` hints, and merges local skills (`~/.omp/agent/skills`, `.claude/skills`, `.agents/skills`).
- **Project-level MCP configs (`.agents/mcp_config.json`)**: automatically discovers repository `.agents/mcp_config.json` (and `.agents/mcp_config.local.json`, plus `--mcp-config <path>`) and injects trusted project MCP servers into `agy acp` across `session/new|load|resume|fork` and worker reloads, alongside unified `/mcp list` inspection across project, global (`~/.gemini/config/mcp_config.json`), and plugin MCPs.
- **Zero-token local commands**: `/orch`, `/skills`, `/mcp`, `/usage` (live 5h & weekly Antigravity quota table), and `/yolo` execute locally in the proxy.

### 2. Standalone OMP-style TSP UI (`agy-omp`) + Tern Launcher Plugin

Run `agy-omp` directly in any Tern terminal, or install the Luau launcher & locale-sync plugin (`host.luau` + `window.luau`; requires `bun`, `agy`, and `agy-omp` on `PATH`):

```sh
tern plugin install github.com/CandySunPlus/agy-omp/plugin
```

Features & Command Palette (`Ctrl+Shift+P` / `Cmd+K`) commands:
- **New Antigravity (OMP UI) tab**
- **Open Antigravity (OMP UI) beside**
- **Continue latest Antigravity (OMP UI) session**
- **Native Tern session recovery & hibernation (OSC 7577)**: active `agy-omp` sessions emit authenticated OSC 7577 resume reports so Tern's daemon natively restores panes across restarts/crashes and supports idle hibernation/wake
- **Exit resume hint**: exiting an active `agy-omp` session prints an `agy-omp --resume <sessionId>` command in the terminal scrollback
- **Tern quota widget (`Antigravity Usage`)**: `host.luau` + `widget.css` polls `agy-omp usage --json` to show 5h and 7d Antigravity quota in Tern's widget bar (`ring` concentric rings, `bar`, or `text` styles)

You can bind any preferred shortcuts to these commands in **Settings › Keyboard**.

## Conversation display

For multi-step work, both clients ask the model to give a brief opening update and report findings every two or three tool rounds. This requires system prompt append and is not guaranteed. Set `AGY_OMP_GUIDANCE=0` before starting a new session to opt out of the guidance. Resuming a session keeps its existing instructions.

In new and resumed `agy-omp` sessions, **Local progress** appears outside folded work after 30 seconds without a public reply if the agent is thinking, using tools or working on a plan. It shows the current step and observed tool counts, not the agent’s thoughts. It clears when the agent replies or the turn ends, and is never sent to the model or copied as an answer.

In `agy-omp`, Tern folds thoughts with tool work, leaving progress messages visible. Three or more consecutive successful reads or searches share an expandable summary. Repeated reads of one file group by line range. Expand tools to inspect search hits, command output and exit codes, web sources or MCP arguments and results.

On supported Tern versions, standalone links to workspace media such as PDFs, audio, video and 3D models open inline. Expand a command to switch between Raw and Pseudo. ACP reports the command’s overall result, not a replay of individual statements. Older hosts keep file links and code blocks. Failed requests show the error separately from the reply, with actions to copy it, switch models or review the prompt.

- Completed numeric tables use [OMP's local chart planner](https://github.com/can1357/oh-my-pi/tree/e685ac70ca400aa0817e881a554ef27554fb690b/packages/coding-agent/src/auto-graph). It draws a theme-aware SVG when a chart adds information, including for multi-column tables. Small or uniform comparisons may stay tables. No extra model request is made. Set `AGY_OMP_AUTO_GRAPH=0` to disable automatic charts.
- Replies support Mermaid, static SVG, images, callouts, tabs, columns, stats, steps, cards and directory trees. Put an `<iframe src="demo.html" title="Preview"></iframe>` on its own line to preview a workspace HTML page or an HTTP(S) URL. **Tern may load a page when it becomes visible.** Set `AGY_OMP_WEB=0` to show links instead.
- The transparent proxy passes Markdown through; its host controls rendering. The standalone renderer does not change saved messages.

After 20 seconds without a new ACP activity event, a waiting line shows whether a tool is still running. At 30 seconds it highlights the silence. Expand for diagnostics or press `F5` to stop and revise. Retry restores the prompt for review; it does **not** rewind changes or resend automatically. Expand a turn's footer for timing, tool results and token counts when supplied by agy. Replayed history may lack usage data.

Progress paragraphs have no toolbar. Copy the final answer from the usage line, or right-click or long-press a paragraph to copy it, copy the turn or retry. `/copy` takes the latest answer. Image and file previews appear outside folded activity, and compaction summaries expand separately.

Right-click a reply to copy a block or review its text. `/copy blocks` browses paragraphs and code; `/copy links` browses links. Review comments go into a draft, never directly to the agent.

In the `Alt+E` branch graph, click to select and double-click to resume. Settings dock beside the session on supported Tern hosts.

In side history, use arrows to browse, `Tab` for list/reader, `Enter` to follow up, `C` to copy and `Esc` to return. Native inline covers preserve the main scroll position while reading a side thread or child agent.

With HTTP MCP support, agy can use `agy_ask` to show choices, forms and swipe cards in the standalone client. Submit non-sensitive information only. The server listens on loopback and is not saved to project configuration. Set `AGY_OMP_ASK=0` to disable it.

When agy delegates work, open a tray card or the agents pill for details. `Ctrl+S` focuses the tray when available; `/agents` opens the agent list and Activity. Expand a task (`Ctrl+O` for all) for its assignment, nested agents, tools, model, token counts and reports. Consecutive delegations share a task card with finished, failed and stopped counts. Hover for the assignment or click a row to expand its details. Open a thread from the row’s context menu or a reply chip; `Esc` returns to the parent. Duplicate names are numbered in dispatch order. Copying a reply preserves the original links. The history comes from read-only local agy records for this session, including after resume. Missing records leave only the delegation. A report does not imply success.

When the main turn ends, choose **Follow up** on a linked, idle child. Check the recipient above the draft before sending; `Esc` clears the address. While that prompt runs, Stop cancels only that child prompt. This does not interrupt workers owned by an active parent turn. Direct answers that are not sent back to the parent may not be available after resume.

### Optional OMP enhancements (standalone only)

Open `/settings omp`. Each feature is off by default. Start a new session to register newly enabled tools; disabling revokes access immediately. Tools require HTTP MCP support and won't replace an existing server named `omp`. They run in the local client, outside agy's terminal sandbox. Enable them only in trusted workspaces.

- **Next prompt**: search the OMP catalog and choose a `provider/id` independently of the agy chat model. After a successful main turn with no draft or queue, the selected model receives clipped text from up to eight recent visible messages. Known secrets are redacted; tool output, reasoning and attachments are excluded. The text may still contain private information and model charges may apply. `Tab` / `→` fills the draft without sending. Typing hides the suggestion; clearing the draft restores the same choice without another request. `Esc` dismisses a visible suggestion. `Alt+↑/↓` cycles alternatives. Failure or timeout (default 5 seconds) leaves the editor alone.
- **Semantic Find**: new sessions ask agy to start broad investigations of unfamiliar code and documentation with `omp_find` rather than listing the workspace. Known paths and exact matches use direct lookups. For a changelog, Find can locate release notes; Git supplies tags and commit history. If ranking fails, times out or gives no useful hits, agy is directed to `omp_grep` for identifiers or `omp_glob` for filenames, or native search if unavailable. Partial results and unranked matches come first; only gaps need more searches. A denied request is not a fallback. Find uses the separately installed OMP CLI and its own search configuration. Queries and code snippets may be sent to its provider.
- **Read-only workspace tools**: `omp_read` takes 1-based inclusive line ranges. `rg` enables `omp_grep` and `omp_glob`. Use `./*` for files directly in the search directory; bare patterns like `*.ts` match recursively. `ast-grep` enables `omp_ast_grep`. `omp_lsp` requires `rg` and a `tsserver` installation with the classic TypeScript language service. It supports TS/JS definitions, references and hover without project plugins or `tsconfig`. Tools are limited to the current workspace and omitted when dependencies are absent.
- **Create files** (`omp_write`) and **Edit files** (`omp_edit`) are independent switches. After `/new`, request a change in the main chat. Use workspace-relative paths or give a local absolute path or `~/` destination such as `~/Downloads/CHANGELOG.md`. **YOLO saves automatically, including outside the workspace.** Otherwise, review the full destination paths and approve each batch once. After a successful save, agy receives the expanded path for `~/` so it can link to the actual file. This does not extend the scope of workspace search or `omp_read`.
  Preview UTF-8 text as it streams (up to 16 files and 512 KiB per batch; edited files up to 2 MiB). Creation never overwrites a file. Edits preserve line endings and the final newline. Rejecting, cancelling, or disabling the tool discards the batch. Drafts detect conflicts and roll back failed batches without overwriting concurrent saves. On macOS, if a destination volume cannot guarantee a rename without overwriting, the whole batch stops before staging. Drafts are unavailable to subagents, in plan mode, with the terminal sandbox enabled, or when `AGY_OMP_GUIDANCE=0`.
- **Track tasks**: `omp_todo` shows a phased checklist in the conversation and above the composer. New sessions suggest a checklist when requested or for independent tasks, not for editing and verifying a single change across files. No OMP CLI or hooks are required.
- **Host Bash**: `omp_bash` runs non-interactive commands with `/bin/bash` from the workspace root on macOS/Linux. **This is not a sandbox**: commands have your account's access, including outside the workspace. YOLO automatically approves each command once, including background launches. Outside YOLO each command needs explicit approval. No permanent permission is saved. Not registered when the terminal sandbox is explicitly enabled at launch. Output streams to the command card; only a bounded snapshot goes back to agy. Use `Esc` to interrupt a foreground turn. Ask for a background job to keep it running after the reply; use `/jobs` to stop it. The timeout is 120 seconds by default (one hour for background jobs), at most one hour. Turning off Host Bash, clearing the session, switching sessions or exiting stops local jobs.
  Long foreground results show the beginning and end. If more detail is needed, `next.cursor` retrieves only the omitted middle in pages during the same turn, without running the command again. If the output exceeds the retention limit, narrow the query instead.

agy chooses whether to call MCP. Native tools keep their usual approvals for operations outside the enabled draft tools, including binary files, deletions, renames and edits that cannot be expressed as a unique block of whole lines. A denied, cancelled or failed draft is not a reason to retry through another tool.

`Ctrl+O` expands tool results. For paginated results apply `next` to the original arguments to read the next range or page. For broad Find results, narrow the directory or read the indicated lines.

In `/usage` → Details, click **OMP Tools usage** or press `T` to compare completed, failed and stopped calls, returned text sizes and elapsed times. Mixed sessions label this section **Tool usage**. Press `R` to retry a quota refresh. Find's reported model tokens are separate from the main conversation. A tool's result size is not a token count.

## Slash Commands & Shortcuts (`agy-omp`)

| Command / Key | Action |
| --- | --- |
| `/model` or `Alt+P` / `Ctrl+M` | Switch Antigravity model + effort slider (Orchestrator, Gemini 4, Claude) — auto-synced with `agy` `settings.json` |
| `/orchestrator` (`/orch`) or `Alt+O` | Configure Orchestrator **Planner** & **Worker (Executor)** models + presets + live ACP worker reload |
| `/skills` (`/skill`) or `Alt+S` / `Ctrl+K` | Full searchable modal browser for all skills (Recent, Project, ClaudeKit `ck:*`, OMP, Antigravity plugins) |
| `/mcp` (`/mcp list`) | Inspect & manage Project (`.agents/mcp_config.json`), Global (`~/.gemini/config/mcp_config.json`), and Plugin MCP servers (`reload`, `trust`, `enable`, `disable`; CLI: `agy-omp mcp list`) |
| `/skill:<name>` or `/<skill>` | Invoke skills at start or inline mid-prompt (auto-deduplicates `ck:*`/`ck-*`, resolves local/OMP `SKILL.md`) |
| `--<flag>` after slash command | OMP-style flag autocomplete for skills (e.g. `/ck:cook --tdd --fast`, `/ck:plan --hard --html`) |
| `/mode` or `Alt+M` | Switch/cycle execution mode (`Default`, `Accept edits`, `Auto`, `Plan`, `YOLO`) — remembered across sessions in `${XDG_CONFIG_HOME:-~/.config}/agy-omp/settings.json` |
| `/yolo` | Toggle virtual **YOLO** mode (`on` / `off` / `status`) — auto-approves all tool permissions |
| `/effort` or `Shift+Tab` / `Alt+T` | Cycle or pick thinking / reasoning effort level (`Low`, `Medium`, `High`, `Extra`) |
| `/usage` (`/quota`) or `Alt+U` | Account quota, session usage and a rolling year of activity. `Tab` opens details. With usage display enabled, new completed turns contribute daily per-model counts locally, not message text. |
| `/sessions` (`/resume`) / `/fork` | Page through sessions, search local transcripts, resume or fork. `Alt+E` shows known branches. |
| `/btw question` · `/tan task` | Start an independent side question or tangent without inheriting main history or granting tool permissions. Omit arguments for history. Focus to follow up; `Esc` returns. |
| `/jobs` | Inspect background commands and output. Stop a selected local `omp_bash` job with `x`. Native jobs are read-only. |
| `/review` · `/git` | Comment on lines or files, press `P` to draft selected feedback, or compare media revisions. |
| `/plan-review [file]` | Review a plan, `S` to save as, arrows to choose a model. Confirmation prepares a draft without sending it. |
| `/mcp add [name]` | Add a project-local server. Saved disabled; review before trusting and enabling. |
| `/new` / `/copy` / `/clear` | Start a new session / Copy last answer (OSC 52) / Clear visible transcript |
| `/config` (`/settings`) | Open unified settings & ACP config picker (`Ctrl+O` toggles all tool outputs). Choose Inherit agy, On or Off under Session & ACP → Terminal sandbox, then restart `agy-omp`. Auto mode and `--sandbox` force it on; Off prevents YOLO from selecting Auto. |
| `/agents` · `Ctrl+S` | Agent Hub or tray focus. `Enter` opens a child, `V` toggles the public conversation, `/` searches and `[` / `]` page. Use the composer breadcrumbs to return to ancestors. |
| `/hub` | Open the work tape on tray hosts, or Activity on older hosts. |
| `Ctrl+T` | Expand or collapse the live task checklist. Progress from agy steps or `omp_todo` also appears above the composer and is restored on resume. |
| `/config` → Display & Chat → Startup scene | Choose Particle Tide (default), Orbital Dawn, Warp Gate, or Neon Terrain for the next launch. Press `Enter`, Space, or `Esc` to skip |
| `/update` | Check for updates (`/update` or `/update check`) or install the latest release + Tern plugin (`/update apply`) |
| `/help` or `?` (empty prompt) | Show commands, skills & shortcuts modal (`Esc` twice clears draft; `Alt+Up` / `Shift+Up` or clicking a queued item edits it before dispatch) |
| `/`, `--`, or `@` in composer | Caret-anchored autocomplete for commands, flags, and workspace files (`/skill:` opens skills inline) |
| `src/`, `./`, `../`, `/tmp/`, `~/` (also after `@`) | Plain paths open a compact list at the caret. `@` opens the upward file picker by default. Use ↑↓ and `Tab` to browse directories or insert a file without sending. `Esc` closes the popup. |
| `Ctrl+V` / `Alt+V` (or drag-drop) | Paste clipboard images, copied/dropped image files (PNG/JPEG/GIF/WebP/BMP), or auto-collapse large pastes (`Ctrl+Shift+V` pastes raw text) |
| `Enter` / `Alt+Enter` / `Ctrl+Enter` / `Ctrl+Q` / `Esc` | Send prompt (`Queue` or `Steer` while busy per `queuedMessages` in `/config`) / Alternate submit (`Steer ↔ Queue`) / Always queue (`Ctrl+Q`) / Close overlay, cancel turn (returning queued prompts to editor), or deny permission |

## Architecture & Diagrams

Visual overviews of the runtime boundaries, module dependency layers, and request-to-render flow (see [docs/diagrams/](docs/diagrams/) for summary notes and full HTML editorial pages):

### System Architecture & Runtime Boundaries

Dual-runtime architecture for Google Antigravity (`agy acp --process-per-session`): the transparent ACP proxy (`agy-acp-omp`) and standalone TSP client (`agy-omp`) share `src/acp/*`, `src/commands/*`, and `src/tsp/resume.ts` (signed OSC 7577 native recovery). Standalone mode hosts the shared loopback `LocalMcp` HTTP server (`agy_ask` forms and opt-in `omp` tools backed by local `omp`, `rg`, `ast-grep`, `tsserver`, phased `omp_todo`, streamed `omp_write`/`omp_edit` drafts with batch host approval, and separately approved `omp_bash`), pairs with the Luau plugin (`host.luau` / `window.luau` / `widget.css` polling `agy-omp usage --json` and syncing `tern-locale.json`), and persists `settings.json`, `forks.sqlite`, and `usage.sqlite`.

![agy-omp System Architecture](docs/diagrams/architecture.svg)

Source HTML: [docs/diagrams/architecture.html](docs/diagrams/architecture.html)

### Core Module Layers & Dependencies

Four dependency ranks (`7` nodes, `14` edges) showing the collapsed shared leaf layer (`editor/*`, `tsp/*`, `commands/*`, `5 IN`), `src/acp/*` (`3 IN`) connecting to `src/tools/*` (`2 IN`, covering workspace lookup, host Bash, and draft staging), and the cross-layer cycle where `src/git/client.ts` imports four `src/ui/*` helpers (`diff-util.ts`, `media.ts`, `review-path.ts`, `transcript.ts`).

![agy-omp Core Module Dependency Graph](docs/diagrams/modules.svg)

Source HTML: [docs/diagrams/modules.html](docs/diagrams/modules.html)

### User Request to TSP Render Flow

End-to-end decision flow from composer submission (`submitComposer()` / `submitPromptText()`): local overlays and isolated `/btw` / `/tan` side turns, `Queue` vs `Steer` handling while busy (paused while `pendingQuestion` is active), unified host approvals (`bash` / `draft`) and loopback `LocalMcp` callbacks (`agy_ask`, paginated read-only `omp` tools, phased `omp_todo`, streamed `omp_write`/`omp_edit` drafts, and `omp_bash`), incremental `tsp/differ` rendering, per-tool `/usage` accounting, and optional `omp/prediction` follow-up previews.

![agy-omp Core Interaction Flow](docs/diagrams/flow.svg)

Source HTML: [docs/diagrams/flow.html](docs/diagrams/flow.html)

## Development & Tests

```sh
cd agy-omp
bun test
```

### Branching & Releases

- All active development happens on `dev`.
- `main` is the release branch. Pushing to `main` automatically runs tests, builds release archives (`agy-omp-v<version>.tar.gz`, `agy-omp-v<version>.zip`, `install.sh`, `install.ps1`, `SHA256SUMS.txt`), verifies Linux and Windows installers, and publishes a GitHub Release when `v<version>` does not yet exist.
- **Verify macOS release** checks the same artifacts after publication without blocking releases. To recheck a published version, run it manually in Actions with the tag (e.g. `v1.3.0`).
- Before merging `dev` into `main` for a new release, bump the synced version in `package.json` and `plugin/plugin.toml`:

```sh
bun run release:bump patch   # or minor | major | X.Y.Z
```

## License

[MIT](LICENSE) — originally forked from [LinhDangDev/agy-omp](https://github.com/LinhDangDev/agy-omp) and now maintained independently.
