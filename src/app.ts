import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgyOrchestratorConfig,
  classifyModelGroup,
  formatAgySettingsModelName,
  formatOrchestratorSummary,
  getOrchestratorPresets,
  getOrchestratorWorkerCandidates,
  isOrchestratorModelId,
  normalizeQueuedMessageMode,
  ORCHESTRATOR_PRESETS,
  type QueuedMessageMode,
  readAgyCliSettings,
  readOrchestratorConfig,
  resolveAcpModelTarget,
  updateAgyCliSettings,
} from "./acp/agy-settings.ts";
import { type AgyQuotaSnapshot, fetchAgyUsage, formatQuotaSummarySeg } from "./acp/agy-usage.ts";
import { UsageHistory } from "./usage-history.ts";
import { type Activity, buildActivity, completedTodo, sessionUsage, usageScroll } from "./ui/usage-dashboard.ts";
import {
  getYoloModeDescription,
  isModeConfigOption,
  isYoloModeId,
  normalizeProjectMcpMode,
  pickAutoApproveOption,
  readOmpSettings,
  readProjectMcpMode,
  readTrustedMcpProjects,
  resolveCanonicalModeId,
  resolveYoloBackingMode,
  saveDefaultMode,
  saveProjectMcpMode,
  trustMcpProject,
  untrustMcpProject,
  updateOmpSettings,
  YOLO_MODE_ID,
  YOLO_MODE_LABEL,
} from "./acp/omp-settings.ts";
import {
  computeProjectMcpFingerprint,
  discoverProjectMcpFiles,
  formatMcpSummaryChip,
  loadMcpInventory,
  type McpInventorySnapshot,
  toggleMcpServerDisabled,
} from "./acp/project-mcp.ts";
import {
  captureAndScrubResumeToken,
  formatOsc7577Clear,
  formatOsc7577Resume,
  isHibernateResume,
  resolveResumeProgramArgv,
} from "./tsp/resume.ts";
import { readAgySteps } from "./acp/agy-steps.ts";
import { ForkLinks } from "./acp/session-history.ts";
import { SessionBrowser } from "./ui/session-browser.ts";
import { SESSION_GRAPH_CSS } from "./ui/session-graph.ts";
import { SubagentTracker, type SubagentView } from "./acp/subagents.ts";
import { ChildTurn } from "./acp/followup.ts";
import { AcpClient } from "./acp/client.ts";
import { SideTurns, type SideKind } from "./acp/side-turns.ts";
import { appendSideTurns, sideAction, sideCommand, sideHistoryHint, sideHistoryKey, sideInjectText } from "./ui/side-turns.ts";
import type {
  AcpAvailableCommand,
  AcpConfigOption,
  AcpContentBlock,
  AcpLegacyModelState,
  AcpMcpServer,
  AcpNewSessionResult,
  AcpPermissionOption,
  AcpRequestPermissionParams,
  AcpSessionModeState,
  AcpSessionUpdate,
  AcpToolCallData,
  AcpUsageUpdate,
} from "./acp/types.ts";
import { flattenConfigOptions } from "./acp/types.ts";
import { CommandRegistry, scanLocalSkills } from "./commands/registry.ts";
import {
  DiagnosticLogger,
  formatLogEntriesJsonl,
  formatLogEntryJson,
  type LogEntry,
} from "./diagnostics/logger.ts";
import {
  commitChanges,
  discardFile,
  fetchGitBranchSummary,
  getGitFileDiff,
  getGitSnapshot,
  type GitBranchSummary,
  gitBranchSummariesEqual,
  stageAll,
  stageFile,
  stageHunk,
  summarizeGitSnapshot,
  unstageAll,
  unstageFile,
  unstageHunk,
} from "./git/client.ts";
import {
  type AttachedImage,
  cacheClipboardImageToTemp,
  expandPasteTokens,
  extractImageFilePaths,
  formatPasteToken,
  getImageDimensions,
  loadImageFromFile,
  MAX_IMAGE_BYTES,
  type PastedTextChip,
  pruneUnusedPastes,
  readClipboard,
  readClipboardText,
  shouldCollapseLargePaste,
  type SupportedImageMime,
} from "./editor/clipboard.ts";
import { captureMedia, mediaText, updateToolMedia } from "./ui/media.ts";
import { type DetectedSecret, detectSecretsInText, redactSecretsInText } from "./editor/secrets.ts";
import { AskServer } from "./acp/ask.ts";
import { OmpTools } from "./acp/omp-tools.ts";
import { canAppendGuidance } from "./acp/conversation.ts";
import { stripDraftTicket, withDraftTicket } from "./acp/draft-stream.ts";
import { draftKind, replayDraft } from "./acp/drafts.ts";
import { draftReview } from "./ui/draft.ts";
import type { TodoEntry } from "./acp/todo.ts";
import type { BashRequest } from "./acp/bash.ts";
import { Prediction } from "./omp/prediction.ts";
import { AskState } from "./ui/ask-state.ts";
import { type FileEntry, fuzzyMatch, listDirectory, scanWorkspaceFiles } from "./editor/files.ts";
import { EditorState } from "./editor/state.ts";
import {
  type LanguagePreference,
  type Locale,
  type MessageKey,
  type MessageParams,
  normalizeLanguagePreference,
  readTernHostLocale,
  resolveLocale,
  sanitizeHostLocaleTag,
  t,
  writeTernHostLocale,
} from "./i18n/index.ts";
import { TspClient } from "./tsp/client.ts";
import { lexMarkdown, type Token } from "./omp/markdown/lexer.ts";
import type { KeyEvent, TspEvent, TspNode, TspOp, TspPicture } from "./tsp/types.ts";
import {
  APPROVE_ARM_MS,
  buildDockRegion,
  type DockApprovalData,
  DRAFT_EDITOR_ID,
  normalizeEffortLevel,
} from "./ui/composer.ts";
import { buildDiffHunks } from "./ui/diff-util.ts";
import { agentConversation, agentHubEvent, agentHubFocus, agentHubKey, createAgentHub } from "./ui/agent-hub.ts";
import { createFleet, fleetAddressable, fleetLive } from "./ui/fleet.ts";
import { FleetHistory } from "./ui/fleet-history.ts";
import { fleetIndex } from "./ui/fleet-thread.ts";
import {
  type ActiveOverlay,
  buildLayerRegion,
  buildNormalizedEffortBar,
  COMPLETE_ITEM_PREFIX,
  COMPLETE_LIST_ID,
  type CompletionPopupState,
  computeGhostText,
  computeInlineArgHint,
  type ContextPanelData,
  type EffortLevelBar,
  filterPickerItems,
  matchPickerItems,
  type ModalPickerState,
  type PermissionOverlayData,
  type PickerItemData,
  type PickerScope,
  pickerNodeId,
  type UsagePanelData,
} from "./ui/overlays.ts";
import {
  buildGitFileKey,
  gitSidebarKey,
  createInitialGitAppState,
  findSelectedGitFile,
  GIT_DESC_EDITOR_ID,
  GIT_HEAD_LIST_ID,
  GIT_STAGED_LIST_ID,
  GIT_STYLE_TABS_ID,
  GIT_SUMMARY_INPUT_ID,
  GIT_UNSTAGED_LIST_ID,
  GIT_VIEW_TABS_ID,
  type GitAppState,
  type GitViewMode,
  orderedGitFiles,
} from "./ui/git-app.ts";
import { createTextReview, gitReviewEvent, gitReviewKey, openGitReview, REVIEW_INPUT } from "./ui/git-review.ts";
import {
  createInitialLogViewerState,
  filterLogEntries,
  LOG_VIEWER_PICKER_ID,
  type LogLevelFilter,
  type LogViewerState,
} from "./ui/log-viewer.ts";
import { ShellJobs } from "./acp/jobs.ts";
import { jobsEvent, jobsKey, toggleJobOutput } from "./ui/jobs.ts";
import {
  createInitialMcpViewerState,
  filterMcpRecords,
  MCP_VIEWER_PICKER_ID,
  type McpScopeFilter,
  type McpViewerState,
} from "./ui/mcp-viewer.ts";
import { McpAddWizard } from "./ui/mcp-add-wizard.ts";
import { saveMcpDraft } from "./acp/mcp-add.ts";
import {
  applyPlanDocComment,
  applyPlanDocUncomment,
  createPlanReviewState,
  formatPlanReviewPrompt,
  parsePlanHeadings,
  PLAN_APPROVE_MENU_ID,
  PLAN_DOC_ID,
  PLAN_TOC_ID,
  type PlanReviewState,
} from "./ui/plan-review.ts";
import { planControlEvent, planControlKey } from "./ui/plan-controls.ts";
import { PLAN_PATH } from "./ui/plan-save.ts";
import { reviewPath } from "./ui/review-path.ts";
import {
  formatSessionInfoSummary,
  type SessionInfoData,
} from "./ui/session-info.ts";
import {
  DEFAULT_HOST_CHIPS,
  DEFAULT_ORCH_EXECUTOR,
  DEFAULT_ORCH_PLANNER,
  DEFAULT_TOOL_PREVIEW_LINES,
  getVisiblePrefsRows,
  normalizePredictionTimeout,
  PREFS_NODE_ID,
  PREFS_PAGE_ORDER,
  PREFS_SEARCH_INPUT_ID,
  type PrefsBuildContext,
  type PrefsPageId,
  type PrefsState,
} from "./ui/prefs.ts";
import { isOmpSelector, ompBinary, ompInfo } from "./omp/runtime.ts";
import {
  AGY_SPLASH_SURFACE_CSS,
  buildSplashRegions,
  isSplashSkipKey,
  shouldShowStartupSplash,
  SPLASH_EXIT_MS,
  SPLASH_MIN_MS,
  SPLASH_READY_HOLD_MS,
  SPLASH_STYLESHEET_NAME,
  SPLASH_SURFACE_ID,
  SPLASH_SURFACE_ROLE,
  type StartupSplashStage,
} from "./ui/splash.ts";
import { normalizeSplashStyle, prepareSplashArt, type SplashArt } from "./ui/splash/art.ts";
import {
  ANTIGRAVITY_LOGO_SVG,
  buildMainRegion,
  guessLangFromPath,
  promptMarks,
  type ThoughtBlock,
  type ToastData,
  type ToolBlock,
  toolNodeId,
  toRelativePath,
  type TranscriptItem,
  type UiSettings,
} from "./ui/transcript.ts";
import { applyShellAction, isOmpBash, shellApprovalNotes, shellOutput } from "./ui/shell.ts";
import { safeToolOutput } from "./ui/tool-results.ts";
import { isTodoCall, ompCopyText, todoSnapshot } from "./ui/omp-tools.ts";
import { isPendingQuestionTool, QUIET_MS, requestReport, type TurnSummary, TurnTrace } from "./ui/turn.ts";
import { performUpdate } from "./updater.ts";
import { AGY_OMP_VERSION } from "./version.ts";

export interface AppLaunchOptions {
  cwd: string;
  initialPrompt?: string;
  resumeSessionId?: string;
  continueLatest?: boolean;
  initialModel?: string;
  initialMode?: string;
  initialLanguage?: LanguagePreference;
  hostLocale?: string;
  ternLocaleStatePath?: string;
  sandbox?: boolean;
  skipPermissions?: boolean;
  splash?: boolean;
  agent?: string;
  addDirs?: string[];
  mcpConfigPaths?: string[];
  disableProjectMcp?: boolean;
  agyBinary?: string;
}

export const HOST_LOCALE_BRIDGE_ACT = "agy-host-locale";

/**
 * Extracts a validated Tern UI host locale from a native TSP `locale` event
 * or a bridged `window.luau` `cx.session:event` action payload.
 */
export function extractHostLocaleFromTspEvent(ev: TspEvent): string | null {
  let candidate: unknown = null;
  if (ev.ev === "locale" && typeof ev.locale === "string") {
    candidate = ev.locale;
  } else if (ev.ev === "action" && typeof ev.act === "string") {
    if (ev.act === HOST_LOCALE_BRIDGE_ACT && typeof ev.value === "string") {
      candidate = ev.value;
    } else if (ev.act.startsWith(`${HOST_LOCALE_BRIDGE_ACT}=`)) {
      candidate = ev.act.slice(HOST_LOCALE_BRIDGE_ACT.length + 1);
    } else if (ev.id === "agy.host" && ev.act === "locale" && typeof ev.value === "string") {
      candidate = ev.value;
    } else if (ev.id === "agy.host" && ev.act.startsWith("locale=")) {
      candidate = ev.act.slice("locale=".length);
    }
  }
  return sanitizeHostLocaleTag(candidate);
}

/**
 * Quotes a CLI argument safely for POSIX shells or Windows command prompts.
 */
export function quoteShellArg(
  value: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (value.length === 0) {
    return platform === "win32" ? '""' : "''";
  }
  if (platform === "win32") {
    if (/^[A-Za-z0-9_./:\\@%+=,-]+$/.test(value)) return value;
    return `"${value.replace(/"/g, '\\"')}"`;
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Builds the CLI argument vector for `agy-omp --resume <sessionId>` while omitting
 * transient startup flags (`--model`, `--mode`, `--continue`, initial prompt).
 */
export function buildResumeArgs(
  sessionId: string | null | undefined,
  opts?: Partial<AppLaunchOptions>,
  env?: { currentCwd?: string },
): string[] | null {
  const cleanId = sessionId?.trim();
  if (!cleanId) return null;

  const args = ["--resume", cleanId];

  if (
    opts?.cwd &&
    opts.cwd.trim() &&
    env?.currentCwd &&
    resolve(opts.cwd) !== resolve(env.currentCwd)
  ) {
    args.push("--cwd", opts.cwd);
  }

  for (const dir of opts?.addDirs ?? []) {
    if (dir.trim()) {
      args.push("--add-dir", dir);
    }
  }

  const agent = opts?.agent?.trim();
  if (agent) {
    args.push("--agent", agent);
  }
  if (opts?.sandbox) {
    args.push("--sandbox");
  }
  if (opts?.skipPermissions) {
    args.push("--dangerously-skip-permissions");
  }

  const agyBinary = opts?.agyBinary?.trim();
  if (agyBinary) {
    args.push("--agy-bin", agyBinary);
  }

  return args;
}

/**
 * Builds an executable `agy-omp --resume <sessionId>` command preserving
 * relevant workspace/runtime flags while omitting transient startup flags.
 */
export function buildResumeCommand(
  sessionId: string | null | undefined,
  opts?: Partial<AppLaunchOptions>,
  env?: { currentCwd?: string; platform?: NodeJS.Platform },
): string | null {
  const args = buildResumeArgs(sessionId, opts, { currentCwd: env?.currentCwd });
  if (!args) return null;
  const platform = env?.platform ?? process.platform;
  return ["agy-omp", ...args]
    .map((arg, idx) => (idx === 0 ? arg : quoteShellArg(arg, platform)))
    .join(" ");
}

export interface ShutdownOptions {
  /** True on SIGHUP / SIGTERM / terminal loss — never clears OSC 7577 resume state. */
  hungUp?: boolean;
  printResumeHint?: boolean;
  exitCode?: number;
}

/**
 * Formats the OMP-style resume command hint printed after closing the surface.
 */
export function formatExitResumeHint(
  sessionId: string | null | undefined,
  opts?: Partial<AppLaunchOptions>,
  env?: {
    currentCwd?: string;
    isTTY?: boolean;
    platform?: NodeJS.Platform;
    locale?: Locale;
  },
): string | null {
  const cmd = buildResumeCommand(sessionId, opts, {
    currentCwd: env?.currentCwd,
    platform: env?.platform,
  });
  if (!cmd) return null;
  const label = t(env?.locale ?? "en", "cli.resumeHint");
  if (env?.isTTY) {
    return `\n\x1b[2m${label}\x1b[0m\n\x1b[2m${cmd}\x1b[0m\n`;
  }
  return `\n${label}\n${cmd}\n`;
}

export const QUOTA_TURN_MIN_INTERVAL_MS = 15_000;
export const QUOTA_POLL_INTERVAL_MS = 300_000;
export const QUOTA_POLL_MIN_INTERVAL_MS = 240_000;
export const QUOTA_TOGGLE_MIN_INTERVAL_MS = 60_000;

export function shouldRefreshQuota(opts: {
  force: boolean;
  disposed: boolean;
  showUsage: boolean;
  lastFetchAt: number;
  now: number;
  minIntervalMs: number;
}): boolean {
  if (opts.disposed) return false;
  if (opts.force) return true;
  if (!opts.showUsage) return false;
  if (opts.lastFetchAt > 0 && opts.now - opts.lastFetchAt < opts.minIntervalMs) {
    return false;
  }
  return true;
}

export const GIT_POLL_INTERVAL_MS = 10_000;
export const GIT_POLL_MIN_INTERVAL_MS = 8_000;
export const GIT_EVENT_MIN_INTERVAL_MS = 1_500;

export function shouldRefreshGitSummary(opts: {
  force: boolean;
  disposed: boolean;
  showGitChip: boolean;
  lastFetchAt: number;
  now: number;
  minIntervalMs: number;
}): boolean {
  if (opts.disposed) return false;
  if (!opts.showGitChip) return false;
  if (opts.force) return true;
  if (opts.lastFetchAt > 0 && opts.now - opts.lastFetchAt < opts.minIntervalMs) {
    return false;
  }
  return true;
}

type HostApproval = { kind: "bash"; request: BashRequest } | { kind: "draft" };

interface PendingPermission {
  toolCallId: string;
  nodeId: string;
  hostKind?: HostApproval["kind"];
  options: AcpPermissionOption[];
  overlay: PermissionOverlayData;
  openedAt: number;
  selectedOptionId: string;
  navigated: boolean;
  resolve: (res: { outcome: "selected"; optionId: string } | { outcome: "cancelled" }) => void;
}

interface PendingSecretPaste {
  text: string;
  raw: boolean;
  secrets: DetectedSecret[];
  selected: "redact" | "plain" | "cancel";
}

interface QueuedPrompt {
  text: string;
  displayText?: string;
  images?: AttachedImage[];
  pastedTexts?: PastedTextChip[];
}

type SubmitDeliveryIntent = "default" | "flip" | "queue" | "steer";

const DEFAULT_SETTINGS: UiSettings = {
  diffMode: "auto",
  gitViewMode: "split",
  foldThinking: false,
  toolPreviewLines: DEFAULT_TOOL_PREVIEW_LINES,
  showRate: true,
  showUsage: true,
  language: "auto",
  syncAgySettings: true,
  queuedMessages: "queue",
  recentCommands: [],
  permissionStyle: "inline",
  showTodoHud: true,
  useToasts: true,
  startupSplash: true,
  compactThinkingLevel: false,
  secretPasteGuard: true,
  attachmentStyle: "tile",
  autocompleteStyle: "bar",
  hostChips: [...DEFAULT_HOST_CHIPS],
};

export const AGY_OMP_SURFACE_CSS = `
.sf-card[data-role='omp.welcome'] [data-role='omp.welcome.wordmark'] {
  letter-spacing: -0.02em;
}
/* Meter labels sit above the card, outside its layout box. */
.sf + .sf.sf-col[data-role='omp.editor']:has(> .sf-meter) {
  margin-top: 10px;
}
/* Cap the clickable row, then let only its preview yield space to the controls. */
[data-role='omp.queue'] {
  min-width: 0;
}
.sf-row[data-role='omp.queue.item'] {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow: hidden;
}
.sf-row[data-role='omp.queue.item'] > .sf-text {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
[data-role='omp.queue.edit'],
[data-role='omp.queue.count'] {
  flex-shrink: 0;
}
[data-id='dock.composer.bar.extras.orch'] {
  color: var(--omp-statusLineModel, var(--accent-ink));
}
[data-id='dock.composer.bar.extras.git']:not(:hover) .sf-seg-t {
  color: var(--t2);
}
[data-role='omp.usage.tools'] .sf-tbl-c:first-child,
[data-role='omp.usage.tool.name'] {
  font-family: monospace;
}
[data-role='omp.overlay.context'] .sf-stats {
  margin-bottom: 4px;
}
[data-role='omp.overlay.sessionInfo'] [data-role='omp.info.identity'] {
  gap: 4px;
}
[data-role='omp.app.git.main'] > [data-role='omp.app.git.bar'] {
  flex-shrink: 0;
}
[data-role='omp.app.git.main'] > [data-role='omp.app.git.diff'] {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
}
.sf-prefs .pf .pf-row.editing {
  z-index: 4;
}
.sf-prefs .pf .pf-seg {
  isolation: isolate;
}
`.trim();

export class AgyOmpApp {
  private opts: AppLaunchOptions;
  private tsp: TspClient;
  private acp: AcpClient;
  private readonly launchSandbox: boolean | undefined;
  private editor = new EditorState();
  private settings: UiSettings;
  private ompCatalog: PrefsBuildContext["omp"];
  private readonly prediction = new Prediction(() => this.scheduleRender());
  private ompServer?: OmpTools;
  private draftPreview?: Extract<TranscriptItem, { kind: "tool" }>;
  private activeMcpServers?: AcpMcpServer[];
  private openingSession = false;
  private commands: CommandRegistry;
  private orchestratorConfig: AgyOrchestratorConfig;
  private savedAgyModel: string | undefined;

  // Session & ACP metadata
  private sessionId: string | null = null;
  private sessionHasTurns = false;
  private resumeToken: string | null;
  private resumeSequenceSent = false;
  private readonly hibernateResume: boolean;
  private acpStderrTail: string[] = [];
  private agentRestarting = false;
  private shutdownPromise: Promise<void> | null = null;
  private detachProcessListeners?: () => void;
  private exitProcess: (code: number) => void = (code) => process.exit(code);
  private agentName = "Antigravity";
  private agentVersion = "";
  private updateInProgress = false;
  private logoBlobId: string | null = null;
  private splashArt: SplashArt | null = null;
  private tspHelloReceived = false;
  private splashActive = false;
  private splashExiting = false;
  private splashStartedAt = 0;
  private splashStage: StartupSplashStage = "starting";
  private splashReadyTimer: ReturnType<typeof setTimeout> | null = null;
  private splashExitTimer: ReturnType<typeof setTimeout> | null = null;
  private splashDoneResolvers: Array<() => void> = [];
  private connecting = true;
  private connectionError: string | null = null;
  private configOptions: AcpConfigOption[] = [];
  private modes: AcpSessionModeState | null = null;
  private yoloMode = false;
  private lastNonYoloModeId = "default";
  private legacyModels: AcpLegacyModelState | null = null;
  private availableCommands: AcpAvailableCommand[] = [];
  private usage: AcpUsageUpdate | null = null;
  private quota: AgyQuotaSnapshot | null = null;
  private quotaLoading = false;
  private lastQuotaFetchAt = 0;
  private quotaFetchInFlight: Promise<void> | null = null;
  private quotaPollTimer: ReturnType<typeof setInterval> | null = null;
  private quotaAbortController: AbortController | null = null;
  private gitSummary: GitBranchSummary | null = null;
  private lastGitFetchAt = 0;
  private gitFetchInFlight: Promise<void> | null = null;
  private gitRefreshQueued = false;
  private gitPollTimer: ReturnType<typeof setInterval> | null = null;
  private gitAbortController: AbortController | null = null;
  private readonly forkLinks = new ForkLinks();
  private workspaceFiles: FileEntry[] = [];
  private completionDir?: { prefix: string; entries: FileEntry[] };

  // Transcript & turn state (flat items directly inside `main`)
  private items: TranscriptItem[] = [];
  private idSeq = 0;
  private activeThoughtItem: Extract<TranscriptItem, { kind: "thought" }> | null = null;
  private activeTextItem: Extract<TranscriptItem, { kind: "reply" }> | null = null;
  private activePlanItem: Extract<TranscriptItem, { kind: "plan" }> | null = null;
  private toolsByCallId = new Map<string, ToolBlock>();
  private subagents?: SubagentTracker;
  private fleet = createFleet();
  private fleetHistory = new FleetHistory();
  private childTurn?: ChildTurn;
  private loadingSessionId?: string;
  private pendingSteps = new Map<string, AcpToolCallData>();
  private todoUsage = new Map<string, ReturnType<typeof completedTodo>>();
  private latestPlanEntries: TodoEntry[] = [];
  private todoEntries: TodoEntry[] = [];
  private todoOwnsPlan = false;
  private toolsExpandedAll = false;
  private planCollapsed = false;
  private toast: ToastData | null = null;
  private toastSeq = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private compactionSummaries = new Map<string, Extract<TranscriptItem, { kind: "agent-notice" }>>();

  private inFlightPrompts = new Set<number>();
  private promptSeq = 0;
  private turnCancelled = false;
  private workingState: { kind: "key"; key: MessageKey } | { kind: "raw"; text: string } = {
    kind: "key",
    key: "common.working",
  };
  private request?: TurnTrace;
  private streamChars = 0;
  private streamStartedAt: number | null = null;
  private tokensPerSec = 0;
  private queuedPrompts: QueuedPrompt[] = [];
  private attachedImages: AttachedImage[] = [];
  private pastedTexts: PastedTextChip[] = [];
  private imageSeq = 0;
  private pasteSeq = 0;
  private pendingPermission: PendingPermission | null = null;
  private pendingQuestionToolCallId: string | null = null;
  private serverPendingQuestion = false;
  private permissionArmTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSecretPaste: PendingSecretPaste | null = null;
  private usageTab: "overview" | "details" = "overview";
  private readonly usageHistory = new UsageHistory();
  private usageWriteFailed = false;
  private usageActivity?: Activity;
  private logger = new DiagnosticLogger(2000);
  private mcpInventory: McpInventorySnapshot | null = null;
  private sessionStartedAt = Date.now();
  private ternTerm: string | null = null;
  private ternVer: string | null = null;
  private runtimeHostLocale: string | null = null;

  private get busy(): boolean {
    return this.inFlightPrompts.size > 0 || !!this.childTurn;
  }

  private get workingLabel(): string {
    return this.getWorkingLabel();
  }

  // UI overlays & completion
  private overlay: ActiveOverlay = { type: "none" };
  private completionSelectedId: string | null = null;
  private completionDismissedAtText: string | null = null;
  private completionScope = "all";
  private lastCompletionKind: string | null = null;
  private skillPreviewCache = new Map<string, string>();
  private skillPreviewLoading = new Set<string>();
  private lastCtrlC = 0;
  private lastEscAt = 0;
  private renderScheduled = false;
  private desiredFocusSynced: string | null | undefined = undefined;
  private focusSyncRequested = false;
  private disposed = false;

  constructor(opts: AppLaunchOptions) {
    this.opts = opts;
    this.resumeToken = captureAndScrubResumeToken(process.env);
    this.hibernateResume = isHibernateResume(process.env);
    this.settings = loadSettings();
    const sandbox = this.settings.sandboxMode;
    this.launchSandbox = opts.sandbox ?? (sandbox === "inherit" ? undefined : sandbox === "on");
    if (opts.skipPermissions) {
      this.yoloMode = true;
    }
    if (opts.hostLocale) {
      this.applyRuntimeHostLocale(opts.hostLocale, false);
    }
    this.commands = new CommandRegistry(this.settings.recentCommands ?? [], this.getLocale());
    const agyCliSettings = readAgyCliSettings();
    this.savedAgyModel = typeof agyCliSettings.model === "string" ? agyCliSettings.model : undefined;
    if (this.settings.syncAgySettings !== false) {
      const agyQueued = normalizeQueuedMessageMode(agyCliSettings.queuedMessages);
      if (agyQueued) {
        this.settings.queuedMessages = agyQueued;
      }
    }
    this.settings.queuedMessages =
      normalizeQueuedMessageMode(this.settings.queuedMessages) ?? "queue";
    this.orchestratorConfig = readOrchestratorConfig();
    this.logger.info("app", "Initialized AgyOmpApp", { cwd: opts.cwd });

    this.tsp = new TspClient(
      "acp",
      {
        onKey: (k) => this.handleKey(k),
        onPaste: (text) => this.handlePaste(text),
        onEvent: (ev) => this.handleTspEvent(ev),
        onHello: (reply) => {
          this.tspHelloReceived = true;
          this.ternTerm = reply?.term ?? null;
          this.ternVer = reply?.ver ?? null;
          this.logger.info("tsp", "hello", {
            term: reply?.term,
            ver: reply?.ver,
            kinds: reply?.kinds?.length ?? 0,
            features: reply?.features ?? [],
          });
          if (typeof reply?.locale === "string" && reply.locale.trim()) {
            this.applyRuntimeHostLocale(reply.locale, false);
          }
          this.commands.setLocale(this.getLocale());
          if (this.splashActive) {
            if (this.tsp.isReduceMotion()) {
              this.dismissSplash(true);
              return;
            }
            if (this.tsp.hasFeature("styles")) {
              this.tsp.sendStylesheet(SPLASH_STYLESHEET_NAME, AGY_SPLASH_SURFACE_CSS);
            }
            this.scheduleRender();
            return;
          }
          if (this.tsp.hasFeature("styles")) {
            this.tsp.sendStylesheet("agy-omp", AGY_OMP_SURFACE_CSS);
          }
          this.syncFocus();
          this.scheduleRender();
        },
        onError: (ev) => {
          this.logger.error("tsp", ev.msg ?? "TSP error", { id: ev.id, op: ev.op });
        },
        onNoTsp: () => this.handleNoTsp(),
      },
      { app: "agy", ver: AGY_OMP_VERSION },
    );

    this.acp = this.createAcpClient();
  }

  private createAcpClient(): AcpClient {
    return new AcpClient({
      binary: this.opts.agyBinary ?? "agy",
      cwd: this.opts.cwd,
      sandbox: this.launchSandbox,
      skipPermissions: this.opts.skipPermissions,
      agent: this.opts.agent,
      addDirs: this.opts.addDirs,
      onSessionUpdate: (sid, update) => this.handleSessionUpdate(sid, update),
      onPermissionRequest: (params) => this.handlePermissionRequest(params),
      onStderr: (line) => this.handleAcpStderr(line),
      onExit: (code) => {
        this.logger.error("acp", "ACP process exited", { code });
        if (!this.disposed) {
          this.connecting = false;
          this.agentRestarting = false;
          this.inFlightPrompts.clear();
          this.resetSessionWork();
          this.disposeSessionTools();
          const baseBody = this.t("notice.disconnected.body", {
            code: code ?? this.t("common.unknown"),
          });
          const stderrTail = this.acpStderrTail.join("\n").trim();
          this.connectionError = stderrTail ? `${baseBody}\n${stderrTail}` : baseBody;
          const restartAction = {
            label: this.t("notice.disconnected.restart"),
            act: "restart-agent",
          };
          if (this.request) {
            this.request.record(this.promptSeq, this.request.promptId, {
              stopReason: "error",
              error: this.connectionError,
            });
            this.finishTurn(this.request);
            this.addNotice(
              "error",
              this.t("notice.disconnected.title"),
              this.connectionError,
              restartAction,
            );
          } else {
            this.stopSubagents(true);
            this.addNotice(
              "error",
              this.t("notice.disconnected.title"),
              this.connectionError,
              restartAction,
            );
          }
          this.turnCancelled = false;
          this.queuedPrompts = [];
          this.tsp.clearProgramStatus();
          if (this.splashActive) {
            this.dismissSplash(true);
          } else {
            this.scheduleRender();
          }
        }
      },
    });
  }

  private applyRuntimeHostLocale(rawLocale: string, shouldRender = true): boolean {
    const sanitized = sanitizeHostLocaleTag(rawLocale);
    if (!sanitized) return false;
    const prevLocale = shouldRender ? this.getLocale() : null;
    this.runtimeHostLocale = sanitized;
    writeTernHostLocale(sanitized, this.opts.ternLocaleStatePath);
    if (shouldRender) {
      const nextLocale = this.getLocale();
      if (nextLocale !== prevLocale) {
        this.commands.setLocale(nextLocale);
        this.scheduleRender();
      }
    }
    return true;
  }

  private getLocale(): Locale {
    return resolveLocale(this.opts.initialLanguage ?? this.settings.language, {
      hostLocale:
        this.runtimeHostLocale ??
        this.tsp?.getLocale?.() ??
        readTernHostLocale(this.opts.ternLocaleStatePath),
    });
  }

  private t(key: MessageKey, params?: MessageParams): string {
    return t(this.getLocale(), key, params);
  }

  private getWorkingLabel(): string {
    return this.workingState.kind === "key"
      ? this.t(this.workingState.key)
      : this.workingState.text;
  }

  async run(): Promise<void> {
    const interrupt = () => void this.shutdown();
    const terminate = () => void this.shutdown(false, { hungUp: true, printResumeHint: false, exitCode: 143 });
    const hangup = () => void this.shutdown(false, { hungUp: true, printResumeHint: false, exitCode: 129 });
    const suspend = () => {
      this.tsp.suspend();
      process.kill(process.pid, "SIGSTOP");
    };
    const resume = () => this.tsp.resume();

    process.on("SIGINT", interrupt);
    process.on("SIGTERM", terminate);
    if (process.platform !== "win32") {
      process.on("SIGTSTP", suspend);
      process.on("SIGCONT", resume);
      process.on("SIGHUP", hangup);
    }
    process.stdin.once("end", hangup);
    this.detachProcessListeners = () => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", terminate);
      if (process.platform !== "win32") {
        process.off("SIGTSTP", suspend);
        process.off("SIGCONT", resume);
        process.off("SIGHUP", hangup);
      }
      process.stdin.off("end", hangup);
    };

    // 1. Open animated startup splash (or direct inline OMP-role TSP surface)
    if (this.shouldStartWithSplash()) {
      this.splashActive = true;
      this.splashExiting = false;
      this.splashStartedAt = Date.now();
      this.splashStage = "starting";
      this.tsp.start({
        id: SPLASH_SURFACE_ID,
        mode: "screen",
        title: "Antigravity",
        role: SPLASH_SURFACE_ROLE,
      });
      this.logoBlobId = this.tsp.sendBlob("image/svg+xml", loadAntigravityLogo());
      this.splashArt = prepareSplashArt(this.tsp, this.settings.splashStyle ?? "tide");
      this.tsp.sendStylesheet(SPLASH_STYLESHEET_NAME, AGY_SPLASH_SURFACE_CSS);
      this.tsp.render(this.buildSplashSurfaceRegions());
    } else {
      this.tsp.start({
        id: "acp",
        mode: "inline",
        title: "Antigravity",
        role: "omp.session",
      });
      this.logoBlobId = this.tsp.sendBlob("image/svg+xml", loadAntigravityLogo());
      this.tsp.sendStylesheet("agy-omp", AGY_OMP_SURFACE_CSS);
      this.tsp.render(this.buildRegions());
      this.tsp.focus(DRAFT_EDITOR_ID);
      this.desiredFocusSynced = DRAFT_EDITOR_ID;
      this.focusSyncRequested = false;
    }

    // 2. Scan workspace files & local/OMP skills in background
    scanWorkspaceFiles(this.opts.cwd)
      .then((files) => {
        this.workspaceFiles = files.filter((file) => file.dir);
        this.scheduleRender();
      })
      .catch(() => {});

    scanLocalSkills(this.opts.cwd)
      .then((skills) => {
        this.commands.setLocalSkills(skills);
        this.scheduleRender();
      })
      .catch(() => {});

    this.startGitPolling();
    void this.refreshGitSummary(true);

    // 3. Connect to `agy acp --process-per-session`
    try {
      const init = await this.acp.start();
      if (this.disposed) return;
      if (init.agentInfo?.title || init.agentInfo?.name) {
        this.agentName = init.agentInfo.title || init.agentInfo.name;
      }
      if (init.agentInfo?.version) {
        this.agentVersion = init.agentInfo.version;
      }
      this.setSplashStage("authenticating");

      const authRes = await this.acp.authenticate();
      if (this.disposed) return;
      const tierName = authRes?._meta?.antigravity?.tier?.name;
      if (tierName && !this.agentName.includes(tierName)) {
        this.agentName = `Antigravity · ${tierName}`;
      }
      this.setSplashStage("session");

      let resume = this.opts.resumeSessionId;
      if (!resume && this.opts.continueLatest) {
        const listed = await this.acp.listSessions(this.opts.cwd).catch(() => ({ sessions: [] }));
        resume = listed.sessions[0]?.sessionId;
        if (this.disposed) return;
      }
      const initialMcp = this.refreshMcpInventory();
      const { servers } = await this.openMainSession(resume ? { load: resume } : "new", initialMcp);
      if (this.disposed) return;
      this.sessionHasTurns = Boolean(resume);
      this.syncResumeState();
      this.setSplashStage("configuring");

      if (this.opts.initialModel) {
        await this.selectModel(this.opts.initialModel, false).catch(() => {});
      } else if (this.settings.syncAgySettings !== false && this.savedAgyModel) {
        await this.selectModel(this.savedAgyModel, false).catch(() => {});
      }
      const targetMode =
        this.opts.initialMode ??
        (this.opts.skipPermissions ? YOLO_MODE_ID : undefined) ??
        this.settings.defaultMode;
      if (targetMode) {
        await this.selectMode(targetMode, false).catch(() => {});
      }
      if (this.disposed) return;

      this.connecting = false;
      this.connectionError = null;
      this.logger.info("acp", "Session ready", {
        sessionId: this.sessionId,
        model: this.getModelLabel(),
      });
      this.logger.info("mcp", "Loaded MCP inventory", {
        projectRoot: initialMcp.projectRoot,
        mode: initialMcp.mode,
        projectTrusted: initialMcp.projectTrusted,
        projectFiles: initialMcp.projectConfigFiles,
        injectedServers: servers.map((s) => s.name),
        warningCount: initialMcp.warnings.length,
      });
      this.emitMcpStartupNotices(initialMcp);
      this.emitProgramStatus("idle");
      this.startQuotaPolling();
      void this.refreshQuota(false, 0);

      if (this.splashActive) {
        this.completeSplashWhenReady();
      } else {
        this.scheduleRender();
      }

      if (this.opts.initialPrompt) {
        await this.waitForSplashDone();
        if (!this.disposed) {
          void this.submitPromptText(this.opts.initialPrompt);
        }
      }
    } catch (err) {
      if (this.disposed) return;
      this.connecting = false;
      this.connectionError =
        err instanceof Error
          ? err.message
          : this.t("notice.connectFailed.fallback", { error: String(err) });
      this.logger.error("acp", "Connect failed", { error: this.connectionError });
      this.addNotice("error", this.t("notice.connectFailed.title"), this.connectionError, {
        label: this.t("notice.disconnected.restart"),
        act: "restart-agent",
      });
      if (this.splashActive) {
        this.dismissSplash(true);
      } else {
        this.scheduleRender();
      }
    }
  }

  private async restartAgent(): Promise<void> {
    if (this.disposed || this.connecting || this.agentRestarting) return;
    this.agentRestarting = true;
    this.connecting = true;
    this.connectionError = null;
    this.acpStderrTail = [];
    this.clearRestartNoticeActions();

    const prevSessionId = this.sessionId ?? this.opts.resumeSessionId ?? null;
    const prevHadTurns = this.sessionHasTurns;
    const prevModelId = this.getCurrentModelId();
    const prevEffortOpt = this.getEffortConfigOption();
    const prevEffort =
      typeof prevEffortOpt?.currentValue === "string" ? prevEffortOpt.currentValue : undefined;
    const prevModeId = this.getCurrentModeId();

    this.prediction.cancel();
    this.disposeSessionTools();
    this.acp.stop();
    this.acp = this.createAcpClient();
    this.scheduleRender();

    try {
      const init = await this.acp.start();
      if (this.disposed) return;
      if (init.agentInfo?.title || init.agentInfo?.name) {
        this.agentName = init.agentInfo.title || init.agentInfo.name;
      }
      if (init.agentInfo?.version) {
        this.agentVersion = init.agentInfo.version;
      }

      const authRes = await this.acp.authenticate();
      if (this.disposed) return;
      const tierName = authRes?._meta?.antigravity?.tier?.name;
      if (tierName && !this.agentName.includes(tierName)) {
        this.agentName = `Antigravity · ${tierName}`;
      }

      if (prevSessionId && prevHadTurns) {
        try {
          await this.openMainSession({ load: prevSessionId });
          this.sessionHasTurns = true;
        } catch (loadErr) {
          if (this.disposed) return;
          this.logger.warn("acp", "Failed to reopen session after restart; starting fresh", {
            sessionId: prevSessionId,
            error: loadErr instanceof Error ? loadErr.message : String(loadErr),
          });
          await this.openMainSession("new");
          this.sessionHasTurns = false;
        }
      } else {
        await this.openMainSession("new");
        this.sessionHasTurns = false;
      }
      if (this.disposed) return;
      this.syncResumeState();

      if (prevModelId) {
        await this.restoreActiveModel(prevModelId, prevEffort).catch(() => {});
      } else if (this.settings.syncAgySettings !== false && this.savedAgyModel) {
        await this.selectModel(this.savedAgyModel, false).catch(() => {});
      }
      if (prevModeId) {
        await this.selectMode(prevModeId, false).catch(() => {});
      }
      if (this.disposed) return;

      this.connecting = false;
      this.agentRestarting = false;
      this.connectionError = null;
      this.emitProgramStatus("idle");
      this.showToast("success", this.t("toast.agentRestarted"));
      this.scheduleRender();
    } catch (err) {
      if (this.disposed) return;
      this.connecting = false;
      this.agentRestarting = false;
      this.connectionError = err instanceof Error ? err.message : String(err);
      this.logger.error("acp", "Agent restart failed", { error: this.connectionError });
      this.addNotice("error", this.t("notice.restartFailed"), this.connectionError, {
        label: this.t("notice.disconnected.restart"),
        act: "restart-agent",
      });
      this.scheduleRender();
    }
  }

  private clearRestartNoticeActions(): void {
    for (const item of this.items) {
      if (item.kind === "notice" && item.action?.act === "restart-agent") {
        item.action = undefined;
      }
    }
  }

  shutdown(keepTranscript = false, options: ShutdownOptions = {}): Promise<void> {
    if (this.disposed) return this.shutdownPromise ?? Promise.resolve();
    this.disposed = true;
    this.detachProcessListeners?.();
    this.detachProcessListeners = undefined;
    this.prediction.cancel();
    const bash = this.ompServer?.bash;
    this.disposeSessionTools();
    const run = async (): Promise<void> => {
      const activeSessionId = this.sessionId;
      this.request?.dispose();
      this.request = undefined;
      this.resetSessionWork();
      this.askServer.dispose();
      this.stopSubagents();
      this.clearSplashTimers();
      this.splashActive = false;
      this.splashExiting = false;
      this.resolveSplashWaiters();
      this.stopQuotaPolling();
      this.stopGitPolling();
      if (this.toastTimer) {
        clearTimeout(this.toastTimer);
        this.toastTimer = null;
      }
      if (this.permissionArmTimer) {
        clearTimeout(this.permissionArmTimer);
        this.permissionArmTimer = null;
      }
      if (this.pendingPermission) {
        this.pendingPermission.resolve({ outcome: "cancelled" });
        this.pendingPermission = null;
      }

      this.tsp.clearProgramStatus();
      // Clear OSC 7577 only on user-initiated exit, never on SIGHUP/SIGTERM/terminal loss.
      if (!options.hungUp && this.resumeToken) {
        const clearSeq = formatOsc7577Clear({ token: this.resumeToken });
        if (clearSeq) {
          this.tsp.writeOsc(clearSeq);
        }
        this.resumeSequenceSent = false;
      }
      this.tsp.close(keepTranscript);
      if (options.printResumeHint !== false) {
        this.printExitResumeHint();
      }
      await Promise.all([this.acp.shutdown(activeSessionId), bash?.drain()]);
      this.exitProcess(options.exitCode ?? 0);
    };
    this.shutdownPromise = run();
    return this.shutdownPromise;
  }

  private syncResumeState(): void {
    if (!this.resumeToken) return;
    if (this.sessionId && this.sessionHasTurns) {
      const resumeArgs = buildResumeArgs(this.sessionId, this.opts, {
        currentCwd: this.opts.cwd,
      });
      if (resumeArgs) {
        const argv = resolveResumeProgramArgv(resumeArgs);
        const seq = formatOsc7577Resume({
          argv,
          cwd: this.opts.cwd,
          token: this.resumeToken,
        });
        if (seq) {
          this.tsp.writeOsc(seq);
          this.resumeSequenceSent = true;
          return;
        }
      }
    }
    if (this.resumeSequenceSent) {
      const clearSeq = formatOsc7577Clear({ token: this.resumeToken });
      if (clearSeq) {
        this.tsp.writeOsc(clearSeq);
      }
      this.resumeSequenceSent = false;
    }
  }

  private printExitResumeHint(): void {
    if (!this.sessionId || !this.sessionHasTurns) return;
    const hint = formatExitResumeHint(this.sessionId, this.opts, {
      currentCwd: process.cwd(),
      isTTY: Boolean(process.stdout.isTTY),
      locale: this.getLocale(),
    });
    if (!hint) return;
    try {
      process.stdout.write(hint);
    } catch {
      // ignore EPIPE during teardown
    }
  }

  private handleNoTsp(): void {
    this.clearSplashTimers();
    this.splashActive = false;
    this.splashExiting = false;
    this.resolveSplashWaiters();
    this.acp.stop();
    this.tsp.close(false);
    process.stderr.write(this.t("cli.noTsp"));
    process.exit(1);
  }

  private nextId(prefix: string): string {
    return `${prefix}${(++this.idSeq).toString(36)}`;
  }

  private canFocusDraft(): boolean {
    return (
      this.overlay.type === "none" &&
      !this.pendingSecretPaste &&
      (!this.pendingPermission || this.settings.permissionStyle === "dock")
    );
  }

  private shouldStartWithSplash(): boolean {
    return shouldShowStartupSplash({
      enabled: this.settings.startupSplash,
      cliForce: this.opts.splash === true,
      cliDisable: this.opts.splash === false,
      reduceMotion: this.tsp.isReduceMotion(),
      hibernateResume: this.hibernateResume,
    });
  }

  private setSplashStage(stage: StartupSplashStage): void {
    if (!this.splashActive || this.splashExiting) return;
    this.splashStage = stage;
    this.scheduleRender();
  }

  private waitForSplashDone(): Promise<void> {
    if (!this.splashActive) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.splashDoneResolvers.push(resolve);
    });
  }

  private clearSplashTimers(): void {
    if (this.splashReadyTimer) {
      clearTimeout(this.splashReadyTimer);
      this.splashReadyTimer = null;
    }
    if (this.splashExitTimer) {
      clearTimeout(this.splashExitTimer);
      this.splashExitTimer = null;
    }
  }

  private resolveSplashWaiters(): void {
    if (this.splashDoneResolvers.length === 0) return;
    const waiters = this.splashDoneResolvers.splice(0);
    for (const resolve of waiters) resolve();
  }

  private finishSplashNow(): void {
    if (!this.splashActive || this.disposed) return;
    this.clearSplashTimers();
    this.splashActive = false;
    this.splashExiting = false;
    const regions = this.buildRegions();
    this.tsp.transitionToSurface(
      {
        id: "acp",
        mode: "inline",
        title: "Antigravity",
        role: "omp.session",
      },
      {
        stylesheet: { name: "agy-omp", css: AGY_OMP_SURFACE_CSS },
        regions,
        extraOps: this.canFocusDraft() ? [["focus", DRAFT_EDITOR_ID]] : undefined,
        settleIds: this.computeSettleableMainIds(regions.main),
        keepPrevious: false,
      },
    );
    this.desiredFocusSynced = this.canFocusDraft() ? DRAFT_EDITOR_ID : null;
    this.focusSyncRequested = false;
    this.resolveSplashWaiters();
  }

  private dismissSplash(immediate: boolean): void {
    if (!this.splashActive || this.disposed) return;
    const supportsCssExit =
      this.tsp.hasKind("el") && (!this.tspHelloReceived || this.tsp.hasFeature("styles"));
    if (immediate || this.tsp.isReduceMotion() || !supportsCssExit) {
      this.finishSplashNow();
      return;
    }
    if (this.splashExiting) return;
    this.clearSplashTimers();
    this.splashExiting = true;
    this.scheduleRender();
    this.splashExitTimer = setTimeout(() => {
      this.splashExitTimer = null;
      this.finishSplashNow();
    }, SPLASH_EXIT_MS);
  }

  private completeSplashWhenReady(): void {
    if (!this.splashActive || this.disposed) return;
    this.clearSplashTimers();
    this.splashStage = "ready";
    this.scheduleRender();
    const elapsed = Math.max(0, Date.now() - this.splashStartedAt);
    const remaining = Math.max(0, SPLASH_MIN_MS - elapsed);
    const holdMs = remaining > 0 ? remaining : SPLASH_READY_HOLD_MS;
    this.splashReadyTimer = setTimeout(() => {
      this.splashReadyTimer = null;
      this.dismissSplash(false);
    }, holdMs);
  }

  private buildSplashSurfaceRegions() {
    return buildSplashRegions({
      agentVersion: this.agentVersion,
      appVersion: AGY_OMP_VERSION,
      stage: this.splashStage,
      resuming: Boolean(this.opts.resumeSessionId || this.opts.continueLatest),
      modelLabel: this.connecting ? null : this.getModelLabel(),
      logoBlobId: this.logoBlobId,
      art: this.tsp.hasKind("image") ? this.splashArt : null,
      dark: this.tsp.isDark(),
      exiting: this.splashExiting,
      supportsEl: this.tsp.hasKind("el"),
      supportsStyles: !this.tspHelloReceived || this.tsp.hasFeature("styles"),
      supportsShimmer: this.tsp.hasKind("shimmer"),
      supportsProgress: this.tsp.hasKind("progress"),
      supportsSpinner: this.tsp.hasKind("spinner"),
      locale: this.getLocale(),
    });
  }

  private getDesiredFocusTarget(): string | null {
    if (this.overlay.type === "none" && this.sideTurns?.history) return null;
    if (this.overlay.type === "ask") return this.overlay.state.focus;
    if (this.overlay.type === "agents") return agentHubFocus(this.overlay.state);
    if (this.overlay.type === "log-viewer") {
      return LOG_VIEWER_PICKER_ID;
    }
    if (this.overlay.type === "mcp-viewer") {
      return this.overlay.state.wizard ? this.overlay.state.wizard.focus : MCP_VIEWER_PICKER_ID;
    }
    if (this.overlay.type === "plan-review" && this.overlay.state.savePath) return PLAN_PATH;
    if (this.overlay.type === "git-app") {
      if (this.overlay.state.review?.edit) return REVIEW_INPUT;
      return this.overlay.state.editingField === "summary"
        ? GIT_SUMMARY_INPUT_ID
        : this.overlay.state.editingField === "description"
          ? GIT_DESC_EDITOR_ID
          : null;
    }
    if (this.overlay.type === "prefs") {
      return this.overlay.state.editing ? null : PREFS_SEARCH_INPUT_ID;
    }
    return this.canFocusDraft() ? DRAFT_EDITOR_ID : null;
  }

  private syncFocus(): void {
    if (this.splashActive) return;
    this.focusSyncRequested = true;
    this.scheduleRender();
  }

  private emitProgramStatus(state: "idle" | "working" | "done" | "blocked"): void {
    this.tsp.setProgramStatus(state, {
      app: "agy",
      model: this.getModelLabel(),
      tokens: this.usage?.used,
    });
  }

  private cancelTurnTools(): void {
    this.askServer.cancelTurn();
    this.ompServer?.cancelTurn();
  }

  private resetSessionWork(): void {
    if (this.pendingPermission?.hostKind === "bash") this.resolvePermission("deny");
    this.cancelTurnTools();
    this.ompServer?.bash?.stopAll();
    this.prediction.cancel();
    this.pendingQuestionToolCallId = null;
    this.serverPendingQuestion = false;
    this.resetSideTurns();
    this.resetJobs();
  }

  private hasPendingQuestion(): boolean {
    if (this.serverPendingQuestion) return true;
    if (!this.pendingQuestionToolCallId) return false;
    const tool = this.toolsByCallId.get(this.pendingQuestionToolCallId);
    if (!tool || !isPendingQuestionTool(tool)) {
      this.pendingQuestionToolCallId = null;
      return false;
    }
    return true;
  }

  private stopSubagents(interrupted = false): void {
    if (interrupted) {
      this.subagents?.interrupt();
      this.updateFleet();
      return;
    }
    this.subagents?.dispose();
    this.subagents = undefined;
    this.fleet = createFleet();
    this.fleetHistory = new FleetHistory();
    if (this.overlay.type === "agents" || this.overlay.type === "tape") this.overlay = { type: "none" };
  }

  private updateFleet(): void {
    if (!this.subagents) return;
    this.fleetHistory.update(this.items, this.subagents.all, () => this.nextId("receipt"));
    this.scheduleRender();
  }

  private applySessionState(res: AcpNewSessionResult): void {
    // session/load replays chunks but does not send a final prompt result.
    this.finishOpenThoughts();
    this.finishOpenText();
    this.finishPlan();
    if (this.sessionId && this.sessionId !== res.sessionId) this.resetSessionWork();
    if (this.subagents && this.subagents.parent !== res.sessionId) this.stopSubagents();
    this.sessionId = res.sessionId;
    if (res.modes !== undefined) this.modes = res.modes;
    if (res.models !== undefined) this.legacyModels = res.models;
    if (res.configOptions !== undefined && res.configOptions !== null) {
      this.configOptions = res.configOptions;
    }
  }

  // ---- Config / Model / Mode / Effort helpers ----

  private getModelConfigOption(): AcpConfigOption | undefined {
    return (
      this.configOptions.find((o) => o.category === "model") ??
      this.configOptions.find((o) => /model/i.test(o.id) && o.type === "select")
    );
  }

  private getModeConfigOption(): AcpConfigOption | undefined {
    return this.configOptions.find(isModeConfigOption);
  }

  private getEffortConfigOption(): AcpConfigOption | undefined {
    return (
      this.configOptions.find((o) => o.category === "thought_level") ??
      this.configOptions.find((o) => /(effort|thought|reason)/i.test(o.id) && o.type === "select")
    );
  }

  private getModelLabel(): string {
    const opt = this.getModelConfigOption();
    if (opt && opt.type === "select") {
      const flat = flattenConfigOptions(opt.options);
      const cur = flat.find((f) => f.value === opt.currentValue);
      return cur?.name ?? String(opt.currentValue);
    }
    if (this.legacyModels) {
      const cur = this.legacyModels.availableModels.find(
        (m) => m.modelId === this.legacyModels!.currentModelId,
      );
      return cur?.name ?? this.legacyModels.currentModelId;
    }
    return "Antigravity";
  }

  private getModeLabel(): string {
    if (this.yoloMode) return YOLO_MODE_LABEL;
    const opt = this.getModeConfigOption();
    if (opt && opt.type === "select") {
      const flat = flattenConfigOptions(opt.options);
      const cur = flat.find((f) => f.value === opt.currentValue);
      return cur?.name ?? String(opt.currentValue);
    }
    if (this.modes) {
      const cur = this.modes.availableModes.find((m) => m.id === this.modes!.currentModeId);
      return cur?.name ?? this.modes.currentModeId;
    }
    return this.t("common.default");
  }

  private getEffortLabel(): string | null {
    const opt = this.getEffortConfigOption();
    if (opt && opt.type === "select") {
      const flat = flattenConfigOptions(opt.options);
      const cur = flat.find((f) => f.value === opt.currentValue);
      return cur?.name ?? String(opt.currentValue);
    }
    const modelLbl = this.getModelLabel();
    const m = /\((none|low|medium|high|xhigh|extra|max)\)\s*$/i.exec(modelLbl);
    return m ? m[1]! : null;
  }

  private getCurrentModelId(): string {
    const opt = this.getModelConfigOption();
    if (opt && opt.type === "select") return String(opt.currentValue);
    return this.legacyModels?.currentModelId ?? "";
  }

  private getUpstreamModeId(): string {
    const opt = this.getModeConfigOption();
    if (opt && opt.type === "select") return String(opt.currentValue);
    return this.modes?.currentModeId ?? "default";
  }

  private getCurrentModeId(): string {
    if (this.yoloMode) return YOLO_MODE_ID;
    return this.getUpstreamModeId();
  }

  private isOrchestratorActive(): boolean {
    return isOrchestratorModelId(this.getCurrentModelId()) || isOrchestratorModelId(this.getModelLabel());
  }

  private persistDefaultModelToAgySettings(): void {
    if (this.settings.syncAgySettings === false) return;
    const formatted = formatAgySettingsModelName(this.getModelLabel(), this.getEffortLabel());
    if (!formatted || formatted === "Antigravity") return;
    this.savedAgyModel = formatted;
    updateAgyCliSettings({ model: formatted });
  }

  private async selectModel(modelInput: string, persistToAgy = true): Promise<void> {
    if (!this.sessionId) return;
    this.prediction.cancel();
    const resolved = resolveAcpModelTarget(
      modelInput,
      this.configOptions,
      this.legacyModels?.availableModels,
    );
    const targetModelId = resolved.modelValue ?? resolved.legacyModelId ?? modelInput;

    const opt = this.getModelConfigOption();
    if (opt) {
      const res = await this.acp.setConfigOption(this.sessionId, opt.id, targetModelId);
      if (res.configOptions) this.configOptions = res.configOptions;
      else opt.currentValue = targetModelId;

      if (resolved.thoughtLevel) {
        const effOpt = this.getEffortConfigOption();
        if (effOpt && effOpt.currentValue !== resolved.thoughtLevel) {
          const effRes = await this.acp
            .setConfigOption(this.sessionId, effOpt.id, resolved.thoughtLevel)
            .catch(() => null);
          if (effRes?.configOptions) this.configOptions = effRes.configOptions;
          else effOpt.currentValue = resolved.thoughtLevel;
        }
      }
    } else if (this.legacyModels) {
      await this.acp.setModel(this.sessionId, targetModelId);
      this.legacyModels.currentModelId = targetModelId;
    }

    if (this.legacyModels) {
      if (resolved.legacyModelId) {
        this.legacyModels.currentModelId = resolved.legacyModelId;
      } else {
        const lowTarget = targetModelId.toLowerCase();
        const exactLegacy = this.legacyModels.availableModels.find(
          (m) => m.modelId.toLowerCase() === lowTarget,
        );
        if (exactLegacy) {
          this.legacyModels.currentModelId = exactLegacy.modelId;
        }
      }
    }

    if (persistToAgy) {
      this.persistDefaultModelToAgySettings();
    }
    this.scheduleRender();
  }

  private async setUpstreamMode(modeId: string): Promise<void> {
    if (!this.sessionId) return;
    const opt = this.getModeConfigOption();
    if (opt) {
      const res = await this.acp.setConfigOption(this.sessionId, opt.id, modeId);
      if (res.configOptions) this.configOptions = res.configOptions;
      else opt.currentValue = modeId;
    } else if (this.modes) {
      await this.acp.setMode(this.sessionId, modeId);
      this.modes.currentModeId = modeId;
    }
  }

  private async selectMode(modeId: string, persist = true): Promise<void> {
    const target = resolveCanonicalModeId(modeId, this.configOptions, this.modes?.availableModes);
    if (!target) return;
    this.prediction.cancel();

    if (isYoloModeId(target)) {
      const currentUpstream = this.getUpstreamModeId();
      if (currentUpstream && currentUpstream.toLowerCase() !== "plan") {
        this.lastNonYoloModeId = currentUpstream;
      }
      if (this.sessionId) {
        const backing = resolveYoloBackingMode(
          this.configOptions, this.modes?.availableModes, this.launchSandbox,
        );
        if (backing && currentUpstream !== backing) {
          await this.setUpstreamMode(backing);
        }
      }

      // A rejected mode change must not enable automatic host execution.
      this.yoloMode = true;
      if (this.pendingPermission) {
        const chosen = pickAutoApproveOption(this.pendingPermission.options);
        if (chosen) {
          this.resolvePermission("option", chosen.optionId);
        }
      }

      if (persist) {
        this.settings.defaultMode = YOLO_MODE_ID;
        saveDefaultMode(YOLO_MODE_ID);
        this.showToast("warning", this.t("toast.yoloEnabled.title"), this.t("toast.yoloEnabled.sub"));
      }
      this.scheduleRender();
      return;
    }

    const wasYolo = this.yoloMode;
    this.yoloMode = false;

    if (this.sessionId) {
      await this.setUpstreamMode(target);
      if (target.toLowerCase() === "plan") this.ompServer?.drafts?.cancelTurn();
    }

    if (target.toLowerCase() !== "plan") {
      this.lastNonYoloModeId = target;
    }

    if (persist) {
      this.settings.defaultMode = target;
      saveDefaultMode(target);
      if (wasYolo) {
        if (this.opts.skipPermissions) {
          this.showToast(
            "warning",
            this.t("toast.yoloUiDisabled.title"),
            this.t("toast.yoloUiDisabled.sub"),
          );
        } else {
          this.showToast(
            "info",
            this.t("toast.yoloDisabled.title"),
            this.t("toast.yoloDisabled.sub", { mode: this.getModeLabel() }),
          );
        }
      }
    }
    this.scheduleRender();
  }

  private async selectEffort(effortId: string): Promise<void> {
    if (!this.sessionId) return;
    this.prediction.cancel();
    const opt = this.getEffortConfigOption();
    if (opt) {
      const res = await this.acp.setConfigOption(this.sessionId, opt.id, effortId);
      if (res.configOptions) this.configOptions = res.configOptions;
      else opt.currentValue = effortId;
      this.persistDefaultModelToAgySettings();
      this.scheduleRender();
      return;
    }
    if (this.legacyModels) {
      const curId = this.legacyModels.currentModelId;
      const base = curId.replace(/-(none|low|medium|high|xhigh|max)$/i, "");
      const candidate = this.legacyModels.availableModels.find(
        (m) => m.modelId === `${base}-${effortId}` || m.modelId.endsWith(`-${effortId}`),
      );
      if (candidate) {
        await this.selectModel(candidate.modelId);
      }
    }
  }

  private getEffortBarData(): EffortLevelBar | undefined {
    if (this.isOrchestratorActive()) {
      return undefined;
    }
    const opt = this.getEffortConfigOption();
    if (opt && opt.type === "select") {
      const flat = flattenConfigOptions(opt.options);
      if (flat.length === 0) return undefined;
      return buildNormalizedEffortBar(
        flat.map((o) => ({ id: o.value, label: o.name })),
        String(opt.currentValue),
      );
    }
    if (this.getModelConfigOption()) {
      return undefined;
    }
    if (this.legacyModels) {
      const curId = this.legacyModels.currentModelId;
      if (isOrchestratorModelId(curId)) return undefined;
      const base = curId.replace(/-(none|low|medium|high|xhigh|max)$/i, "");
      const siblings = this.legacyModels.availableModels.filter((m) =>
        m.modelId.startsWith(`${base}-`),
      );
      if (siblings.length > 1) {
        const steps = siblings.map((m) => {
          const lvl = m.modelId.slice(base.length + 1);
          return { id: lvl, label: capitalize(lvl) };
        });
        return buildNormalizedEffortBar(steps, this.getEffortLabel() ?? steps[0]!.id);
      }
    }
    return undefined;
  }

  private cycleEffort(): void {
    const bar = this.getEffortBarData();
    if (!bar || bar.steps.length < 2) return;
    const idx = bar.steps.findIndex((s) => s.id === bar.value);
    const next = bar.steps[(idx + 1) % bar.steps.length]!;
    void this.selectEffort(next.id).catch((e) =>
      this.addNotice("error", this.t("notice.effortSwitchFailed"), String(e)),
    );
  }

  private async updateOrchestratorPair(
    patch: Partial<AgyOrchestratorConfig>,
    switchToOrchestratorModelId?: string,
  ): Promise<void> {
    const next: AgyOrchestratorConfig = {
      planner: patch.planner ?? this.orchestratorConfig.planner,
      executor: patch.executor ?? this.orchestratorConfig.executor,
    };
    const writeRes = updateAgyCliSettings({ orchestrator: next });
    this.orchestratorConfig = next;

    if (!writeRes.ok) {
      this.addNotice(
        "error",
        this.t("notice.orchSaveFailed.title"),
        writeRes.error ?? this.t("notice.orchSaveFailed.fallback"),
      );
      this.scheduleRender();
      return;
    }

    if (switchToOrchestratorModelId) {
      await this.selectModel(switchToOrchestratorModelId, true).catch((e) =>
        this.addNotice("error", this.t("notice.modelSwitchFailed"), String(e)),
      );
    }

    const summary = this.t("toast.orchSummaryPair", {
      planner: next.planner,
      executor: next.executor,
    });
    if (this.isOrchestratorActive() && !this.busy && this.sessionId) {
      await this.reloadOrchestratorSession(summary);
    } else {
      this.showToast(
        "success",
        this.t("toast.orchUpdated.title"),
        `${next.planner} → ${next.executor}${this.busy ? this.t("toast.orchUpdated.busySuffix") : ""}`,
      );
    }
  }

  private refreshMcpInventory(): McpInventorySnapshot {
    const locale = this.getLocale();
    const mode = this.settings.projectMcpMode ?? readProjectMcpMode();
    const snapshot = loadMcpInventory({
      cwd: this.opts.cwd,
      mcpCapabilities: this.acp.getMcpCapabilities?.() ?? {},
      mode,
      disableAutoProjectMcp: Boolean(this.opts.disableProjectMcp),
      trustedProjects: readTrustedMcpProjects(),
      agySettings: readAgyCliSettings(),
      extraConfigPaths: this.opts.mcpConfigPaths,
      locale,
    });
    this.mcpInventory = snapshot;
    return snapshot;
  }

  private disposeSessionTools(): void {
    this.ompServer?.dispose();
    this.ompServer = undefined;
    this.activeMcpServers = undefined;
  }

  // A fresh URL cannot be used for tools until its session has actually taken ownership.
  private async openMainSession(
    target: "new" | { load: string; reload?: boolean } | { fork: string },
    inventory = this.refreshMcpInventory(),
  ) {
    if (this.openingSession) throw new Error(this.t("turn.sessionBusy"));
    const client = this.acp;
    const servers = [...inventory.acpServers];
    const { cwd, addDirs } = this.opts;
    let candidate: OmpTools | undefined;
    if (client.getMcpCapabilities?.().http) {
      if (process.env.AGY_OMP_ASK !== "0" && !servers.some(s => s.name === "agy_ask")) {
        try {
          servers.push(this.askServer.start());
        } catch {
          this.logger.warn("mcp", "Cannot listen for interactive forms");
        }
      }
      if (!inventory.servers.some(s => s.name === "omp") && !servers.some(s => s.name === "omp")) {
        try {
          const canDraft = !this.launchSandbox && canAppendGuidance(client.getInitializeResult?.()?.agentCapabilities);
          const local = OmpTools.create(cwd, () => this.settings, this.launchSandbox ? undefined : {
            approve: (tool, request, signal) => this.approveLocalTool(tool, { kind: "bash", request }, signal),
            update: (tool, snapshot) => {
              if (this.disposed || this.toolsByCallId.get(tool.toolCallId) !== tool) return;
              this.bashSnapshots.add(tool);
              tool.rawOutput = snapshot;
              this.jobs.observe(tool, Date.now(), true);
              this.scheduleRender();
            },
          }, canDraft ? {
            approve: (tool, signal) => this.approveLocalTool(tool, { kind: "draft" }, signal),
            dismiss: id => {
              if (this.pendingPermission?.hostKind === "draft" && this.pendingPermission.toolCallId === id) this.resolvePermission("deny");
            },
            discardPreview: tail => {
              if (tail) this.appendReply(tail, Date.now());
              this.finishPreview();
            },
          } : undefined);
          if (local) {
            servers.push(local.start());
            candidate = local;
          }
        } catch {
          this.logger.warn("mcp", "Cannot start optional OMP tools");
        }
      }
    }

    this.openingSession = true;
    try {
      let res: AcpNewSessionResult;
      if (target === "new") {
        res = await client.newSession(cwd, addDirs, servers);
      } else if ("fork" in target) {
        res = await client.forkSession(target.fork, cwd, servers);
      } else {
        // A same-id reload must retire the worker first. Restore its original registration
        // if the replacement configuration fails, not the candidate's now-dead URL.
        const reopen = target.reload && client.getInitializeResult?.()?.agentCapabilities?.sessionCapabilities?.close;
        if (reopen) await client.closeSession(target.load);
        try {
          res = await client.loadSession(target.load, cwd, servers);
        } catch (error) {
          if (reopen && this.activeMcpServers && client === this.acp && !this.disposed) {
            await client.loadSession(target.load, cwd, this.activeMcpServers);
          }
          throw error;
        }
      }
      if (this.disposed || client !== this.acp) throw new Error("ACP client stopped");
      const previous = this.sessionId;
      if (target === "new" && previous && previous !== res.sessionId && this.activeMcpServers) {
        void client.closeSession(previous);
      }
      this.ompServer?.dispose();
      this.ompServer = candidate;
      if (target === "new") this.todoEntries = [];
      this.activeMcpServers = servers;
      candidate = undefined;
      this.applySessionState(res);
      return { sessionId: res.sessionId, servers };
    } finally {
      candidate?.dispose();
      this.openingSession = false;
    }
  }

  private emitMcpStartupNotices(snapshot: McpInventorySnapshot): void {
    const untrusted = snapshot.warnings.find((w) => w.code === "untrusted_project");
    if (untrusted) {
      this.addNotice("warning", this.t("notice.mcpUntrusted.title"), untrusted.message);
    }
    const otherWarnings = snapshot.warnings.filter(
      (w) =>
        w.code === "parse_error" ||
        w.code === "missing_file" ||
        w.code === "unsupported_sse" ||
        w.code === "unsupported_http" ||
        w.code === "missing_env",
    );
    if (otherWarnings.length > 0) {
      this.addNotice(
        "warning",
        this.t("notice.mcpWarning.title"),
        otherWarnings.map((w) => w.message).join("\n"),
      );
    }
  }

  private async reloadActiveSession(opts: {
    busyTitle: string;
    busyBody: string;
    failTitle: string;
    onSuccess: () => void;
  }): Promise<boolean> {
    if (!this.sessionId) return false;
    if (this.busy) {
      this.addNotice("warning", opts.busyTitle, opts.busyBody);
      this.scheduleRender();
      return false;
    }

    this.prediction.cancel();
    const prevSessionId = this.sessionId;
    const prevModelId = this.getCurrentModelId();
    const prevModeId = this.getCurrentModeId();
    const hasTurns =
      this.sessionHasTurns || this.items.some((it) => it.kind === "prompt" || it.kind === "reply");

    try {
      await this.openMainSession(hasTurns ? { load: prevSessionId, reload: true } : "new");
      this.sessionHasTurns = hasTurns;
      this.syncResumeState();

      if (prevModelId) {
        await this.selectModel(prevModelId, false).catch(() => {});
      }
      if (
        prevModeId &&
        (isYoloModeId(prevModeId) || prevModeId !== this.getUpstreamModeId())
      ) {
        await this.selectMode(prevModeId, false).catch(() => {});
      }

      opts.onSuccess();
      this.scheduleRender();
      return true;
    } catch (err) {
      this.addNotice("error", opts.failTitle, String(err));
      this.scheduleRender();
      return false;
    }
  }

  private async reloadOrchestratorSession(extraDetail?: string): Promise<void> {
    const detail =
      extraDetail ??
      this.t("toast.orchSummaryPair", {
        planner: this.orchestratorConfig.planner,
        executor: this.orchestratorConfig.executor,
      });
    await this.reloadActiveSession({
      busyTitle: this.t("notice.orchReloadBusy.title"),
      busyBody: this.t("notice.orchReloadBusy.body"),
      failTitle: this.t("notice.orchReloadFailed"),
      onSuccess: () => {
        this.showToast("success", this.t("toast.orchReloaded.title"), detail);
      },
    });
  }

  private async reloadSessionForMcp(toastTitle?: string): Promise<boolean> {
    const snap = this.refreshMcpInventory();
    const detail = formatMcpSummaryChip(snap, this.getLocale());
    return this.reloadActiveSession({
      busyTitle: this.t("notice.mcpReloadBusy.title"),
      busyBody: this.t("notice.mcpReloadBusy.body"),
      failTitle: this.t("notice.mcpReloadFailed"),
      onSuccess: () => {
        this.showToast("success", toastTitle ?? this.t("toast.mcpReloaded.title"), detail);
      },
    });
  }

  // ---- ACP Session Updates ----

  private finishOpenThoughts(): void {
    if (this.activeThoughtItem && this.activeThoughtItem.data.live) {
      this.activeThoughtItem.data.live = false;
      this.activeThoughtItem.data.endedAt = Date.now();
    }
    this.activeThoughtItem = null;
  }

  private finishOpenText(): void {
    if (this.activeTextItem && this.activeTextItem.live) {
      this.activeTextItem.live = false;
    }
    this.activeTextItem = null;
  }

  private appendReply(text: string, at: number): void {
    if (!text) return;
    if (this.activeTextItem) {
      this.activeTextItem.text += text;
      this.activeTextItem.live = this.busy;
      return;
    }
    this.activeTextItem = { id: this.nextId("e"), kind: "reply", at, text, live: this.busy };
    this.items.push(this.activeTextItem);
  }

  // A preview is not a tool invocation. Only the real ACP call can own a grant.
  private showDraft(at: number): void {
    const draft = this.ompServer?.drafts?.view;
    if (!draft) return;
    if (this.draftPreview) {
      this.draftPreview.data.draft = draft;
      return;
    }
    this.finishOpenText();
    const id = this.nextId("draft");
    this.draftPreview = {
      id, kind: "tool", at,
      data: {
        id, toolCallId: id, kind: "edit", name: `mcp_omp_omp_${draft.kind}`,
        title: this.t("draft.streaming"), status: "in_progress", startedAt: at,
        locations: [], content: [], draft,
      },
    };
    this.items.push(this.draftPreview);
  }

  private finishPreview(bound?: ToolBlock): void {
    const preview = this.draftPreview;
    if (!preview) return;
    this.draftPreview = undefined;
    if (bound?.draft) {
      bound.id = preview.data.id;
      bound.startedAt = preview.at;
      const index = this.items.indexOf(preview);
      if (index >= 0) this.items.splice(index, 1);
    } else {
      preview.data.status = "cancelled";
      preview.data.endedAt = Date.now();
      preview.data.draft = { ...preview.data.draft!, live: false };
    }
  }

  private handleSessionUpdate(sessionId: string, update: AcpSessionUpdate): void {
    const now = Date.now();
    const child = this.childTurn;
    if (child && sessionId === child.sessionId) {
      child.observe(update);
      // Only mirror tools the user was asked to approve here. Everything else,
      // including load-time replay, belongs to the child, not the parent's turn.
      if (update.sessionUpdate === "tool_call_update" && child.toolIds.has(update.toolCallId)) {
        this.upsertToolCall({ ...update, toolCallId: `${child.agent.id}:${update.toolCallId}` }, now);
        this.scheduleRender();
      }
      return;
    }
    // Replay arrives before applySessionState. Never advance an active turn
    // with late content (including pending update_steps) from another session.
    const expected = this.loadingSessionId ?? this.sessionId;
    const history = update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update" ||
      update.sessionUpdate === "plan" || update.sessionUpdate.endsWith("_chunk");
    // Reopening the current worker (including rollback) retains its transcript.
    // A deliberate resume sets loadingSessionId and starts with an empty transcript.
    if (history && this.openingSession && !this.loadingSessionId && sessionId === this.sessionId) return;
    if (expected && expected !== sessionId && (this.busy || this.loadingSessionId || history ||
      this.subagents?.all.some(agent => agent.conversationId === sessionId))) return;
    this.request?.observe(update, now);
    const drafts = this.busy && !child && !this.turnCancelled && !this.loadingSessionId
      ? this.ompServer?.drafts : undefined;
    if (drafts && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "agent_thought_chunk")) {
      this.appendReply(drafts.flush(), now);
    }
    if (update.sessionUpdate === "plan" && this.todoOwnsPlan) return;
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      const id = update.toolCallId;
      const pending = this.pendingSteps.get(id);
      const call = pending ? { ...pending, ...update } : update;
      if (pending) this.pendingSteps.delete(id);
      // A permission request mounts a temporary tool card between the Todo
      // announcement and its result. Only that pending call can replace it.
      const tool = this.toolsByCallId.get(id);
      const isSteps = !tool &&
        (call.name === "update_steps" || call.title === "Run update_steps" || call.title === "update_steps");
      const isTodo = !isSteps && (!tool || (pending && isTodoCall(pending) && tool.approved !== "denied")) &&
        isTodoCall(call);
      if (drafts && (isSteps || isTodo)) {
        // Display aliases do not identify a local tool. Only the registered
        // checklist can interleave before an edit binds to its ACP call.
        if (isTodo && call.name === "mcp_omp_omp_todo" && this.ompServer?.todoEnabled) {
          drafts.interruptForTodo();
        } else {
          drafts.interrupt();
        }
      }
      if ((isSteps || isTodo) && call.status !== "failed" && call.status !== "completed") {
        this.pendingSteps.set(id, call);
        return;
      }
      const entries = call.status !== "completed" ? undefined :
        isSteps ? readAgySteps(call.rawInput) : isTodo && (!tool || tool.approved) ? todoSnapshot(call) : undefined;
      if (entries) {
        if (isTodo) {
          if (tool) {
            // Settle the tracked call before replacing its approval card.
            this.upsertToolCall(call, now);
            this.toolsByCallId.delete(id);
            const index = this.items.findLastIndex(item => item.kind === "tool" && item.data === tool);
            if (index >= 0) this.items.splice(index, 1);
          } else if (this.request && !this.loadingSessionId && !this.todoUsage.has(id)) {
            // A direct checklist has no approval card for TurnTrace.track().
            this.request.directTodos++;
          }
          this.todoUsage.set(id, completedTodo(call, tool));
          this.todoEntries = entries;
          this.todoOwnsPlan = true;
        } else if (this.todoOwnsPlan) return;
        this.finishOpenThoughts();
        this.finishOpenText();
        update = { sessionUpdate: "plan", entries };
      } else if (pending) {
        update = { ...call, sessionUpdate: update.sessionUpdate };
      }
    }

    switch (update.sessionUpdate) {
      case "user_message_chunk": {
        if (update.content.type === "image" && update.content.data && update.content.mimeType && !this.busy) {
          if (!this.sessionHasTurns) {
            this.sessionHasTurns = true;
            this.syncResumeState();
          }
          const bytes = new Uint8Array(Buffer.from(update.content.data, "base64"));
          const mimeType = update.content.mimeType as SupportedImageMime;
          const blobId = this.tsp.sendBlob(mimeType, bytes);
          const dims = getImageDimensions(bytes, mimeType);
          const id = `img${++this.imageSeq}`;
          const ext = mimeType.split("/")[1]?.replace("jpeg", "jpg") ?? "png";
          const img: AttachedImage = {
            id,
            name: `Image #${this.imageSeq}.${ext}`,
            mimeType,
            data: update.content.data,
            size: bytes.byteLength,
            ...(dims ? { width: dims.width, height: dims.height } : {}),
            blobId,
          };
          const last = this.items[this.items.length - 1];
          if (last && last.kind === "prompt") {
            last.images = [...(last.images ?? []), img];
          } else {
            this.finishOpenThoughts();
            this.finishOpenText();
            this.finishPlan();
            this.items.push({ id: this.nextId("e"), kind: "prompt", at: now, text: "", images: [img] });
          }
          break;
        }
        const txt = extractBlockText(update.content);
        if (!txt || this.busy) break;
        if (!this.sessionHasTurns) {
          this.sessionHasTurns = true;
          this.syncResumeState();
        }
        const last = this.items[this.items.length - 1];
        const prompt = last?.kind === "prompt" ? last : { id: this.nextId("e"), kind: "prompt" as const, at: now, text: "" };
        if (prompt !== last) {
          this.finishOpenThoughts();
          this.finishOpenText();
          this.finishPlan();
          this.items.push(prompt);
        }
        prompt.text = stripDraftTicket(prompt.text + txt);
        break;
      }

      case "agent_thought_chunk": {
        const txt = extractBlockText(update.content);
        if (!txt) break;
        this.finishOpenText();
        this.workingState = { kind: "key", key: "common.thinking" };
        this.recordStreamChars(txt.length, now);
        if (this.activeThoughtItem && this.activeThoughtItem.data.live) {
          this.activeThoughtItem.data.text += txt;
        } else {
          const thought: ThoughtBlock = {
            id: this.nextId("th"),
            text: txt,
            startedAt: now,
            live: true,
          };
          const item: Extract<TranscriptItem, { kind: "thought" }> = {
            id: this.nextId("e"),
            kind: "thought",
            at: now,
            data: thought,
          };
          this.items.push(item);
          this.activeThoughtItem = item;
        }
        break;
      }

      case "agent_message_chunk": {
        const txt = update.content.type === "text" ? update.content.text : undefined;
        const media = captureMedia(update.content, this.tsp, this.opts.cwd);
        if (!txt && !media) break;
        if (!this.sessionHasTurns) {
          this.sessionHasTurns = true;
          this.syncResumeState();
        }
        this.finishOpenThoughts();
        this.workingState = { kind: "key", key: "common.responding" };
        if (media) {
          this.finishOpenText();
          this.items.push({ id: this.nextId("e"), kind: "media", at: now, data: media });
          if (media.text) this.recordStreamChars(media.text.length, now);
          break;
        }
        if (!txt) break;
        this.recordStreamChars(txt.length, now);
        this.appendReply(drafts ? drafts.push(txt) : txt, now);
        if (drafts) this.showDraft(now);
        break;
      }

      case "tool_call":
      case "tool_call_update": {
        if (update.sessionUpdate === "tool_call") {
          this.logger.debug("acp.tool", `tool_call: ${update.title}`, {
            toolCallId: update.toolCallId,
            kind: update.kind,
          });
        } else if (update.status === "completed" || update.status === "failed") {
          this.logger.info("acp.tool", `tool ${update.status}: ${update.toolCallId}`, {
            title: update.title,
          });
        }
        // A replayed Todo closes the reply and may insert a plan or update
        // one in place. replayDraft still requires the exact ticket and paths.
        const reply = !this.busy && update.sessionUpdate === "tool_call" && draftKind(update.name ?? "")
          ? this.items.at(this.items.at(-1)?.kind === "plan" ? -2 : -1) : undefined;
        const tool = this.upsertToolCall(update, now);
        if (reply?.kind === "reply") {
          reply.text = replayDraft(tool, reply.text);
          if (!reply.text.trim()) {
            const index = this.items.indexOf(reply);
            if (index >= 0) this.items.splice(index, 1);
          }
        }
        if (isPendingQuestionTool(tool)) {
          this.pendingQuestionToolCallId = tool.toolCallId;
        } else if (this.pendingQuestionToolCallId === tool.toolCallId) {
          this.pendingQuestionToolCallId = null;
          this.serverPendingQuestion = false;
        }
        if (tool.name === "invoke_subagent" || tool.title === "Run invoke_subagent") {
          this.subagents ??= new SubagentTracker(sessionId, undefined, () => this.updateFleet());
          if (this.subagents.parent === sessionId) {
            if (!this.busy) this.fleetHistory.replaying(update.toolCallId);
            tool.subagent = this.subagents.track(update);
            if (!fleetLive(tool.subagent)) this.updateFleet();
          }
        }
        break;
      }

      case "plan": {
        const entries = update.entries ?? [];
        this.latestPlanEntries = entries;
        this.logger.debug("acp.plan", `Updated plan (${entries.length} entries)`);
        if (!entries.length) {
          if (this.activePlanItem) {
            this.items.splice(this.items.indexOf(this.activePlanItem), 1);
            this.activePlanItem = null;
          }
          break;
        }
        const allDone = entries.every((e) => e.status === "completed");
        if (this.activePlanItem) {
          this.activePlanItem.entries = entries;
          this.activePlanItem.status = allDone ? "done" : "running";
        } else {
          const planItem: Extract<TranscriptItem, { kind: "plan" }> = {
            id: this.nextId("plan-"),
            kind: "plan",
            at: now,
            entries,
            status: allDone ? "done" : "running",
          };
          this.items.push(planItem);
          this.activePlanItem = planItem;
        }
        const activeEntry = entries.find((e) => e.status === "in_progress");
        if (activeEntry) {
          this.workingState = { kind: "raw", text: activeEntry.content };
        }
        break;
      }

      case "available_commands_update": {
        this.availableCommands = update.availableCommands ?? [];
        this.logger.debug("acp", `available_commands_update (${this.availableCommands.length})`);
        this.commands.setAcpCommands(this.availableCommands);
        break;
      }

      case "current_mode_update": {
        this.prediction.cancel();
        this.logger.info("acp", `Mode updated to ${update.currentModeId}`);
        if (this.modes) this.modes.currentModeId = update.currentModeId;
        const opt = this.getModeConfigOption();
        if (opt) opt.currentValue = update.currentModeId;
        if (update.currentModeId.toLowerCase() === "plan") {
          this.ompServer?.drafts?.cancelTurn();
          this.yoloMode = false;
        }
        break;
      }

      case "config_option_update": {
        this.prediction.cancel();
        this.configOptions = update.configOptions ?? [];
        this.logger.debug("acp", `config_option_update (${this.configOptions.length})`);
        if (this.getUpstreamModeId().toLowerCase() === "plan") {
          this.ompServer?.drafts?.cancelTurn();
          this.yoloMode = false;
        }
        if (this.overlay.type === "picker" && this.overlay.state.kind === "model") {
          this.overlay.state.level = this.getEffortBarData();
        }
        break;
      }

      case "session_info_update": {
        if (update.title) {
          this.tsp.setTitle(`${update.title} · Antigravity`);
        }
        break;
      }

      case "usage_update": {
        this.usage = {
          used: update.used,
          size: update.size,
          cost: update.cost,
        };
        if (this.busy) {
          this.emitProgramStatus("working");
        }
        break;
      }

      case "notice": {
        const severity =
          update.severity === "error"
            ? "error"
            : update.severity === "warning"
              ? "warning"
              : "info";
        this.items.push({
          id: this.nextId("n"),
          kind: "agent-notice",
          at: now,
          severity,
          title: update.title,
          description: update.description ?? undefined,
        });
        break;
      }

      case "compaction_update": {
        if (update.status !== "in_progress" && this.workingState.kind === "key" && this.workingState.key === "common.compactingContext") {
          this.workingState = { kind: "key", key: "common.working" };
        }
        if (update.status === "in_progress") {
          this.workingState = { kind: "key", key: "common.compactingContext" };
        } else if (update.status === "completed") {
          if (!this.compactionSummaries.delete(update.compactionId)) {
            this.addNotice("info", this.t("notice.compacted"));
          }
        } else if (update.status === "failed") {
          this.compactionSummaries.delete(update.compactionId);
          this.addNotice("error", this.t("notice.compactionFailed"), update.error ?? undefined);
        }
        break;
      }

      case "compaction_summary_chunk": {
        const txt = extractBlockText(update.content);
        if (!txt) break;
        let summary = this.compactionSummaries.get(update.compactionId);
        if (!summary) {
          summary = {
            id: this.nextId("n"),
            kind: "agent-notice",
            at: now,
            severity: "info",
            compaction: true,
            title: this.t("notice.compactionSummary"),
          };
          this.compactionSummaries.set(update.compactionId, summary);
          this.items.push(summary);
        }
        summary.description = (summary.description ?? "") + txt;
        break;
      }
    }

    this.scheduleRender();
  }

  private upsertToolCall(data: AcpToolCallData, now: number): ToolBlock {
    this.finishOpenThoughts();
    this.finishOpenText();

    const extractIntent = (rawIn: unknown): string | undefined => {
      if (!rawIn || typeof rawIn !== "object" || Array.isArray(rawIn)) return undefined;
      const obj = rawIn as Record<string, unknown>;
      for (const k of ["toolSummary", "description", "intent"]) {
        if (typeof obj[k] === "string" && (obj[k] as string).trim()) {
          return (obj[k] as string).trim();
        }
      }
      return undefined;
    };

    let tool = this.toolsByCallId.get(data.toolCallId);
    const newCall = !tool;
    if (!tool) {
      tool = {
        id: this.nextId("t"),
        toolCallId: data.toolCallId,
        name: data.name ?? data.kind ?? "tool",
        title: data.title ?? data.name ?? "Tool",
        kind: data.kind ?? "other",
        status: data.status ?? "in_progress",
        startedAt: now,
        content: [],
        locations: data.locations ?? [],
        rawInput: data.rawInput,
        rawOutput: data.rawOutput,
        intent: extractIntent(data.rawInput),
      };
      this.todoUsage.delete(data.toolCallId);
      this.toolsByCallId.set(data.toolCallId, tool);
      this.items.push({
        id: `tool:${data.toolCallId}`,
        kind: "tool",
        at: now,
        data: tool,
      });
    } else {
      if (data.title) tool.title = data.title;
      if (data.name) tool.name = data.name;
      if (data.kind) tool.kind = data.kind;
      if (data.status) {
        tool.status = data.status;
        if (!this.loadingSessionId && (data.status === "completed" || data.status === "failed")) {
          tool.endedAt = now;
        }
      }
      if (data.locations) tool.locations = data.locations;
      // Keep the exact host command visible for the entire approval, including late ACP updates.
      const reviewing = this.pendingPermission?.hostKind === "bash" && this.pendingPermission.toolCallId === data.toolCallId;
      if (data.rawInput !== undefined && !reviewing) {
        tool.rawInput = data.rawInput;
        const nextIntent = extractIntent(data.rawInput);
        if (nextIntent) tool.intent = nextIntent;
      }
      // ACP's background launch receipt can arrive after newer local output or exit.
      if (data.rawOutput !== undefined && !this.bashSnapshots.has(tool)) {
        tool.rawOutput = data.rawOutput;
      }
    }

    updateToolMedia(tool, data.content, this.opts.cwd, this.tsp);
    if ("sessionUpdate" in data && !this.loadingSessionId && !this.childTurn) {
      if (this.busy && !this.turnCancelled && tool.name === "mcp_omp_omp_bash") {
        this.ompServer?.bash?.observe(tool, newCall && data.sessionUpdate === "tool_call");
      }
      if (this.busy && !this.turnCancelled && this.ompServer?.drafts) {
        const start = newCall && data.sessionUpdate === "tool_call";
        this.ompServer.drafts.observe(tool, start);
        if (start && tool.draft) this.finishPreview(tool);
      }
      this.jobs.observe(tool, now, this.busy);
    }
    if (tool.status === "in_progress" || tool.status === "pending") {
      this.workingState = tool.title
        ? { kind: "raw", text: tool.title }
        : { kind: "key", key: "common.runningTool" };
    }
    this.request?.track(tool);
    return tool;
  }

  private askState?: AskState;
  private readonly askServer = new AskServer(form => {
    this.askState = form ? new AskState(form, this.nextId("ask")) : undefined;
    this.syncAskOverlay();
    if (!this.disposed) this.syncFocus();
  });

  private syncAskOverlay(): void {
    const active = !this.pendingPermission && !this.pendingSecretPaste && !this.splashActive
      ? this.askState : undefined;
    if (this.overlay.type === "ask" && this.overlay.state !== active) this.overlay = { type: "none" };
    if (active && this.overlay.type === "none") this.overlay = { type: "ask", state: active };
  }

  private handleAskInput(state: AskState, input: KeyEvent | TspEvent): void {
    const result = "ev" in input ? state.event(input) : state.key(input);
    if (result === null || result) this.askServer.answer(state.form, result);
    else this.scheduleRender();
  }

  private readonly bashSnapshots = new WeakSet<ToolBlock>();

  // Even if agy skips its MCP permission prompt, host actions require a fresh local decision.
  private async approveLocalTool(tool: ToolBlock, host: HostApproval, signal: AbortSignal) {
    if (!this.sessionId || signal.aborted || this.pendingPermission || this.toolsByCallId.get(tool.toolCallId) !== tool ||
        !this.busy || this.childTurn || this.turnCancelled || this.loadingSessionId) return false;
    const cancel = () => {
      if (this.pendingPermission?.toolCallId === tool.toolCallId) this.resolvePermission("deny");
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const decision = await this.presentHostPermission(this.sessionId, tool.toolCallId, [
        { kind: "allow_once", optionId: "once", name: this.t("common.allow") },
        { kind: "reject_once", optionId: "deny", name: this.t("common.deny") },
      ], host);
      return decision.outcome === "selected" && decision.optionId === "once";
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  private async handlePermissionRequest(
    params: AcpRequestPermissionParams,
  ): Promise<{ outcome: "selected"; optionId: string } | { outcome: "cancelled" }> {
    if (this.pendingPermission?.hostKind) return { outcome: "cancelled" };
    const { toolCallId, rawInput, name } = params.toolCall;
    const tool = this.toolsByCallId.get(toolCallId);
    const local = this.ompServer;
    const draft = local?.drafts && (tool?.draft || draftKind(tool?.name ?? "") || draftKind(name ?? ""));
    const bash = local?.bash && isOmpBash(tool ?? params.toolCall);
    if (!draft && !bash) return this.presentPermission(params);
    const once = params.options.find(o => o.kind === "allow_once");
    if (!once || this.pendingPermission || params.sessionId !== this.sessionId || this.childTurn ||
        this.loadingSessionId || !this.busy || this.turnCancelled) return { outcome: "cancelled" };
    const session = !draft && this.settings.ompBash ? local?.bash : undefined;
    if (session && name != null && name !== tool?.name) return { outcome: "cancelled" };
    // Reading cached output grants no command permission, even in manual mode.
    if (tool?.approved !== "denied" && session?.isPage(toolCallId, rawInput)) {
      return { outcome: "selected", optionId: once.optionId };
    }
    const command = session?.permission(toolCallId, rawInput);
    const entry = draft ? local?.drafts?.permission(toolCallId, name && name !== tool?.name ? null : rawInput) : command;
    if (!entry || entry.allowed !== undefined) return { outcome: "cancelled" };
    entry.allowed = false;
    const result = await this.presentHostPermission(
      params.sessionId, toolCallId, params.options.filter(o => o === once || o.kind === "reject_once"),
      command ? { kind: "bash", request: command.request } : { kind: "draft" },
    );
    entry.allowed = result.outcome === "selected" && result.optionId === once.optionId;
    return result;
  }

  // Both ACP and local requests must show the bound operation, not an upstream summary.
  private presentHostPermission(
    sessionId: string, toolCallId: string, options: AcpPermissionOption[], host: HostApproval,
  ) {
    let toolCall: AcpToolCallData;
    if (host.kind === "draft") {
      const draft = this.toolsByCallId.get(toolCallId)?.draft;
      toolCall = { toolCallId, title: this.t(draft?.external ? "draft.reviewExternal" : "draft.review") };
    } else {
      const { request } = host;
      const title = this.t(request.background ? "approval.hostBashBackground" : "approval.hostBash", { seconds: request.timeout });
      toolCall = { toolCallId, name: "mcp_omp_omp_bash", title, rawInput: { ...request, cwd: this.opts.cwd } };
    }
    return this.presentPermission({ sessionId, toolCall, options }, host.kind);
  }

  private presentPermission(
    params: AcpRequestPermissionParams, hostKind?: HostApproval["kind"],
  ): Promise<{ outcome: "selected"; optionId: string } | { outcome: "cancelled" }> {
    const now = Date.now();
    const child = this.childTurn;
    if (child) {
      if (params.sessionId !== child.sessionId) return Promise.resolve({ outcome: "cancelled" });
      child.toolIds.add(params.toolCall.toolCallId);
      params = {
        ...params,
        toolCall: {
          ...params.toolCall,
          toolCallId: `${child.agent.id}:${params.toolCall.toolCallId}`,
          title: `${child.agent.role} · ${params.toolCall.title ?? params.toolCall.name ?? ""}`,
        },
      };
    }
    if (this.overlay.type === "agents" || this.overlay.type === "tape" || this.overlay.type === "jobs") this.overlay = { type: "none" };
    this.logger.info("perm", `Permission requested: ${params.toolCall.title}`, {
      toolCallId: params.toolCall.toolCallId,
    });
    this.upsertToolCall({ ...params.toolCall, status: "in_progress" }, now);
    const tool = this.toolsByCallId.get(params.toolCall.toolCallId)!;

    if (this.yoloMode || (!hostKind && this.opts.skipPermissions)) {
      const chosen = pickAutoApproveOption(params.options);
      if (chosen) {
        tool.pendingApproval = undefined;
        tool.approved =
          chosen.kind === "allow_always"
            ? "always"
            : chosen.name.toLowerCase().includes("session")
              ? "session"
              : "once";
        this.scheduleRender();
        return Promise.resolve({ outcome: "selected", optionId: chosen.optionId });
      }
    }

    const overlay = buildPermissionDataFromToolCall(
      params.toolCall,
      tool,
      params.options,
      this.getLocale(),
    );

    const allowOpts = params.options.filter(
      (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
    );
    const primaryAllow = allowOpts.find((o) => o.kind === "allow_once") ?? allowOpts[0];
    const permStyle = this.settings.permissionStyle ?? "inline";
    const useInline = permStyle === "inline";
    const initialOptionId = primaryAllow?.optionId ?? params.options[0]?.optionId ?? "";

    if (useInline) {
      tool.pendingApproval = {
        title: overlay.title,
        options: params.options,
        selectedOptionId: initialOptionId,
      };
    } else {
      tool.pendingApproval = undefined;
    }

    this.workingState = { kind: "key", key: "common.waitingApproval" };
    this.emitProgramStatus("blocked");

    if (this.permissionArmTimer) {
      clearTimeout(this.permissionArmTimer);
      this.permissionArmTimer = null;
    }

    return new Promise((resolve) => {
      const perm: PendingPermission = {
        toolCallId: params.toolCall.toolCallId,
        nodeId: toolNodeId(tool),
        hostKind,
        options: params.options,
        overlay,
        openedAt: Date.now(),
        selectedOptionId: initialOptionId,
        navigated: false,
        resolve,
      };
      this.pendingPermission = perm;
      this.syncAskOverlay();
      this.permissionArmTimer = setTimeout(() => {
        this.permissionArmTimer = null;
        if (this.pendingPermission === perm && !this.disposed) {
          this.scheduleRender();
        }
      }, APPROVE_ARM_MS + 10);
      this.syncFocus();
      this.scheduleRender();
      if (useInline) {
        queueMicrotask(() => {
          if (!this.disposed) {
            this.tsp.reveal(perm.nodeId, "end");
          }
        });
      }
    });
  }

  private isPermissionArmed(): boolean {
    if (!this.pendingPermission) return false;
    return Date.now() - this.pendingPermission.openedAt >= APPROVE_ARM_MS;
  }

  private resolvePermission(action: "deny" | "option", optionId?: string): void {
    const perm = this.pendingPermission;
    if (!perm) return;
    this.request?.resume(Date.now(), true);
    this.logger.info("perm", `Permission ${action}`, {
      toolCallId: perm.toolCallId,
      ...(optionId ? { optionId } : {}),
    });
    this.pendingPermission = null;
    if (this.permissionArmTimer) {
      clearTimeout(this.permissionArmTimer);
      this.permissionArmTimer = null;
    }

    const tool = this.toolsByCallId.get(perm.toolCallId);
    const fallbackSelectedId = tool?.pendingApproval?.selectedOptionId ?? perm.selectedOptionId;
    if (tool) {
      tool.pendingApproval = undefined;
    }

    if (action === "deny") {
      const rejectOpt =
        perm.options.find((o) => o.kind === "reject_once") ??
        perm.options.find((o) => o.kind === "reject_always");
      if (tool) {
        tool.status = "cancelled";
        tool.approved = "denied";
        tool.endedAt = Date.now();
      }
      if (rejectOpt) {
        perm.resolve({ outcome: "selected", optionId: rejectOpt.optionId });
      } else {
        perm.resolve({ outcome: "cancelled" });
      }
    } else {
      const allowOpts = perm.options.filter(
        (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
      );
      const effectiveId = optionId ?? fallbackSelectedId;
      const chosen =
        (effectiveId ? allowOpts.find((o) => o.optionId === effectiveId) : undefined) ??
        allowOpts.find((o) => o.kind === "allow_once") ??
        allowOpts[0];
      if (tool) {
        tool.status = "in_progress";
        tool.approved =
          chosen?.kind === "allow_always"
            ? "always"
            : chosen?.name.toLowerCase().includes("session")
              ? "session"
              : "once";
      }
      if (chosen) {
        perm.resolve({ outcome: "selected", optionId: chosen.optionId });
      } else {
        perm.resolve({ outcome: "cancelled" });
      }
    }

    this.workingState = { kind: "key", key: "common.working" };
    this.emitProgramStatus("working");
    this.syncFocus();
    this.scheduleRender();
  }

  private handleAcpStderr(line: string): void {
    const clean = line.trim();
    if (clean) {
      this.logger.warn("acp.stderr", clean);
      this.acpStderrTail.push(clean);
      if (this.acpStderrTail.length > 20) {
        this.acpStderrTail.splice(0, this.acpStderrTail.length - 20);
      }
    }
    if (/login|unauthenticated|permission denied|fatal/i.test(line) && !this.sessionId) {
      this.connectionError = line;
      this.scheduleRender();
    }
  }

  private recordStreamChars(chars: number, now: number): void {
    if (this.streamStartedAt === null) this.streamStartedAt = now;
    this.streamChars += chars;
    const elapsedSec = Math.max(0.25, (now - this.streamStartedAt) / 1000);
    this.tokensPerSec = this.streamChars / 4 / elapsedSec;
  }

  private addNotice(
    severity: "info" | "warning" | "error",
    title: string,
    description?: string,
    action?: { label: string; act: string },
  ): void {
    const text = description ? `${title}: ${description}` : title;
    this.items.push({
      id: this.nextId("n"),
      kind: "notice",
      at: Date.now(),
      severity,
      text,
      ...(action ? { action } : {}),
    });
  }

  private showToast(
    tone: ToastData["tone"],
    text: string,
    sub?: string,
    ttl?: number,
  ): void {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (this.permissionArmTimer) {
      clearTimeout(this.permissionArmTimer);
      this.permissionArmTimer = null;
    }
    if (this.settings.useToasts === false) {
      this.addNotice(tone === "success" ? "info" : tone, text, sub);
      this.scheduleRender();
      return;
    }
    const toastId = ++this.toastSeq;
    this.toast = {
      id: toastId,
      tone,
      text,
      ...(sub ? { sub } : {}),
      ...(ttl !== undefined ? { ttl } : {}),
    };
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      if (!this.disposed && this.toast?.id === toastId) {
        this.toast = null;
        this.scheduleRender();
      }
    }, (ttl ?? 3200) + 400);
    this.scheduleRender();
  }

  // ---- Attachments, Clipboard & Prompt Submission ----

  private attachImageBytes(
    bytes: Uint8Array,
    mimeType: SupportedImageMime,
    opts?: { name?: string; width?: number; height?: number; path?: string },
  ): void {
    const blobId = this.tsp.sendBlob(mimeType, bytes);
    const dims =
      opts?.width && opts?.height
        ? { width: opts.width, height: opts.height }
        : getImageDimensions(bytes, mimeType);
    const cachedPath = opts?.path ?? cacheClipboardImageToTemp(bytes, mimeType, blobId);
    const seq = ++this.imageSeq;
    const ext =
      mimeType === "image/jpeg"
        ? "jpg"
        : mimeType === "image/gif"
          ? "gif"
          : mimeType === "image/webp"
            ? "webp"
            : "png";
    const name = opts?.name ?? `Image #${seq}.${ext}`;
    const data = Buffer.from(bytes).toString("base64");

    this.attachedImages.push({
      id: `img${seq}`,
      name,
      mimeType,
      data,
      size: bytes.byteLength,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      blobId,
      ...(cachedPath ? { path: cachedPath } : {}),
    });
    this.completionDismissedAtText = null;
    this.scheduleRender();
  }

  private async attachImagePaths(paths: string[]): Promise<void> {
    for (const p of paths) {
      try {
        const loaded = loadImageFromFile(p);
        this.attachImageBytes(loaded.bytes, loaded.mimeType, {
          name: loaded.name,
          width: loaded.width,
          height: loaded.height,
          path: loaded.path,
        });
      } catch (err) {
        this.addNotice(
          "warning",
          this.t("notice.attachImageFailed"),
          err instanceof Error ? err.message : String(err),
        );
        this.scheduleRender();
      }
    }
  }

  private insertPastedText(text: string, raw = false, skipSecretCheck = false): void {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!normalized) return;

    if (!raw) {
      const imagePaths = extractImageFilePaths(normalized);
      if (imagePaths.length > 0) {
        void this.attachImagePaths(imagePaths);
        return;
      }
    }

    if (!skipSecretCheck && this.settings.secretPasteGuard !== false) {
      const secrets = detectSecretsInText(normalized);
      if (secrets.length > 0) {
        this.pendingSecretPaste = {
          text: normalized,
          raw,
          secrets,
          selected: "redact",
        };
        this.syncFocus();
        this.scheduleRender();
        return;
      }
    }

    if (!raw && shouldCollapseLargePaste(normalized)) {
      const n = ++this.pasteSeq;
      const lineCount = normalized.split("\n").length;
      const charCount = normalized.length;
      const token = formatPasteToken(n, lineCount, charCount);
      this.pastedTexts.push({
        n,
        token,
        content: normalized,
        lineCount,
        charCount,
      });
      this.editor.insert(token);
      this.completionDismissedAtText = null;
      this.completionSelectedId = null;
      this.scheduleRender();
      return;
    }

    this.editor.insert(normalized);
    this.completionDismissedAtText = null;
    this.completionSelectedId = null;
    this.scheduleRender();
  }

  private resolveSecretPaste(choice: "redact" | "plain" | "cancel"): void {
    const pending = this.pendingSecretPaste;
    if (!pending) return;
    this.pendingSecretPaste = null;
    this.syncFocus();

    if (choice === "cancel") {
      this.showToast("info", this.t("toast.pasteCancelled"));
      this.scheduleRender();
      return;
    }
    if (choice === "plain") {
      this.insertPastedText(pending.text, pending.raw, true);
      return;
    }
    const redacted = redactSecretsInText(pending.text, pending.secrets);
    this.insertPastedText(redacted, pending.raw, true);
    this.showToast("success", this.t("toast.redactedSecrets", { count: pending.secrets.length }));
  }

  private async handleClipboardPaste(raw = false): Promise<void> {
    if (this.overlay.type === "picker") {
      const txt = await readClipboardText();
      if (txt && this.overlay.type === "picker") {
        this.overlay.state.query += txt.replace(/[\r\n]+/g, " ");
        this.scheduleRender();
      }
      return;
    }

    if (this.overlay.type !== "none" || this.pendingPermission) return;

    if (raw) {
      const txt = await readClipboardText();
      if (txt) {
        this.insertPastedText(txt, true);
      } else {
        this.showToast("info", this.t("toast.clipboardNoText"));
      }
      return;
    }

    const res = await readClipboard();
    if (res.kind === "image") {
      this.attachImageBytes(res.bytes, res.mimeType, {
        name: res.name,
        width: res.width,
        height: res.height,
        path: res.path,
      });
    } else if (res.kind === "files") {
      await this.attachImagePaths(res.paths);
    } else if (res.kind === "text") {
      this.insertPastedText(res.text, false);
    } else {
      this.showToast("info", this.t("toast.clipboardEmpty"));
    }
  }

  private getQueuedMessageMode(): QueuedMessageMode {
    return this.settings.queuedMessages === "send-immediately" ? "send-immediately" : "queue";
  }

  private setQueuedMessageMode(mode: QueuedMessageMode): void {
    this.settings.queuedMessages = mode;
    saveSettings(this.settings);
    if (this.settings.syncAgySettings !== false) {
      updateAgyCliSettings({ queuedMessages: mode });
    }
    this.scheduleRender();
  }

  private resolveBusyDelivery(intent: SubmitDeliveryIntent): QueuedMessageMode {
    if (intent === "queue") return "queue";
    if (intent === "steer") return "send-immediately";
    const current = this.getQueuedMessageMode();
    if (intent === "flip") {
      return current === "queue" ? "send-immediately" : "queue";
    }
    return current;
  }

  private restoreQueuedEntriesToEditor(entries: QueuedPrompt[]): number {
    if (entries.length === 0) return 0;

    const restoredTexts = entries
      .map((e) => (e.displayText ?? e.text).trim())
      .filter((t) => t.length > 0);
    const restoredBlock = restoredTexts.join("\n\n");

    if (restoredBlock) {
      if (this.editor.text.trim().length > 0) {
        this.editor.setText(`${restoredBlock}\n\n${this.editor.text}`, restoredBlock.length);
      } else {
        this.editor.setText(restoredBlock, restoredBlock.length);
      }
    }

    for (const entry of entries) {
      if (entry.images && entry.images.length > 0) {
        for (const img of entry.images) {
          if (!this.attachedImages.some((existing) => existing.id === img.id)) {
            this.attachedImages.push(img);
          }
        }
      }
      if (entry.pastedTexts && entry.pastedTexts.length > 0) {
        for (const pt of entry.pastedTexts) {
          if (!this.pastedTexts.some((existing) => existing.token === pt.token)) {
            this.pastedTexts.push(pt);
          }
        }
      }
    }

    this.completionDismissedAtText = null;
    this.completionSelectedId = null;
    return entries.length;
  }

  private dequeueMessageAt(index: number): boolean {
    if (index < 0 || index >= this.queuedPrompts.length) return false;
    const [entry] = this.queuedPrompts.splice(index, 1);
    if (!entry) return false;
    this.restoreQueuedEntriesToEditor([entry]);
    this.showToast("info", this.t("toast.queuedRestoredOne"));
    this.syncFocus();
    this.scheduleRender();
    return true;
  }

  private async submitDraft(intent: SubmitDeliveryIntent = "default"): Promise<void> {
    if (this.openingSession) {
      this.showToast("warning", this.t("turn.sessionBusy"));
      return;
    }
    const raw = this.editor.text.trim();
    const images = [...this.attachedImages];
    if (!raw && images.length === 0) return;

    const pastedTexts = pruneUnusedPastes(raw, [...this.pastedTexts]);
    const expanded = expandPasteTokens(raw, pastedTexts);
    const side = /^\/(btw|tan)(?:\s+([\s\S]*))?$/i.exec(expanded);
    const focused = this.sideTurns?.focused;
    if (!this.fleet.to && (side || focused)) {
      if (images.length) {
        this.showToast("warning", this.t("side.textOnly"));
        return;
      }
      if (!this.sessionId) {
        this.showToast("warning", this.t("notice.notConnected.title"));
        return;
      }
      if (!side && focused) {
        const thread = this.sideTurns?.threads.get(focused);
        if (!thread || !this.sideTurns?.reply(thread, expanded, this.sessionId)) {
          this.showToast("warning", this.t("side.busy"));
          return;
        }
      }
      this.editor.clear();
      this.pastedTexts = [];
      this.completionDismissedAtText = null;
      this.completionSelectedId = null;
      if (side) {
        const kind = side[1].toLowerCase() === "tan" ? "tan" : "btw";
        this.recordCommandUsage(kind);
        this.handleSideCommand(kind, side[2]?.trim() ?? "");
      }
      this.scheduleRender();
      return;
    }
    const to = this.fleet.to;
    const target = to ? this.subagents?.all.find(a => a.id === to) : undefined;
    if (to && (!target || !fleetAddressable(this.fleet, target) || this.busy || !this.sessionId ||
      this.sessionId !== this.subagents?.parent || target.conversationId === this.sessionId)) {
      this.showToast("warning", this.t("fleet.unavailable"));
      return;
    }
    if (!this.busy && !this.fleet.to && this.hasPendingQuestion() && images.length > 0 && intent !== "queue") {
      this.showToast("warning", this.t("toast.pendingQuestionTextOnly"));
      return;
    }
    if (raw) this.editor.recordHistory(raw);
    this.editor.clear();
    this.attachedImages = [];
    this.pastedTexts = [];
    this.completionDismissedAtText = null;
    this.completionSelectedId = null;
    if (target?.conversationId) {
      await this.followUp(target, target.conversationId, expanded, raw, images, pastedTexts);
      return;
    }
    await this.submitPromptText(expanded, images, raw || undefined, intent, pastedTexts);
  }

  private recordCommandUsage(cmdName: string): void {
    const updated = this.commands.recordUsage(cmdName);
    this.settings.recentCommands = updated;
    saveSettings(this.settings);
  }

  private async submitPromptText(
    raw: string,
    images: AttachedImage[] = [],
    displayPrompt?: string,
    intent: SubmitDeliveryIntent = "default",
    pastedTexts: PastedTextChip[] = [],
  ): Promise<void> {
    if (this.openingSession) {
      this.showToast("warning", this.t("turn.sessionBusy"));
      return;
    }
    if (raw.startsWith("/")) {
      const space = raw.search(/\s/);
      const rawToken = (space === -1 ? raw.slice(1) : raw.slice(1, space)).trim();
      const cmd = rawToken.toLowerCase();
      const arg = space === -1 ? "" : raw.slice(space + 1).trim();

      if (await this.tryRunBuiltinCommand(cmd, arg)) {
        this.recordCommandUsage(cmd);
        this.scheduleRender();
        return;
      }
    }

    if (!this.sessionId) {
      this.addNotice("warning", this.t("notice.notConnected.title"), this.t("notice.notConnected.body"));
      this.scheduleRender();
      return;
    }

    const resolved = this.commands.resolveSubmission(raw);
    if (resolved.invokedCommand) {
      this.recordCommandUsage(resolved.invokedCommand);
    }

    const shownPrompt = displayPrompt ?? raw;
    if (this.busy) {
      const delivery = this.resolveBusyDelivery(intent);
      const pendingQuestion = this.hasPendingQuestion();
      if (delivery === "queue" || this.pendingPermission !== null || this.askState !== undefined || pendingQuestion || this.childTurn) {
        this.queuedPrompts.push({
          text: resolved.text,
          ...(shownPrompt !== resolved.text ? { displayText: shownPrompt } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(pastedTexts.length > 0 ? { pastedTexts } : {}),
        });
        if (delivery === "send-immediately" && this.pendingPermission !== null) {
          this.showToast("info", this.t("toast.queuedWhilePermission"));
        } else if (delivery === "send-immediately" && pendingQuestion) {
          this.showToast("info", this.t("toast.queuedWhilePendingQuestion"));
        }
        this.scheduleRender();
        return;
      }

      await this.executeTurn(resolved.text, shownPrompt, images, {
        isSteer: true,
        pastedTexts,
      });
      return;
    }

    if (this.hasPendingQuestion()) {
      if (intent === "queue") {
        this.queuedPrompts.push({
          text: resolved.text,
          ...(shownPrompt !== resolved.text ? { displayText: shownPrompt } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(pastedTexts.length > 0 ? { pastedTexts } : {}),
        });
        this.showToast("info", this.t("toast.queuedWhilePendingQuestion"));
        this.scheduleRender();
        return;
      }
      if (images.length > 0) {
        this.restoreQueuedEntriesToEditor([{
          text: resolved.text,
          ...(shownPrompt !== resolved.text ? { displayText: shownPrompt } : {}),
          images,
          ...(pastedTexts.length > 0 ? { pastedTexts } : {}),
        }]);
        this.showToast("warning", this.t("toast.pendingQuestionTextOnly"));
        this.scheduleRender();
        return;
      }
    }

    await this.executeTurn(resolved.text, shownPrompt, images, {
      isSteer: false,
      pastedTexts,
    });
  }

  private async tryRunBuiltinCommand(cmd: string, arg: string): Promise<boolean> {
    switch (cmd) {
      case "model":
        if (arg) {
          await this.selectModel(arg).catch((e) =>
            this.addNotice("error", this.t("notice.modelSwitchFailed"), String(e)),
          );
        } else {
          this.openModelPicker();
        }
        return true;

      case "orchestrator":
      case "orch":
      case "worker": {
        const sub = arg.toLowerCase();
        if (sub === "planner" || sub === "plan") {
          this.openOrchestratorRolePicker("planner");
        } else if (sub === "worker" || sub === "executor" || sub === "exec") {
          this.openOrchestratorRolePicker("executor");
        } else if (sub === "preset" || sub === "presets") {
          this.openOrchestratorPresetPicker();
        } else if (sub === "reload") {
          await this.reloadOrchestratorSession();
        } else {
          this.openOrchestratorMenu();
        }
        return true;
      }

      case "skills":
      case "skill": {
        if (arg) {
          const firstSpace = arg.search(/\s/);
          const candidateName = (firstSpace === -1 ? arg : arg.slice(0, firstSpace)).trim();
          const restArgs = firstSpace === -1 ? "" : arg.slice(firstSpace + 1).trim();
          const exactSkill = this.commands.getByName(candidateName);
          if (exactSkill && !exactSkill.isBuiltin && exactSkill.category !== "antigravity") {
            const expanded = restArgs ? `/${exactSkill.name} ${restArgs}` : `/${exactSkill.name}`;
            void this.submitPromptText(expanded);
            return true;
          }
          this.openSkillsPicker(arg);
        } else {
          this.openSkillsPicker();
        }
        return true;
      }

      case "mcp":
      case "mcps": {
        const parts = arg.trim().split(/\s+/).filter(Boolean);
        const sub = (parts[0] ?? "").toLowerCase();
        const rest = parts.slice(1).join(" ").trim();
        if (!sub) {
          this.openMcpViewer();
        } else if (sub === "add") {
          this.openMcpViewer("", rest);
        } else if (sub === "list" || sub === "status") {
          this.openMcpViewer(rest);
        } else if (sub === "reload") {
          await this.reloadSessionForMcp(this.t("toast.mcpReloaded.title"));
        } else if (sub === "trust") {
          await this.trustCurrentProjectMcp();
        } else if (sub === "untrust") {
          await this.untrustCurrentProjectMcp();
        } else if (sub === "enable" || sub === "disable") {
          if (!rest) {
            this.addNotice("warning", this.t("notice.mcpToggleUsage"));
          } else {
            await this.toggleMcpServerByName(rest, sub === "disable");
          }
        } else {
          this.openMcpViewer(arg.trim());
        }
        return true;
      }

      case "mode":
        if (arg) {
          await this.selectMode(arg).catch((e) =>
            this.addNotice("error", this.t("notice.modeSwitchFailed"), String(e)),
          );
        } else {
          this.openModePicker();
        }
        return true;

      case "yolo": {
        const sub = arg.trim().toLowerCase();
        if (sub === "status") {
          this.addNotice(
            this.yoloMode ? "warning" : "info",
            this.t("notice.yoloStatus.title", {
              state: this.yoloMode ? this.t("common.on") : this.t("common.off"),
            }),
            this.t("notice.yoloStatus.body", {
              mode: this.getModeLabel(),
              saved: this.settings.defaultMode ?? this.t("common.none"),
            }),
          );
        } else if (sub === "on" || sub === "enable" || (!sub && !this.yoloMode)) {
          await this.selectMode(YOLO_MODE_ID).catch((e) =>
            this.addNotice("error", this.t("notice.yoloEnableFailed"), String(e)),
          );
        } else if (sub === "off" || sub === "disable" || (!sub && this.yoloMode)) {
          const fallback =
            this.lastNonYoloModeId && !isYoloModeId(this.lastNonYoloModeId)
              ? this.lastNonYoloModeId
              : "default";
          await this.selectMode(fallback).catch((e) =>
            this.addNotice("error", this.t("notice.yoloDisableFailed"), String(e)),
          );
        } else {
          this.addNotice("warning", this.t("notice.yoloUsage"));
        }
        return true;
      }

      case "effort":
        if (arg) {
          await this.selectEffort(arg).catch((e) =>
            this.addNotice("error", this.t("notice.effortSwitchFailed"), String(e)),
          );
        } else {
          this.openEffortPicker();
        }
        return true;

      case "resume":
      case "sessions":
        if (arg) {
          await this.resumeSession(arg);
        } else {
          await this.openResumePicker(false);
        }
        return true;

      case "fork":
        await this.forkCurrentSession();
        return true;

      case "new":
        await this.startNewSession();
        return true;

      case "copy": {
        const last = this.items.findLast((item) => item.kind === "reply" || item.kind === "media");
        if (arg === "blocks" || arg === "links") {
          this.openReplyPicker(arg);
          return true;
        }
        const text = last?.kind === "media" ? mediaText(last.data, this.getLocale()) : last?.text.trim();
        if (!text) {
          this.showToast("info", this.t("toast.nothingToCopy"));
        } else {
          this.tsp.copyToClipboard(text);
          this.showToast("success", this.t("toast.copiedAnswer"));
        }
        return true;
      }

      case "clear":
        if (this.childTurn) {
          this.showToast("warning", this.t("turn.sessionBusy"));
          return true;
        }
        this.items = [];
        this.activeThoughtItem = null;
        this.activeTextItem = null;
        this.activePlanItem = null;
        this.latestPlanEntries = [];
        this.todoEntries = [];
        this.todoOwnsPlan = false;
        this.toolsByCallId.clear();
        this.todoUsage.clear();
        this.resetSessionWork();
        this.stopSubagents();
        this.pendingSteps.clear();
        this.compactionSummaries.clear();
        this.tsp?.resetSettledState?.();
        return true;

      case "context":
      case "ctx":
      case "status":
        this.openContextPanel();
        return true;

      case "session":
      case "info":
        this.openSessionInfoPanel();
        return true;

      case "plan-review":
      case "review-plan":
        this.openPlanReview(arg);
        return true;

      case "agents":
        this.openAgents();
        return true;

      case "btw":
      case "tan":
        this.handleSideCommand(cmd, arg);
        return true;

      case "hub":
        this.openTape();
        return true;

      case "jobs":
        this.openJobs();
        return true;

      case "logs":
      case "log":
        this.openLogViewer();
        return true;

      case "review":
        this.openGitApp(true);
        return true;

      case "git":
      case "diff":
        this.openGitApp();
        return true;

      case "usage":
      case "quota":
        this.openUsagePanel(true);
        return true;

      case "settings":
      case "config":
        this.openConfigPicker(arg.trim().toLowerCase() === "omp" ? "omp" : undefined);
        return true;

      case "lang":
      case "language": {
        const sub = arg.trim().toLowerCase();
        if (!sub) {
          this.openLanguagePicker();
        } else if (
          sub === "auto" ||
          sub === "自动" ||
          sub === "en" ||
          sub === "english" ||
          sub === "英文" ||
          sub === "zh" ||
          sub === "zh-cn" ||
          sub === "chinese" ||
          sub === "中文"
        ) {
          await this.selectLanguage(normalizeLanguagePreference(sub));
        } else {
          this.addNotice("warning", this.t("notice.langUsage"));
        }
        return true;
      }

      case "help":
        this.overlay = { type: "help" };
        this.syncFocus();
        return true;

      case "update":
        void this.runSlashUpdate(arg);
        return true;

      case "quit":
      case "exit":
        void this.shutdown(false);
        return true;

      default:
        return false;
    }
  }

  private prefillPrompt(item: Extract<TranscriptItem, { kind: "prompt" }>): void {
    this.restoreQueuedEntriesToEditor([item]);
    this.syncFocus();
  }

  private openReplyPicker(kind: "blocks" | "links", id?: string): void {
    const items: PickerItemData[] = [];
    const links = new Set<string>();
    const add = (text: string, heading?: string) => {
      if (!text.trim()) return;
      const key = String(items.length);
      items.push({ id: key, label: text.trim().slice(0, 140).replace(/\s+/g, " "), detail: heading, value: text });
    };
    function collect(tokens: Token[]) {
      for (const token of tokens) {
        if (token.type === "link" && /^https?:\/\//i.test(token.href) && URL.canParse(token.href) && !links.has(token.href)) {
          links.add(token.href);
          add(token.href, token.text.slice(0, 100));
        } else if (token.type === "list") for (const row of token.items) collect(row.tokens);
        else if (token.type === "table") {
          for (const cell of token.header) collect(cell.tokens);
          for (const row of token.rows) for (const cell of row) collect(cell.tokens);
        } else if ("tokens" in token && token.tokens) collect(token.tokens);
      }
    }
    for (let i = this.items.length - 1; i >= 0; i--) {
      const row = this.items[i]!;
      if (row.kind !== "reply" || (id && id !== row.id) || row.live) continue;
      const tokens = lexMarkdown(row.text);
      if (kind === "links") collect(tokens);
      else for (const block of tokens) {
        if (block.type === "code") add(block.text, block.lang);
        else add(block.raw.trim());
      }
      if (id) break;
    }
    if (!items.length) return this.showToast("info", this.t("toast.nothingToCopy"));
    const title = this.t(kind === "blocks" ? "transcript.blocks" : "transcript.links");
    this.overlay = { type: "picker", state: {
      kind, title, noun: title, items, query: "", selectedId: items[0]!.id, currentId: null,
      loading: false, error: null, previewMode: "side",
      customActions: [{ id: "use", keys: ["enter"], label: this.t("common.copy"), primary: true }],
    } };
    this.syncFocus();
  }

  private copyReply(id: string, wholeTurn: boolean): void {
    let index = this.items.findIndex((item) => item.id === id);
    const reply = this.items[index];
    if (reply?.kind !== "reply") return;

    let text = reply.text;
    if (wholeTurn) {
      while (index > 0 && this.items[index - 1]?.kind !== "prompt") index--;
      const parts: string[] = [];
      for (; index < this.items.length; index++) {
        const item = this.items[index]!;
        if (item.kind === "prompt") break;
        if (item.kind === "reply") parts.push(item.text);
        if (item.kind === "media") parts.push(mediaText(item.data, this.getLocale()));
      }
      text = parts.join("\n\n");
    }
    this.tsp.copyToClipboard(text);
    this.showToast("success", this.t("toast.copiedMessage"));
  }

  private finishPlan(): void {
    this.todoOwnsPlan = false;
    if (this.activePlanItem?.status === "running") {
      this.activePlanItem.status = "unfinished";
      this.latestPlanEntries = this.activePlanItem.entries.map(entry =>
        entry.status === "in_progress" ? { ...entry, status: "pending" } : entry,
      );
    }
    this.activePlanItem = null;
  }

  private finishTurn(trace: TurnTrace): TurnSummary {
    this.cancelTurnTools();
    const now = Date.now();
    const durationMs = Math.max(0, now - trace.startedAt);
    const pct = this.usage && this.usage.size > 0 ? Math.round(100 * this.usage.used / this.usage.size) : undefined;
    const turn = trace.finish(now, this.turnCancelled, pct);
    if (this.settings.showUsage) {
      if (!this.usageHistory.record(now, turn.model, turn.usage)) this.usageWriteFailed = true;
      if (this.overlay.type === "usage") this.loadUsageActivity(now);
    }
    this.request = undefined;
    this.turnCancelled = turn.reason === "cancelled";
    this.finishOpenThoughts();
    this.finishPlan();
    const reply = this.activeTextItem;
    this.finishOpenText();
    if (reply && turn.reason !== "end_turn") reply.interrupted = true;
    if (reply && reply === this.items.at(-1)) {
      reply.durationMs = durationMs;
      reply.turn = turn;
    } else {
      this.items.push({ id: this.nextId("u"), kind: "turn", at: now, durationMs, turn });
    }
    if (this.turnCancelled || turn.reason === "error") this.stopSubagents(true);
    return turn;
  }

  private canSuggest(): boolean {
    return !this.editor.text && this.hasPredictionContext();
  }

  private hasPredictionContext(): boolean {
    if (this.sideTurns) {
      for (const thread of this.sideTurns.threads.values()) {
        if (thread.turns.at(-1)?.status === "running") return false;
      }
    }
    return Boolean(this.settings.ompPrediction && this.settings.ompPredictionModel && !this.disposed &&
      this.sessionId && !this.connectionError && !this.connecting && !this.busy && !this.loadingSessionId &&
      !this.attachedImages.length && !this.queuedPrompts.length &&
      !this.pendingPermission && !this.pendingSecretPaste && !this.hasPendingQuestion() &&
      !this.sideTurns?.focused && !this.sideTurns?.history && !this.fleet.to && !this.fleet.peek &&
      !this.fleet.thread && !this.fleet.sending && this.overlay.type === "none");
  }

  private predictNext(): void {
    const model = this.settings.ompPredictionModel;
    if (!model || !this.canSuggest()) return;
    const messages: { role: "user" | "assistant"; text: string }[] = [];
    // Do not include tools, inter-agent messages, hidden reasoning, or paste/attachment payloads.
    for (let i = this.items.length - 1; i >= 0 && messages.length < 8; i--) {
      const item = this.items[i];
      if (item.kind === "prompt") {
        if (!messages.length) return;
        if (item.pastedTexts?.length || item.images?.length) {
          if (messages.at(-1)?.role === "assistant") messages.pop();
          break;
        }
        messages.push({ role: "user", text: item.text });
      } else if (item.kind === "reply" && !item.live && !item.interrupted && item.text.trim()) {
        if (messages.at(-1)?.role !== "assistant") messages.push({ role: "assistant", text: item.text });
      }
    }
    if (!messages.some(message => message.role === "user")) return;
    this.prediction.request({
      workspace: this.opts.cwd, model, messages: messages.reverse(), alternatives: !!this.settings.ompAlternatives,
      timeoutMs: this.settings.ompPredictionTimeoutMs ?? 5000,
    });
  }

  private retryPrompt(id: string, stop = false): void {
    if (this.pendingPermission || this.turnCancelled || (this.busy && !stop)) return;
    const prompt = this.items.find(item => item.id === id);
    if (prompt?.kind !== "prompt") return;
    if (this.editor.text || this.attachedImages.length || this.pastedTexts.length || this.queuedPrompts.length) {
      this.showToast("warning", this.t("turn.draftBusy"));
      return;
    }
    // ACP has no turn rewind. Never re-run a side-effecting request on click.
    if (stop) this.cancelTurn();
    this.prefillPrompt(prompt);
    this.showToast("info", this.t("turn.restored"));
  }

  private restartRequest(): void {
    if (!this.request || Date.now() - this.request.lastAt < QUIET_MS) return;
    this.retryPrompt(this.request.promptId, true);
  }

  private async executeTurn(
    promptText: string,
    displayPrompt?: string,
    images: AttachedImage[] = [],
    opts?: { isSteer?: boolean; pastedTexts?: PastedTextChip[]; fromQueue?: boolean },
  ): Promise<void> {
    if (!this.sessionId) return;
    this.prediction.cancel();
    this.sessionHasTurns = true;
    this.syncResumeState();

    const isSteer = Boolean(opts?.isSteer && this.inFlightPrompts.size > 0);
    const promptId = ++this.promptSeq;
    const promptItemId = this.nextId("e");
    this.finishPlan();
    if (isSteer) {
      this.ompServer?.drafts?.cancelTurn();
      this.finishOpenThoughts();
      this.finishOpenText();
      this.request?.resetFeedback(Date.now());
      this.workingState = { kind: "key", key: "common.steering" };
    } else {
      this.activeThoughtItem = null;
      this.activeTextItem = null;
      this.turnCancelled = false;
      this.workingState = { kind: "key", key: "common.working" };
      this.request = new TurnTrace(this.getModelLabel(), Date.now(), promptItemId, () => this.scheduleRender());
      this.askServer.beginTurn();
      this.ompServer?.beginTurn(this.todoEntries);
      this.streamChars = 0;
      this.streamStartedAt = null;
      this.tokensPerSec = 0;
    }

    const trace = this.request!;
    const text = displayPrompt ?? promptText;
    const marks = promptMarks(text, this.opts.cwd, opts?.pastedTexts, (name) =>
      this.commands.getByName(name)?.skillPath,
    );
    this.items.push({
      id: promptItemId,
      kind: "prompt",
      at: Date.now(),
      text,
      marks,
      ...(isSteer ? { isSteer } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(opts?.pastedTexts?.length ? { pastedTexts: opts.pastedTexts } : {}),
    });
    this.inFlightPrompts.add(promptId);
    this.logger.info("acp.prompt", isSteer ? "Steer prompt started" : "Turn started", {
      promptId,
      chars: promptText.length,
      images: images.length,
    });
    if (!isSteer) {
      this.emitProgramStatus("working");
    }
    this.scheduleRender();

    const blocks: AcpContentBlock[] = images.map((img) => ({
      type: "image",
      mimeType: img.mimeType,
      data: img.data,
    }));
    if (promptText.length > 0 || blocks.length === 0) {
      const ticket = !isSteer && !this.childTurn && !this.loadingSessionId && this.ompServer?.drafts &&
        this.getUpstreamModeId().toLowerCase() !== "plan" && /^\s*[^/\s]/.test(promptText) && this.ompServer.beginDraft();
      blocks.push({ type: "text", text: ticket ? withDraftTicket(promptText, ticket) : promptText });
    }

    const hadPendingQuestionId = this.pendingQuestionToolCallId;
    const hadServerPendingQuestion = this.serverPendingQuestion;
    let deferredPendingQuestionRejection = false;

    try {
      const res = await this.acp.prompt(this.sessionId, blocks);
      this.logger.info("acp.prompt", "Prompt finished", {
        promptId,
        stopReason: res.stopReason,
      });
      if (images.length === 0) {
        if (hadServerPendingQuestion) this.serverPendingQuestion = false;
        if (hadPendingQuestionId && this.pendingQuestionToolCallId === hadPendingQuestionId) {
          this.pendingQuestionToolCallId = null;
        }
      }
      trace.record(promptId, promptItemId, res);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const pendingQuestionMediaErr = isPendingQuestionMediaError(err);
      if (pendingQuestionMediaErr) {
        this.serverPendingQuestion = true;
      }
      this.logger.error("acp.prompt", "Prompt error", {
        promptId,
        error: errMsg,
      });
      const entry: QueuedPrompt = {
        text: promptText,
        ...(displayPrompt && displayPrompt !== promptText ? { displayText: displayPrompt } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(opts?.pastedTexts?.length ? { pastedTexts: opts.pastedTexts } : {}),
      };
      const otherStillRunning = this.inFlightPrompts.size > 1;
      if (isSteer && otherStillRunning) {
        const idx = this.items.findIndex((it) => it.id === promptItemId);
        if (idx !== -1) {
          this.items.splice(idx, 1);
        }
        this.queuedPrompts.unshift(entry);
        if (this.workingState.kind === "key" && this.workingState.key === "common.steering") {
          this.workingState = { kind: "key", key: "common.working" };
        }
        if (pendingQuestionMediaErr) {
          this.showToast("warning", this.t("toast.pendingQuestionQueuePaused"));
        } else {
          this.showToast("warning", this.t("toast.steerFallbackQueued"), errMsg);
        }
      } else if (pendingQuestionMediaErr && trace.events === 0) {
        deferredPendingQuestionRejection = true;
        const idx = this.items.findIndex((it) => it.id === promptItemId);
        if (idx !== -1) {
          this.items.splice(idx, 1);
        }
        if (opts?.fromQueue || isSteer) {
          this.queuedPrompts.unshift(entry);
          this.showToast("warning", this.t("toast.pendingQuestionQueuePaused"));
        } else {
          this.restoreQueuedEntriesToEditor([entry]);
          this.showToast("warning", this.t("toast.pendingQuestionTextOnly"));
        }
      } else {
        trace.record(promptId, promptItemId, {
          stopReason: "error",
          error: errMsg,
        });
      }
    } finally {
      this.inFlightPrompts.delete(promptId);
      if (this.inFlightPrompts.size === 0 && trace === this.request) {
        if (deferredPendingQuestionRejection) {
          this.cancelTurnTools();
          trace.dispose();
          this.request = undefined;
          this.turnCancelled = false;
          this.tokensPerSec = 0;
          this.pendingSteps.clear();
          this.emitProgramStatus("done");
          this.syncFocus();
          this.scheduleRender();
        } else {
          const turn = this.finishTurn(trace);
          const wasCancelled = this.turnCancelled;
          this.turnCancelled = false;
          this.tokensPerSec = 0;
          this.pendingSteps.clear();
          this.emitProgramStatus("done");
          this.scheduleRender();
          void this.refreshQuota(false, QUOTA_TURN_MIN_INTERVAL_MS);
          void this.refreshGitSummary(true);

          if (!wasCancelled) {
            if (this.hasPendingQuestion()) {
              if (this.queuedPrompts.length > 0) {
                this.showToast("info", this.t("toast.pendingQuestionQueuePaused"));
              }
            } else if (turn.reason === "end_turn") {
              if (this.queuedPrompts.length) this.drainQueue();
              else this.predictNext();
            }
          }
        }
      } else {
        this.scheduleRender();
      }
    }
  }

  private drainQueue(): void {
    if (this.disposed || this.connectionError || this.hasPendingQuestion()) return;
    const next = this.queuedPrompts.shift();
    if (next) {
      void this.executeTurn(next.text, next.displayText ?? next.text, next.images ?? [], {
        isSteer: false, pastedTexts: next.pastedTexts, fromQueue: true,
      });
    }
  }

  private async followUp(
    agent: SubagentView, sessionId: string, text: string, shown: string, images: AttachedImage[], pastedTexts: PastedTextChip[],
  ): Promise<void> {
    const turn = new ChildTurn(agent, sessionId, this.acp);
    this.childTurn = turn;
    this.fleet.to = undefined;
    this.fleet.sending = agent.id;
    this.workingState = { kind: "raw", text: this.t("fleet.followup", { name: agent.role }) };
    this.emitProgramStatus("working");
    this.scheduleRender();
    const blocks: AcpContentBlock[] = images.map(img => ({ type: "image", mimeType: img.mimeType, data: img.data }));
    if (text) blocks.push({ type: "text", text });
    let started = false;
    try {
      // A picker can stay open after agy reassigns, stops or drops a child.
      await this.subagents!.refresh();
      if (agent.conversationId !== sessionId || (agent.state !== "reported" && agent.state !== "idle")) {
        this.showToast("warning", this.t("fleet.unavailable"));
        return;
      }
      const answer = await turn.run(this.opts.cwd, blocks, () => {
        started = true;
        const at = Date.now();
        const text = [shown, ...images.map(img => img.name)].filter(Boolean).join("\n");
        this.subagents?.recordFollowUp(agent, text, at);
        this.items.push({ kind: "sent", id: this.nextId("sent"), at, agent, text });
        this.subagents?.wake();
        this.scheduleRender();
      });
      if (started) {
        if (answer.result) this.subagents?.recordAnswer(agent, answer.result, answer.endedAt!);
        this.items.push({ kind: "receipt", id: this.nextId("receipt"), at: answer.endedAt!, agent: answer });
      } else {
        this.showToast("info", this.t("fleet.cancelled", { name: agent.role }));
      }
    } catch (err) {
      this.addNotice("error", this.t("fleet.sendFailed", { name: agent.role }), String(err));
    } finally {
      if (!started) {
        const freshDraft = !this.editor.text && !this.attachedImages.length;
        this.restoreQueuedEntriesToEditor([{ text, displayText: shown, images, pastedTexts }]);
        if (freshDraft) this.fleet.to = agent.id;
      }
      this.childTurn = undefined;
      this.fleet.sending = undefined;
      this.turnCancelled = false;
      this.subagents?.wake();
      this.emitProgramStatus("done");
      this.syncFocus();
      this.drainQueue();
    }
  }

  private cancelTurn(): void {
    if (this.pendingPermission && this.pendingPermission.hostKind !== "draft") {
      this.resolvePermission("deny");
      return;
    }
    if (this.busy && this.sessionId) {
      this.turnCancelled = true;
      this.pendingQuestionToolCallId = null;
      this.serverPendingQuestion = false;
      this.workingState = { kind: "key", key: "common.stopping" };
      this.cancelTurnTools();
      if (this.queuedPrompts.length > 0) {
        const withdrawn = this.queuedPrompts.splice(0);
        const count = this.restoreQueuedEntriesToEditor(withdrawn);
        if (count > 0) {
          this.showToast(
            "info",
            count === 1
              ? this.t("toast.queuedRestoredOne")
              : this.t("toast.queuedRestoredMany", { count }),
          );
        }
      }
      if (this.childTurn) this.childTurn.cancel();
      else this.acp.cancel(this.sessionId);
      this.scheduleRender();
    }
  }

  private cancelPendingQuestion(): void {
    if (!this.sessionId) return;
    const callId = this.pendingQuestionToolCallId;
    this.pendingQuestionToolCallId = null;
    this.serverPendingQuestion = false;
    if (callId) {
      const tool = this.toolsByCallId.get(callId);
      if (tool && tool.status === "pending") {
        tool.status = "cancelled";
        tool.endedAt = Date.now();
      }
    }
    this.acp.cancel(this.sessionId);
    if (this.queuedPrompts.length > 0) {
      const withdrawn = this.queuedPrompts.splice(0);
      const count = this.restoreQueuedEntriesToEditor(withdrawn);
      const restored =
        count === 1
          ? this.t("toast.queuedRestoredOne")
          : this.t("toast.queuedRestoredMany", { count });
      this.showToast("info", this.t("toast.pendingQuestionDismissed"), restored);
    } else {
      this.showToast("info", this.t("toast.pendingQuestionDismissed"));
    }
    this.syncFocus();
    this.scheduleRender();
  }

  private async startNewSession(): Promise<void> {
    if (this.busy) {
      this.showToast("warning", this.t("turn.sessionBusy"));
      return;
    }
    this.prediction.cancel();
    const prevModelId = this.getCurrentModelId();
    const targetMode = this.settings.defaultMode ?? this.getCurrentModeId();
    try {
      await this.openMainSession("new");
      this.sessionHasTurns = false;
      this.syncResumeState();
      if (prevModelId) {
        await this.selectModel(prevModelId, false).catch(() => {});
      }
      if (targetMode) {
        await this.selectMode(targetMode, false).catch(() => {});
      }
      this.items = [];
      this.queuedPrompts = [];
      this.pendingQuestionToolCallId = null;
      this.serverPendingQuestion = false;
      this.activeThoughtItem = null;
      this.activeTextItem = null;
      this.activePlanItem = null;
      this.latestPlanEntries = [];
      this.toolsByCallId.clear();
      this.todoUsage.clear();
      this.pendingSteps.clear();
      this.compactionSummaries.clear();
      this.usage = null;
      this.tsp?.resetSettledState?.();
      this.showToast("info", this.t("toast.newSession"));
    } catch (err) {
      this.addNotice("error", this.t("notice.newSessionFailed"), String(err));
    }
    this.scheduleRender();
  }

  private async restoreActiveModel(
    targetModel: string | undefined,
    targetEffort?: string,
  ): Promise<void> {
    if (targetModel && targetModel !== this.getCurrentModelId()) {
      await this.selectModel(targetModel, false).catch(() => {});
    }
    if (targetEffort && this.sessionId) {
      const effOpt = this.getEffortConfigOption();
      if (effOpt && String(effOpt.currentValue) !== targetEffort) {
        const effRes = await this.acp
          .setConfigOption(this.sessionId, effOpt.id, targetEffort)
          .catch(() => null);
        if (effRes?.configOptions) this.configOptions = effRes.configOptions;
        else effOpt.currentValue = targetEffort;
      }
    }
  }

  private async forkCurrentSession(): Promise<void> {
    if (!this.sessionId) return;
    if (this.busy) {
      this.addNotice("warning", this.t("notice.forkBusy.title"), this.t("notice.forkBusy.body"));
      this.scheduleRender();
      return;
    }
    this.prediction.cancel();
    const prevModelId = this.getCurrentModelId();
    const prevEffortOpt = this.getEffortConfigOption();
    const prevEffort =
      typeof prevEffortOpt?.currentValue === "string" ? prevEffortOpt.currentValue : undefined;
    const targetModel =
      prevModelId || (this.settings.syncAgySettings !== false ? this.savedAgyModel : undefined);
    const targetMode = this.settings.defaultMode ?? this.getCurrentModeId();
    try {
      const parentId = this.sessionId;
      const res = await this.openMainSession({ fork: parentId });
      try {
        this.forkLinks.save(res.sessionId, parentId);
      } catch {
        this.showToast("warning", this.t("picker.sessions.linkError"));
      }
      this.sessionHasTurns = true;
      this.syncResumeState();
      await this.restoreActiveModel(targetModel, prevEffort);
      if (targetMode) {
        await this.selectMode(targetMode, false).catch(() => {});
      }
      this.showToast("success", this.t("toast.sessionForked"), res.sessionId);
    } catch (err) {
      this.addNotice("error", this.t("notice.forkFailed"), String(err));
    }
    this.scheduleRender();
  }

  private async resumeSession(sessionId: string): Promise<void> {
    if (this.busy || this.openingSession) {
      this.showToast("warning", this.t("turn.sessionBusy"));
      return;
    }
    const prevModelId = this.getCurrentModelId();
    const prevEffortOpt = this.getEffortConfigOption();
    const prevEffort =
      typeof prevEffortOpt?.currentValue === "string" ? prevEffortOpt.currentValue : undefined;
    const targetModel =
      prevModelId || (this.settings.syncAgySettings !== false ? this.savedAgyModel : undefined);

    this.overlay = { type: "none" };
    this.items = [];
    this.queuedPrompts = [];
    this.activeThoughtItem = null;
    this.activeTextItem = null;
    this.activePlanItem = null;
    this.latestPlanEntries = [];
    this.todoEntries = [];
    this.todoOwnsPlan = false;
    this.toolsByCallId.clear();
    this.todoUsage.clear();
    this.resetSessionWork();
    this.stopSubagents();
    this.pendingSteps.clear();
    this.compactionSummaries.clear();
    this.tsp?.resetSettledState?.();
    this.syncFocus();
    this.scheduleRender();

    try {
      this.loadingSessionId = sessionId;
      await this.openMainSession({ load: sessionId });
      this.sessionHasTurns = true;
      this.syncResumeState();
      await this.restoreActiveModel(targetModel, prevEffort);
      const targetMode =
        this.settings.defaultMode ?? (this.yoloMode ? YOLO_MODE_ID : undefined);
      if (targetMode) {
        await this.selectMode(targetMode, false).catch(() => {});
      }
      this.showToast("info", this.t("toast.sessionResumed"), sessionId);
    } catch (err) {
      this.stopSubagents();
      this.addNotice("error", this.t("notice.resumeFailed"), String(err));
    } finally {
      this.loadingSessionId = undefined;
    }
    this.syncFocus();
    this.scheduleRender();
  }

  // ---- Overlays & Pickers ----

  private openModelPicker(): void {
    const locale = this.getLocale();
    const opt = this.getModelConfigOption();
    let items: PickerItemData[] = [];
    let currentId: string | null = null;
    const orchSummary = formatOrchestratorSummary(this.orchestratorConfig);

    const makeModelItem = (
      id: string,
      label: string,
      group: string,
      description?: string | null,
    ): PickerItemData => {
      const isOrch = isOrchestratorModelId(id) || isOrchestratorModelId(label);
      const scopeId = isOrch
        ? "orchestrator"
        : group === "Claude"
          ? "anthropic"
          : group === "Gemini 4" || /gemini|google/i.test(label)
            ? "google"
            : "other";
      const mark = isOrch ? undefined : buildModelMark(label);
      const detail = isOrch
        ? this.t("picker.model.orchDetail", { summary: orchSummary })
        : (description ?? undefined);
      return {
        id,
        label,
        detail,
        group,
        scopeId,
        icon: isOrch ? "cpu" : "sparkle",
        ...(mark ? { mark } : {}),
        ...(isOrch ? { badges: [{ text: "Orchestrator", tone: "accent" }] } : {}),
        mono: true,
      };
    };

    if (opt && opt.type === "select") {
      currentId = String(opt.currentValue);
      items = flattenConfigOptions(opt.options).map((o) =>
        makeModelItem(o.value, o.name, o.group ?? classifyModelGroup(o.name, locale), o.description),
      );
    } else if (this.legacyModels) {
      currentId = this.legacyModels.currentModelId;
      items = this.legacyModels.availableModels.map((m) =>
        makeModelItem(m.modelId, m.name, classifyModelGroup(m.name, locale), m.description),
      );
    }

    const countByScope = (s: string) => items.filter((it) => it.scopeId === s).length;
    const scopes: PickerScope[] = [
      { id: "all", label: this.t("picker.model.scopeAll"), icon: "sparkle", count: items.length },
      ...(countByScope("orchestrator") > 0
        ? [{ id: "orchestrator", label: this.t("picker.model.scopeOrch"), icon: "cpu", count: countByScope("orchestrator") }]
        : []),
      ...(countByScope("google") > 0
        ? [
            {
              id: "google",
              label: "Google Gemini",
              mark: { text: "Google", icon: "provider:google" },
              count: countByScope("google"),
            },
          ]
        : []),
      ...(countByScope("anthropic") > 0
        ? [
            {
              id: "anthropic",
              label: "Anthropic Claude",
              mark: { text: "Anthropic", icon: "provider:anthropic" },
              count: countByScope("anthropic"),
            },
          ]
        : []),
    ];

    this.overlay = {
      type: "picker",
      state: {
        kind: "model",
        title: this.t("picker.model.title"),
        noun: this.t("picker.model.noun"),
        query: "",
        selectedId: currentId ?? items[0]?.id ?? null,
        currentId,
        loading: false,
        error: items.length === 0 ? this.t("picker.model.emptyError") : null,
        items,
        scopes: scopes.length > 2 ? scopes : undefined,
        scope: scopes.length > 2 ? "all" : undefined,
        scopeStyle: scopes.length > 2 ? "rail" : undefined,
        previewMode: "aside",
        level: this.getEffortBarData(),
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openOrchestratorMenu(): void {
    const orch = this.orchestratorConfig;
    const rolesGroup = this.t("picker.orch.menu.groupRoles");
    const switchGroup = this.t("picker.orch.menu.groupSwitch");
    const sessionGroup = this.t("group.session");
    const items: PickerItemData[] = [
      {
        id: "orch:planner",
        label: this.t("picker.orch.menu.plannerLabel", { model: orch.planner }),
        detail: this.t("picker.orch.menu.plannerDetail"),
        group: rolesGroup,
        icon: "sparkle",
      },
      {
        id: "orch:executor",
        label: this.t("picker.orch.menu.executorLabel", { model: orch.executor }),
        detail: this.t("picker.orch.menu.executorDetail"),
        group: rolesGroup,
        icon: "cpu",
      },
      {
        id: "orch:preset",
        label: this.t("picker.orch.menu.presetLabel"),
        detail: this.t("picker.orch.menu.presetDetail"),
        group: rolesGroup,
        icon: "bolt",
      },
      {
        id: "orch:switch:gemini-pro-orchestrator-neon",
        label: this.t("picker.orch.menu.useModel", { name: "Orchestrator (Neon)" }),
        detail: formatOrchestratorSummary(orch),
        group: switchGroup,
        icon: "cpu",
      },
      {
        id: "orch:switch:gemini-pro-orchestrator",
        label: this.t("picker.orch.menu.useModel", { name: "Orchestrator (Carbon)" }),
        detail: formatOrchestratorSummary(orch),
        group: switchGroup,
        icon: "cpu",
      },
      {
        id: "orch:switch:gemini-pro-orchestrator-argon",
        label: this.t("picker.orch.menu.useModel", { name: "Orchestrator (Argon)" }),
        detail: formatOrchestratorSummary(orch),
        group: switchGroup,
        icon: "cpu",
      },
      {
        id: "orch:reload",
        label: this.t("picker.orch.menu.reloadLabel"),
        detail: this.t("picker.orch.menu.reloadDetail"),
        group: sessionGroup,
        icon: "repeat",
      },
      {
        id: "orch:settings",
        label: this.t("picker.orch.menu.settingsLabel"),
        detail: this.t("picker.orch.menu.settingsDetail"),
        group: sessionGroup,
        icon: "gear",
      },
    ];

    this.overlay = {
      type: "picker",
      state: {
        kind: "orchestrator-menu",
        title: this.t("picker.orch.title", { summary: formatOrchestratorSummary(orch) }),
        noun: this.t("picker.orch.noun"),
        query: "",
        selectedId: items[0]!.id,
        currentId: null,
        loading: false,
        error: null,
        previewMode: "aside",
        items,
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openOrchestratorRolePicker(role: "planner" | "executor"): void {
    const candidates = getOrchestratorWorkerCandidates(
      this.legacyModels?.availableModels,
      this.getLocale(),
    );
    const current =
      role === "planner" ? this.orchestratorConfig.planner : this.orchestratorConfig.executor;

    const items: PickerItemData[] = candidates.map((c) => {
      const scopeId = c.group === "Claude" ? "anthropic" : "google";
      const mark = buildModelMark(c.name);
      return {
        id: c.name,
        label: c.name,
        group: c.group,
        scopeId,
        icon: role === "planner" ? "sparkle" : "cpu",
        ...(mark ? { mark } : {}),
        mono: true,
      };
    });

    const gCount = items.filter((it) => it.scopeId === "google").length;
    const aCount = items.filter((it) => it.scopeId === "anthropic").length;
    const scopes: PickerScope[] = [
      { id: "all", label: this.t("picker.model.scopeAll"), icon: "sparkle", count: items.length },
      ...(gCount > 0
        ? [{ id: "google", label: "Google Gemini", mark: { text: "Google", icon: "provider:google" }, count: gCount }]
        : []),
      ...(aCount > 0
        ? [{ id: "anthropic", label: "Anthropic Claude", mark: { text: "Anthropic", icon: "provider:anthropic" }, count: aCount }]
        : []),
    ];

    this.overlay = {
      type: "picker",
      state: {
        kind: role === "planner" ? "orchestrator-planner" : "orchestrator-executor",
        title:
          role === "planner"
            ? this.t("picker.orch.plannerTitle")
            : this.t("picker.orch.executorTitle"),
        noun: this.t("picker.model.noun"),
        query: "",
        selectedId: current,
        currentId: current,
        loading: false,
        error: null,
        items,
        scopes: scopes.length > 2 ? scopes : undefined,
        scope: scopes.length > 2 ? "all" : undefined,
        scopeStyle: scopes.length > 2 ? "rail" : undefined,
        previewMode: "aside",
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openOrchestratorPresetPicker(): void {
    const items: PickerItemData[] = getOrchestratorPresets(this.getLocale()).map((p) => ({
      id: p.id,
      label: p.label,
      detail: p.detail,
      group: p.orchestratorModelId.includes("neon") ? "Orchestrator (Neon)" : "Orchestrator (Carbon)",
      icon: "bolt",
    }));

    this.overlay = {
      type: "picker",
      state: {
        kind: "orchestrator-preset",
        title: this.t("picker.orch.presetTitle"),
        noun: this.t("picker.orch.presetNoun"),
        query: "",
        selectedId: items[0]?.id ?? null,
        currentId: null,
        loading: false,
        error: null,
        previewMode: "aside",
        items,
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openSkillsPicker(initialQuery = ""): void {
    const matches = this.commands.search("", { limit: 400, skillsOnly: true });
    const items: PickerItemData[] = matches.map((m) => {
      const flags = this.commands.getFlagsForCommand(m.entry.name);
      const scopeIds = [m.entry.category, ...(m.isRecent ? ["recent"] : [])];
      return {
        id: m.entry.name,
        label: m.entry.label,
        detail: m.entry.description,
        group: m.isRecent ? this.t("common.recent") : m.entry.group,
        icon: m.entry.icon,
        scopeId: m.entry.category,
        scopeIds,
        ...(m.isRecent ? { badges: [{ text: this.t("common.recent"), tone: "accent" }] } : {}),
        ...(flags.length > 0
          ? { facts: { flags: this.t("picker.skills.flagsCount", { count: flags.length }) } }
          : {}),
        mono: true,
      };
    });

    const countScope = (s: string) =>
      items.filter((it) => it.scopeIds?.includes(s) || it.scopeId === s).length;
    const scopes: PickerScope[] = [
      { id: "all", label: this.t("picker.skills.scopeAll"), icon: "layers", count: items.length },
      ...(countScope("recent") > 0
        ? [{ id: "recent", label: this.t("common.recent"), icon: "history", count: countScope("recent") }]
        : []),
      ...(countScope("project") > 0
        ? [{ id: "project", label: this.t("picker.skills.scopeProject"), icon: "folder", count: countScope("project") }]
        : []),
      ...(countScope("ck") > 0
        ? [{ id: "ck", label: "ClaudeKit", icon: "wand", count: countScope("ck") }]
        : []),
      ...(countScope("omp") > 0
        ? [{ id: "omp", label: "OMP", icon: "bolt", count: countScope("omp") }]
        : []),
      ...(countScope("skill") > 0
        ? [{ id: "skill", label: this.t("picker.skills.scopePlugins"), icon: "sparkle", count: countScope("skill") }]
        : []),
    ];

    const selectedId = items[0]?.id ?? null;
    if (selectedId) this.ensureSkillPreviewLoaded(selectedId);

    this.overlay = {
      type: "picker",
      state: {
        kind: "skills",
        title: this.t("picker.skills.title", { count: items.length }),
        noun: this.t("picker.skills.noun"),
        query: initialQuery,
        selectedId,
        currentId: null,
        loading: false,
        error: items.length === 0 ? this.t("picker.skills.emptyError") : null,
        items,
        scopes: scopes.length > 2 ? scopes : undefined,
        scope: scopes.length > 2 ? "all" : undefined,
        scopeStyle: scopes.length > 2 ? "column" : undefined,
        columns: [
          { id: "flags", head: this.t("picker.skills.flagsCol"), format: "dim", priority: 50 },
        ],
        previewMode: "side",
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openModePicker(): void {
    const opt = this.getModeConfigOption();
    let items: PickerItemData[] = [];

    if (opt && opt.type === "select") {
      items = flattenConfigOptions(opt.options).map((o) => ({
        id: o.value,
        label: o.name,
        detail: o.description ?? undefined,
        icon: "sliders",
      }));
    } else if (this.modes) {
      items = this.modes.availableModes.map((m) => ({
        id: m.id,
        label: m.name,
        detail: m.description ?? undefined,
        icon: "sliders",
      }));
    }

    if (!items.some((it) => isYoloModeId(it.id))) {
      items.push({
        id: YOLO_MODE_ID,
        label: YOLO_MODE_LABEL,
        detail: getYoloModeDescription(this.getLocale()),
        icon: "bolt",
        badges: [{ text: this.t("picker.mode.noPromptsBadge"), tone: "warning" }],
      });
    }

    const currentId = this.getCurrentModeId() || items[0]?.id || null;

    this.overlay = {
      type: "picker",
      state: {
        kind: "mode",
        title: this.t("picker.mode.title"),
        noun: this.t("picker.mode.noun"),
        query: "",
        selectedId: currentId ?? items[0]?.id ?? null,
        currentId,
        loading: false,
        error: null,
        items,
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openEffortPicker(): void {
    const bar = this.getEffortBarData();
    const items: PickerItemData[] = (bar?.steps ?? []).map((s) => ({
      id: s.id,
      label: s.label,
      icon: "brain",
    }));
    const currentId = bar?.value ?? null;

    this.overlay = {
      type: "picker",
      state: {
        kind: "effort",
        title: this.t("picker.effort.title"),
        noun: this.t("picker.effort.noun"),
        query: "",
        selectedId: currentId ?? items[0]?.id ?? null,
        currentId,
        loading: false,
        error: items.length === 0 ? this.t("picker.effort.emptyError") : null,
        items,
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openLanguagePicker(): void {
    const currentId = normalizeLanguagePreference(this.settings.language);
    const items: PickerItemData[] = [
      {
        id: "auto",
        label: this.t("picker.language.autoLabel"),
        detail: this.t("picker.language.autoDetail"),
        icon: "globe",
      },
      {
        id: "en",
        label: this.t("picker.language.enLabel"),
        detail: this.t("picker.language.enDetail"),
        icon: "globe",
      },
      {
        id: "zh",
        label: this.t("picker.language.zhLabel"),
        detail: this.t("picker.language.zhDetail"),
        icon: "globe",
      },
    ];

    this.overlay = {
      type: "picker",
      state: {
        kind: "language",
        title: this.t("picker.language.title"),
        noun: this.t("picker.language.noun"),
        query: "",
        selectedId: currentId,
        currentId,
        loading: false,
        error: null,
        items,
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private async selectLanguage(pref: LanguagePreference): Promise<void> {
    this.opts.initialLanguage = undefined;
    this.settings.language = normalizeLanguagePreference(pref);
    saveSettings(this.settings);
    this.commands.setLocale(this.getLocale());
    const label =
      this.settings.language === "auto"
        ? this.t("picker.language.autoLabel")
        : this.settings.language === "zh"
          ? this.t("picker.language.zhLabel")
          : this.t("picker.language.enLabel");
    this.showToast("success", this.t("toast.langUpdated", { label }));
  }

  private async openResumePicker(allFolders = false): Promise<void> {
    const locale = this.getLocale();
    const canDelete = Boolean(
      this.acp.getInitializeResult()?.agentCapabilities?.sessionCapabilities?.delete,
    );
    const customActions: Array<Record<string, unknown>> = [
      { id: "use", keys: ["enter"], label: this.t("picker.action.resume"), primary: true },
      ...(canDelete ? [{ id: "delete", keys: ["delete"], label: this.t("common.delete"), danger: true }] : []),
      { end: true, id: "close", keys: ["esc"], label: this.t("common.close") },
    ];

    const pickerState: ModalPickerState = {
      kind: "sessions",
      title: this.t("picker.sessions.title"),
      noun: this.t("picker.sessions.noun"),
      query: "",
      selectedId: null,
      currentId: this.sessionId,
      loading: true,
      error: null,
      items: [],
      allFolders,
      tabs: [
        { id: "folder", label: this.t("picker.action.thisFolder") },
        { id: "all", label: this.t("picker.action.allFolders") },
      ],
      tab: allFolders ? "all" : "folder",
      previewMode: "side",
      customActions,
    };
    this.overlay = { type: "picker", state: pickerState };
    this.syncFocus();
    this.scheduleRender();

    const browser = new SessionBrowser(
      pickerState, locale,
      () => !this.disposed && this.overlay.type === "picker" && this.overlay.state === pickerState,
      () => this.scheduleRender(),
      () => this.tsp.hasFeature("window"),
    );
    pickerState.browser = browser;
    await browser.load(
      cursor => this.acp.listSessions(allFolders ? undefined : this.opts.cwd, cursor),
      s => ({
        id: s.sessionId,
        label: s.title || s.sessionId,
        detail: allFolders && s.cwd ? s.cwd : undefined,
        title: formatSessionTooltip(s.updatedAt),
        group: classifySessionDateGroup(s.updatedAt, locale),
        facts: { when: formatCompactAge(s.updatedAt, locale) },
        ...(s.sessionId === this.sessionId
          ? { badges: [{ text: this.t("common.current"), tone: "accent" }] }
          : {}),
      }),
      this.forkLinks,
    );
  }

  private confirmSessionDelete(state: ModalPickerState): void {
    if (!state.selectedId || state.confirm || !state.customActions?.some(a => a.id === "delete")) return;
    const target = state.items.find(it => it.id === state.selectedId);
    if (!target) return;
    state.confirm = {
      text: this.t("picker.sessions.confirmDelete", { label: target.label }),
      act: "confirm-delete",
      label: this.t("common.delete"),
    };
    this.scheduleRender();
  }

  private async deletePickedSession(state: ModalPickerState): Promise<void> {
    if (state.confirm?.act !== "confirm-delete" || !state.selectedId) return;
    const id = state.selectedId;
    state.confirm = undefined;
    this.scheduleRender();
    try {
      await this.acp.deleteSession(id);
    } catch (err) {
      this.addNotice("error", this.t("notice.deleteSessionFailed"), String(err));
      this.scheduleRender();
      return;
    }
    try {
      this.forkLinks.remove(id);
    } catch {
      this.showToast("warning", this.t("picker.sessions.linkError"));
    }
    this.showToast("info", this.t("toast.sessionDeleted"));
    if (!this.disposed && this.overlay.type === "picker" && this.overlay.state === state) {
      await this.openResumePicker(Boolean(state.allFolders));
    }
  }

  private openConfigPicker(initialPage?: PrefsPageId): void {
    if (initialPage === "omp" && !this.ompCatalog) void this.refreshOmpModels();
    this.overlay = {
      type: "prefs",
      state: {
        page: initialPage ?? "models",
        query: "",
        cursor: 0,
        focus: null,
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private loadUsageActivity(now: number): void {
    this.usageActivity = this.settings.showUsage
      ? buildActivity(this.usageHistory.read(now), now, this.getLocale(), this.tsp.hasKind("chart"), this.usageWriteFailed)
      : undefined;
  }

  private buildUsagePanelData(): UsagePanelData {
    const session = sessionUsage(this.items, this.settings.showUsage, this.todoUsage);
    return {
      snapshot: this.quota,
      loading: this.quotaLoading,
      activeModelLabel: this.getModelLabel(),
      sessionUsage: this.usage,
      turnCount: session.turnCount,
      session: this.settings.showUsage ? session : undefined,
      activity: this.usageActivity,
      tab: this.usageTab,
      toolsExpanded: this.usageTab === "details" && this.overlay.type === "usage" && !!this.overlay.data.toolsExpanded,
      supportsTabsKind: this.tsp?.hasKind?.("tabs") ?? false,
      supportsChartKind: this.tsp?.hasKind?.("chart") ?? false,
      supportsTableKind: this.tsp?.hasKind?.("table") ?? false,
      supportsRateKind: this.tsp?.hasKind?.("rate") ?? false,
      supportsElapsedKind: this.tsp?.hasKind?.("elapsed") ?? false,
      supportsRuleKind: this.tsp?.hasKind?.("rule") ?? false,
      supportsButtonKind: this.tsp?.hasKind?.("button") ?? false,
      supportsButtonsKind: this.tsp?.hasKind?.("buttons") ?? false,
      now: Date.now(),
    };
  }

  private collectTouchedFiles(): string[] {
    const seen = new Set<string>();
    for (const tool of this.toolsByCallId.values()) {
      for (const loc of tool.locations) {
        if (loc.path) seen.add(toRelativePath(loc.path, this.opts.cwd));
      }
      for (const part of tool.content) {
        if (part.type === "diff" && part.path) {
          seen.add(toRelativePath(part.path, this.opts.cwd));
        }
      }
    }
    return [...seen];
  }

  private selectUsageTab(tab: "overview" | "details"): void {
    this.usageTab = tab;
    this.overlay = { type: "usage", data: this.buildUsagePanelData() };
    this.tsp.scroll("layer.usage", "start");
    this.scheduleRender();
  }

  private toggleUsageTools(expanded?: boolean): void {
    if (this.overlay.type !== "usage" || this.usageTab !== "details") return;
    const data = this.overlay.data;
    if (!data.session?.tools?.length) return;
    data.toolsExpanded = expanded ?? !data.toolsExpanded;
    this.scheduleRender();
  }

  private openUsagePanel(forceRefresh = true): void {
    if (this.overlay.type !== "usage") this.usageTab = "overview";
    this.loadUsageActivity(Date.now());
    this.overlay = { type: "usage", data: this.buildUsagePanelData() };
    this.syncFocus();
    this.scheduleRender();
    void this.refreshQuota(forceRefresh);
  }

  private startQuotaPolling(): void {
    if (this.quotaPollTimer) {
      clearInterval(this.quotaPollTimer);
    }
    this.quotaPollTimer = setInterval(() => {
      if (!this.disposed && !this.busy) {
        void this.refreshQuota(false, QUOTA_POLL_MIN_INTERVAL_MS);
      }
    }, QUOTA_POLL_INTERVAL_MS);
    (this.quotaPollTimer as { unref?: () => void }).unref?.();
  }

  private stopQuotaPolling(): void {
    if (this.quotaPollTimer) {
      clearInterval(this.quotaPollTimer);
      this.quotaPollTimer = null;
    }
    if (this.quotaAbortController) {
      this.quotaAbortController.abort();
      this.quotaAbortController = null;
    }
  }

  private async refreshQuota(force = false, minIntervalMs = 60_000): Promise<void> {
    if (
      !shouldRefreshQuota({
        force,
        disposed: this.disposed,
        showUsage: this.settings.showUsage,
        lastFetchAt: this.lastQuotaFetchAt,
        now: Date.now(),
        minIntervalMs,
      })
    ) {
      return;
    }
    if (this.quotaFetchInFlight) {
      return this.quotaFetchInFlight;
    }

    this.quotaLoading = true;
    if (this.overlay.type === "usage") {
      this.overlay = { type: "usage", data: this.buildUsagePanelData() };
      this.scheduleRender();
    }

    const ac = new AbortController();
    this.quotaAbortController = ac;

    const job = (async () => {
      try {
        const snap = await fetchAgyUsage({
          binary: this.opts.agyBinary,
          locale: this.getLocale(),
          signal: ac.signal,
        });
        if (this.disposed || ac.signal.aborted) return;
        this.lastQuotaFetchAt = Date.now();
        this.quota = snap.error && this.quota?.groups.length
          ? { ...this.quota, error: snap.error }
          : snap;
      } finally {
        if (this.quotaAbortController === ac) {
          this.quotaAbortController = null;
        }
        this.quotaLoading = false;
        this.quotaFetchInFlight = null;
        if (!this.disposed) {
          if (this.overlay.type === "usage") {
            this.overlay = { type: "usage", data: this.buildUsagePanelData() };
          }
          this.scheduleRender();
        }
      }
    })();

    this.quotaFetchInFlight = job;
    return job;
  }

  private isGitChipEnabled(): boolean {
    return !Array.isArray(this.settings.hostChips) || this.settings.hostChips.includes("git");
  }

  private startGitPolling(): void {
    if (this.gitPollTimer) {
      clearInterval(this.gitPollTimer);
    }
    this.gitPollTimer = setInterval(() => {
      if (!this.disposed && !this.busy && this.isGitChipEnabled()) {
        void this.refreshGitSummary(false, GIT_POLL_MIN_INTERVAL_MS);
      }
    }, GIT_POLL_INTERVAL_MS);
    (this.gitPollTimer as { unref?: () => void }).unref?.();
  }

  private stopGitPolling(): void {
    if (this.gitPollTimer) {
      clearInterval(this.gitPollTimer);
      this.gitPollTimer = null;
    }
    this.gitRefreshQueued = false;
    if (this.gitAbortController) {
      this.gitAbortController.abort();
      this.gitAbortController = null;
    }
  }

  private syncGitSummaryFromSnapshot(snapshot: ReturnType<typeof getGitSnapshot>): void {
    const prevDetachedHash =
      this.gitSummary?.detached && this.gitSummary.branch !== "HEAD"
        ? this.gitSummary.branch
        : undefined;
    const next = summarizeGitSnapshot(snapshot, prevDetachedHash);
    this.lastGitFetchAt = Date.now();
    if (!gitBranchSummariesEqual(this.gitSummary, next)) {
      this.gitSummary = next;
    }
    if (
      snapshot.isRepo &&
      snapshot.detached &&
      !snapshot.headCommit?.shortHash &&
      !(this.gitSummary?.detached && this.gitSummary.branch !== "HEAD") &&
      this.isGitChipEnabled()
    ) {
      void this.refreshGitSummary(true);
    }
  }

  private async refreshGitSummary(
    force = false,
    minIntervalMs = GIT_EVENT_MIN_INTERVAL_MS,
  ): Promise<void> {
    if (
      !shouldRefreshGitSummary({
        force,
        disposed: this.disposed,
        showGitChip: this.isGitChipEnabled(),
        lastFetchAt: this.lastGitFetchAt,
        now: Date.now(),
        minIntervalMs,
      })
    ) {
      return;
    }
    if (this.gitFetchInFlight) {
      if (force) {
        this.gitRefreshQueued = true;
      }
      return this.gitFetchInFlight;
    }

    const ac = new AbortController();
    this.gitAbortController = ac;

    const job = (async () => {
      try {
        const next = await fetchGitBranchSummary(this.opts.cwd, { signal: ac.signal });
        if (this.disposed || ac.signal.aborted || !this.isGitChipEnabled()) return;
        this.lastGitFetchAt = Date.now();
        if (!gitBranchSummariesEqual(this.gitSummary, next)) {
          this.gitSummary = next;
          this.scheduleRender();
        }
      } finally {
        if (this.gitAbortController === ac) {
          this.gitAbortController = null;
        }
        this.gitFetchInFlight = null;
        if (this.gitRefreshQueued) {
          this.gitRefreshQueued = false;
          if (!this.disposed && this.isGitChipEnabled()) {
            void this.refreshGitSummary(true);
          }
        }
      }
    })();

    this.gitFetchInFlight = job;
    return job;
  }

  private async runSlashUpdate(rawArg: string): Promise<void> {
    const tokens = rawArg.trim() ? rawArg.trim().split(/\s+/) : [];
    let hasCheckFlag = false;
    let hasApplyTrigger = false;
    let force = false;
    let noPlugin: boolean | undefined;
    let pluginOnly = false;
    let targetVersion: string | undefined;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok === "check" || tok === "--check" || tok === "-c" || tok === "status") {
        hasCheckFlag = true;
      } else if (
        tok === "apply" ||
        tok === "now" ||
        tok === "install" ||
        tok === "run" ||
        tok === "--apply"
      ) {
        hasApplyTrigger = true;
      } else if (tok === "--force" || tok === "-f") {
        force = true;
        hasApplyTrigger = true;
      } else if (tok === "--no-plugin") {
        noPlugin = true;
        hasApplyTrigger = true;
      } else if (tok === "--plugin-only") {
        pluginOnly = true;
        hasApplyTrigger = true;
      } else if ((tok === "--version" || tok === "-v") && i + 1 < tokens.length) {
        targetVersion = tokens[++i]!;
        hasApplyTrigger = true;
      } else {
        this.addNotice("warning", this.t("notice.updateUsage"));
        return;
      }
    }

    if (noPlugin && pluginOnly) {
      this.addNotice("warning", this.t("notice.updateUsage"));
      return;
    }

    const checkOnly = tokens.length === 0 || hasCheckFlag || !hasApplyTrigger;
    if (this.updateInProgress) {
      this.showToast("info", this.t("toast.updateInProgress"));
      return;
    }

    this.updateInProgress = true;
    this.showToast(
      "info",
      checkOnly ? this.t("toast.updateChecking") : this.t("toast.updating"),
    );

    try {
      const res = await performUpdate({
        checkOnly,
        force,
        ...(noPlugin !== undefined ? { noPlugin } : {}),
        pluginOnly,
        targetVersion,
      });

      if (res.action === "checked" && res.check) {
        if (res.check.status === "update_available" || res.check.status === "target_pinned") {
          this.addNotice(
            "info",
            this.t("notice.updateAvailable.title", { target: res.check.targetTag }),
            this.t("notice.updateAvailable.body", {
              current: `v${res.check.currentVersion}`,
              url: res.check.releaseUrl,
            }),
          );
        } else if (res.check.status === "up_to_date") {
          this.addNotice(
            "info",
            this.t("notice.updateUpToDate.title", { current: `v${res.check.currentVersion}` }),
            this.t("notice.updateUpToDate.body", {
              target: res.check.targetTag,
              url: res.check.releaseUrl,
            }),
          );
        } else {
          this.addNotice(
            "info",
            this.t("notice.updateAhead.title", {
              current: `v${res.check.currentVersion}`,
              target: res.check.targetTag,
            }),
            this.t("notice.updateAhead.body", {
              target: res.check.targetTag,
              url: res.check.releaseUrl,
            }),
          );
        }
        return;
      }

      if (res.action === "up_to_date") {
        this.showToast("info", this.t("toast.updateUpToDate", { version: `v${res.previousVersion}` }));
        return;
      }

      if (res.action === "source_checkout") {
        this.addNotice(
          "warning",
          this.t("notice.updateSourceCheckout.title"),
          this.t("notice.updateSourceCheckout.body", {
            root: res.sourceRoot ?? this.opts.cwd,
            installDir: res.installDir,
          }),
        );
        return;
      }

      const nextVer = `v${res.installedVersion ?? res.previousVersion}`;
      this.showToast(
        "success",
        this.t("toast.updateSuccess.title", { version: nextVer }),
        this.t("toast.updateSuccess.sub"),
      );
      this.addNotice(
        "info",
        this.t("notice.updateDone.title", { version: nextVer }),
        this.t("notice.updateDone.body", {
          previous: `v${res.previousVersion}`,
          installDir: res.installDir,
        }),
      );
    } catch (err) {
      this.addNotice(
        "error",
        this.t("notice.updateFailed"),
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      this.updateInProgress = false;
    }
  }

  private openContextPanel(): void {
    const session = sessionUsage(this.items, this.settings.showUsage, this.todoUsage);
    const data: ContextPanelData = {
      session,
      sessionId: this.sessionId,
      cwd: this.opts.cwd,
      agentVersion: this.agentVersion,
      appVersion: AGY_OMP_VERSION,
      modelLabel: this.getModelLabel(),
      effortLabel: this.getEffortLabel(),
      modeLabel: this.getModeLabel(),
      isOrchestrator: this.isOrchestratorActive(),
      orchestratorSummary: `${this.orchestratorConfig.planner} → ${this.orchestratorConfig.executor}`,
      usage: this.usage,
      turnCount: session.turnCount,
      skillCount: this.commands.getSkills().length,
      toolCount: this.toolsByCallId.size + this.todoUsage.size,
      touchedFiles: this.collectTouchedFiles(),
      supportsRuleKind: this.tsp?.hasKind?.("rule") ?? false,
      supportsProgressKind: this.tsp?.hasKind?.("progress") ?? false,
      supportsTreeKind: this.tsp?.hasKind?.("tree") ?? false,
      supportsButtonKind: this.tsp?.hasKind?.("button") ?? false,
      supportsButtonsKind: this.tsp?.hasKind?.("buttons") ?? false,
    };
    this.overlay = { type: "context", data };
    this.syncFocus();
    this.scheduleRender();
  }

  private openSessionInfoPanel(): void {
    const session = sessionUsage(this.items, this.settings.showUsage, this.todoUsage);
    const data: SessionInfoData = {
      session,
      locale: this.getLocale(),
      sessionId: this.sessionId,
      cwd: this.opts.cwd,
      agentName: this.agentName,
      agentVersion: this.agentVersion,
      modelLabel: this.getModelLabel(),
      effortLabel: this.getEffortLabel(),
      modeLabel: this.getModeLabel(),
      isOrchestrator: this.isOrchestratorActive(),
      orchestratorSummary: `${this.orchestratorConfig.planner} → ${this.orchestratorConfig.executor}`,
      startedAt: this.sessionStartedAt,
      now: Date.now(),
      turnCount: session.turnCount,
      promptCount: this.items.filter((it) => it.kind === "prompt").length,
      replyCount: this.items.filter((it) => it.kind === "reply").length,
      thoughtCount: this.items.filter((it) => it.kind === "thought").length,
      toolCount: this.toolsByCallId.size + this.todoUsage.size,
      touchedFilesCount: this.collectTouchedFiles().length,
      skillCount: this.commands.getSkills().length,
      logCount: this.logger.getEntries().length,
      mcpSummary: formatMcpSummaryChip(
        this.mcpInventory ?? this.refreshMcpInventory(),
        this.getLocale(),
      ),
      usage: this.usage,
      ternTerm: this.ternTerm,
      ternVersion: this.ternVer,
      supportedFeatures: this.tsp?.getSupportedFeatures?.() ?? [],
      supportsProgressKind: this.tsp?.hasKind?.("progress") ?? false,
      supportsButtonKind: this.tsp?.hasKind?.("button") ?? false,
      supportsButtonsKind: this.tsp?.hasKind?.("buttons") ?? false,
    };
    this.overlay = { type: "session-info", data };
    this.syncFocus();
    this.scheduleRender();
  }

  private openPlanReview(arg = ""): void {
    const trimmed = arg.trim();
    let markdown = "";
    let sourceLabel = "Session plan";
    let filePath: string | undefined;

    if (trimmed) {
      const candidate = reviewPath(this.opts.cwd, trimmed);
      try {
        if (!candidate || !/\.(?:md|markdown|txt)$/i.test(candidate) || !existsSync(candidate) || !statSync(candidate).isFile()) {
          this.addNotice("warning", this.t("planReview.noPlanTitle"), trimmed);
          this.scheduleRender();
          return;
        }
        markdown = readFileSync(candidate, "utf8");
        sourceLabel = trimmed;
        filePath = candidate;
      } catch (err) {
        this.addNotice("error", this.t("planReview.noPlanTitle"), String(err));
        this.scheduleRender();
        return;
      }
    } else {
      for (let i = this.items.length - 1; i >= 0; i--) {
        const it = this.items[i]!;
        if (it.kind === "reply" && parsePlanHeadings(it.text).length > 0) {
          markdown = it.text;
          sourceLabel = "Latest structured reply";
          break;
        }
      }
      if (!markdown && this.latestPlanEntries.length > 0) {
        const lines = ["# Execution Plan", ""];
        let phase: string | undefined;
        for (const entry of this.latestPlanEntries) {
          if (entry.phase && entry.phase !== phase) lines.push(`## ${entry.phase}`, "");
          phase = entry.phase;
          const box = entry.status === "completed" ? "x" : entry.status === "in_progress" ? "~" : " ";
          lines.push(`- [${box}] ${entry.content}`);
        }
        markdown = lines.join("\n");
        sourceLabel = "Active Todo Checklist";
      }
      if (!markdown) {
        for (let i = this.items.length - 1; i >= 0; i--) {
          const it = this.items[i]!;
          if (it.kind === "reply" && it.text.trim().length > 0) {
            markdown = it.text;
            sourceLabel = "Latest reply";
            break;
          }
        }
      }
    }

    if (!markdown.trim()) {
      this.addNotice("warning", this.t("planReview.noPlanTitle"), this.t("planReview.noPlanBody"));
      this.scheduleRender();
      return;
    }

    const state = createPlanReviewState({
      markdown,
      sourceLabel,
      ...(filePath ? { filePath } : {}),
      fallbackTitle: this.t("planReview.defaultHead"),
    });
    const model = this.getModelConfigOption();
    state.models = model?.type === "select"
      ? flattenConfigOptions(model.options).map(o => ({ id: o.value, label: o.name }))
      : this.legacyModels?.availableModels.map(m => ({ id: m.modelId, label: m.name }));
    const currentModel = this.getCurrentModelId();
    state.modelIndex = state.models?.findIndex(m => m.id === currentModel);
    this.logger.info("plan", "Opened plan review", { source: sourceLabel });
    this.overlay = { type: "plan-review", state };
    this.syncFocus();
    this.scheduleRender();
  }

  private appendReviewDraft(text: string): void {
    this.editor.setText(this.editor.text ? `${this.editor.text}\n\n${text}` : text);
    this.overlay = { type: "none" };
    this.syncFocus();
    this.scheduleRender();
  }

  private async draftPlanReview(state: PlanReviewState, mode: "approve" | "refine"): Promise<void> {
    if (this.pendingPermission || this.pendingSecretPaste || state.switching) return;
    const target = state.models?.[state.modelIndex ?? -1]?.id;
    if (target && target !== this.getCurrentModelId()) {
      const session = this.sessionId;
      if (!session || this.busy) {
        state.statusMessage = this.t("planReview.modelBusy");
        this.scheduleRender();
        return;
      }
      state.switching = true;
      try {
        await this.selectModel(target, false);
      } catch (err) {
        state.statusMessage = `${this.t("notice.switchModelFailed")}: ${String(err)}`;
        this.scheduleRender();
        return;
      } finally {
        state.switching = false;
      }
      if (this.sessionId !== session || this.overlay.type !== "plan-review" || this.overlay.state !== state ||
          this.pendingPermission || this.pendingSecretPaste) return;
    }
    this.appendReviewDraft(formatPlanReviewPrompt(state, mode));
  }

  private openAgents(id?: string, activity = false): void {
    const state = createAgentHub(fleetIndex(this.subagents?.all)?.display ?? [], id);
    if (activity) state.tab = "activity";
    this.fleet.peek = undefined;
    this.overlay = { type: "agents", state };
    this.syncFocus();
  }

  private sideTurns?: SideTurns;
  private savedMainDraft?: { editor: EditorState; images: AttachedImage[]; pastes: PastedTextChip[] };
  private readonly sideDrafts = new Map<number, NonNullable<AgyOmpApp["savedMainDraft"]>>();

  private leaveSide(): void {
    const sides = this.sideTurns;
    if (!sides) return;
    if (this.savedMainDraft) {
      if (sides.focused && (this.editor.text || this.attachedImages.length || this.pastedTexts.length)) {
        this.sideDrafts.set(sides.focused, { editor: this.editor, images: this.attachedImages, pastes: this.pastedTexts });
      }
      this.editor = this.savedMainDraft.editor;
      this.attachedImages = this.savedMainDraft.images;
      this.pastedTexts = this.savedMainDraft.pastes;
      this.savedMainDraft = undefined;
    }
    sides.focused = undefined;
    sides.history = undefined;
  }

  private resetSideTurns(): void {
    this.leaveSide();
    this.sideDrafts.clear();
    this.sideTurns?.reset();
  }

  private handleSideCommand(kind: SideKind, arg: string): void {
    if (!this.sessionId || this.connectionError) {
      this.showToast("warning", this.t("notice.notConnected.title"));
      return;
    }
    const sides = this.sideTurns ??= new SideTurns({
      binary: this.opts.agyBinary, cwd: this.opts.cwd, sandbox: this.launchSandbox,
    }, () => this.scheduleRender());
    const op = sideCommand(arg);
    if (op.action === "history") {
      const hasHistory = Array.from(sides.threads.values()).some(thread => thread.kind === kind);
      if (!hasHistory) this.showToast("info", sideHistoryHint(this.getLocale(), kind));
      else {
        this.leaveSide();
        sides.history = kind;
      }
    } else if (op.action === "exit") {
      this.leaveSide();
    } else if (op.action === "start" && op.text) {
      sides.start(kind, op.text, this.sessionId);
    } else if ("id" in op) {
      const thread = sides.threads.get(op.id);
      if (!thread || thread.kind !== kind) {
        this.showToast("warning", this.t("side.missing"));
        return;
      }
      if (op.action === "pick") {
        sides.pick(thread.id);
        return;
      }
      const last = thread.turns.at(-1)!;
      const focus = op.action === "focus" || (op.action === "reply" && !op.text);
      if ((focus && this.fleet.to) || (op.action === "draft" &&
          (this.savedMainDraft || this.editor.text || this.attachedImages.length || this.pastedTexts.length || this.fleet.to))) {
        this.showToast("warning", this.t("turn.draftBusy"));
        return;
      }
      if (focus) {
        if (sides.focused !== thread.id) {
          this.leaveSide();
          this.fleet.thread = undefined;
          if (this.editor.text || this.attachedImages.length || this.pastedTexts.length || this.sideDrafts.has(thread.id)) {
            this.savedMainDraft = { editor: this.editor, images: this.attachedImages, pastes: this.pastedTexts };
            const draft = this.sideDrafts.get(thread.id);
            this.sideDrafts.delete(thread.id);
            this.editor = draft?.editor ?? new EditorState();
            this.attachedImages = draft?.images ?? [];
            this.pastedTexts = draft?.pastes ?? [];
          }
          sides.focused = thread.id;
        }
        thread.folded = false;
      } else if (op.action === "open" || op.action === "hide") {
        thread.folded = op.action === "hide";
        if (thread.folded && sides.focused === thread.id) this.leaveSide();
      } else if (op.action === "cancel") {
        sides.cancel(thread);
      } else if (op.action === "retry" || op.action === "reply") {
        if (!sides.reply(thread, op.text ?? last.question, this.sessionId)) this.showToast("warning", this.t("side.busy"));
      } else if (last.status === "running") {
        this.showToast("warning", this.t("side.busy"));
      } else if (op.action === "copy" && last.answer) {
        last.copied = true;
        this.tsp.copyToClipboard(last.answer);
        this.showToast("success", this.t("toast.copiedMessage"));
      } else if (op.action === "inject") {
        const text = sideInjectText(thread);
        if (!text) return;
        last.injected = true;
        void this.submitPromptText(this.t("side.handoff", { tag: `btw #${thread.id}` }) + "\n" + text, [], undefined, "queue");
      } else if (op.action === "draft" || op.action === "main") {
        // Prefix untrusted output so it can never execute a local slash command.
        const text = this.t("side.handoff", { tag: `${kind} #${thread.id}` }) + "\n" +
          last.question + (last.answer ? `\n\n${last.answer}` : "");
        this.leaveSide();
        if (op.action === "draft") this.editor.setText(text);
        else void this.submitPromptText(text, [], undefined, "queue");
      }
    }
    this.syncFocus();
  }

  private openTape(): void {
    if (!this.tsp.hasFeature("tray") || !this.subagents?.all.length) {
      this.openAgents(undefined, true);
      return;
    }
    this.fleet.peek = undefined;
    this.overlay = { type: "tape" };
    this.syncFocus();
  }

  private handleFleetAction(action: string, value?: unknown): void {
    // Tern sends both `act=value` and separate `act`, `value` fields.
    const split = action.indexOf("=");
    const name = split < 0 ? action : action.slice(0, split);
    const ref = split >= 0 ? action.slice(split + 1) : typeof value === "string" ? value : "";
    const agents = this.subagents?.all ?? [];
    const fleet = this.fleet;
    switch (name) {
      case "agents.open":
        this.openAgents();
        return;
      case "fleet.tape":
        if (ref !== "off") return this.openTape();
        if (this.overlay.type !== "tape") return;
        break;
      case "close":
        if (this.overlay.type !== "agents") return;
        break;
      case "agent.unaddress":
        fleet.to = undefined;
        break;
      case "tray.dismiss_all":
        for (const a of agents) if (!fleetLive(a) && fleet.sending !== a.id) fleet.dismissed.add(a.id);
        fleet.peek = undefined;
        this.scheduleRender();
        return;
      case "tray.peek":
        if (ref && ref !== "done" && !agents.some(a => a.id === ref)) return;
        fleet.peek = ref || undefined;
        if (ref && agents.some(a => a.id === ref && !fleetLive(a))) fleet.seen.add(ref);
        this.scheduleRender();
        return;
      case "tray.stop":
        // Never cancel a parent turn on behalf of a worker we do not own.
        if (this.childTurn?.agent.id === ref) this.cancelTurn();
        return;
      default: {
        const agent = agents.find(a => a.id === ref);
        if (!agent) return;
        switch (name) {
          case "agent.fold":
            if (fleet.thread !== ref) return;
            fleet.thread = undefined;
            break;
          case "tray.open":
            fleet.seen.add(ref);
            return this.openAgents(ref);
          case "tray.thread":
          case "fleet.thread":
          case "fleet.open":
            fleet.seen.add(ref);
            this.leaveSide();
            fleet.thread = ref;
            fleet.reveal++;
            break;
          case "tray.dismiss":
            if (fleetLive(agent) || fleet.sending === ref) return;
            fleet.dismissed.add(ref);
            if (fleet.peek === ref) fleet.peek = undefined;
            this.scheduleRender();
            return;
          case "fleet.copy":
            if (agent.result) {
              this.tsp.copyToClipboard(agent.result);
              this.showToast("success", this.t("toast.copiedMessage"));
            }
            return;
          case "agent.steer":
            if (!fleetAddressable(fleet, agent) || this.busy) return;
            if (this.editor.text || this.attachedImages.length || this.pastedTexts.length) {
              this.showToast("warning", this.t("turn.draftBusy"));
              return;
            }
            fleet.to = ref;
            break;
          default: return;
        }
      }
    }
    fleet.peek = undefined;
    this.overlay = { type: "none" };
    this.syncFocus();
  }

  private readonly jobs = new ShellJobs(() => this.scheduleRender(), id => this.ompServer?.bash?.stop(id));

  private resetJobs(): void {
    this.jobs.reset();
    if (this.overlay.type === "jobs") {
      this.overlay = { type: "none" };
      this.syncFocus();
    }
  }

  private openJobs(id?: string): void {
    if (this.pendingPermission || this.pendingSecretPaste || (id && !this.jobs.get(id))) return;
    this.overlay = {
      type: "jobs",
      state: {
        jobs: this.jobs, selected: id ?? this.jobs.list()[0]?.id,
        kv: this.tsp.hasKind("kv"), ansi: this.tsp.hasKind("ansi"), code: this.tsp.hasKind("code"),
        icon: this.tsp.hasKind("icon"), menu: this.tsp.hasKind("menu"), table: this.tsp.hasKind("table"),
      },
    };
    this.syncFocus();
  }

  private applyJobsAction(action: "close" | "select" | undefined): void {
    if (action === "close") {
      this.overlay = { type: "none" };
      this.syncFocus();
    } else if (action === "select") this.scheduleRender();
  }

  private openLogViewer(): void {
    const entries = [...this.logger.getEntries()];
    this.overlay = {
      type: "log-viewer",
      state: createInitialLogViewerState(entries),
      entries,
    };
    this.syncFocus();
    this.scheduleRender();
  }

  private openMcpViewer(initialQuery = "", addName?: string): void {
    const snapshot = this.refreshMcpInventory();
    const state = createInitialMcpViewerState(snapshot, initialQuery);
    this.overlay = { type: "mcp-viewer", state, snapshot };
    if (addName !== undefined) this.startMcpAdd(state, addName);
    else {
      this.syncFocus();
      this.scheduleRender();
    }
  }

  private startMcpAdd(state: McpViewerState, name = ""): void {
    if (this.opts.disableProjectMcp) {
      state.statusMessage = this.t("mcp.add.discoveryOff");
    } else {
      state.wizard = new McpAddWizard(this.acp.getMcpCapabilities?.()?.http !== false, name);
    }
    this.syncFocus();
    this.scheduleRender();
  }

  private updateMcpAdd(result: "cancel" | "save" | undefined): void {
    if (this.overlay.type !== "mcp-viewer") return;
    const state = this.overlay.state;
    const wizard = state.wizard;
    if (!wizard) return;
    if (result === "cancel") state.wizard = undefined;
    if (result === "save") {
      const fresh = this.refreshMcpInventory();
      if (fresh.projectRoot !== this.overlay.snapshot.projectRoot) {
        wizard.error = "mcp.add.changed";
      } else {
        this.overlay.snapshot = fresh;
        wizard.error = saveMcpDraft(wizard.draft, fresh);
      }
      if (!wizard.error) {
        const snap = this.refreshMcpInventory();
        this.overlay.snapshot = snap;
        state.wizard = undefined;
        state.query = "";
        state.scopeFilter = "project";
        state.selectedId = snap.servers.find(s => s.scope === "project" && s.name === wizard.draft.name.trim())?.id ?? null;
        state.statusMessage = this.t(snap.mode === "trusted" && !snap.projectTrusted ? "mcp.add.savedUntrusted" : "mcp.add.saved");
      }
    }
    this.syncFocus();
    this.scheduleRender();
  }

  private async trustCurrentProjectMcp(): Promise<void> {
    const { projectRoot, repoFiles } = discoverProjectMcpFiles(
      this.opts.cwd,
      this.opts.mcpConfigPaths ?? [],
      Boolean(this.opts.disableProjectMcp),
    );
    const fingerprint = computeProjectMcpFingerprint(repoFiles);
    if (!fingerprint) {
      this.addNotice("info", this.t("notice.mcpNoProjectFiles"));
      this.scheduleRender();
      return;
    }
    const res = trustMcpProject(projectRoot, fingerprint);
    if (!res.ok) {
      this.addNotice("error", this.t("notice.mcpTrustFailed"), res.error ?? "");
      this.scheduleRender();
      return;
    }
    const snap = this.refreshMcpInventory();
    if (this.overlay.type === "mcp-viewer") {
      this.overlay.snapshot = snap;
      this.overlay.state.statusMessage = this.t("toast.mcpTrusted.title");
    }
    if (this.sessionId && !this.busy) {
      await this.reloadSessionForMcp(this.t("toast.mcpTrusted.title"));
    } else {
      this.showToast("success", this.t("toast.mcpTrusted.title"), formatMcpSummaryChip(snap, this.getLocale()));
    }
    this.scheduleRender();
  }

  private async untrustCurrentProjectMcp(): Promise<void> {
    const { projectRoot } = discoverProjectMcpFiles(
      this.opts.cwd,
      this.opts.mcpConfigPaths ?? [],
      Boolean(this.opts.disableProjectMcp),
    );
    const res = untrustMcpProject(projectRoot);
    if (!res.ok) {
      this.addNotice("error", this.t("notice.mcpTrustFailed"), res.error ?? "");
      this.scheduleRender();
      return;
    }
    const snap = this.refreshMcpInventory();
    if (this.overlay.type === "mcp-viewer") {
      this.overlay.snapshot = snap;
      this.overlay.state.statusMessage = this.t("toast.mcpUntrusted.title");
    }
    if (this.sessionId && !this.busy) {
      await this.reloadSessionForMcp(this.t("toast.mcpUntrusted.title"));
    } else {
      this.showToast("info", this.t("toast.mcpUntrusted.title"), formatMcpSummaryChip(snap, this.getLocale()));
    }
    this.scheduleRender();
  }

  private async toggleMcpServerByName(
    serverName: string,
    disable: boolean,
    scope?: "project" | "global",
    sourcePath?: string,
  ): Promise<void> {
    const { projectRoot, repoFiles } = discoverProjectMcpFiles(
      this.opts.cwd,
      this.opts.mcpConfigPaths ?? [],
      Boolean(this.opts.disableProjectMcp),
    );
    const prevFp = computeProjectMcpFingerprint(repoFiles);
    const wasTrustedByOmp = Boolean(prevFp && readTrustedMcpProjects()[projectRoot] === prevFp);

    const res = toggleMcpServerDisabled({
      serverName,
      scope,
      sourcePath,
      disable,
      cwd: this.opts.cwd,
      extraConfigPaths: this.opts.mcpConfigPaths,
      locale: this.getLocale(),
    });
    if (!res.ok) {
      const msg = res.error ?? this.t("notice.mcpToggleFailed");
      if (this.overlay.type === "mcp-viewer") {
        this.overlay.state.statusMessage = msg;
      } else {
        this.addNotice("error", this.t("notice.mcpToggleFailed"), msg);
      }
      this.scheduleRender();
      return;
    }

    // Preserve explicit project trust when the user toggles a server in `.agents/mcp_config*.json`
    if (res.scope === "project" && wasTrustedByOmp) {
      const nextDiscovery = discoverProjectMcpFiles(
        this.opts.cwd,
        this.opts.mcpConfigPaths ?? [],
        Boolean(this.opts.disableProjectMcp),
      );
      const nextFp = computeProjectMcpFingerprint(nextDiscovery.repoFiles);
      if (nextFp) {
        trustMcpProject(projectRoot, nextFp);
      }
    }

    const snap = this.refreshMcpInventory();
    const toastTitle = this.t(
      res.disabled ? "toast.mcpDisabled.title" : "toast.mcpEnabled.title",
      { name: res.serverName },
    );
    if (this.overlay.type === "mcp-viewer") {
      this.overlay.snapshot = snap;
      this.overlay.state.statusMessage = toastTitle;
    }
    if (this.sessionId && !this.busy) {
      await this.reloadSessionForMcp(toastTitle);
    } else {
      this.showToast("info", toastTitle, res.configPath);
    }
    this.scheduleRender();
  }

  private openGitApp(review = false): void {
    const snapshot = getGitSnapshot(this.opts.cwd);
    this.syncGitSummaryFromSnapshot(snapshot);
    const first = orderedGitFiles(snapshot)[0];
    const defaultViewMode: GitViewMode = this.settings.gitViewMode ?? "split";
    const diff =
      snapshot.isRepo && first
        ? getGitFileDiff(snapshot.root, first, { cwd: this.opts.cwd, includeFileContent: defaultViewMode === "file" })
        : null;
    this.logger.info("git", "Opened Git app", {
      isRepo: snapshot.isRepo,
      branch: snapshot.branch,
      staged: snapshot.staged.length,
      unstaged: snapshot.unstaged.length,
    });
    const state = createInitialGitAppState(snapshot, diff, defaultViewMode);
    if (review) openGitReview(state);
    this.overlay = { type: "git-app", state };
    this.syncFocus();
    this.scheduleRender();
  }

  private refreshGitAppState(state: GitAppState, preserveSelection = true): void {
    const snapshot = getGitSnapshot(this.opts.cwd);
    this.syncGitSummaryFromSnapshot(snapshot);
    state.snapshot = snapshot;
    state.confirmDiscardKey = null;
    const files = orderedGitFiles(snapshot);
    let selected = preserveSelection
      ? files.find((f) => buildGitFileKey(f.area, f.path) === state.selectedKey)
      : undefined;
    if (!selected && preserveSelection && state.selectedKey) {
      const idx = state.selectedKey.indexOf(":");
      const prevPath = idx >= 0 ? state.selectedKey.slice(idx + 1) : "";
      if (prevPath) {
        selected = files.find((f) => f.path === prevPath);
      }
    }
    if (!selected) selected = files[0];
    state.selectedKey = selected ? buildGitFileKey(selected.area, selected.path) : null;
    state.currentDiff =
      snapshot.isRepo && selected
        ? getGitFileDiff(snapshot.root, selected, {
            cwd: this.opts.cwd,
            ignoreWhitespace: state.ignoreWhitespace,
            includeFileContent: state.viewMode === "file",
          })
        : null;
    const hunkLen = state.currentDiff?.hunks.length ?? 0;
    state.hunkCursor = hunkLen > 0 ? Math.min(state.hunkCursor, hunkLen - 1) : 0;
  }

  private buildPrefsContext(): PrefsBuildContext {
    const effortBar = this.getEffortBarData();
    return {
      settings: this.settings,
      omp: this.ompCatalog,
      configOptions: this.configOptions,
      legacyModels: this.legacyModels,
      modes: this.modes,
      modelId: this.getCurrentModelId(),
      modelLabel: this.getModelLabel(),
      modeId: this.getCurrentModeId(),
      effortValue: effortBar?.value ?? null,
      effortSteps: effortBar?.steps ?? [],
      orchestrator: this.orchestratorConfig,
      isOrchestrator: this.isOrchestratorActive(),
      locale: this.getLocale(),
    };
  }

  private async refreshOmpModels(): Promise<void> {
    if (this.ompCatalog?.state === "loading") return;
    if (!ompBinary(this.opts.cwd)) {
      this.ompCatalog = { state: "unavailable" };
    } else {
      this.ompCatalog = { state: "loading" };
      this.scheduleRender();
      try {
        this.ompCatalog = { state: "ready", ...await ompInfo(this.opts.cwd) };
      } catch {
        this.ompCatalog = { state: "error" };
      }
    }
    if (!this.disposed && this.overlay.type === "prefs") this.scheduleRender();
  }

  private activatePrefsAction(state: PrefsState, act?: string): void {
    if (act === "orch-reload") {
      this.overlay = { type: "none" };
      this.syncFocus();
      void this.reloadOrchestratorSession();
    } else if (act === "omp-refresh") {
      void this.refreshOmpModels();
    } else if (act === "omp-model") {
      const catalog = this.ompCatalog;
      if (!catalog) {
        this.openConfigPicker("omp");
        return;
      }
      if (catalog.state === "loading") return;
      const currentId = this.settings.ompPredictionModel || null;
      const items: PickerItemData[] = [];
      // Keep the saved selector visible even in catalogs larger than the picker window.
      if (currentId) items.push({ id: "clear", label: this.t("picker.omp.clear") });
      if (catalog.state === "ready") {
        for (const id of catalog.models) {
          const item = { id, label: id, mono: true };
          if (id === currentId) items.unshift(item);
          else items.push(item);
        }
      }
      if (!items.length) return;
      state.focus = "omp:model";
      this.overlay = {
        type: "picker",
        state: {
          kind: "omp-model",
          title: this.t("picker.omp.title"),
          noun: this.t("picker.omp.noun"),
          query: "",
          selectedId: items[0]!.id,
          currentId,
          loading: false,
          error: null,
          items,
          returnPrefs: state,
        },
      };
      this.syncFocus();
      this.scheduleRender();
    }
  }

  private updateOmpPrefs(patch: Partial<UiSettings>): void {
    this.prediction?.cancel();
    Object.assign(this.settings, patch);
    if (patch.ompBash === false && this.pendingPermission?.hostKind === "bash") this.resolvePermission("deny");
    if (patch.ompWrite === false || patch.ompEdit === false || patch.ompFind === false ||
        patch.ompTools === false || patch.ompBash === false || patch.ompTodo === false) {
      this.ompServer?.revokeDisabled();
    }
    const result = updateOmpSettings(patch);
    if (!result.ok) this.showToast("error", this.t("notice.optionUpdateFailed"), result.error);
    this.scheduleRender();
  }

  private async applyPrefsChange(itemId: string, value: unknown): Promise<void> {
    if (itemId === "model" && typeof value === "string") {
      await this.selectModel(value).catch((e) =>
        this.addNotice("error", this.t("notice.modelSwitchFailed"), String(e)),
      );
      return;
    }
    if (itemId === "effort" && typeof value === "string") {
      await this.selectEffort(value).catch((e) =>
        this.addNotice("error", this.t("notice.effortSwitchFailed"), String(e)),
      );
      return;
    }
    if (itemId === "mode" && typeof value === "string") {
      await this.selectMode(value).catch((e) =>
        this.addNotice("error", this.t("notice.modeSwitchFailed"), String(e)),
      );
      return;
    }
    if (itemId.startsWith("acp:") && this.sessionId) {
      const configId = itemId.slice(4);
      if (typeof value === "string" || typeof value === "boolean") {
        await this.acp
          .setConfigOption(this.sessionId, configId, value)
          .then((res) => {
            if (res.configOptions) this.configOptions = res.configOptions;
          })
          .catch((e) => this.addNotice("error", this.t("notice.optionUpdateFailed"), String(e)));
      }
      this.scheduleRender();
      return;
    }
    if (itemId === "orch:planner") {
      const next = value === null ? DEFAULT_ORCH_PLANNER : String(value);
      await this.updateOrchestratorPair({ planner: next });
      return;
    }
    if (itemId === "orch:executor") {
      const next = value === null ? DEFAULT_ORCH_EXECUTOR : String(value);
      await this.updateOrchestratorPair({ executor: next });
      return;
    }
    if (itemId === "orch:preset") {
      const preset = ORCHESTRATOR_PRESETS.find((p) => p.id === value);
      if (preset) {
        await this.updateOrchestratorPair(
          { planner: preset.planner, executor: preset.executor },
          preset.orchestratorModelId,
        );
      }
      return;
    }

    if (itemId === "ui:ompPrediction") {
      const model = this.settings.ompPredictionModel;
      if (value === true && (!model || this.ompCatalog?.state !== "ready" || !this.ompCatalog.models.includes(model))) return;
      return this.updateOmpPrefs({ ompPrediction: value === true });
    }
    if (itemId === "ui:ompAlternatives") return this.updateOmpPrefs({ ompAlternatives: value === true });
    if (itemId === "ui:ompPredictionTimeoutMs") {
      return this.updateOmpPrefs({ ompPredictionTimeoutMs: normalizePredictionTimeout(value) });
    }
    if (itemId === "ui:ompFind") {
      if (value === true && !ompBinary(this.opts.cwd)) {
        void this.refreshOmpModels();
        return;
      }
      return this.updateOmpPrefs({ ompFind: value === true });
    }
    if (itemId === "ui:ompTools") return this.updateOmpPrefs({ ompTools: value === true });
    if (itemId === "ui:ompTodo") return this.updateOmpPrefs({ ompTodo: value === true });
    if (itemId === "ui:ompWrite") return this.updateOmpPrefs({ ompWrite: value === true });
    if (itemId === "ui:ompEdit") return this.updateOmpPrefs({ ompEdit: value === true });
    if (itemId === "ui:ompBash") return this.updateOmpPrefs({ ompBash: value === true && process.platform !== "win32" });

    if (itemId === "ui:language") {
      this.opts.initialLanguage = undefined;
      this.settings.language = normalizeLanguagePreference(value);
      this.commands.setLocale(this.getLocale());
    } else if (itemId === "ui:syncAgySettings") {
      this.settings.syncAgySettings = value === null ? true : Boolean(value);
    } else if (itemId === "ui:sandboxMode") {
      this.settings.sandboxMode = value === "on" || value === "off" ? value : "inherit";
    } else if (itemId === "ui:permissionStyle") {
      const nextStyle = value === "modal" || value === "dock" ? value : "inline";
      this.settings.permissionStyle = nextStyle;
      if (this.pendingPermission) {
        const tool = this.toolsByCallId.get(this.pendingPermission.toolCallId);
        if (tool) {
          if (nextStyle === "inline") {
            tool.pendingApproval = {
              title: this.pendingPermission.overlay.title,
              options: this.pendingPermission.options,
              selectedOptionId: this.pendingPermission.selectedOptionId,
            };
          } else {
            tool.pendingApproval = undefined;
          }
        }
      }
    } else if (itemId === "ui:compactThinkingLevel") {
      this.settings.compactThinkingLevel = value === null ? false : Boolean(value);
    } else if (itemId === "ui:secretPasteGuard") {
      this.settings.secretPasteGuard = value === null ? true : Boolean(value);
    } else if (itemId === "ui:queuedMessages") {
      const mode: QueuedMessageMode = value === "send-immediately" ? "send-immediately" : "queue";
      this.setQueuedMessageMode(mode);
      return;
    } else if (itemId === "ui:projectMcpMode") {
      const mode = normalizeProjectMcpMode(value);
      this.settings.projectMcpMode = mode;
      saveProjectMcpMode(mode);
      saveSettings(this.settings);
      this.refreshMcpInventory();
      if (this.sessionId && !this.busy) {
        void this.reloadSessionForMcp(this.t("toast.mcpReloaded.title"));
      } else if (this.busy) {
        this.showToast("info", this.t("toast.mcpReloadPending"));
      }
      this.scheduleRender();
      return;
    } else if (itemId === "ui:diffMode") {
      this.settings.diffMode =
        value === "unified" || value === "split" ? value : "auto";
    } else if (itemId === "ui:gitViewMode") {
      this.settings.gitViewMode =
        value === "file" || value === "split" || value === "inline" || value === "hunks"
          ? value
          : "split";
    } else if (itemId === "ui:foldThinking") {
      this.settings.foldThinking = value === null ? false : Boolean(value);
    } else if (itemId === "ui:toolPreviewLines") {
      const num = value === null ? DEFAULT_TOOL_PREVIEW_LINES : Number(value);
      if (Number.isFinite(num)) {
        this.settings.toolPreviewLines = Math.max(3, Math.min(30, Math.round(num)));
      }
    } else if (itemId === "ui:showTodoHud") {
      this.settings.showTodoHud = value === null ? true : Boolean(value);
    } else if (itemId === "ui:useToasts") {
      this.settings.useToasts = value === null ? true : Boolean(value);
    } else if (itemId === "ui:startupSplash") {
      this.settings.startupSplash = value === null ? true : Boolean(value);
    } else if (itemId === "ui:splashStyle") {
      this.settings.splashStyle = normalizeSplashStyle(value);
    } else if (itemId === "ui:showUsage") {
      const wasShown = this.settings.showUsage;
      this.settings.showUsage = value === null ? true : Boolean(value);
      if (!wasShown && this.settings.showUsage) {
        void this.refreshQuota(false, QUOTA_TOGGLE_MIN_INTERVAL_MS);
      }
    } else if (itemId === "ui:showRate") {
      this.settings.showRate = value === null ? true : Boolean(value);
    } else if (itemId === "ui:autocompleteStyle") {
      this.settings.autocompleteStyle = value === "list" ? "list" : "bar";
    } else if (itemId === "ui:attachmentStyle") {
      this.settings.attachmentStyle =
        value === "chip" || value === "pill" ? value : "tile";
    } else if (itemId === "ui:hostChips") {
      if (value === null) {
        this.settings.hostChips = [...DEFAULT_HOST_CHIPS];
      } else if (Array.isArray(value)) {
        this.settings.hostChips = value.filter(
          (v): v is "place" | "git" | "pull" =>
            v === "place" || v === "git" || v === "pull",
        );
      }
      if (this.isGitChipEnabled()) {
        void this.refreshGitSummary(true);
      }
    }
    saveSettings(this.settings);
    this.scheduleRender();
  }

  private ensureSkillPreviewLoaded(skillName: string): void {
    const entry = this.commands.getByName(skillName);
    const skillPath = entry?.skillPath;
    if (!skillPath) return;
    if (this.skillPreviewCache.has(skillPath) || this.skillPreviewLoading.has(skillPath)) {
      return;
    }
    this.skillPreviewLoading.add(skillPath);
    readFile(skillPath, "utf8")
      .then((raw) => {
        const lines = raw.split(/\r?\n/).slice(0, 50).join("\n");
        const excerpt = lines.length > 2400 ? `${lines.slice(0, 2400)}\n…` : lines;
        this.skillPreviewCache.set(skillPath, excerpt);
        this.skillPreviewLoading.delete(skillPath);
        if (this.overlay.type === "picker" && this.overlay.state.kind === "skills") {
          this.scheduleRender();
        }
      })
      .catch(() => {
        this.skillPreviewLoading.delete(skillPath);
      });
  }

  private buildPickerPreview(state: ModalPickerState): TspNode[] | undefined {
    state.browser?.syncQuery();
    const selId = state.selectedId;
    if (state.kind === "blocks" || state.kind === "links") {
      const item = state.items.find(it => it.id === selId);
      if (!item?.value) return;
      const link = state.kind === "links";
      return [{ id: "layer.copy.preview", k: "col", p: { role: "omp.picker.block.focused", gap: "sm" }, c: [{
        id: "layer.copy.text", k: "text", p: { role: "omp.picker.block", wrap: "word",
          spans: [{ t: item.value, ...(link ? { href: item.value } : {}) }] },
      }] }];
    }
    if (!selId) return undefined;

    if (
      state.kind === "model" ||
      state.kind === "orchestrator-planner" ||
      state.kind === "orchestrator-executor" ||
      state.kind === "orchestrator-preset" ||
      state.kind === "orchestrator-menu"
    ) {
      const item = state.items.find((it) => it.id === selId);
      if (!item) return undefined;

      const isOrch =
        state.kind === "orchestrator-menu" ||
        state.kind === "orchestrator-preset" ||
        isOrchestratorModelId(item.id) ||
        isOrchestratorModelId(item.label);

      const kvItems: Array<{ k: string; v: string }> = [
        { k: this.t("picker.pv.selection"), v: item.label },
        ...(state.kind === "model" ? [{ k: this.t("picker.pv.modelId"), v: item.id }] : []),
        ...(item.group ? [{ k: this.t("picker.pv.family"), v: item.group }] : []),
      ];

      if (state.kind === "model" && state.level && !isOrch) {
        const curStep = state.level.steps.find((s) => s.id === state.level!.value);
        kvItems.push({ k: this.t("picker.pv.effort"), v: curStep?.label ?? state.level.value });
      }

      if (isOrch) {
        kvItems.push(
          { k: this.t("picker.pv.planner"), v: this.orchestratorConfig.planner },
          { k: this.t("picker.pv.worker"), v: this.orchestratorConfig.executor },
        );
      }

      const nodes: TspNode[] = [
        {
          id: "layer.picker.pv.kv",
          k: "kv",
          p: { key: "pv-kv", items: kvItems, ...(state.kind === "model" ? { role: "omp.model-browser.detail" } : {}) },
        },
      ];
      if (state.kind === "model" && state.level && !isOrch) {
        const level = state.level;
        nodes.unshift({ id: "layer.models.track", k: "row", p: { role: "omp.track", gap: "sm", wrap: true },
          c: level.steps.map((step, i) => ({ id: `layer.models.track.${i}`, k: "text", p: {
            role: step.id === level.value ? "omp.track.active" : "omp.track.item", text: step.label ?? step.id,
            tone: step.id === level.value ? "accent" : "muted", actions: { click: `model-level=${step.id}` },
          } })),
        });
      }
      if (item.detail) {
        nodes.push({
          id: "layer.picker.pv.desc",
          k: "md",
          p: { key: "pv-desc", text: item.detail },
        });
      }
      return nodes;
    }

    if (state.kind === "skills") {
      const entry = this.commands.getByName(selId);
      if (!entry) return undefined;

      const hint = this.commands.getInputHint(entry.name);
      const flags = this.commands.getFlagsForCommand(entry.name);
      const nodes: TspNode[] = [
        {
          id: "layer.skills.pv.head",
          k: "row",
          p: { key: "pv-head", align: "center", gap: "sm" },
          c: [
            {
              id: "layer.skills.pv.head.title",
              k: "text",
              p: { key: "title", spans: [{ t: entry.label, s: "strong" }] },
            },
            {
              id: "layer.skills.pv.head.badge",
              k: "badge",
              p: { key: "badge", text: entry.group, tone: "accent" },
            },
          ],
        },
        {
          id: "layer.skills.pv.desc",
          k: "md",
          p: { key: "pv-desc", text: entry.fullDescription || entry.description },
        },
        {
          id: "layer.skills.pv.usage",
          k: "code",
          p: {
            key: "pv-usage",
            lang: "bash",
            text: hint ? `/${entry.name} ${hint}` : `/${entry.name}`,
          },
        },
      ];

      if (flags.length > 0) {
        nodes.push({
          id: "layer.skills.pv.flags",
          k: "kv",
          p: {
            key: "pv-flags",
            items: flags.slice(0, 8).map((f) => ({ k: f.flag, v: f.detail })),
          },
        });
      }

      if (entry.skillPath) {
        const excerpt = this.skillPreviewCache.get(entry.skillPath);
        if (excerpt) {
          nodes.push({
            id: "layer.skills.pv.doc",
            k: "code",
            p: {
              key: "pv-doc",
              lang: "markdown",
              text: excerpt,
              preview: { lines: 16 },
            },
          });
        }
      }
      return nodes;
    }

    if (state.kind === "sessions") {
      const browser = state.browser;
      const sess = browser?.sessions.get(selId);
      if (!browser || !sess) return undefined;
      const highlights = this.tsp.hasKind("el") && this.tsp.hasFeature("styles")
        ? browser.previewHighlights(selId) : undefined;
      const kvItems: Array<{ k: string; v: string }> = [
        ...(highlights?.length ? [] : browser.preview(selId)),
        { k: this.t("picker.pv.title"), v: sess.title || this.t("picker.sessions.untitled") },
        { k: this.t("picker.pv.sessionId"), v: sess.sessionId },
        ...(sess.cwd ? [{ k: this.t("picker.pv.workspace"), v: sess.cwd }] : []),
        ...(sess.updatedAt
          ? [{ k: this.t("picker.pv.updated"), v: formatSessionTooltip(sess.updatedAt) ?? sess.updatedAt }]
          : []),
        ...(sess.sessionId === this.sessionId
          ? [{ k: this.t("picker.pv.status"), v: this.t("picker.sessions.currentStatus") }]
          : []),
      ];
      return [
        ...(highlights ?? []),
        {
          id: "layer.sessions.pv.kv",
          k: "kv",
          p: { key: "pv-kv", items: kvItems },
        },
      ];
    }

    return undefined;
  }

  private openConfigOptionPicker(opt: AcpConfigOption): void {
    const flat = flattenConfigOptions(opt.options);
    const currentId = String(opt.currentValue);
    this.overlay = {
      type: "picker",
      state: {
        kind: "config-option",
        configId: opt.id,
        title: opt.name,
        noun: opt.name.toLowerCase(),
        query: "",
        selectedId: currentId,
        currentId,
        loading: false,
        error: null,
        items: flat.map((o) => ({
          id: o.value,
          label: o.name,
          detail: o.description ?? undefined,
          group: o.group,
        })),
      },
    };
    this.syncFocus();
    this.scheduleRender();
  }

  // ---- Completion Popup (`/cmd`, `/skill:`, `--flag`, and `@file`) ----

  private getActiveCompletion(): CompletionPopupState | null {
    if (this.overlay.type !== "none" || this.pendingPermission || this.fleet.to) return null;
    if (this.completionDismissedAtText === this.editor.text) return null;

    const trigger = this.editor.getCompletionTrigger();
    if (!trigger) {
      this.completionDir = undefined;
      this.lastCompletionKind = null;
      this.completionScope = "all";
      return null;
    }

    if (this.lastCompletionKind !== trigger.kind) {
      this.lastCompletionKind = trigger.kind;
      this.completionScope = "all";
    }

    if (trigger.kind === "slash") {
      const skillCount = this.commands.getSkills().length;
      const isSkillFilter = trigger.query.trim().toLowerCase().startsWith("skill:");
      const scope = !trigger.inline && !isSkillFilter ? this.completionScope : "all";

      const matches = this.commands.search(trigger.query, {
        limit: 48,
        inlineMode: trigger.inline,
        collapseSkills: !trigger.inline && scope === "all",
        skillsOnly: scope === "skills",
      });

      const scopedMatches = matches.filter((m) => {
        if (scope === "session") return m.entry.category === "session";
        if (scope === "antigravity") return m.entry.category === "antigravity";
        return true;
      });

      const toneByCat: Record<string, string> = {
        session: "accent",
        antigravity: "info",
        ck: "warning",
        project: "success",
        omp: "success",
        skill: "muted",
      };
      const badgeByCat: Record<string, string> = {
        session: this.t("overlay.complete.scopeSession"),
        antigravity: "Antigravity",
        project: this.t("picker.skills.scopeProject"),
        ck: "ClaudeKit",
        omp: "OMP",
        skill: this.t("group.skill"),
      };

      const locale = this.getLocale();
      const items: PickerItemData[] = scopedMatches.map((m) => {
        const ent = m.entry;
        let value: string | undefined;
        if (ent.name === "model") value = this.getModelLabel();
        else if (ent.name === "orchestrator") value = formatOrchestratorSummary(this.orchestratorConfig);
        else if (ent.name === "mode") value = this.getModeLabel();
        else if (ent.name === "yolo") value = this.yoloMode ? this.t("common.on") : this.t("common.off");
        else if (ent.name === "effort") value = this.getEffortLabel() ?? undefined;
        else if (ent.name === "skills") value = this.t("overlay.complete.skillCountValue", { count: skillCount });
        else if (ent.name === "lang") value = locale === "zh" ? "中文" : "English";
        else if (ent.name === "usage") {
          value =
            this.quota && this.quota.groups.length > 0
              ? formatQuotaSummarySeg(this.quota, this.getModelLabel(), Date.now(), locale)?.text
              : undefined;
        }
        else value = m.isRecent ? this.t("common.recent") : badgeByCat[ent.category];

        return {
          id: `cmd:${ent.name}`,
          label: ent.label,
          detail: ent.description,
          group: m.isRecent ? this.t("common.recent") : ent.group,
          icon: ent.icon,
          tone: toneByCat[ent.category],
          value,
          hint: ent.shortcut,
          hits: m.hits,
          instant: ent.instant,
        };
      });

      if (!trigger.query.trim() && !trigger.inline && skillCount > 0 && scope === "all") {
        items.push({
          id: "cmd:skill:",
          label: "/skill:",
          detail: this.t("overlay.complete.skillItemDetail"),
          group: this.t("group.skill"),
          icon: "layers",
          tone: "accent",
          value: this.t("overlay.complete.skillCountValue", { count: skillCount }),
          insertText: "/skill:",
          keepOpen: true,
        });
      }

      const scopes: PickerScope[] | undefined =
        !trigger.inline && !isSkillFilter
          ? [
              { id: "all", label: this.t("overlay.complete.scopeAll"), icon: "sparkle" },
              { id: "session", label: this.t("overlay.complete.scopeSession"), icon: "sliders" },
              { id: "antigravity", label: this.t("overlay.complete.scopeAntigravity"), icon: "bolt" },
              ...(skillCount > 0
                ? [{ id: "skills", label: this.t("overlay.complete.scopeSkills"), icon: "layers", count: skillCount }]
                : []),
            ]
          : undefined;

      if (items.length === 0 && trigger.query && !trigger.query.includes(":") && scope === "all") {
        return this.getFileCompletion({
          ...trigger,
          kind: "file",
          queryStart: trigger.triggerStart,
          query: `/${trigger.query}`,
        });
      }
      if (items.length === 0 && !scopes) return null;

      const statusText = isSkillFilter
        ? this.t("overlay.complete.statusSkills", { count: items.length })
        : !trigger.query.trim() && !trigger.inline && skillCount > 0
          ? this.t("overlay.complete.statusCommandsWithSkills", {
              count: items.length,
              skillCount,
            })
          : this.t("overlay.complete.statusCommands", { count: items.length });

      return {
        trigger,
        items,
        preFiltered: true,
        noun:
          isSkillFilter || scope === "skills"
            ? this.t("overlay.complete.nounSkills")
            : this.t("overlay.complete.nounCommands"),
        selectedId: this.completionSelectedId ?? items[0]?.id ?? null,
        statusText,
        ...(scopes ? { scopes, scope } : {}),
      };
    }

    if (trigger.kind === "flag" && trigger.commandName) {
      const allFlags = this.commands.getFlagsForCommand(trigger.commandName);
      if (allFlags.length === 0) return null;

      const existingTokens = new Set(this.editor.text.split(/\s+/));
      const available = allFlags.filter((f) => !existingTokens.has(f.flag));
      if (available.length === 0) return null;

      const flagItems: PickerItemData[] = available.map((f) => ({
        id: `flag:${f.flag}`,
        label: f.flag,
        detail: f.detail,
        group: this.t("picker.skills.flagsCol"),
        icon: "sliders",
        tone: f.recommended ? "accent" : "info",
        value: f.recommended ? "recommended" : undefined,
        mono: true,
      }));

      const matched = fuzzyMatch(
        flagItems,
        trigger.query,
        (i) => `${i.label} ${i.detail ?? ""}`,
        20,
      );
      if (matched.length === 0) return null;

      const items = matched.map((m) => ({ ...m.item, hits: m.hits }));
      return {
        trigger,
        items,
        preFiltered: true,
        noun: this.t("overlay.complete.nounFlags"),
        selectedId: this.completionSelectedId ?? items[0]!.id,
        statusText: this.t("overlay.complete.statusFlags", {
          count: items.length,
          cmd: trigger.commandName,
        }),
      };
    }

    return this.getFileCompletion(trigger);
  }

  private getFileCompletion(trigger: CompletionPopupState["trigger"]): CompletionPopupState | null {
    const mention = trigger.queryStart !== trigger.triggerStart;
    const prefix = trigger.query.slice(0, trigger.query.lastIndexOf("/") + 1);
    const query = trigger.query.slice(prefix.length).replaceAll("\\ ", " ");
    if (this.completionDir?.prefix !== prefix) {
      const request: { prefix: string; entries: FileEntry[] } = { prefix, entries: [] };
      this.completionDir = request;
      void listDirectory(this.opts.cwd, prefix).then((entries) => {
        if (this.completionDir !== request) return;
        request.entries = entries;
        this.scheduleRender();
      });
    }

    const entries = this.completionDir.entries;
    if (!mention) {
      const lower = query.toLowerCase();
      const items: PickerItemData[] = [];
      for (const file of entries) {
        if (!file.name.toLowerCase().startsWith(lower)) continue;
        items.push(fileCompletionItem(file, false, query ? [[0, query.length]] : []));
      }
      if (!items.length) return null;
      return { trigger, items, preFiltered: true, selectedId: this.completionSelectedId ?? items[0]!.id };
    }

    const activeFileScope = this.completionScope;
    const counts = { folders: 0, code: 0, docs: 0, images: 0 };
    const scopedFiles: FileEntry[] = [];
    const collect = (entries: FileEntry[]) => {
      for (const file of entries) {
        const scope = file.directory ? "folders" : classifyFileScope(file.name);
        counts[scope]++;
        if (activeFileScope === "all" || activeFileScope === scope) scopedFiles.push(file);
      }
    };
    collect(entries);
    if (!prefix && query) collect(this.workspaceFiles);

    const matched = fuzzyMatch(scopedFiles, query, (file) => file.name, 40);
    if (!matched.length && activeFileScope === "all") return null;
    const directoryLabel = this.t("overlay.complete.directoryValue");
    const items = matched.map(({ item, hits }) => fileCompletionItem(item, true, hits, directoryLabel));
    const fileScopes: PickerScope[] = [
      { id: "all", label: this.t("overlay.complete.fileScopeAll"), icon: "file", count: counts.folders + counts.code + counts.docs + counts.images },
      { id: "folders", label: this.t("overlay.complete.fileScopeFolders"), icon: "folder", count: counts.folders },
      { id: "code", label: this.t("overlay.complete.fileScopeCode"), icon: "file-code", count: counts.code },
      { id: "docs", label: this.t("overlay.complete.fileScopeDocs"), icon: "doc", count: counts.docs },
      { id: "images", label: this.t("overlay.complete.fileScopeImages"), icon: "file-image", count: counts.images },
    ].filter((scope) => scope.count || scope.id === "all" || scope.id === activeFileScope);
    return {
      trigger,
      items,
      preFiltered: true,
      noun: this.t("overlay.complete.nounFiles"),
      selectedId: this.completionSelectedId ?? items[0]?.id ?? null,
      ...(fileScopes.length > 1 ? { scopes: fileScopes, scope: activeFileScope } : {}),
    };
  }

  private acceptCompletion(comp: CompletionPopupState, itemId?: string, executeSlash = false): void {
    const chosen =
      comp.items.find((it) => it.id === (itemId ?? comp.selectedId)) ?? comp.items[0];
    if (!chosen) return;

    if (chosen.keepOpen && chosen.insertText) {
      this.editor.applyCompletion(comp.trigger, chosen.insertText);
      this.completionSelectedId = null;
      this.completionDismissedAtText = null;
      this.completionScope = "all";
      this.scheduleRender();
      return;
    }

    if (chosen.insertText) {
      this.editor.applyCompletion(comp.trigger, chosen.insertText);
      this.completionSelectedId = null;
      this.completionScope = "all";
      this.scheduleRender();
      return;
    }

    if (comp.trigger.kind === "slash") {
      const cmdLabel = chosen.label;
      if (executeSlash && !comp.trigger.inline && chosen.instant) {
        this.editor.clear();
        this.completionSelectedId = null;
        this.completionScope = "all";
        void this.submitPromptText(cmdLabel);
        return;
      }
      this.editor.applyCompletion(comp.trigger, `${cmdLabel} `);
    } else if (comp.trigger.kind === "flag") {
      this.editor.applyCompletion(comp.trigger, `${chosen.label} `);
    } else {
      this.editor.applyCompletion(comp.trigger, `@${chosen.label} `);
    }
    this.completionSelectedId = null;
    this.completionScope = "all";
    this.scheduleRender();
  }

  // ---- Input & TSP Event Handling ----

  private handlePaste(text: string): void {
    if (this.pendingSecretPaste) return;
    const reviewInput = this.overlay.type === "git-app" ? this.overlay.state.review?.edit?.input
      : this.overlay.type === "plan-review" ? this.overlay.state.savePath : undefined;
    if (reviewInput && !this.pendingPermission) {
      reviewInput.insert(this.overlay.type === "git-app" ? text : text.replace(/[\r\n]+/g, " "));
      this.scheduleRender();
      return;
    }
    if (this.overlay.type === "ask") {
      this.handleAskInput(this.overlay.state, { name: "paste", text, ctrl: false, alt: false, shift: false, meta: false });
      return;
    }
    if (this.overlay.type === "mcp-viewer" && this.overlay.state.wizard) {
      if (!this.pendingPermission) {
        this.overlay.state.wizard.paste(text);
        this.scheduleRender();
      }
      return;
    }
    if (this.overlay.type === "agents") {
      this.handleKey({ name: "paste", text: text.replace(/[\r\n]+/g, " "), ctrl: false, alt: false, shift: false, meta: false });
      return;
    }
    if (this.overlay.type === "picker") {
      this.overlay.state.query += text.replace(/[\r\n]+/g, " ");
      this.scheduleRender();
      return;
    }
    if (this.overlay.type === "prefs") {
      const clean = text.replace(/[\r\n]+/g, " ");
      const st = this.overlay.state;
      st.query = st.query.slice(0, st.cursor) + clean + st.query.slice(st.cursor);
      st.cursor += clean.length;
      st.focus = null;
      this.scheduleRender();
      return;
    }
    if (
      this.overlay.type === "none" &&
      (!this.pendingPermission || this.settings.permissionStyle === "dock")
    ) {
      const wasEmpty = this.editor.text.trim().length === 0;
      this.insertPastedText(text, false);
      if (
        wasEmpty &&
        this.editor.text.trim().length > 0 &&
        this.pendingPermission &&
        this.settings.permissionStyle === "dock"
      ) {
        this.pendingPermission.navigated = false;
        this.scheduleRender();
      }
    }
  }

  private handleKey(key: KeyEvent): void {
    if (this.splashActive) {
      if (key.ctrl && (key.name === "c" || key.name === "d")) {
        void this.shutdown(false, { hungUp: false, printResumeHint: false, exitCode: 0 });
        return;
      }
      if (isSplashSkipKey(key)) {
        this.dismissSplash(true);
      }
      return;
    }

    if (this.overlay.type === "none" && this.sideTurns?.history && !this.pendingPermission && !this.pendingSecretPaste) {
      const arg = sideHistoryKey(this.sideTurns, key);
      if (arg) this.handleSideCommand(this.sideTurns.history, arg);
      return;
    }
    if (this.overlay.type === "agents" && !this.pendingPermission && !this.pendingSecretPaste) {
      const selection = this.overlay.state;
      if (selection.editing && (key.ctrl || key.alt) && key.name === "v") {
        void readClipboardText().then(text => {
          if (text && this.overlay.type === "agents" && this.overlay.state === selection) this.handlePaste(text);
        });
        return;
      }
      const action = agentHubKey(selection, fleetIndex(this.subagents?.all)?.display ?? [], key);
      if (action) this.handleFleetAction(action);
      else this.scheduleRender();
      return;
    }
    if (this.overlay.type === "ask" && !this.pendingPermission && !this.pendingSecretPaste) {
      const state = this.overlay.state;
      if ((key.ctrl || key.alt) && key.name === "v" && state.editor) {
        const target = state.editor;
        void readClipboardText().then(text => {
          if (text && this.overlay.type === "ask" && this.overlay.state === state && state.editor === target) {
            this.handlePaste(text);
          }
        });
      } else this.handleAskInput(state, key);
      return;
    }
    // Ctrl+C: cancel secret paste / permission / overlay / turn / clear draft / exit on double Ctrl+C
    if (key.ctrl && key.name === "c") {
      if (this.pendingSecretPaste) {
        this.resolveSecretPaste("cancel");
        return;
      }
      if (this.pendingPermission) {
        this.resolvePermission("deny");
        return;
      }
      if (this.overlay.type !== "none") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
        return;
      }
      if (this.busy) {
        this.cancelTurn();
        return;
      }
      if (
        this.editor.text.length > 0 ||
        this.attachedImages.length > 0 ||
        this.pastedTexts.length > 0
      ) {
        this.editor.clear();
        this.attachedImages = [];
        this.pastedTexts = [];
        this.completionDismissedAtText = null;
        this.completionSelectedId = null;
        this.scheduleRender();
        return;
      }
      const now = Date.now();
      if (now - this.lastCtrlC < 1500) {
        void this.shutdown(false);
        return;
      }
      this.lastCtrlC = now;
      this.showToast("info", this.t("toast.ctrlCExit"), undefined, 1500);
      return;
    }

    if (this.pendingSecretPaste) {
      if (key.name === "escape") {
        this.resolveSecretPaste("cancel");
        return;
      }
      const order: Array<"redact" | "plain" | "cancel"> = ["redact", "plain", "cancel"];
      if (
        key.name === "up" ||
        key.name === "down" ||
        (key.ctrl && (key.name === "n" || key.name === "p"))
      ) {
        const cur = order.indexOf(this.pendingSecretPaste.selected);
        const delta = key.name === "down" || (key.ctrl && key.name === "n") ? 1 : -1;
        this.pendingSecretPaste.selected = order[(cur + delta + order.length) % order.length]!;
        this.scheduleRender();
        return;
      }
      if (key.name === "enter") {
        this.resolveSecretPaste(this.pendingSecretPaste.selected);
        return;
      }
      return;
    }

    if (
      key.ctrl &&
      key.name === "d" &&
      this.editor.text.length === 0 &&
      this.attachedImages.length === 0 &&
      this.overlay.type === "none" &&
      !this.pendingPermission
    ) {
      void this.shutdown(false);
      return;
    }

    // 1. Help Overlay keys
    if (this.overlay.type === "help") {
      if (key.name === "escape" || key.text === "?") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
      }
      return;
    }

    // 1b. Context & Session Overlay keys
    if (this.overlay.type === "context") {
      if (key.name === "escape") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
      } else if (key.name === "s" && !key.ctrl && !key.alt && !key.meta) {
        this.openConfigPicker();
      } else if (!key.ctrl && !key.alt && !key.meta && Object.hasOwn(usageScroll, key.name)) {
        this.tsp.scroll("layer.context", usageScroll[key.name]!);
      }
      return;
    }

    // 1b2. Quota & Usage Overlay keys
    if (this.overlay.type === "usage") {
      if (key.ctrl || key.alt || key.meta) return;
      if (key.name === "escape" || key.name === "q") {
        if (this.usageTab === "details") return this.selectUsageTab("overview");
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
      } else if (key.name === "tab") {
        this.selectUsageTab(this.usageTab === "overview" ? "details" : "overview");
      } else if ((key.name === "enter" || key.name === "d") && this.usageTab === "overview") {
        this.selectUsageTab("details");
      } else if (key.name === "t" || key.name === "enter") {
        this.toggleUsageTools();
      } else if (key.name === "r") {
        this.openUsagePanel(true);
      } else if (Object.hasOwn(usageScroll, key.name)) {
        this.tsp.scroll("layer.usage", usageScroll[key.name]!);
      }
      return;
    }

    // 1b3. Pasted-text / image chip preview popover keys
    if (this.overlay.type === "paste-preview" || this.overlay.type === "image-preview") {
      if (key.name === "escape") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
      }
      return;
    }

    // 1b4. Structured Session Info overlay keys
    if (this.overlay.type === "session-info") {
      this.handleSessionInfoKey(this.overlay.data, key);
      return;
    }

    // 1b5. Interactive Plan Review overlay keys
    if (this.overlay.type === "plan-review" && !this.pendingPermission) {
      this.handlePlanReviewKey(this.overlay.state, key);
      return;
    }

    if (this.overlay.type === "tape") {
      if (key.name === "escape") this.handleFleetAction("fleet.tape=off");
      return;
    }

    if (this.overlay.type === "jobs" && !this.pendingPermission && !this.pendingSecretPaste) {
      if (key.name === "x" && (key.ctrl || key.alt || key.meta || key.shift)) return;
      this.applyJobsAction(jobsKey(this.overlay.state, key.name));
      return;
    }

    // 1b6. Recent Logs picker keys
    if (this.overlay.type === "log-viewer") {
      this.handleLogViewerKey(this.overlay.state, this.overlay.entries, key);
      return;
    }

    // 1b6b. MCP viewer picker keys
    if (this.overlay.type === "mcp-viewer") {
      this.handleMcpViewerKey(this.overlay.state, this.overlay.snapshot, key);
      return;
    }

    // 1b7. Interactive Git app keys
    if (this.overlay.type === "git-app" && !this.pendingPermission) {
      this.handleGitAppKey(this.overlay.state, key);
      return;
    }

    // 1c. Native Prefs Settings keys
    if (this.overlay.type === "prefs") {
      this.handlePrefsKey(this.overlay.state, key);
      return;
    }

    // 2. Modal Picker keys
    if (this.overlay.type === "picker") {
      this.handleModalPickerKey(this.overlay.state, key);
      return;
    }

    // 3. Pending Permission Prompt keys
    if (this.pendingPermission) {
      const perm = this.pendingPermission;
      const allowOpts = perm.options.filter(
        (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
      );
      const primaryAllow = allowOpts.find((o) => o.kind === "allow_once") ?? allowOpts[0];
      const extraAllows = allowOpts.filter((o) => o !== primaryAllow);

      if (key.name === "escape") {
        this.resolvePermission("deny");
        return;
      }

      if (this.settings.permissionStyle === "dock") {
        const dockChoices = [
          ...extraAllows.map((o) => o.optionId),
          ...(primaryAllow ? [primaryAllow.optionId] : []),
          "deny",
        ];
        if (
          dockChoices.length > 0 &&
          (key.name === "up" ||
            key.name === "down" ||
            key.name === "left" ||
            key.name === "right")
        ) {
          const curIdx = Math.max(0, dockChoices.indexOf(perm.selectedOptionId));
          const delta = key.name === "down" || key.name === "right" ? 1 : -1;
          perm.selectedOptionId =
            dockChoices[(curIdx + delta + dockChoices.length) % dockChoices.length]!;
          perm.navigated = true;
          this.scheduleRender();
          return;
        }
        if (key.name === "enter") {
          if (this.editor.text.trim().length > 0 && !perm.navigated) {
            this.resolvePermission("deny");
            void this.submitDraft();
            return;
          }
          if (this.isPermissionArmed()) {
            if (perm.selectedOptionId === "deny") {
              this.resolvePermission("deny");
            } else {
              this.resolvePermission("option", perm.selectedOptionId);
            }
          }
          return;
        }
        if (
          this.editor.text.length === 0 &&
          !key.ctrl &&
          !key.alt &&
          !key.meta &&
          key.text &&
          /^[1-9]$/.test(key.text)
        ) {
          if (!this.isPermissionArmed()) return;
          if (key.text === "1") {
            this.resolvePermission("option", primaryAllow?.optionId);
          } else {
            const idx = Number.parseInt(key.text, 10) - 2;
            if (extraAllows[idx]) {
              this.resolvePermission("option", extraAllows[idx]!.optionId);
            }
          }
          return;
        }
        const wasEmpty = this.editor.text.trim().length === 0;
        if (this.handleComposerEditKey(key, false)) {
          if (wasEmpty && this.editor.text.trim().length > 0 && this.pendingPermission === perm) {
            perm.navigated = false;
            this.scheduleRender();
          }
        }
        return;
      }

      const tool = this.toolsByCallId.get(perm.toolCallId);
      if (
        tool?.pendingApproval &&
        allowOpts.length > 1 &&
        (key.name === "up" || key.name === "down" || key.name === "left" || key.name === "right")
      ) {
        const curIdx = Math.max(
          0,
          allowOpts.findIndex((o) => o.optionId === tool.pendingApproval!.selectedOptionId),
        );
        const delta = key.name === "down" || key.name === "right" ? 1 : -1;
        tool.pendingApproval.selectedOptionId =
          allowOpts[(curIdx + delta + allowOpts.length) % allowOpts.length]!.optionId;
        this.scheduleRender();
        return;
      }
      if (key.name === "enter" || key.text === "1") {
        if (this.isPermissionArmed()) {
          this.resolvePermission("option");
        }
        return;
      }
      if (key.text && /^[2-9]$/.test(key.text)) {
        if (!this.isPermissionArmed()) return;
        const idx = Number.parseInt(key.text, 10) - 2;
        if (extraAllows[idx]) {
          this.resolvePermission("option", extraAllows[idx]!.optionId);
        }
        return;
      }
      return;
    }

    // 4. Inline Caret Completion Popup keys
    const comp = this.getActiveCompletion();
    if (comp) {
      const list = comp.items;
      if (key.name === "escape") {
        this.completionDismissedAtText = this.editor.text;
        this.completionSelectedId = null;
        this.scheduleRender();
        return;
      }
      if (
        key.name === "up" ||
        key.name === "down" ||
        key.name === "pageup" ||
        key.name === "pagedown" ||
        (key.ctrl && (key.name === "n" || key.name === "p"))
      ) {
        if (list.length === 0) return;
        const idx = Math.max(
          0,
          list.findIndex((it) => it.id === comp.selectedId),
        );
        const up = comp.trigger.kind === "file" && comp.trigger.queryStart > comp.trigger.triggerStart
          && this.settings.autocompleteStyle !== "list";
        const down = key.name === "down" || key.name === "pagedown" || (key.ctrl && key.name === "n");
        const delta = down === up ? -1 : 1;
        const nextIdx = key.name === "pageup" || key.name === "pagedown"
          ? Math.max(0, Math.min(list.length - 1, idx + delta * 5))
          : (idx + delta + list.length) % list.length;
        const next = list[nextIdx];
        if (next) {
          this.completionSelectedId = next.id;
          this.scheduleRender();
        }
        return;
      }
      if (key.name === "tab") {
        this.acceptCompletion(comp, undefined, false);
        return;
      }
      if (key.name === "enter" && !key.shift && !key.alt && !key.ctrl) {
        this.acceptCompletion(comp, undefined, true);
        return;
      }
    }

    const suggestion = this.prediction.text;
    if (suggestion && this.canSuggest() && !comp && !key.ctrl && !key.meta && !key.shift) {
      if (!key.alt && (key.name === "tab" || key.name === "right")) {
        this.prediction.cancel();
        this.editor.setText(suggestion);
        this.scheduleRender();
        return;
      }
      if (key.alt && (key.name === "down" || key.name === "up") &&
          this.prediction.cycle(key.name === "down" ? 1 : -1)) return;
    }
    if ((key.name === "escape" && !this.editor.text) || (key.name === "enter" && !key.shift)) {
      this.prediction.cancel();
    }

    // 5. Global Tern ACP shortcuts
    if (key.ctrl && key.name === "s") {
      if (this.tsp.hasFeature("tray") && this.subagents?.all.length) {
        this.fleet.focus++;
        this.scheduleRender();
      } else {
        this.openAgents();
      }
      return;
    }
    if (key.name === "escape" && this.sideTurns && (this.sideTurns.history || this.sideTurns.focused) && !this.fleet.to) {
      this.leaveSide();
      this.syncFocus();
      return;
    }
    if (key.name === "escape" && (this.fleet.to || this.fleet.peek || this.fleet.thread)) {
      if (this.fleet.to) this.fleet.to = undefined;
      else if (this.fleet.peek) this.fleet.peek = undefined;
      else this.fleet.thread = undefined;
      this.syncFocus();
      return;
    }
    if (key.name === "f5" && this.busy && !key.alt && !key.ctrl && !key.meta && !key.shift) {
      this.restartRequest();
      return;
    }
    if (key.name === "escape") {
      if (this.busy) {
        this.cancelTurn();
        return;
      }
      if (this.hasPendingQuestion() && this.sessionId) {
        this.cancelPendingQuestion();
        return;
      }
      if (
        this.editor.text.length > 0 ||
        this.attachedImages.length > 0 ||
        this.pastedTexts.length > 0
      ) {
        const now = Date.now();
        if (now - this.lastEscAt < 600) {
          this.editor.clear();
          this.attachedImages = [];
          this.pastedTexts = [];
          this.completionDismissedAtText = null;
          this.completionSelectedId = null;
          this.lastEscAt = 0;
          this.scheduleRender();
        } else {
          this.lastEscAt = now;
        }
      }
      return;
    }

    // Clipboard paste (Ctrl+Shift+V / Alt+Shift+V raw text; Ctrl+V / Alt+V image/files/text)
    if (key.shift && (key.ctrl || key.alt) && key.name === "v") {
      void this.handleClipboardPaste(true);
      return;
    }
    if ((key.ctrl || key.alt) && key.name === "v") {
      void this.handleClipboardPaste(false);
      return;
    }

    if ((key.name === "tab" && key.shift) || (key.alt && key.name === "t")) {
      this.cycleEffort();
      return;
    }
    if ((key.alt && key.name === "p") || (key.ctrl && key.name === "m")) {
      this.openModelPicker();
      return;
    }
    if (key.alt && key.name === "m") {
      this.openModePicker();
      return;
    }
    if (key.alt && key.name === "o") {
      this.openOrchestratorMenu();
      return;
    }
    if (key.alt && key.name === "s") {
      this.openSkillsPicker();
      return;
    }
    if (key.alt && key.name === "i") {
      this.openContextPanel();
      return;
    }
    if (key.alt && key.name === "u") {
      this.openUsagePanel(true);
      return;
    }
    if (key.ctrl && key.name === "o") {
      this.toolsExpandedAll = !this.toolsExpandedAll;
      this.scheduleRender();
      return;
    }
    if (key.ctrl && key.name === "t") {
      this.planCollapsed = !this.planCollapsed;
      this.scheduleRender();
      return;
    }
    if (
      (key.alt && key.name === "up") ||
      (key.shift && key.name === "up" && this.editor.text.length === 0 && this.queuedPrompts.length > 0)
    ) {
      this.dequeueMessageAt(this.queuedPrompts.length - 1);
      return;
    }
    if (key.text === "?" && !key.ctrl && !key.alt && !key.meta && this.editor.text.length === 0) {
      this.overlay = { type: "help" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }
    if (key.name === "pageup") {
      this.tsp.scroll("main", "page-up");
      return;
    }
    if (key.name === "pagedown") {
      this.tsp.scroll("main", "page-down");
      return;
    }
    if (key.name === "home" && (key.shift || (key.ctrl && this.editor.text.length === 0))) {
      this.tsp.scroll("main", "start");
      return;
    }
    if (key.name === "end" && (key.shift || (key.ctrl && this.editor.text.length === 0))) {
      this.tsp.scroll("main", "end");
      return;
    }

    // 6. Composer Editor keys
    if (key.name === "enter") {
      if (key.shift) {
        this.editor.insert("\n");
        this.completionDismissedAtText = null;
        this.scheduleRender();
      } else if (key.alt || key.ctrl) {
        void this.submitDraft("flip");
      } else {
        void this.submitDraft("default");
      }
      return;
    }
    if (key.ctrl && key.name === "j") {
      this.editor.insert("\n");
      this.completionDismissedAtText = null;
      this.scheduleRender();
      return;
    }
    if (key.ctrl && key.name === "q") {
      void this.submitDraft("queue");
      return;
    }
    if (key.name === "up") {
      if (this.editor.historyPrev()) this.scheduleRender();
      return;
    }
    if (key.name === "down") {
      if (this.editor.historyNext()) this.scheduleRender();
      return;
    }

    this.handleComposerEditKey(key, true);
  }

  private handleComposerEditKey(key: KeyEvent, allowShortcuts: boolean): boolean {
    if (key.name === "backspace") {
      if (allowShortcuts && this.editor.text.length === 0 && this.attachedImages.length > 0) {
        this.attachedImages.pop();
        this.scheduleRender();
        return true;
      }
      if (this.editor.backspace(key.ctrl || key.alt)) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.completionDismissedAtText = null;
        this.completionSelectedId = null;
        this.scheduleRender();
        return true;
      }
      return false;
    }

    if (key.name === "delete") {
      if (this.editor.deleteForward(key.ctrl || key.alt)) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.completionDismissedAtText = null;
        this.scheduleRender();
        return true;
      }
      return false;
    }

    if (key.alt && key.name === "d") {
      if (this.editor.deleteForward(true)) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.completionDismissedAtText = null;
        this.scheduleRender();
        return true;
      }
      return false;
    }

    if (key.ctrl && key.name === "u") {
      if (this.editor.killToLineStart()) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.scheduleRender();
        return true;
      }
      return false;
    }
    if (key.ctrl && key.name === "k") {
      if (this.editor.cursor < this.editor.text.length) {
        if (this.editor.killToLineEnd()) {
          this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
          this.scheduleRender();
          return true;
        }
      } else if (allowShortcuts) {
        this.openSkillsPicker();
        return true;
      }
      return false;
    }
    if (key.ctrl && key.name === "y") {
      if (this.editor.yank()) {
        this.completionDismissedAtText = null;
        this.scheduleRender();
        return true;
      }
      return false;
    }
    if (key.ctrl && key.name === "w") {
      if (this.editor.backspace(true)) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.scheduleRender();
        return true;
      }
      return false;
    }
    if (key.ctrl && key.name === "a") {
      this.editor.moveHome(false);
      this.scheduleRender();
      return true;
    }
    if (key.ctrl && key.name === "e") {
      this.editor.moveEnd(false);
      this.scheduleRender();
      return true;
    }
    if (key.ctrl && key.shift && key.name === "z") {
      if (this.editor.redo()) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.scheduleRender();
        return true;
      }
      return false;
    }
    if (key.ctrl && key.name === "z") {
      if (this.editor.undo()) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.scheduleRender();
        return true;
      }
      return false;
    }

    if ((key.alt && key.name === "b") || (key.name === "left" && (key.ctrl || key.alt))) {
      this.editor.moveLeft(true);
      this.scheduleRender();
      return true;
    }
    if ((key.alt && key.name === "f") || (key.name === "right" && (key.ctrl || key.alt))) {
      this.editor.moveRight(true);
      this.scheduleRender();
      return true;
    }
    if (key.name === "left") {
      this.editor.moveLeft(false);
      this.scheduleRender();
      return true;
    }
    if (key.name === "right") {
      this.editor.moveRight(false);
      this.scheduleRender();
      return true;
    }
    if (key.name === "home") {
      this.editor.moveHome(key.ctrl);
      this.scheduleRender();
      return true;
    }
    if (key.name === "end") {
      this.editor.moveEnd(key.ctrl);
      this.scheduleRender();
      return true;
    }

    if (key.text && !key.ctrl && !key.alt && !key.meta) {
      this.editor.insert(key.text);
      this.completionDismissedAtText = null;
      this.completionSelectedId = null;
      this.scheduleRender();
      return true;
    }
    return false;
  }

  private handlePrefsKey(state: PrefsState, key: KeyEvent): void {
    const ctx = this.buildPrefsContext();
    const rows = getVisiblePrefsRows(state, ctx);

    if (key.name === "escape") {
      if (state.editing) {
        state.editing = undefined;
        this.scheduleRender();
      } else if (state.query.length > 0) {
        state.query = "";
        state.cursor = 0;
        state.focus = null;
        this.scheduleRender();
      } else {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
      }
      return;
    }

    if (state.editing) {
      const editRow = rows.find((r) => r.id === state.editing!.row);
      if (editRow && editRow.control.k === "choice") {
        const opts = editRow.control.options;
        if (
          (key.name === "up" || key.name === "down" || (key.ctrl && (key.name === "n" || key.name === "p"))) &&
          opts.length > 0
        ) {
          const currentVal = state.editing!.option ?? editRow.control.value;
          const curIdx = Math.max(
            0,
            opts.findIndex((o) => o.value === currentVal),
          );
          const delta = key.name === "down" || (key.ctrl && key.name === "n") ? 1 : -1;
          state.editing.option = opts[(curIdx + delta + opts.length) % opts.length]!.value;
          this.scheduleRender();
          return;
        }
        if (key.name === "enter") {
          const chosen = state.editing.option ?? editRow.control.value;
          state.editing = undefined;
          void this.applyPrefsChange(editRow.id, chosen);
          return;
        }
      }
      return;
    }

    if (key.name === "tab") {
      const curIdx = Math.max(0, PREFS_PAGE_ORDER.indexOf(state.page));
      const delta = key.shift ? -1 : 1;
      state.page = PREFS_PAGE_ORDER[(curIdx + delta + PREFS_PAGE_ORDER.length) % PREFS_PAGE_ORDER.length]!;
      if (state.page === "omp" && !this.ompCatalog) void this.refreshOmpModels();
      state.focus = null;
      this.scheduleRender();
      return;
    }

    if (
      key.name === "up" ||
      key.name === "down" ||
      key.name === "pageup" ||
      key.name === "pagedown" ||
      (key.ctrl && (key.name === "n" || key.name === "p"))
    ) {
      if (rows.length === 0) return;
      const curIdx = state.focus ? rows.findIndex((r) => r.id === state.focus) : -1;
      let nextIdx: number;
      if (key.name === "pageup" || key.name === "pagedown") {
        const step = key.name === "pagedown" ? 6 : -6;
        nextIdx = Math.max(0, Math.min(rows.length - 1, (curIdx === -1 ? 0 : curIdx) + step));
      } else {
        const delta = key.name === "down" || (key.ctrl && key.name === "n") ? 1 : -1;
        nextIdx =
          curIdx === -1
            ? delta > 0
              ? 0
              : rows.length - 1
            : (curIdx + delta + rows.length) % rows.length;
      }
      state.focus = rows[nextIdx]!.id;
      this.scheduleRender();
      return;
    }

    const focusedRow = rows.find((r) => r.id === state.focus) ?? rows[0];

    if (key.name === "left" || key.name === "right") {
      const delta = key.name === "right" ? 1 : -1;
      if (focusedRow && !focusedRow.disabled && state.focus) {
        if (focusedRow.control.k === "number") {
          const step = focusedRow.control.step ?? 1;
          const min = focusedRow.control.min ?? 1;
          const max = focusedRow.control.max ?? 100;
          const next = Math.max(min, Math.min(max, focusedRow.control.value + delta * step));
          void this.applyPrefsChange(focusedRow.id, next);
          return;
        }
        if (focusedRow.control.k === "choice" && focusedRow.control.style !== "menu") {
          const opts = focusedRow.control.options;
          if (opts.length > 1) {
            const currentVal = focusedRow.control.value;
            const idx = Math.max(0, opts.findIndex((o) => o.value === currentVal));
            const next = opts[(idx + delta + opts.length) % opts.length]!.value;
            void this.applyPrefsChange(focusedRow.id, next);
            return;
          }
        }
      }
      state.cursor = Math.max(0, Math.min(state.query.length, state.cursor + delta));
      this.scheduleRender();
      return;
    }

    if (key.name === "enter" || (key.name === "space" && state.query.length === 0)) {
      if (!focusedRow || focusedRow.disabled) return;
      state.focus = focusedRow.id;
      if (focusedRow.control.k === "switch") {
        void this.applyPrefsChange(focusedRow.id, !focusedRow.control.on);
      } else if (focusedRow.control.k === "choice") {
        const opts = focusedRow.control.options;
        const totalChars = opts.reduce((s, o) => s + (o.label ?? o.value).length, 0);
        const isMenu =
          focusedRow.control.style === "menu" ||
          (focusedRow.control.style !== "segmented" && (opts.length > 4 || totalChars > 28));
        if (isMenu) {
          state.editing = { row: focusedRow.id, option: focusedRow.control.value };
          this.scheduleRender();
        } else if (opts.length > 1) {
          const currentVal = focusedRow.control.value;
          const idx = Math.max(0, opts.findIndex((o) => o.value === currentVal));
          const next = opts[(idx + 1) % opts.length]!.value;
          void this.applyPrefsChange(focusedRow.id, next);
        }
      } else if (focusedRow.control.k === "action") {
        this.activatePrefsAction(state, focusedRow.control.act);
      } else if (focusedRow.control.k === "multi") {
        const firstOpt = focusedRow.control.options[0];
        if (firstOpt) {
          const cur = focusedRow.control.values;
          const next = cur.includes(firstOpt.value)
            ? cur.filter((v) => v !== firstOpt.value)
            : [...cur, firstOpt.value];
          void this.applyPrefsChange(focusedRow.id, next);
        }
      }
      return;
    }

    if (key.name === "backspace") {
      if (state.cursor > 0 && state.query.length > 0) {
        state.query = state.query.slice(0, state.cursor - 1) + state.query.slice(state.cursor);
        state.cursor -= 1;
        state.focus = null;
        this.scheduleRender();
      }
      return;
    }

    if (key.text && !key.ctrl && !key.alt && !key.meta) {
      state.query =
        state.query.slice(0, state.cursor) + key.text + state.query.slice(state.cursor);
      state.cursor += key.text.length;
      state.focus = null;
      this.scheduleRender();
    }
  }

  private closeModalPicker(state: ModalPickerState): void {
    this.overlay = state.returnPrefs ? { type: "prefs", state: state.returnPrefs } : { type: "none" };
    this.syncFocus();
    this.scheduleRender();
  }

  private handleModalPickerKey(state: ModalPickerState, key: KeyEvent): void {
    if (state.browser) {
      state.browser.syncQuery();
      if (state.confirm && key.name !== "escape" && key.name !== "enter") return;
      if (!state.confirm && state.browser.move(key)) {
        this.scheduleRender();
        return;
      }
      if (key.name === "delete") {
        this.confirmSessionDelete(state);
        return;
      }
    }
    const matched = state.browser ? [] : matchPickerItems(state);

    if (key.name === "escape") {
      if (state.confirm) {
        state.confirm = undefined;
        this.scheduleRender();
        return;
      }
      this.closeModalPicker(state);
      return;
    }

    if (
      state.kind === "model" &&
      state.level &&
      !(state.selectedId && isOrchestratorModelId(state.selectedId)) &&
      (key.name === "left" || key.name === "right")
    ) {
      const steps = state.level.steps;
      if (steps.length > 0) {
        const curIdx = Math.max(0, steps.findIndex((s) => s.id === state.level!.value));
        const delta = key.name === "right" ? 1 : -1;
        const nextStep = steps[(curIdx + delta + steps.length) % steps.length]!;
        state.level.value = nextStep.id;
        void this.selectEffort(nextStep.id).catch((e) =>
          this.addNotice("error", this.t("notice.effortSwitchFailed"), String(e)),
        );
        this.scheduleRender();
      }
      return;
    }

    if (key.name === "tab") {
      if (state.kind === "sessions") {
        void this.openResumePicker(!state.allFolders);
        return;
      }
      if (state.tabs && state.tabs.length > 1) {
        const curIdx = Math.max(0, state.tabs.findIndex((t) => t.id === state.tab));
        const delta = key.shift ? -1 : 1;
        state.tab = state.tabs[(curIdx + delta + state.tabs.length) % state.tabs.length]!.id;
        this.scheduleRender();
        return;
      }
      if (state.scopes && state.scopes.length > 1) {
        const curIdx = Math.max(0, state.scopes.findIndex((s) => s.id === (state.scope ?? "all")));
        const delta = key.shift ? -1 : 1;
        state.scope = state.scopes[(curIdx + delta + state.scopes.length) % state.scopes.length]!.id;
        const nextFiltered = filterPickerItems(state);
        if (!nextFiltered.some((it) => it.id === state.selectedId)) {
          state.selectedId = nextFiltered[0]?.id ?? null;
        }
        if (state.kind === "skills" && state.selectedId) {
          this.ensureSkillPreviewLoaded(state.selectedId);
        }
        this.scheduleRender();
        return;
      }
    }

    if (
      key.name === "up" ||
      key.name === "down" ||
      key.name === "pageup" ||
      key.name === "pagedown" ||
      (key.ctrl && (key.name === "n" || key.name === "p"))
    ) {
      if (matched.length === 0) return;
      const curIdx = Math.max(
        0,
        matched.findIndex((m) => m.item.id === state.selectedId),
      );
      if (key.name === "pageup" || key.name === "pagedown") {
        const step = key.name === "pagedown" ? 8 : -8;
        const nextIdx = Math.max(0, Math.min(matched.length - 1, curIdx + step));
        state.selectedId = matched[nextIdx]!.item.id;
      } else {
        const delta = key.name === "down" || (key.ctrl && key.name === "n") ? 1 : -1;
        state.selectedId = matched[(curIdx + delta + matched.length) % matched.length]!.item.id;
      }
      if (state.kind === "skills" && state.selectedId) {
        this.ensureSkillPreviewLoaded(state.selectedId);
      }
      this.scheduleRender();
      return;
    }

    if (key.name === "enter") {
      if (state.confirm && state.kind === "sessions") {
        void this.deletePickedSession(state);
        return;
      }
      const targetId = state.browser ? state.selectedId
        : matched.find(m => m.item.id === state.selectedId)?.item.id ?? matched[0]?.item.id;
      if (targetId) this.activateModalPickerItem(state, targetId);
      return;
    }

    if (key.name === "backspace") {
      if (state.query.length > 0) {
        state.query = state.query.slice(0, -1);
        this.scheduleRender();
      }
      return;
    }

    if (key.text && !key.ctrl && !key.alt && !key.meta) {
      state.query += key.text;
      this.scheduleRender();
    }
  }

  private activateModalPickerItem(state: ModalPickerState, itemId: string): void {
    const kind = state.kind;

    if (kind === "omp-model") {
      if (!state.items.some(item => item.id === itemId)) return;
      this.updateOmpPrefs(itemId === "clear"
        ? { ompPredictionModel: "", ompPrediction: false }
        : { ompPredictionModel: itemId });
    }
    this.closeModalPicker(state);

    if (kind === "blocks" || kind === "links") {
      const block = state.items.find(it => it.id === itemId)?.value;
      if (block) {
        this.tsp.copyToClipboard(block);
        this.showToast("success", this.t("toast.copiedMessage"));
      }
    } else if (kind === "model") {
      void this.selectModel(itemId).catch((e) =>
        this.addNotice("error", this.t("notice.switchModelFailed"), String(e)),
      );
    } else if (kind === "mode") {
      void this.selectMode(itemId).catch((e) =>
        this.addNotice("error", this.t("notice.switchModeFailed"), String(e)),
      );
    } else if (kind === "effort") {
      void this.selectEffort(itemId).catch((e) =>
        this.addNotice("error", this.t("notice.switchEffortFailed"), String(e)),
      );
    } else if (kind === "language") {
      void this.selectLanguage(normalizeLanguagePreference(itemId));
    } else if (kind === "config-option" && state.configId && this.sessionId) {
      const modeOpt = this.getModeConfigOption();
      const isModeOpt = modeOpt ? state.configId === modeOpt.id : /^mode$/i.test(state.configId);
      if (isModeOpt) {
        void this.selectMode(itemId).catch((e) =>
          this.addNotice("error", this.t("notice.switchModeFailed"), String(e)),
        );
        return;
      }
      void this.acp
        .setConfigOption(this.sessionId, state.configId, itemId)
        .then((res) => {
          if (res.configOptions) this.configOptions = res.configOptions;
          if (state.configId === "model" || state.configId === "thought_level") {
            this.persistDefaultModelToAgySettings();
          }
          this.scheduleRender();
        })
        .catch((err) => {
          this.addNotice("error", this.t("notice.updateOptionFailed"), String(err));
          this.scheduleRender();
        });
    } else if (kind === "sessions") {
      void this.resumeSession(itemId);
    } else if (kind === "skills") {
      const prefix = `/${itemId} `;
      this.recordCommandUsage(itemId);
      if (this.editor.text.trim().length === 0) {
        this.editor.setText(prefix, prefix.length);
      } else {
        const needsSpace =
          this.editor.cursor > 0 && !/\s/.test(this.editor.text[this.editor.cursor - 1]!);
        this.editor.insert(needsSpace ? ` ${prefix}` : prefix);
      }
      this.completionDismissedAtText = null;
      this.syncFocus();
      this.scheduleRender();
    } else if (kind === "orchestrator-menu") {
      if (itemId === "orch:planner") {
        this.openOrchestratorRolePicker("planner");
      } else if (itemId === "orch:executor") {
        this.openOrchestratorRolePicker("executor");
      } else if (itemId === "orch:preset") {
        this.openOrchestratorPresetPicker();
      } else if (itemId.startsWith("orch:switch:")) {
        const modelId = itemId.slice("orch:switch:".length);
        void this.selectModel(modelId, true).catch((e) =>
          this.addNotice("error", this.t("notice.switchOrchModelFailed"), String(e)),
        );
      } else if (itemId === "orch:reload") {
        void this.reloadOrchestratorSession();
      } else if (itemId === "orch:settings") {
        this.openConfigPicker();
      }
    } else if (kind === "orchestrator-planner") {
      void this.updateOrchestratorPair({ planner: itemId });
    } else if (kind === "orchestrator-executor") {
      void this.updateOrchestratorPair({ executor: itemId });
    } else if (kind === "orchestrator-preset") {
      const preset = ORCHESTRATOR_PRESETS.find((p) => p.id === itemId);
      if (preset) {
        void this.updateOrchestratorPair(
          { planner: preset.planner, executor: preset.executor },
          preset.orchestratorModelId,
        );
      }
    }
  }

  private handleTspEvent(ev: TspEvent): void {
    if ((ev.ev === "gone" && ev.ids?.includes(this.tsp.getSurfaceId())) || (ev.ev === "error" && ev.msg === `unknown surface ${ev.sf}`)) {
      this.syncFocus();
      return;
    }
    const bridgedLocale = extractHostLocaleFromTspEvent(ev);
    if (bridgedLocale) {
      this.applyRuntimeHostLocale(bridgedLocale, true);
      return;
    }

    if (this.splashActive) {
      if (ev.ev === "action" && ev.act === "skip") {
        this.dismissSplash(true);
        return;
      }
      if (ev.ev === "motion" && ev.reduce === true) {
        this.dismissSplash(true);
        return;
      }
      if (ev.ev === "features" || ev.ev === "theme" || ev.ev === "motion") {
        this.scheduleRender();
        return;
      }
      if (ev.ev === "send" && typeof ev.text === "string") {
        this.dismissSplash(true);
      } else {
        return;
      }
    }

    if (ev.ev === "features" || ev.ev === "theme" || ev.ev === "motion") {
      if (ev.ev === "features" && !this.tsp.hasFeature("tray")) {
        this.fleet.peek = undefined;
        if (this.overlay.type === "tape") this.openAgents(undefined, true);
      }
      this.scheduleRender();
      return;
    }

    if (this.overlay.type === "ask" && !this.pendingPermission && !this.pendingSecretPaste) {
      this.handleAskInput(this.overlay.state, ev);
      return;
    }

    // 1. Native editing events on the composer draft
    if (
      ev.ev === "focus" &&
      ev.id === DRAFT_EDITOR_ID &&
      this.overlay.type === "none" &&
      !this.pendingSecretPaste &&
      (!this.pendingPermission || this.settings.permissionStyle === "dock")
    ) {
      this.tsp.focus(DRAFT_EDITOR_ID);
      this.desiredFocusSynced = DRAFT_EDITOR_ID;
      void this.refreshGitSummary(false, GIT_EVENT_MIN_INTERVAL_MS);
      return;
    }

    if (
      ev.ev === "edit" &&
      ev.id === DRAFT_EDITOR_ID &&
      typeof ev.from === "number" &&
      typeof ev.to === "number" &&
      typeof ev.text === "string" &&
      typeof ev.cursor === "number" &&
      typeof ev.len === "number"
    ) {
      const wasEmpty = this.editor.text.trim().length === 0;
      if (this.editor.applyNativeEdit(ev.from, ev.to, ev.text, ev.cursor, ev.len)) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.completionDismissedAtText = null;
        if (
          wasEmpty &&
          this.editor.text.trim().length > 0 &&
          this.pendingPermission &&
          this.settings.permissionStyle === "dock"
        ) {
          this.pendingPermission.navigated = false;
        }
        this.scheduleRender();
      }
      return;
    }

    if (ev.ev === "undo" && ev.id === DRAFT_EDITOR_ID) {
      if (this.editor.undo()) {
        this.pastedTexts = pruneUnusedPastes(this.editor.text, this.pastedTexts);
        this.scheduleRender();
      }
      return;
    }

    if (ev.ev === "send" && (ev.id === PLAN_PATH || ev.id === REVIEW_INPUT)) return;

    // 2. Native `send` event (from Agents widget, Carly, or Send selection to agent)
    if (ev.ev === "send" && typeof ev.text === "string") {
      const trimmed = ev.text.trim();
      if (trimmed) {
        this.editor.recordHistory(trimmed);
        void this.submitPromptText(trimmed);
      }
      return;
    }

    if (ev.ev === "action" && ev.act?.startsWith("model-level=") && this.overlay.type === "picker" && this.overlay.state.kind === "model") {
      const level = this.overlay.state.level;
      const value = ev.act.slice("model-level=".length);
      if (level?.steps.some(step => step.id === value)) {
        level.value = value;
        void this.selectEffort(value).catch(e => this.addNotice("error", this.t("notice.effortSwitchFailed"), String(e)));
        this.scheduleRender();
      }
      return;
    }

    // 3. Caret completion list / OMP scope-bar pointer events
    if (ev.id === COMPLETE_LIST_ID || ev.id === "layer.complete") {
      const comp = this.getActiveCompletion();
      if (!comp) return;
      const rawItem = typeof ev.item === "string" ? ev.item : "";
      const itemId = rawItem.startsWith(COMPLETE_ITEM_PREFIX)
        ? rawItem.slice(COMPLETE_ITEM_PREFIX.length)
        : rawItem;
      if (comp.trigger.kind === "file" && (ev.ev === "select" || ev.ev === "activate") && itemId) {
        if (comp.items.some((item) => item.id === itemId)) this.acceptCompletion(comp, itemId);
      } else if (ev.ev === "select" && itemId) {
        this.completionSelectedId = itemId;
        this.scheduleRender();
      } else if (ev.ev === "activate" && itemId) {
        this.acceptCompletion(comp, itemId, true);
      } else if (ev.ev === "action") {
        if (ev.act === "scope" && typeof ev.value === "string") {
          this.completionScope = ev.value === this.completionScope ? "all" : ev.value;
          this.completionSelectedId = null;
          this.scheduleRender();
        } else if (ev.act === "close" || ev.act === "escape") {
          this.completionDismissedAtText = this.editor.text;
          this.completionSelectedId = null;
          this.scheduleRender();
        }
      }
      return;
    }

    // 3a. Toast dismiss (must run before generic overlay dismiss)
    if (ev.ev === "dismiss" && typeof ev.id === "string" && ev.id.startsWith("main.toast.")) {
      if (this.toastTimer) {
        clearTimeout(this.toastTimer);
        this.toastTimer = null;
      }
      this.toast = null;
      this.scheduleRender();
      return;
    }

    // 3b. Light-dismiss overlays (e.g. Help / Context / Composer-anchored sheets)
    if (ev.ev === "dismiss" && this.overlay.type !== "none") {
      if (this.overlay.type === "picker") return this.closeModalPicker(this.overlay.state);
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }

    // 3c. Native Prefs Settings pointer & search input events
    if (this.overlay.type === "prefs" && ev.id === PREFS_NODE_ID) {
      this.handlePrefsEvent(this.overlay.state, ev);
      return;
    }

    if (this.overlay.type === "prefs" && ev.id === PREFS_SEARCH_INPUT_ID) {
      const state = this.overlay.state;
      if (ev.ev === "focus") {
        if (!state.editing) {
          this.tsp.focus(PREFS_SEARCH_INPUT_ID);
          this.desiredFocusSynced = PREFS_SEARCH_INPUT_ID;
        }
      } else if (
        ev.ev === "edit" &&
        !state.editing &&
        typeof ev.from === "number" &&
        typeof ev.to === "number" &&
        typeof ev.text === "string" &&
        typeof ev.cursor === "number" &&
        typeof ev.len === "number" &&
        ev.len === state.query.length
      ) {
        const from = Math.max(0, Math.min(state.query.length, ev.from));
        const to = Math.max(from, Math.min(state.query.length, ev.to));
        const insert = ev.text.replace(/[\r\n]+/g, " ");
        const nextQuery = state.query.slice(0, from) + insert + state.query.slice(to);
        state.query = nextQuery;
        state.cursor = Math.max(0, Math.min(nextQuery.length, ev.cursor));
        state.focus = null;
        this.scheduleRender();
      } else if (ev.ev === "undo") {
        // Single-line prefs search input ignores undo frames
      }
      return;
    }

    // 4. Modal picker pointer events
    if (this.overlay.type === "picker" && this.overlay.state.browser?.inGraph && !this.overlay.state.confirm) {
      const state = this.overlay.state;
      const result = state.browser!.graphEvent(ev);
      if (result) {
        if (result === "resume" && state.selectedId) this.activateModalPickerItem(state, state.selectedId);
        else this.scheduleRender();
        return;
      }
    }
    if (this.overlay.type === "picker" && ev.id === pickerNodeId(this.overlay.state.kind)) {
      const state = this.overlay.state;
      if (state.browser) {
        const browser = state.browser;
        browser.syncQuery();
        if (state.confirm && !(ev.ev === "action" && ["cancel", "confirm-delete", "close", "escape"].includes(ev.act ?? ""))) return;
        if (ev.ev === "range" && typeof ev.from === "number" && typeof ev.to === "number") {
          browser.range(ev.from, ev.to);
          this.scheduleRender();
          return;
        }
        if ((ev.ev === "select" || ev.ev === "activate") && (!ev.item || !browser.select(ev.item))) return;
        if (!state.confirm && ev.ev === "action" && (ev.act === "family" || (browser.inGraph && ev.act === "escape"))) {
          browser.toggleGraph();
          this.scheduleRender();
          return;
        }
      }
      if (ev.ev === "select" && typeof ev.item === "string") {
        state.selectedId = ev.item;
        if (state.kind === "skills") {
          this.ensureSkillPreviewLoaded(ev.item);
        }
        this.scheduleRender();
      } else if (ev.ev === "activate" && typeof ev.item === "string") {
        this.activateModalPickerItem(state, ev.item);
      } else if (ev.ev === "action") {
        if (ev.act === "close" || ev.act === "escape") {
          this.closeModalPicker(state);
        } else if (ev.act === "clear") {
          state.query = "";
          this.scheduleRender();
        } else if (ev.act === "use" && state.kind === "omp-model") {
          const matched = matchPickerItems(state);
          const target = matched.find(m => m.item.id === state.selectedId) ?? matched[0];
          if (target) this.activateModalPickerItem(state, target.item.id);
        } else if (ev.act === "use" && state.selectedId) {
          this.activateModalPickerItem(state, state.selectedId);
        } else if (ev.act === "tab" && state.kind === "sessions" && typeof ev.value === "string") {
          void this.openResumePicker(ev.value === "all");
        } else if (ev.act === "scope") {
          if (state.kind === "sessions") {
            void this.openResumePicker(!state.allFolders);
          } else if (typeof ev.value === "string") {
            state.scope = ev.value === state.scope ? "all" : ev.value;
            const filtered = filterPickerItems(state);
            if (!filtered.some((it) => it.id === state.selectedId)) {
              state.selectedId = filtered[0]?.id ?? null;
            }
            if (state.kind === "skills" && state.selectedId) {
              this.ensureSkillPreviewLoaded(state.selectedId);
            }
            this.scheduleRender();
          }
        } else if (ev.act === "delete" && state.kind === "sessions") {
          this.confirmSessionDelete(state);
        } else if (ev.act === "confirm-delete" && state.kind === "sessions") {
          void this.deletePickedSession(state);
        } else if (ev.act === "cancel" && state.confirm) {
          state.confirm = undefined;
          this.scheduleRender();
        } else if (ev.act === "level" && state.kind === "model" && typeof ev.value === "string") {
          if (state.level) state.level.value = ev.value;
          void this.selectEffort(ev.value).catch((e) =>
            this.addNotice("error", this.t("notice.effortSwitchFailed"), String(e)),
          );
          this.scheduleRender();
        }
      }
      return;
    }

    if (this.overlay.type === "usage" && ev.ev === "resize") {
      this.scheduleRender();
      return;
    }
    if (ev.ev === "toggle" && ev.id === "layer.usage.body.tools" && typeof ev.collapsed === "boolean") {
      this.toggleUsageTools(!ev.collapsed);
      return;
    }

    // 4b. Usage dashboard tabs
    if (
      this.overlay.type === "usage" &&
      ev.id === "layer.usage.body.tabs" &&
      (ev.ev === "select" || ev.ev === "activate") &&
      (ev.item === "overview" || ev.item === "details")
    ) {
      this.selectUsageTab(ev.item);
      return;
    }

    // 4b2. Plan Review events (`doc` edits/comments, TOC, menu, actions)
    if (this.overlay.type === "plan-review" && !this.pendingPermission && !this.pendingSecretPaste) {
      if (this.handlePlanReviewEvent(this.overlay.state, ev)) {
        return;
      }
    }

    if (!this.pendingPermission && !this.pendingSecretPaste) {
      if (ev.ev === "action" && ev.act && /^(?:agents\.open|tray\.|agent\.|fleet\.)/.test(ev.act)) {
        this.handleFleetAction(ev.act, ev.value);
        return;
      }
      if (this.overlay.type === "agents") {
        const action = agentHubEvent(this.overlay.state, fleetIndex(this.subagents?.all)?.display ?? [], ev);
        if (action) this.handleFleetAction(action);
        else this.scheduleRender();
        return;
      }
    }

    if (!this.pendingPermission && !this.pendingSecretPaste) {
      if (this.overlay.type === "jobs") {
        this.applyJobsAction(jobsEvent(this.overlay.state, ev));
        return;
      }
      if (this.overlay.type === "none" && ev.ev === "action" && (ev.act === "jobs.open" || ev.act?.startsWith("jobs.open="))) {
        this.openJobs(ev.act === "jobs.open" ? (typeof ev.value === "string" ? ev.value : undefined) : ev.act.slice(10));
        return;
      }
    }

    // 4b3. Log viewer events (`picker` search, tabs, selection, copy/clear/refresh)
    if (this.overlay.type === "log-viewer") {
      if (this.handleLogViewerEvent(this.overlay.state, ev)) {
        return;
      }
    }

    // 4b3b. MCP viewer events (`picker` search, tabs, selection, toggle/reload/trust)
    if (this.overlay.type === "mcp-viewer") {
      if (this.handleMcpViewerEvent(this.overlay.state, this.overlay.snapshot, ev)) {
        return;
      }
    }

    // 4b4. Git app events (`tabs`, `list`, `input`/`editor` native edit, git-* actions)
    if (this.overlay.type === "git-app" && !this.pendingPermission && !this.pendingSecretPaste) {
      if (this.handleGitAppEvent(this.overlay.state, ev)) {
        return;
      }
    }

    // 4c. Secret paste prompt pointer events
    if (this.pendingSecretPaste) {
      if (ev.id === "dock.dialog.secret.options" && typeof ev.item === "string") {
        const rawOpt = ev.item.startsWith("dock.dialog.secret.options.")
          ? ev.item.slice("dock.dialog.secret.options.".length)
          : ev.item;
        if (rawOpt === "redact" || rawOpt === "plain" || rawOpt === "cancel") {
          if (ev.ev === "select") {
            this.pendingSecretPaste.selected = rawOpt;
            this.scheduleRender();
          } else if (ev.ev === "activate") {
            this.resolveSecretPaste(rawOpt);
          }
          return;
        }
      }
      if (ev.ev === "action") {
        if (ev.act === "secret-redact") {
          this.resolveSecretPaste("redact");
          return;
        }
        if (ev.act === "secret-plain") {
          this.resolveSecretPaste("plain");
          return;
        }
        if (ev.act === "secret-cancel") {
          this.resolveSecretPaste("cancel");
          return;
        }
      }
    }

    // 4d. Dock rising approval choices list (`omp.approval.choices`)
    if (
      this.pendingPermission &&
      this.settings.permissionStyle === "dock" &&
      ev.id === "dock.approval.choices" &&
      typeof ev.item === "string"
    ) {
      const optId = ev.item.startsWith("dock.approval.choices.")
        ? ev.item.slice("dock.approval.choices.".length)
        : ev.item;
      if (ev.ev === "select" && optId) {
        this.pendingPermission.selectedOptionId = optId;
        this.pendingPermission.navigated = true;
        this.scheduleRender();
        return;
      }
      if (ev.ev === "activate" && optId && this.isPermissionArmed()) {
        this.resolvePermission("option", optId);
        return;
      }
    }

    // 5. Inline tool approval actions (`status: "ask"`, `confirm: "card" | "scopes"`)
    if (
      this.pendingPermission &&
      ev.ev === "action" &&
      ev.id === this.pendingPermission.nodeId
    ) {
      if (ev.act === "deny") {
        this.resolvePermission("deny");
        return;
      }
      if (!this.isPermissionArmed()) return;
      if (ev.act === "allow") {
        const optId = typeof ev.value === "string" && ev.value ? ev.value : undefined;
        this.resolvePermission("option", optId);
        return;
      }
      if (ev.act === "always") {
        const alwaysOpt = this.pendingPermission.options.find((o) => o.kind === "allow_always");
        this.resolvePermission("option", alwaysOpt?.optionId);
        return;
      }
    }

    // 5b. Dock & modal permission approval actions (`perm-deny`, `perm-opt:<optionId>`)
    if (ev.ev === "action" && this.pendingPermission) {
      if (
        ev.act === "perm-deny" ||
        ev.act === "close" ||
        ev.id === "layer.permission.foot.deny" ||
        ev.id === "dock.approval.deny"
      ) {
        this.resolvePermission("deny");
        return;
      }
      if (
        typeof ev.act === "string" &&
        (ev.act.startsWith("perm-opt:") || ev.act.startsWith("perm-opt="))
      ) {
        if (this.isPermissionArmed()) {
          this.resolvePermission("option", ev.act.slice(9));
        }
        return;
      }
      if (ev.act === "perm-opt" && typeof ev.value === "string") {
        if (this.isPermissionArmed()) {
          this.resolvePermission("option", ev.value);
        }
        return;
      }
    }

    // 5c. Native effort selector (`effort` kind change event)
    if (
      ev.ev === "change" &&
      (ev.id === "dock.composer.bar.effort.glyph" || ev.id === "dock.composer.bar.model.effort") &&
      typeof ev.value === "string"
    ) {
      const bar = this.getEffortBarData();
      if (bar) {
        const wanted = normalizeEffortLevel(ev.value);
        const match =
          bar.steps.find((s) => s.id === ev.value) ??
          bar.steps.find(
            (s) =>
              normalizeEffortLevel(s.id) === wanted ||
              normalizeEffortLevel(s.label) === wanted,
          );
        if (match) {
          void this.selectEffort(match.id).catch((e) =>
            this.addNotice("error", "Effort switch failed", String(e)),
          );
        }
      }
      return;
    }

    // 5d. In-place paste preview (`doc` editor), native paste chip edits, and image annotation
    if (
      ev.ev === "change" &&
      ev.id === "layer.chipPreview.body" &&
      typeof ev.text === "string" &&
      this.overlay.type === "paste-preview"
    ) {
      this.updatePastedTextContent(this.overlay.data.paste.n, ev.text);
      return;
    }
    if (
      ev.ev === "change" &&
      ev.id === "layer.chipPreview.body" &&
      this.overlay.type === "image-preview" &&
      isTspPicture(ev.value)
    ) {
      this.applyAnnotatedImage(this.overlay.data.image.id, ev.value);
      return;
    }
    if (
      ev.ev === "change" &&
      typeof ev.id === "string" &&
      ev.id.startsWith("dock.composer.chips.paste:") &&
      typeof ev.value === "string"
    ) {
      const pasteNum = Number.parseInt(ev.id.slice("dock.composer.chips.paste:".length), 10);
      if (Number.isFinite(pasteNum)) {
        this.updatePastedTextContent(pasteNum, ev.value);
      }
      return;
    }

    if (this.overlay.type === "none" && this.sideTurns?.history && !this.pendingPermission && !this.pendingSecretPaste &&
        ev.id === "main.side.history.records" && (ev.ev === "select" || ev.ev === "activate") && ev.item) {
      if (this.sideTurns.pick(Number(ev.item)) && ev.ev === "activate") {
        this.handleSideCommand(this.sideTurns.history, `focus ${ev.item}`);
      }
      return;
    }

    // 6. Generic button / chip / message actions
    if (ev.ev === "action") {
      if (ev.act?.startsWith("btw.") || ev.act?.startsWith("tan.")) {
        const side = sideAction(ev.act, ev.value);
        if (side && !this.pendingPermission && !this.pendingSecretPaste && this.overlay.type === "none" &&
          this.sideTurns?.threads.get(side.id)?.kind === side.kind &&
          (side.arg !== "exit" || this.sideTurns.focused === side.id || this.sideTurns.history === side.kind)) {
          this.handleSideCommand(side.kind, side.arg);
        }
        return;
      }
      if (ev.act?.startsWith("job.output=") && ev.id) {
        const id = ev.id.match(/^main\.tool:(.+)\.tiles\./)?.[1];
        const tool = id && this.toolsByCallId.get(id);
        if (tool) {
          toggleJobOutput(tool, ev.act.slice(11));
          this.scheduleRender();
        }
        return;
      }
      if (ev.act === "shell-viz" && typeof ev.value === "string") {
        const id = ev.id?.match(/^main\.tool:(.+)\.run\.input$/)?.[1];
        const tool = id && this.toolsByCallId.get(id);
        if (tool && applyShellAction(tool, ev.value)) this.scheduleRender();
        return;
      }
      if (ev.act?.startsWith("pick-block=") && this.overlay.type === "none" && !this.pendingPermission && !this.pendingSecretPaste) {
        this.openReplyPicker("blocks", ev.act.slice("pick-block=".length));
        return;
      }
      if (ev.act === "restart-agent") {
        void this.restartAgent();
        return;
      }
      if (ev.act === "restart-request") {
        this.restartRequest();
        return;
      }
      if (ev.act === "copy-request" && this.request) {
        this.tsp.copyToClipboard(requestReport(this.request, Date.now(), this.getLocale(), this.settings.showUsage));
        this.showToast("success", this.t("toast.copiedMessage"));
        return;
      }
      if (ev.act?.startsWith("retry-turn=")) {
        this.retryPrompt(ev.act.slice("retry-turn=".length));
        return;
      }
      if (ev.act?.startsWith("copy-error=")) {
        const id = ev.act.slice("copy-error=".length);
        const item = this.items.find(it => (it.kind === "turn" || it.kind === "reply") && it.turn?.promptId === id);
        if ((item?.kind === "turn" || item?.kind === "reply") && item.turn) {
          this.tsp.copyToClipboard(item.turn.error ?? this.t(`turn.${item.turn.reason}`));
          this.showToast("success", this.t("toast.copiedMessage"));
        }
        return;
      }
      if (
        ev.act === "remove" &&
        typeof ev.id === "string" &&
        ev.id.startsWith("dock.composer.chips.img:")
      ) {
        const imgId = ev.id.slice("dock.composer.chips.img:".length);
        this.attachedImages = this.attachedImages.filter((im) => im.id !== imgId);
        if (this.overlay.type === "image-preview" && this.overlay.data.image.id === imgId) {
          this.overlay = { type: "none" };
          this.syncFocus();
        }
        this.scheduleRender();
        return;
      }
      if (
        (ev.act === "preview-image" &&
          typeof ev.id === "string" &&
          ev.id.startsWith("dock.composer.chips.img:")) ||
        (typeof ev.act === "string" && ev.act.startsWith("preview-image="))
      ) {
        const imgId = ev.act.startsWith("preview-image=")
          ? ev.act.slice("preview-image=".length)
          : ev.id!.slice("dock.composer.chips.img:".length);
        if (this.overlay.type === "image-preview" && this.overlay.data.image.id === imgId) {
          this.overlay = { type: "none" };
        } else {
          const targetImg = this.attachedImages.find((im) => im.id === imgId);
          if (targetImg) {
            this.overlay = {
              type: "image-preview",
              data: {
                image: targetImg,
                supportsAnnotate: this.tsp.hasFeature("annotate"),
                supportsButtonKind: this.tsp.hasKind("button"),
                supportsButtonsKind: this.tsp.hasKind("buttons"),
              },
            };
          }
        }
        this.syncFocus();
        this.scheduleRender();
        return;
      }
      if (
        ev.act === "remove-image" ||
        (typeof ev.act === "string" && ev.act.startsWith("remove-image="))
      ) {
        const imgId =
          typeof ev.value === "string"
            ? ev.value
            : typeof ev.act === "string" && ev.act.includes("=")
              ? ev.act.slice(ev.act.indexOf("=") + 1)
              : "";
        if (imgId) {
          this.attachedImages = this.attachedImages.filter((im) => im.id !== imgId);
          if (this.overlay.type === "image-preview" && this.overlay.data.image.id === imgId) {
            this.overlay = { type: "none" };
            this.syncFocus();
          }
          this.scheduleRender();
        }
        return;
      }
      if (
        ev.act === "preview-paste" ||
        (typeof ev.act === "string" && ev.act.startsWith("preview-paste="))
      ) {
        const rawN =
          typeof ev.value === "string" || typeof ev.value === "number"
            ? String(ev.value)
            : typeof ev.act === "string" && ev.act.includes("=")
              ? ev.act.slice(ev.act.indexOf("=") + 1)
              : "";
        const pasteNum = Number.parseInt(rawN, 10);
        if (Number.isFinite(pasteNum)) {
          if (this.overlay.type === "paste-preview" && this.overlay.data.paste.n === pasteNum) {
            this.overlay = { type: "none" };
          } else {
            const target = this.pastedTexts.find((p) => p.n === pasteNum);
            if (target) {
              this.overlay = {
                type: "paste-preview",
                data: {
                  paste: target,
                  supportsDocKind: this.tsp.hasKind("doc"),
                  supportsButtonKind: this.tsp.hasKind("button"),
                  supportsButtonsKind: this.tsp.hasKind("buttons"),
                },
              };
            }
          }
          this.syncFocus();
          this.scheduleRender();
        }
        return;
      }
      if (
        ev.act === "remove-paste" ||
        (typeof ev.act === "string" && ev.act.startsWith("remove-paste="))
      ) {
        const rawN =
          typeof ev.value === "string" || typeof ev.value === "number"
            ? String(ev.value)
            : typeof ev.act === "string" && ev.act.includes("=")
              ? ev.act.slice(ev.act.indexOf("=") + 1)
              : "";
        const pasteNum = Number.parseInt(rawN, 10);
        if (Number.isFinite(pasteNum)) {
          const target = this.pastedTexts.find((p) => p.n === pasteNum);
          this.pastedTexts = this.pastedTexts.filter((p) => p.n !== pasteNum);
          if (target && this.editor.text.includes(target.token)) {
            const nextText = this.editor.text.split(target.token).join("");
            this.editor.setText(nextText, Math.min(this.editor.cursor, nextText.length));
          }
          if (this.overlay.type === "paste-preview" && this.overlay.data.paste.n === pasteNum) {
            this.overlay = { type: "none" };
            this.syncFocus();
          }
          this.scheduleRender();
        }
        return;
      }

      const resolvePromptActionMsgId = (): string | undefined => {
        if (typeof ev.id === "string") {
          const m = /^main\.([^.]+)\.tools\.(?:copy|edit)$/.exec(ev.id);
          if (m?.[1]) return m[1];
        }
        if (typeof ev.act === "string") {
          const eq = ev.act.indexOf("=");
          if (eq !== -1) return ev.act.slice(eq + 1);
        }
        return typeof ev.value === "string" ? ev.value : undefined;
      };

      if (
        ev.act === "copy" &&
        typeof ev.id === "string" &&
        (ev.id.startsWith("main.tool:") || ev.id.startsWith("main.draft:"))
      ) {
        for (const tool of this.toolsByCallId.values()) {
          if (toolNodeId(tool) !== ev.id) continue;
          const copied = extractToolCopyText(tool, this.getLocale());
          if (copied) {
            this.tsp.copyToClipboard(copied);
            this.showToast("success", this.t("toast.copiedTool"));
          }
          break;
        }
        return;
      }

      if (ev.act?.startsWith("review-answer=") && this.overlay.type === "none" && !this.pendingPermission && !this.pendingSecretPaste) {
        const id = ev.act.slice("review-answer=".length);
        const item = this.items.find(it => it.id === id);
        if (item?.kind === "reply" && !item.live && item.text) {
          this.overlay = { type: "git-app", state: createTextReview(item.text, this.t("transcript.review")) };
          this.syncFocus();
        }
        return;
      }
      if (ev.act?.startsWith("copy-answer=") || ev.act?.startsWith("copy-turn=")) {
        this.copyReply(ev.act.slice(ev.act.indexOf("=") + 1), ev.act.startsWith("copy-turn="));
        return;
      }
      if (
        ev.act === "copy-message" ||
        (typeof ev.act === "string" && ev.act.startsWith("copy-message="))
      ) {
        const msgId = resolvePromptActionMsgId();
        const found = msgId
          ? this.items.find((it) => it.id === msgId && it.kind === "prompt")
          : undefined;
        if (found && found.kind === "prompt") {
          const text = found.pastedTexts ? expandPasteTokens(found.text, found.pastedTexts) : found.text;
          const attachments = found.images?.map((img) => img.path ?? img.name).join("\n");
          this.tsp.copyToClipboard(attachments ? (text ? `${text}\n${attachments}` : attachments) : text);
          this.showToast("success", this.t("toast.copiedMessage"));
        }
        return;
      }
      if (
        ev.act === "edit-message" ||
        (typeof ev.act === "string" && ev.act.startsWith("edit-message="))
      ) {
        const msgId = resolvePromptActionMsgId();
        const found = msgId
          ? this.items.find((it) => it.id === msgId && it.kind === "prompt")
          : undefined;
        if (found && found.kind === "prompt") {
          this.prefillPrompt(found);
        }
        return;
      }

      if (typeof ev.act === "string" && ev.act.startsWith("edit-queued:")) {
        const idx = Number.parseInt(ev.act.slice("edit-queued:".length), 10);
        if (Number.isInteger(idx)) {
          this.dequeueMessageAt(idx);
        }
        return;
      }

      switch (ev.act) {
        case "open-model":
          this.openModelPicker();
          break;
        case "open-orchestrator":
          this.openOrchestratorMenu();
          break;
        case "open-skills":
          this.openSkillsPicker();
          break;
        case "open-mode":
          this.openModePicker();
          break;
        case "open-effort":
          this.openEffortPicker();
          break;
        case "cycle-effort":
          this.cycleEffort();
          break;
        case "open-resume":
          void this.openResumePicker(false);
          break;
        case "open-settings":
          this.openConfigPicker();
          break;
        case "open-usage":
          this.openUsagePanel(true);
          break;
        case "open-git":
          this.openGitApp();
          break;
        case "open-session":
          this.openSessionInfoPanel();
          break;
        case "session-copy-id":
          if (this.sessionId) {
            this.tsp.copyToClipboard(this.sessionId);
            this.showToast("success", this.t("toast.copiedSessionId"));
          }
          break;
        case "session-copy-cwd":
          this.tsp.copyToClipboard(this.opts.cwd);
          this.showToast("success", this.t("toast.copiedWorkspace"));
          break;
        case "session-copy-summary":
          if (this.overlay.type === "session-info") {
            this.tsp.copyToClipboard(formatSessionInfoSummary(this.overlay.data));
            this.showToast("success", this.t("toast.copiedSessionSummary"));
          }
          break;
        case "session-open-context":
          this.openContextPanel();
          break;
        case "session-open-logs":
          this.openLogViewer();
          break;
        case "refresh-usage":
          if (this.overlay.type === "usage") this.openUsagePanel(true);
          break;
        case "toggle-usage":
          if (this.overlay.type === "usage") this.selectUsageTab(this.usageTab === "overview" ? "details" : "overview");
          break;
        case "open-help":
          this.overlay = { type: "help" };
          this.syncFocus();
          this.scheduleRender();
          break;
        case "close-overlay":
        case "close":
          this.overlay = { type: "none" };
          this.syncFocus();
          this.scheduleRender();
          break;
        case "submit-draft":
          void this.submitDraft("default");
          break;
        case "cancel-turn":
          this.cancelTurn();
          break;
        case "edit-last-queued":
          this.dequeueMessageAt(this.queuedPrompts.length - 1);
          break;
      }
    }
  }

  private handleSessionInfoKey(data: SessionInfoData, key: KeyEvent): void {
    if (!key.ctrl && !key.alt && !key.meta && Object.hasOwn(usageScroll, key.name)) {
      this.tsp.scroll("layer.sessionInfo", usageScroll[key.name]!);
      return;
    }
    if (key.name === "escape") {
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }
    if (key.name === "c" && !key.ctrl && !key.alt && !key.meta) {
      this.tsp.copyToClipboard(formatSessionInfoSummary(data));
      this.showToast("success", this.t("toast.copiedSessionSummary"));
      return;
    }
    if (key.name === "l" && !key.ctrl && !key.alt && !key.meta) {
      this.openLogViewer();
      return;
    }
    if (key.name === "x" && !key.ctrl && !key.alt && !key.meta) {
      this.openContextPanel();
    }
  }

  private handlePlanReviewKey(state: PlanReviewState, key: KeyEvent): void {
    if (state.switching || this.pendingPermission || this.pendingSecretPaste) return;
    if (state.savePath && (key.ctrl || key.alt) && key.name === "v") {
      const input = state.savePath;
      void readClipboardText().then(text => {
        if (text && this.overlay.type === "plan-review" && this.overlay.state.savePath === input) this.handlePaste(text);
      });
      return;
    }
    const act = planControlKey(state, key);
    if (act) {
      this.handlePlanReviewEvent(state, { ev: "action", act });
      return;
    }
    if (state.editing) {
      return;
    }
    if (key.name === "escape") {
      if (state.approveMenuOpen) {
        state.approveMenuOpen = false;
        this.scheduleRender();
        return;
      }
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }
    const headings = parsePlanHeadings(state.text);
    if ((key.name === "up" || key.name === "down") && headings.length > 0) {
      const delta = key.name === "down" ? 1 : -1;
      const next = (state.tocCursor + delta + headings.length) % headings.length;
      state.tocCursor = next;
      state.jumpHeading = next;
      state.jumpNonce += 1;
      this.scheduleRender();
      return;
    }
    if (key.name === "c" && !key.ctrl && !key.alt && !key.meta) {
      this.tsp.copyToClipboard(state.text);
      this.showToast("success", this.t("toast.copiedPlan"));
      this.scheduleRender();
    }
  }

  private handlePlanReviewEvent(state: PlanReviewState, ev: TspEvent): boolean {
    if (state.switching || this.pendingPermission || this.pendingSecretPaste) return true;
    const handled = planControlEvent(state, ev, this.opts.cwd, this.getLocale());
    if (handled) {
      if (handled === "saved") this.showToast("success", this.t("toast.savedPlan", { path: state.sourceLabel }));
      this.syncFocus();
      this.scheduleRender();
      return true;
    }
    if (ev.id === PLAN_DOC_ID) {
      if (ev.ev === "change" && typeof ev.text === "string") {
        state.text = ev.text;
        state.statusMessage = undefined;
        this.scheduleRender();
        return true;
      }
      if (ev.ev === "comment") {
        if (applyPlanDocComment(state, ev)) {
          state.statusMessage = undefined;
          this.scheduleRender();
        }
        return true;
      }
      if (ev.ev === "uncomment" && typeof ev.comment === "string") {
        if (applyPlanDocUncomment(state, ev.comment)) {
          this.scheduleRender();
        }
        return true;
      }
      if (ev.ev === "editing" && typeof ev.on === "boolean") {
        state.editing = ev.on;
        this.scheduleRender();
        return true;
      }
    }

    if (ev.id === PLAN_TOC_ID && typeof ev.item === "string") {
      const prefix = `${PLAN_TOC_ID}.h`;
      const rawIdx = ev.item.startsWith(prefix)
        ? ev.item.slice(prefix.length)
        : ev.item.startsWith("h")
          ? ev.item.slice(1)
          : ev.item;
      const idx = Number.parseInt(rawIdx, 10);
      if (Number.isInteger(idx) && idx >= 0) {
        state.tocCursor = idx;
        state.jumpHeading = idx;
        state.jumpNonce += 1;
        this.scheduleRender();
        return true;
      }
    }

    if (ev.id === PLAN_APPROVE_MENU_ID && ev.ev === "toggle") {
      state.approveMenuOpen = Boolean(ev.open);
      this.scheduleRender();
      return true;
    }

    if (ev.ev === "action") {
      if (ev.act === "plan-approve") {
        void this.draftPlanReview(state, "approve");
        return true;
      }
      if (ev.act === "plan-refine") {
        void this.draftPlanReview(state, "refine");
        return true;
      }
      if (ev.act === "plan-copy") {
        state.approveMenuOpen = false;
        this.tsp.copyToClipboard(state.text);
        this.showToast("success", this.t("toast.copiedPlan"));
        this.scheduleRender();
        return true;
      }
      if (ev.act === "plan-close") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
        return true;
      }
    }
    return false;
  }

  private handleLogViewerKey(
    state: LogViewerState,
    entries: readonly LogEntry[],
    key: KeyEvent,
  ): void {
    if (key.name === "escape") {
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }
    const { rows } = filterLogEntries(entries, state);
    if (key.name === "tab") {
      const levels: LogLevelFilter[] = ["all", "error", "warn", "info", "debug"];
      const idx = levels.indexOf(state.levelFilter);
      state.levelFilter = levels[(idx + (key.shift ? -1 : 1) + levels.length) % levels.length]!;
      this.scheduleRender();
      return;
    }
    if (
      key.name === "up" ||
      key.name === "down" ||
      key.name === "pageup" ||
      key.name === "pagedown" ||
      (key.ctrl && (key.name === "n" || key.name === "p"))
    ) {
      if (rows.length === 0) return;
      const curIdx = Math.max(
        0,
        rows.findIndex((r) => r.itemId === state.selectedId),
      );
      if (key.name === "pageup" || key.name === "pagedown") {
        const step = key.name === "pagedown" ? 10 : -10;
        const nextIdx = Math.max(0, Math.min(rows.length - 1, curIdx + step));
        state.selectedId = rows[nextIdx]!.itemId;
      } else {
        const delta = key.name === "down" || (key.ctrl && key.name === "n") ? 1 : -1;
        state.selectedId = rows[(curIdx + delta + rows.length) % rows.length]!.itemId;
      }
      this.scheduleRender();
      return;
    }
    if (key.ctrl && key.name === "a") {
      const allIds = rows.map((r) => r.itemId);
      state.checkedIds = state.checkedIds.length === allIds.length ? [] : allIds;
      this.scheduleRender();
      return;
    }
    if (key.name === "enter") {
      this.copyLogViewerSelection(state, entries);
      return;
    }
    if (key.name === "backspace") {
      if (state.query.length > 0) {
        state.query = state.query.slice(0, -1);
        this.scheduleRender();
      }
      return;
    }
    if (key.text && !key.ctrl && !key.alt && !key.meta) {
      state.query += key.text;
      this.scheduleRender();
    }
  }

  private copyLogViewerSelection(
    state: LogViewerState,
    entries: readonly LogEntry[],
  ): void {
    const { rows } = filterLogEntries(entries, state);
    if (state.checkedIds.length > 0) {
      const wanted = new Set(state.checkedIds);
      const chosen = rows.filter((r) => wanted.has(r.itemId)).map((r) => r.entry);
      if (chosen.length > 0) {
        this.tsp.copyToClipboard(formatLogEntriesJsonl(chosen));
        this.showToast("success", this.t("toast.copiedLogs", { count: chosen.length }));
      }
      return;
    }
    const selected =
      (state.selectedId ? rows.find((r) => r.itemId === state.selectedId) : undefined) ?? rows[0];
    if (selected) {
      this.tsp.copyToClipboard(formatLogEntryJson(selected.entry));
      this.showToast("success", this.t("toast.copiedLogs", { count: 1 }));
    }
  }

  private handleLogViewerEvent(state: LogViewerState, ev: TspEvent): boolean {
    if (ev.id !== LOG_VIEWER_PICKER_ID) return false;
    const entries = [...this.logger.getEntries()];
    if (this.overlay.type === "log-viewer") {
      this.overlay.entries = entries;
    }
    if (ev.ev === "select" && typeof ev.item === "string") {
      state.selectedId = ev.item;
      this.scheduleRender();
      return true;
    }
    if (ev.ev === "activate" && typeof ev.item === "string") {
      state.selectedId = ev.item;
      this.copyLogViewerSelection(state, entries);
      this.scheduleRender();
      return true;
    }
    if (ev.ev === "search" || ev.ev === "change") {
      const next =
        typeof ev.text === "string"
          ? ev.text
          : typeof ev.value === "string"
            ? ev.value
            : null;
      if (next !== null) {
        state.query = next;
        this.scheduleRender();
        return true;
      }
    }
    if (ev.ev === "action") {
      if (ev.act === "tab" && typeof ev.value === "string") {
        if (
          ev.value === "all" ||
          ev.value === "error" ||
          ev.value === "warn" ||
          ev.value === "info" ||
          ev.value === "debug"
        ) {
          state.levelFilter = ev.value;
          this.scheduleRender();
        }
        return true;
      }
      if (ev.act === "logs-copy" || ev.act === "copy") {
        this.copyLogViewerSelection(state, entries);
        return true;
      }
      if (ev.act === "logs-select-all") {
        const { rows } = filterLogEntries(entries, state);
        const allIds = rows.map((r) => r.itemId);
        state.checkedIds = state.checkedIds.length === allIds.length ? [] : allIds;
        this.scheduleRender();
        return true;
      }
      if (ev.act === "logs-refresh") {
        state.statusMessage = undefined;
        this.scheduleRender();
        return true;
      }
      if (ev.act === "logs-clear") {
        this.logger.clear();
        if (this.overlay.type === "log-viewer") {
          this.overlay.entries = [];
        }
        state.checkedIds = [];
        state.selectedId = null;
        this.scheduleRender();
        return true;
      }
      if (ev.act === "logs-close" || ev.act === "close" || ev.act === "escape") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
        return true;
      }
    }
    return false;
  }

  private getMcpViewerScopes(snapshot: McpInventorySnapshot): McpScopeFilter[] {
    const scopes: McpScopeFilter[] = ["all", "project", "global", "plugin"];
    if (snapshot.servers.some((s) => s.scope === "client")) {
      scopes.push("client");
    }
    return scopes;
  }

  private toggleSelectedMcpRecord(
    state: McpViewerState,
    snapshot: McpInventorySnapshot,
  ): void {
    const { rows } = filterMcpRecords(snapshot, state);
    const target =
      (state.selectedId ? rows.find((r) => r.itemId === state.selectedId) : undefined) ?? rows[0];
    if (!target) return;
    const rec = target.record;
    if (!rec.mutable || rec.status === "disabled-by-setting") {
      state.statusMessage = this.t("mcp.msg.immutable");
      this.scheduleRender();
      return;
    }
    const disable = rec.status !== "disabled";
    void this.toggleMcpServerByName(
      rec.name,
      disable,
      rec.scope as "project" | "global",
      rec.sourcePath,
    );
  }

  private handleMcpViewerKey(
    state: McpViewerState,
    snapshot: McpInventorySnapshot,
    key: KeyEvent,
  ): void {
    const wizard = state.wizard;
    if (wizard) {
      if ((key.ctrl || key.alt) && key.name === "v") {
        const step = wizard.step;
        void readClipboardText().then(text => {
          if (text && this.overlay.type === "mcp-viewer" && this.overlay.state.wizard === wizard && wizard.step === step) this.handlePaste(text);
        });
      } else this.updateMcpAdd(wizard.key(key, snapshot));
      return;
    }
    if (key.ctrl && key.name === "a") {
      this.startMcpAdd(state);
      return;
    }
    if (key.name === "escape") {
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }
    const { rows } = filterMcpRecords(snapshot, state);
    if (key.name === "tab") {
      const scopes = this.getMcpViewerScopes(snapshot);
      const idx = scopes.indexOf(state.scopeFilter);
      state.scopeFilter = scopes[(idx + (key.shift ? -1 : 1) + scopes.length) % scopes.length]!;
      this.scheduleRender();
      return;
    }
    if (
      key.name === "up" ||
      key.name === "down" ||
      key.name === "pageup" ||
      key.name === "pagedown" ||
      (key.ctrl && (key.name === "n" || key.name === "p"))
    ) {
      if (rows.length === 0) return;
      const curIdx = Math.max(
        0,
        rows.findIndex((r) => r.itemId === state.selectedId),
      );
      if (key.name === "pageup" || key.name === "pagedown") {
        const step = key.name === "pagedown" ? 10 : -10;
        const nextIdx = Math.max(0, Math.min(rows.length - 1, curIdx + step));
        state.selectedId = rows[nextIdx]!.itemId;
      } else {
        const delta = key.name === "down" || (key.ctrl && key.name === "n") ? 1 : -1;
        state.selectedId = rows[(curIdx + delta + rows.length) % rows.length]!.itemId;
      }
      this.scheduleRender();
      return;
    }
    if (key.ctrl && key.name === "r") {
      const fresh = this.refreshMcpInventory();
      if (this.overlay.type === "mcp-viewer") {
        this.overlay.snapshot = fresh;
      }
      if (this.sessionId && !this.busy) {
        void this.reloadSessionForMcp(this.t("toast.mcpReloaded.title")).then(() => {
          if (this.overlay.type === "mcp-viewer") {
            this.overlay.snapshot = this.mcpInventory ?? this.refreshMcpInventory();
            this.overlay.state.statusMessage = this.t("toast.mcpReloaded.title");
            this.scheduleRender();
          }
        });
      } else {
        state.statusMessage = this.busy
          ? this.t("toast.mcpReloadPending")
          : this.t("toast.mcpReloaded.title");
        this.scheduleRender();
      }
      return;
    }
    if (key.name === "enter") {
      this.toggleSelectedMcpRecord(state, snapshot);
      return;
    }
    if (key.name === "backspace") {
      if (state.query.length > 0) {
        state.query = state.query.slice(0, -1);
        this.scheduleRender();
      }
      return;
    }
    if (key.text && !key.ctrl && !key.alt && !key.meta) {
      state.query += key.text;
      this.scheduleRender();
    }
  }

  private handleMcpViewerEvent(
    state: McpViewerState,
    snapshot: McpInventorySnapshot,
    ev: TspEvent,
  ): boolean {
    if (this.pendingPermission || this.pendingSecretPaste) return false;
    if (state.wizard) {
      if (ev.id?.startsWith("layer.mcp.add") || ev.act?.startsWith("mcp-add-")) {
        this.updateMcpAdd(state.wizard.event(ev, snapshot));
        return true;
      }
      return ev.id === MCP_VIEWER_PICKER_ID;
    }
    if (ev.id !== MCP_VIEWER_PICKER_ID) return false;
    if (ev.ev === "select" && typeof ev.item === "string") {
      state.selectedId = ev.item;
      this.scheduleRender();
      return true;
    }
    if (ev.ev === "activate" && typeof ev.item === "string") {
      state.selectedId = ev.item;
      this.toggleSelectedMcpRecord(state, snapshot);
      return true;
    }
    if (ev.ev === "search" || ev.ev === "change") {
      const next =
        typeof ev.text === "string"
          ? ev.text
          : typeof ev.value === "string"
            ? ev.value
            : null;
      if (next !== null) {
        state.query = next;
        this.scheduleRender();
        return true;
      }
    }
    if (ev.ev === "action") {
      if (ev.act === "tab" && typeof ev.value === "string") {
        const scopes = this.getMcpViewerScopes(snapshot);
        if (scopes.includes(ev.value as McpScopeFilter)) {
          state.scopeFilter = ev.value as McpScopeFilter;
          this.scheduleRender();
        }
        return true;
      }
      if (ev.act === "mcp-add") {
        this.startMcpAdd(state);
        return true;
      }
      if (ev.act === "mcp-toggle") {
        this.toggleSelectedMcpRecord(state, snapshot);
        return true;
      }
      if (ev.act === "mcp-reload") {
        state.statusMessage = undefined;
        const fresh = this.refreshMcpInventory();
        if (this.overlay.type === "mcp-viewer") {
          this.overlay.snapshot = fresh;
        }
        if (this.sessionId && !this.busy) {
          void this.reloadSessionForMcp(this.t("toast.mcpReloaded.title")).then(() => {
            if (this.overlay.type === "mcp-viewer") {
              this.overlay.snapshot = this.mcpInventory ?? this.refreshMcpInventory();
              this.overlay.state.statusMessage = this.t("toast.mcpReloaded.title");
              this.scheduleRender();
            }
          });
        } else {
          state.statusMessage = this.busy
            ? this.t("toast.mcpReloadPending")
            : this.t("toast.mcpReloaded.title");
          this.scheduleRender();
        }
        return true;
      }
      if (ev.act === "mcp-trust") {
        if (snapshot.projectTrusted) {
          void this.untrustCurrentProjectMcp();
        } else {
          void this.trustCurrentProjectMcp();
        }
        return true;
      }
      if (ev.act === "mcp-close" || ev.act === "close" || ev.act === "escape") {
        this.overlay = { type: "none" };
        this.syncFocus();
        this.scheduleRender();
        return true;
      }
    }
    return false;
  }

  private applyGitTextEdit(
    state: GitAppState,
    field: "summary" | "description",
    from: number,
    to: number,
    text: string,
    cursor: number,
    len: number,
  ): boolean {
    const current = field === "summary" ? state.summary : state.description;
    if (len !== current.length || from < 0 || to < from || to > current.length) {
      return false;
    }
    const next = current.slice(0, from) + text + current.slice(to);
    const clampedCursor = Math.max(0, Math.min(next.length, cursor));
    if (field === "summary") {
      state.summary = next.replace(/[\r\n]+/g, " ");
      state.summaryCursor = Math.min(clampedCursor, state.summary.length);
    } else {
      state.description = next;
      state.descriptionCursor = clampedCursor;
    }
    return true;
  }

  private handleGitAppKey(state: GitAppState, key: KeyEvent): void {
    if (state.review?.active) {
      if (this.pendingPermission || this.pendingSecretPaste) return;
      if (state.review.edit && (key.ctrl || key.alt) && key.name === "v") {
        const edit = state.review.edit;
        void readClipboardText().then(text => {
          if (text && this.overlay.type === "git-app" && this.overlay.state.review?.edit === edit) this.handlePaste(text);
        });
        return;
      }
      const draft = gitReviewKey(state, key, this.opts.cwd, this.getLocale());
      if (state.review.textSource && !state.review.active) this.overlay = { type: "none" };
      if (draft) this.appendReviewDraft(draft);
      else this.syncFocus();
      return;
    }
    if (!state.editingField && (key.text ?? key.name) === "v" && !key.ctrl && !key.alt && !key.meta) {
      openGitReview(state);
      this.syncFocus();
      return;
    }
    if (state.editingField) {
      if (key.name === "escape") {
        state.editingField = null;
        state.focusArea = "sidebar";
        this.syncFocus();
        this.scheduleRender();
        return;
      }
      if (key.name === "tab") {
        state.editingField = state.editingField === "summary" ? "description" : null;
        state.focusArea = state.editingField ?? "sidebar";
        this.syncFocus();
        this.scheduleRender();
        return;
      }
      if (key.name === "enter" && state.editingField === "summary") {
        state.editingField = "description";
        state.focusArea = "description";
        this.syncFocus();
        this.scheduleRender();
        return;
      }
      if (key.name === "enter" && state.editingField === "description") {
        const at = state.descriptionCursor;
        state.description = state.description.slice(0, at) + "\n" + state.description.slice(at);
        state.descriptionCursor = at + 1;
        this.scheduleRender();
        return;
      }
      if (key.name === "backspace") {
        const val = state.editingField === "summary" ? state.summary : state.description;
        const cur = state.editingField === "summary" ? state.summaryCursor : state.descriptionCursor;
        if (cur > 0) {
          const next = val.slice(0, cur - 1) + val.slice(cur);
          if (state.editingField === "summary") {
            state.summary = next;
            state.summaryCursor = cur - 1;
          } else {
            state.description = next;
            state.descriptionCursor = cur - 1;
          }
          this.scheduleRender();
        }
        return;
      }
      if (key.text && !key.ctrl && !key.alt && !key.meta) {
        const val = state.editingField === "summary" ? state.summary : state.description;
        const cur = state.editingField === "summary" ? state.summaryCursor : state.descriptionCursor;
        const next = val.slice(0, cur) + key.text + val.slice(cur);
        if (state.editingField === "summary") {
          state.summary = next;
          state.summaryCursor = cur + key.text.length;
        } else {
          state.description = next;
          state.descriptionCursor = cur + key.text.length;
        }
        this.scheduleRender();
      }
      return;
    }

    if (key.name === "escape" || key.text === "q") {
      if (state.showHelp) {
        state.showHelp = false;
        this.scheduleRender();
        return;
      }
      if (state.confirmDiscardKey) {
        state.confirmDiscardKey = null;
        this.scheduleRender();
        return;
      }
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return;
    }

    if (key.text === "?") {
      state.showHelp = !state.showHelp;
      this.scheduleRender();
      return;
    }

    const sidebar = gitSidebarKey(state, key);
    if (sidebar) {
      if (sidebar !== true) this.handleGitAppEvent(state, sidebar);
      this.syncFocus();
      return;
    }
    if (key.text === "[" || key.text === "]") {
      const hunks = state.currentDiff?.hunks.length ?? 0;
      if (hunks > 0) {
        const delta = key.text === "]" ? 1 : -1;
        state.hunkCursor = (state.hunkCursor + delta + hunks) % hunks;
        this.scheduleRender();
      }
      return;
    }

    if (key.text === "1" || key.text === "2" || key.text === "3" || key.text === "4") {
      const modes: GitViewMode[] = ["file", "split", "inline", "hunks"];
      const nextMode = modes[Number.parseInt(key.text, 10) - 1]!;
      state.viewMode = nextMode;
      const sel = findSelectedGitFile(state);
      if (nextMode === "file" && sel && state.snapshot.isRepo && state.currentDiff?.fileContent === undefined) {
        state.currentDiff = getGitFileDiff(state.snapshot.root, sel, {
          cwd: this.opts.cwd,
          ignoreWhitespace: state.ignoreWhitespace,
          includeFileContent: true,
        });
      }
      this.scheduleRender();
      return;
    }

    if (key.text === " " || key.text === "s") {
      const sel = findSelectedGitFile(state);
      if (sel && sel.area !== "head" && state.snapshot.isRepo) {
        const res = sel.area === "staged" ? unstageFile(state.snapshot.root, sel) : stageFile(state.snapshot.root, sel);
        state.statusMessage = res.ok ? undefined : res.stderr.trim();
        this.refreshGitAppState(state, true);
        this.scheduleRender();
      }
      return;
    }

    if (key.text === "w") {
      state.wrap = !state.wrap;
      this.scheduleRender();
      return;
    }

    if (key.text === "t") {
      state.viewStyle = state.viewStyle === "path" ? "tree" : "path";
      this.scheduleRender();
      return;
    }

    if (key.text === "r") {
      state.statusMessage = undefined;
      this.refreshGitAppState(state, true);
      this.scheduleRender();
    }
  }

  private handleGitAppEvent(state: GitAppState, ev: TspEvent): boolean {
    if (state.review?.active) {
      if (this.pendingPermission || this.pendingSecretPaste) return true;
      const draft = gitReviewEvent(state, ev, this.opts.cwd, this.getLocale());
      if (state.review.textSource && !state.review.active) this.overlay = { type: "none" };
      if (draft) this.appendReviewDraft(draft);
      else this.syncFocus();
      return true;
    }
    if (ev.ev === "action" && ev.act === "git-review") {
      openGitReview(state);
      this.syncFocus();
      return true;
    }
    if (
      ev.ev === "edit" &&
      (ev.id === GIT_SUMMARY_INPUT_ID || ev.id === GIT_DESC_EDITOR_ID) &&
      typeof ev.from === "number" &&
      typeof ev.to === "number" &&
      typeof ev.text === "string" &&
      typeof ev.cursor === "number" &&
      typeof ev.len === "number"
    ) {
      const field = ev.id === GIT_SUMMARY_INPUT_ID ? "summary" : "description";
      if (this.applyGitTextEdit(state, field, ev.from, ev.to, ev.text, ev.cursor, ev.len)) {
        this.scheduleRender();
      }
      return true;
    }

    if (
      ev.id === GIT_VIEW_TABS_ID &&
      (ev.ev === "select" || ev.ev === "activate") &&
      (ev.item === "file" || ev.item === "split" || ev.item === "inline" || ev.item === "hunks")
    ) {
      state.viewMode = ev.item;
      const sel = findSelectedGitFile(state);
      if (ev.item === "file" && sel && state.snapshot.isRepo && state.currentDiff?.fileContent === undefined) {
        state.currentDiff = getGitFileDiff(state.snapshot.root, sel, {
          cwd: this.opts.cwd,
          ignoreWhitespace: state.ignoreWhitespace,
          includeFileContent: true,
        });
      }
      this.scheduleRender();
      return true;
    }

    if (
      ev.id === GIT_STYLE_TABS_ID &&
      (ev.ev === "select" || ev.ev === "activate") &&
      (ev.item === "path" || ev.item === "tree")
    ) {
      state.viewStyle = ev.item;
      this.scheduleRender();
      return true;
    }

    if (
      (ev.id === GIT_STAGED_LIST_ID || ev.id === GIT_UNSTAGED_LIST_ID || ev.id === GIT_HEAD_LIST_ID) &&
      typeof ev.item === "string"
    ) {
      if (ev.item.startsWith("dir:")) {
        if (ev.ev === "activate" || ev.ev === "select") {
          const dirKey = ev.item.slice("dir:".length);
          state.collapsedDirs[dirKey] = !state.collapsedDirs[dirKey];
          this.scheduleRender();
        }
        return true;
      }

      if (ev.ev === "select") {
        state.selectedKey = ev.item;
        state.focusArea = "sidebar";
        state.editingField = null;
        state.confirmDiscardKey = null;
        const sel = findSelectedGitFile(state);
        if (sel && state.snapshot.isRepo) {
          state.currentDiff = getGitFileDiff(state.snapshot.root, sel, {
            cwd: this.opts.cwd,
            ignoreWhitespace: state.ignoreWhitespace,
            includeFileContent: state.viewMode === "file",
          });
          state.hunkCursor = 0;
        }
        this.syncFocus();
        this.scheduleRender();
        return true;
      }

      if (ev.ev === "activate") {
        state.selectedKey = ev.item;
        const sel = findSelectedGitFile(state);
        if (sel && state.snapshot.isRepo && (sel.area === "staged" || sel.area === "unstaged")) {
          const res =
            sel.area === "staged"
              ? unstageFile(state.snapshot.root, sel)
              : stageFile(state.snapshot.root, sel);
          state.statusMessage = res.ok ? undefined : res.stderr.trim();
          this.refreshGitAppState(state, true);
          this.scheduleRender();
        }
        return true;
      }
    }

    if (ev.ev !== "action" || typeof ev.act !== "string") return false;
    const act = ev.act;
    const root = state.snapshot.root;

    if (act === "git-close") {
      this.overlay = { type: "none" };
      this.syncFocus();
      this.scheduleRender();
      return true;
    }
    if (act === "git-refresh") {
      state.statusMessage = undefined;
      this.refreshGitAppState(state, true);
      this.scheduleRender();
      return true;
    }
    if (act === "git-toggle-wrap") {
      state.wrap = !state.wrap;
      this.scheduleRender();
      return true;
    }
    if (act === "git-toggle-ws") {
      state.ignoreWhitespace = !state.ignoreWhitespace;
      this.refreshGitAppState(state, true);
      this.scheduleRender();
      return true;
    }
    if (act === "git-toggle-help") {
      state.showHelp = !state.showHelp;
      this.scheduleRender();
      return true;
    }
    if (act.startsWith("git-view:")) {
      const m = act.slice("git-view:".length);
      if (m === "file" || m === "split" || m === "inline" || m === "hunks") {
        state.viewMode = m;
        this.refreshGitAppState(state, true);
        this.scheduleRender();
      }
      return true;
    }
    if (act.startsWith("git-style:")) {
      const st = act.slice("git-style:".length);
      if (st === "path" || st === "tree") {
        state.viewStyle = st;
        this.scheduleRender();
      }
      return true;
    }
    if (act === "git-prev-hunk" || act === "git-next-hunk") {
      const n = state.currentDiff?.hunks.length ?? 0;
      if (n > 0) {
        state.hunkCursor = (state.hunkCursor + (act === "git-next-hunk" ? 1 : -1) + n) % n;
        this.scheduleRender();
      }
      return true;
    }
    if (act === "git-fold-staged") {
      state.focusArea = "staged";
      state.editingField = null;
      this.syncFocus();
      state.foldedSections.staged = !state.foldedSections.staged;
      this.scheduleRender();
      return true;
    }
    if (act === "git-fold-unstaged") {
      state.focusArea = "unstaged";
      state.editingField = null;
      this.syncFocus();
      state.foldedSections.unstaged = !state.foldedSections.unstaged;
      this.scheduleRender();
      return true;
    }
    if (act === "git-stage-all" && state.snapshot.isRepo) {
      const res = stageAll(root);
      state.statusMessage = res.ok ? undefined : res.stderr.trim();
      this.logger.info("git", "Stage all", { ok: res.ok });
      this.refreshGitAppState(state, true);
      this.scheduleRender();
      return true;
    }
    if (act === "git-unstage-all" && state.snapshot.isRepo) {
      const res = unstageAll(root);
      state.statusMessage = res.ok ? undefined : res.stderr.trim();
      this.logger.info("git", "Unstage all", { ok: res.ok });
      this.refreshGitAppState(state, true);
      this.scheduleRender();
      return true;
    }
    if (act === "git-toggle-stage-file" && state.snapshot.isRepo) {
      const sel = findSelectedGitFile(state);
      if (sel) {
        const res = sel.area === "staged" ? unstageFile(root, sel) : stageFile(root, sel);
        state.statusMessage = res.ok ? undefined : res.stderr.trim();
        this.refreshGitAppState(state, true);
        this.scheduleRender();
      }
      return true;
    }
    if (act.startsWith("git-hunk-toggle:") && state.snapshot.isRepo && state.currentDiff) {
      const idx = Number.parseInt(act.slice("git-hunk-toggle:".length), 10);
      const sel = findSelectedGitFile(state);
      if (Number.isInteger(idx) && sel) {
        const res =
          sel.area === "staged"
            ? unstageHunk(root, state.currentDiff, idx)
            : stageHunk(root, state.currentDiff, idx);
        state.statusMessage = res.ok ? undefined : res.stderr.trim();
        this.logger.info("git", sel.area === "staged" ? "Unstage hunk" : "Stage hunk", {
          path: sel.path,
          hunk: idx,
          ok: res.ok,
        });
        this.refreshGitAppState(state, true);
        this.scheduleRender();
      }
      return true;
    }
    if (act === "git-discard-file" && state.snapshot.isRepo) {
      const sel = findSelectedGitFile(state);
      if (sel && sel.area === "unstaged") {
        const key = buildGitFileKey(sel.area, sel.path);
        if (state.confirmDiscardKey !== key) {
          state.confirmDiscardKey = key;
          this.scheduleRender();
        } else {
          const res = discardFile(root, sel);
          state.statusMessage = res.ok ? undefined : res.stderr.trim();
          this.logger.info("git", "Discard file", { path: sel.path, ok: res.ok });
          this.refreshGitAppState(state, true);
          this.scheduleRender();
        }
      }
      return true;
    }
    if (act === "git-edit-summary") {
      state.editingField = "summary";
      state.focusArea = "summary";
      this.syncFocus();
      this.scheduleRender();
      return true;
    }
    if (act === "git-edit-description") {
      state.editingField = "description";
      state.focusArea = "description";
      this.syncFocus();
      this.scheduleRender();
      return true;
    }
    if (act === "git-toggle-amend") {
      state.amend = !state.amend;
      this.scheduleRender();
      return true;
    }
    if (act === "git-commit" && state.snapshot.isRepo) {
      if (!state.amend && !state.summary.trim()) {
        state.focusArea = state.editingField = "summary";
        this.syncFocus();
        return true;
      }
      if (state.snapshot.staged.length === 0 && state.snapshot.unstaged.length > 0) {
        const stageRes = stageAll(root);
        if (!stageRes.ok) {
          state.statusMessage = stageRes.stderr.trim();
          this.scheduleRender();
          return true;
        }
      }
      const res = commitChanges(root, state.summary, state.description, state.amend);
      this.logger.info("git", "Commit changes", { ok: res.ok, amend: state.amend });
      if (res.ok) {
        state.summary = "";
        state.summaryCursor = 0;
        state.description = "";
        state.descriptionCursor = 0;
        state.amend = false;
        state.editingField = null;
        state.statusMessage = res.stdout.split("\n")[0]?.trim() || "Committed";
        this.showToast("success", state.statusMessage);
      } else {
        state.statusMessage = res.stderr.trim() || res.stdout.trim();
      }
      this.refreshGitAppState(state, false);
      this.syncFocus();
      this.scheduleRender();
      return true;
    }
    return false;
  }

  private handlePrefsEvent(state: PrefsState, ev: TspEvent): void {
    if (ev.ev === "focus") {
      if (!state.editing) {
        this.tsp.focus(PREFS_SEARCH_INPUT_ID);
        this.desiredFocusSynced = PREFS_SEARCH_INPUT_ID;
      }
      return;
    }

    if (ev.ev === "action") {
      if (ev.act === "page" && typeof ev.value === "string") {
        state.page = ev.value as PrefsPageId;
        if (state.page === "omp" && !this.ompCatalog) void this.refreshOmpModels();
        state.query = "";
        state.cursor = 0;
        state.focus = null;
        state.editing = undefined;
        this.scheduleRender();
      } else if (ev.act === "close") {
        if (typeof ev.value === "string" && ev.value.length > 0) {
          state.editing = undefined;
          this.scheduleRender();
        } else {
          this.overlay = { type: "none" };
          this.syncFocus();
          this.scheduleRender();
        }
      } else {
        this.activatePrefsAction(state, ev.act);
      }
      return;
    }

    if (ev.ev === "activate" && typeof ev.item === "string") {
      const rows = getVisiblePrefsRows(state, this.buildPrefsContext());
      const row = rows.find((r) => r.id === ev.item);
      if (row && !row.disabled && row.control.k === "choice") {
        state.focus = row.id;
        state.editing =
          state.editing?.row === row.id
            ? undefined
            : { row: row.id, option: row.control.value };
        this.scheduleRender();
      }
      return;
    }

    if (ev.ev === "select" && typeof ev.item === "string") {
      const eq = ev.item.indexOf("=");
      if (eq !== -1 && state.editing) {
        const rowId = ev.item.slice(0, eq);
        const optVal = ev.item.slice(eq + 1);
        if (state.editing.row === rowId) {
          state.editing.option = optVal;
          this.scheduleRender();
        }
      } else {
        state.focus = ev.item;
        this.scheduleRender();
      }
      return;
    }

    if (ev.ev === "change" && typeof ev.item === "string") {
      state.focus = ev.item;
      if (state.editing?.row === ev.item) {
        state.editing = undefined;
      }
      void this.applyPrefsChange(ev.item, ev.value);
    }
  }

  private updatePastedTextContent(pasteNum: number, nextRaw: string): void {
    const normalized = nextRaw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    // Clearing all text mid-edit leaves the chip intact; explicit Remove or draft deletion removes it.
    if (!normalized) return;
    const target = this.pastedTexts.find((p) => p.n === pasteNum);
    if (!target || target.content === normalized) return;

    const lineCount = normalized.split("\n").length;
    const charCount = normalized.length;
    const nextToken = formatPasteToken(pasteNum, lineCount, charCount);
    if (nextToken !== target.token && this.editor.text.includes(target.token)) {
      const nextDraft = this.editor.text.split(target.token).join(nextToken);
      this.editor.setText(nextDraft, Math.min(this.editor.cursor, nextDraft.length), false);
    }

    target.content = normalized;
    target.lineCount = lineCount;
    target.charCount = charCount;
    target.token = nextToken;
    if (this.overlay.type === "paste-preview" && this.overlay.data.paste.n === pasteNum) {
      this.overlay.data.paste = target;
    }
    this.scheduleRender();
  }

  private applyAnnotatedImage(imgId: string, pic: TspPicture): void {
    const target = this.attachedImages.find((im) => im.id === imgId);
    if (!target) return;
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.from(Buffer.from(pic.data, "base64"));
    } catch {
      return;
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) return;
    const blobId = this.tsp.sendBlob(pic.mime, bytes);
    const cachedPath = cacheClipboardImageToTemp(bytes, pic.mime, blobId);
    const ext = pic.mime === "image/jpeg" ? "jpg" : "png";
    const nextName = /\.(png|jpe?g|gif|webp)$/i.test(target.name)
      ? target.name.replace(/\.(png|jpe?g|gif|webp)$/i, `.${ext}`)
      : `${target.name}.${ext}`;

    target.mimeType = pic.mime;
    target.data = pic.data;
    target.size = bytes.byteLength;
    target.width = Math.round(pic.w);
    target.height = Math.round(pic.h);
    target.blobId = blobId;
    target.name = nextName;
    if (cachedPath) target.path = cachedPath;

    if (this.overlay.type === "image-preview" && this.overlay.data.image.id === imgId) {
      this.overlay.data.image = target;
    }
    this.showToast("success", this.t("toast.annotatedImage", { name: target.name }));
    this.scheduleRender();
  }

  private computeSettleableMainIds(main: TspNode): Set<string> {
    const settleIds = new Set<string>();
    const cutoff = Math.max(0, this.items.length - 6);
    for (let i = 0; i < cutoff; i++) {
      const item = this.items[i]!;
      switch (item.kind) {
        case "prompt":
        case "turn":
        case "sent":
        case "receipt":
        case "media":
        case "notice":
        case "agent-notice":
          settleIds.add(`main.${item.id}`);
          break;
        case "reply":
          if (!item.live) settleIds.add(`main.${item.id}`);
          break;
        case "thought":
          if (!item.data.live) settleIds.add(`main.${item.id}`);
          break;
        case "tool": {
          const st = item.data.status;
          if (
            (st === "completed" || st === "failed" || st === "cancelled") &&
            !item.data.pendingApproval &&
            !(this.bashSnapshots.has(item.data) && this.jobs.get(item.data.toolCallId)?.status === "running") &&
            item.data.subagent?.state !== "running" &&
            item.data.subagent?.state !== "delegated"
          ) {
            settleIds.add(toolNodeId(item.data));
          }
          break;
        }
        case "plan":
          if (item.status !== "running") settleIds.add(`main.${item.id}`);
          break;
      }
    }
    // Settle only a whole top-level group once all its calls have settled.
    for (const node of main.c ?? []) {
      if (node.id.startsWith("main.tasks:")) {
        if (node.c?.[0]?.c?.every(row => settleIds.has(row.id))) settleIds.add(node.id);
      } else if (node.id.startsWith("main.activity:") && node.c?.every(child =>
        settleIds.has(child.id) || (child.id.endsWith(".reads") && child.c?.every(call => settleIds.has(call.id))),
      )) {
        settleIds.add(node.id);
      }
    }
    return settleIds;
  }

  // ---- Rendering ----

  private scheduleRender(): void {
    // Draft edits hide published choices but still abort pending work, even within one frame.
    if (this.prediction.active) {
      if (!this.hasPredictionContext()) this.prediction.cancel();
      else if (this.editor.text) this.prediction.cancelPending();
    }
    if (this.renderScheduled || this.disposed) return;
    this.renderScheduled = true;
    queueMicrotask(() => {
      if (this.disposed) {
        this.renderScheduled = false;
        return;
      }
      if (this.splashActive) {
        this.renderScheduled = false;
        this.tsp.render(this.buildSplashSurfaceRegions());
        return;
      }
      let regions: ReturnType<AgyOmpApp["buildRegions"]>;
      try {
        regions = this.buildRegions();
      } finally {
        this.renderScheduled = false;
      }
      const switched = this.tsp.coverInline?.(regions.reader);
      if (switched) this.focusSyncRequested = true;
      const browser = this.overlay.type === "picker" ? this.overlay.state.browser : undefined;
      const graph = browser && this.tsp.hasKind("el") && this.tsp.hasFeature("styles");
      if (graph) this.tsp.sendStylesheet("omp-session-graph", SESSION_GRAPH_CSS);
      const desiredFocus = this.getDesiredFocusTarget();
      const extraOps: TspOp[] | undefined =
        this.focusSyncRequested || desiredFocus !== this.desiredFocusSynced
          ? [["focus", desiredFocus]]
          : undefined;
      this.focusSyncRequested = false;
      this.desiredFocusSynced = desiredFocus;
      const reveal = graph && browser.takeGraphReveal();
      const ops = reveal ? [...(extraOps ?? []), ["reveal", reveal, "nearest"] as TspOp] : extraOps;
      this.tsp.render(regions, ops, regions.reader ? undefined : this.computeSettleableMainIds(regions.main));
    });
  }

  private buildRegions() {
    const now = Date.now();
    const locale = this.getLocale();
    this.syncAskOverlay();
    if (this.overlay.type === "paste-preview") {
      const previewPasteNum = this.overlay.data.paste.n;
      const livePaste = this.pastedTexts.find((p) => p.n === previewPasteNum);
      if (livePaste) {
        this.overlay.data.paste = livePaste;
      } else {
        this.overlay = { type: "none" };
        this.syncFocus();
      }
    } else if (this.overlay.type === "image-preview") {
      const previewImgId = this.overlay.data.image.id;
      const liveImg = this.attachedImages.find((im) => im.id === previewImgId);
      if (liveImg) {
        this.overlay.data.image = liveImg;
        this.overlay.data.supportsAnnotate = this.tsp.hasFeature("annotate");
      } else {
        this.overlay = { type: "none" };
        this.syncFocus();
      }
    } else if (this.overlay.type === "usage") {
      this.overlay.data = this.buildUsagePanelData();
    } else if (this.overlay.type === "log-viewer") {
      this.overlay.entries = [...this.logger.getEntries()];
    }

    const modelLabel = this.getModelLabel();
    const modeLabel = this.getModeLabel();
    const effortLabel = this.getEffortLabel();
    const effortBar = this.getEffortBarData();
    const effortLevels = effortBar?.steps.map((s) => s.id);
    const isOrch = this.isOrchestratorActive();
    const orchSummary = formatOrchestratorSummary(this.orchestratorConfig);
    const comp = this.getActiveCompletion();
    let ghost: string | undefined;
    if (
      this.overlay.type === "none" &&
      !this.pendingSecretPaste &&
      (!this.pendingPermission || this.settings.permissionStyle === "dock")
    ) {
      ghost = comp
        ? computeGhostText(comp)
        : computeInlineArgHint(this.editor.text, this.editor.cursor, (c) =>
            this.commands.getInputHint(c),
          );
    }

    if (
      this.overlay.type === "picker" &&
      this.overlay.state.previewMode &&
      this.overlay.state.previewMode !== "none"
    ) {
      this.overlay.state.previewChildren = this.buildPickerPreview(this.overlay.state);
    }

    const suggested = !ghost && !comp && this.prediction.text && this.canSuggest() ? this.prediction.text : undefined;
    const supportsButtonKind = this.tsp?.hasKind?.("button") ?? false;
    const supportsButtonsKind = this.tsp?.hasKind?.("buttons") ?? false;

    let dockApproval: DockApprovalData | null = null;
    if (this.pendingPermission && this.settings.permissionStyle === "dock") {
      const tool = this.toolsByCallId.get(this.pendingPermission.toolCallId);
      dockApproval = {
        toolCallId: this.pendingPermission.toolCallId,
        title: this.pendingPermission.overlay.title,
        toolName: inferToolIconName(tool),
        notes: this.pendingPermission.overlay.notes,
        detailCode: this.pendingPermission.overlay.detailCode,
        detailDiff: this.pendingPermission.overlay.detailDiff,
        options: this.pendingPermission.options,
        selectedOptionId: this.pendingPermission.selectedOptionId,
        drafting: this.editor.text.trim().length > 0,
        navigated: this.pendingPermission.navigated,
        armed: this.isPermissionArmed(),
      };
    }

    const agentIndex = fleetIndex(this.subagents?.all);
    const subagents = agentIndex?.display;
    const caps = subagents?.length ? this.acp.getInitializeResult?.()?.agentCapabilities : undefined;
    this.fleet.canTape = !!subagents?.length && this.tsp.hasFeature("tray");
    this.fleet.canAddress = !this.busy && !this.connecting && !this.connectionError &&
      !!caps?.loadSession && !!caps.sessionCapabilities?.close;
    const sideReader = this.sideTurns?.history || this.sideTurns?.focused;
    const reading = !sideReader && this.tsp.hasFeature("inline") && this.fleet.thread &&
      subagents?.find(agent => agent.id === this.fleet.thread);
    // Never hide an inline approval in the parked document.
    const reader = !this.pendingPermission && ((sideReader && this.tsp.hasFeature("inline")) || reading);
    const main = buildMainRegion({
      agentIndex,
      reader: reader ? (reading ? agentConversation(reading, locale, this.tsp.hasKind("md"), now) : []) : undefined,
      agentName: this.agentName,
      agentVersion: this.agentVersion,
      appVersion: AGY_OMP_VERSION,
      cwd: this.opts.cwd,
      modelLabel,
      modeLabel,
      effortLabel,
      isOrchestrator: isOrch,
      orchestratorSummary: `${this.orchestratorConfig.planner} → ${this.orchestratorConfig.executor}`,
      skillCount: this.commands.getSkills().length,
      logoBlobId: this.logoBlobId,
      hour12: this.tsp.isHour12(),
      toolsExpandedAll: this.toolsExpandedAll,
      jobs: this.jobs,
      planCollapsed: this.planCollapsed,
      connecting: this.connecting,
      connectionError: this.connectionError,
      items: this.items,
      settings: this.settings,
      locale,
      toast: this.toast,
      supportsJsonKind: this.tsp.hasKind("json"),
      supportsImageKind: this.tsp.hasKind("image"),
      supportsMediaKind: this.tspHelloReceived && this.tsp.hasKind("media"),
      supportsShellKind: this.tspHelloReceived && this.tsp.hasKind("shell"),
      supportsAnsiKind: this.tsp.hasKind("ansi"),
      supportsCodeKind: this.tsp.hasKind("code"),
      supportsMdKind: this.tsp.hasKind("md"),
      supportsSectionKind: this.tsp.hasKind("section"),
      supportsAgentKind: this.tsp.hasKind("agent"),
      fleet: this.fleet,
      subagents,
      autoGraph: process.env.AGY_OMP_AUTO_GRAPH !== "0",
      supportsWebKind: this.tspHelloReceived && this.tsp.hasKind("web") && process.env.AGY_OMP_WEB !== "0",
      supportsStatsKind: this.tsp.hasKind("stats"),
      supportsTreeKind: this.tsp.hasKind("tree"),
      supportsButtonKind,
      request: this.pendingPermission || this.turnCancelled ? undefined : this.request,
      now,
    });

    const dock = buildDockRegion({
      side: this.sideTurns?.threads.size && !reading && !this.pendingPermission ? appendSideTurns(main, this.sideTurns, {
        supportsListKind: this.tsp.hasKind("list") && this.tsp.hasKind("item"),
        supportsIconKind: this.tsp.hasKind("icon"), supportsSpinnerKind: this.tsp.hasKind("spinner"),
        supportsCardKind: this.tsp.hasKind("card"),
        locale, now, supportsButtonKind, supportsMdKind: this.tsp.hasKind("md"),
        supportsElapsed: this.tsp.hasKind("elapsed"),
      }) : undefined,
      draftText: this.editor.text,
      cursor: this.editor.cursor,
      decor: this.editor.getDecorations(this.pastedTexts),
      ghost: suggested ?? ghost,
      predictionHint: suggested ? this.prediction.position : undefined,
      attachedImages: this.attachedImages,
      pastedTexts: this.pastedTexts,
      busy: this.busy,
      connecting: this.connecting,
      workingLabel: this.getWorkingLabel(),
      compacting: this.workingState.kind === "key" && this.workingState.key === "common.compactingContext",
      supportsProgressKind: this.tsp.hasKind("progress"),
      turnStartedAt: this.request?.startedAt ?? null,
      queuedPrompts: this.queuedPrompts.map((q) => {
        const imgNote = q.images?.length
          ? q.images.length === 1
            ? `${this.t("composer.imageTagSingular")} `
            : `${this.t("composer.imageTagPlural", { count: q.images.length })} `
          : "";
        return `${imgNote}${q.displayText ?? q.text}`.trim();
      }),
      hasPendingPermission: this.pendingPermission !== null,
      hasPendingQuestion: this.hasPendingQuestion(),
      hasModalOverlay:
        this.overlay.type !== "none" &&
        this.overlay.type !== "paste-preview" &&
        this.overlay.type !== "image-preview",
      modelLabel,
      modeLabel,
      isYoloMode: this.yoloMode,
      effortLevel: effortLabel,
      effortLevels,
      hasModeOption: Boolean(
        this.getModeConfigOption() || (this.modes && this.modes.availableModes.length > 0) || this.yoloMode,
      ),
      hasEffortOption: Boolean(effortBar),
      isOrchestrator: isOrch,
      orchestratorSummary: orchSummary,
      usage: this.usage,
      quota: this.quota,
      gitSummary: this.gitSummary,
      tokensPerSec: this.tokensPerSec,
      supportsRateKind: this.tsp?.hasKind?.("rate") ?? false,
      supportsAnnotate: this.tsp?.hasFeature?.("annotate") ?? false,
      supportsButtonKind,
      supportsButtonsKind,
      dockApproval,
      secretPaste: this.pendingSecretPaste
        ? {
            secrets: this.pendingSecretPaste.secrets,
            selected: this.pendingSecretPaste.selected,
          }
        : null,
      planEntries: this.latestPlanEntries,
      subagents,
      fleet: this.fleet,
      supportsTray: this.fleet.canTape,
      jobs: this.tsp.hasFeature("jobs") ? this.jobs.live : undefined,
      settings: this.settings,
      locale,
      now,
    });


    const modalPermission =
      this.pendingPermission && this.settings.permissionStyle === "modal"
        ? this.pendingPermission.overlay
        : null;

    const layer = buildLayerRegion({
      columns: this.tsp.getCols?.() ?? process.stdout.columns,
      rows: process.stdout.rows,
      supportsAside: this.tsp.hasFeature("aside"),
      supportsEl: this.tsp.hasKind("el"),
      supportsStyles: this.tsp.hasFeature("styles"),
      supportsTableKind: this.tsp.hasKind("table"),
      supportsImageKind: this.tsp.hasKind("image"),
      supportsIconKind: this.tsp.hasKind("icon"),
      supportsCodeKind: this.tsp.hasKind("code"),
      supportsKvKind: this.tsp.hasKind("kv"),
      sendBlob: (mime, data) => this.tsp.sendBlob(mime, data),
      overlay: this.overlay,
      subagents,
      fleet: this.fleet,
      now,
      completion: comp,
      permission: modalPermission,
      acpCommands: this.availableCommands,
      prefsContext: this.overlay.type === "prefs" ? this.buildPrefsContext() : undefined,
      autocompleteStyle: this.settings.autocompleteStyle ?? "bar",
      supportsButtonKind,
      supportsButtonsKind,
      supportsDocKind: this.tsp?.hasKind?.("doc") ?? false,
      supportsMediaKind: this.tspHelloReceived && this.tsp.hasKind("media"),
      supportsMenuKind: this.tsp?.hasKind?.("menu") ?? false,
      supportsTabsKind: this.tsp?.hasKind?.("tabs") ?? false,
      locale,
    });

    return { main, dock, layer, reader: !!reader };
  }
}

export function isPendingQuestionMediaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /media attachments?\s+can(?:'|’)t\s+answer\s+.*pending\s+question/i.test(msg) ||
    (/pending\s+question/i.test(msg) && /reply\s+in\s+text/i.test(msg))
  );
}

function isTspPicture(value: unknown): value is TspPicture {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.mime === "image/png" || v.mime === "image/jpeg") &&
    typeof v.data === "string" &&
    v.data.length > 0 &&
    typeof v.w === "number" &&
    Number.isFinite(v.w) &&
    v.w > 0 &&
    typeof v.h === "number" &&
    Number.isFinite(v.h) &&
    v.h > 0
  );
}

function inferToolIconName(tool: ToolBlock | undefined): string {
  if (!tool) return "tool";
  const raw = (tool.name ?? "").toLowerCase();
  if (
    tool.kind === "execute" ||
    raw.includes("command") ||
    raw.includes("bash") ||
    raw.includes("shell")
  ) {
    return "bash";
  }
  if (tool.kind === "edit" || raw.includes("edit") || raw.includes("replace")) return "edit";
  if (raw.includes("write") || raw.includes("create")) return "write";
  if (tool.kind === "read" || raw.includes("read") || raw.includes("view")) return "read";
  if (tool.kind === "search" || raw.includes("grep") || raw.includes("search")) {
    return raw.includes("glob") || raw.includes("find") ? "glob" : "grep";
  }
  if (tool.kind === "fetch" || raw.includes("web") || raw.includes("url")) return "web";
  return tool.name || "tool";
}

function buildPermissionDataFromToolCall(
  tc: AcpToolCallData,
  tool: ToolBlock,
  options: AcpPermissionOption[],
  locale: Locale = "en",
): PermissionOverlayData {
  if (tool.draft) {
    return {
      toolCallId: tc.toolCallId,
      title: t(locale, tool.draft.external ? "draft.reviewExternal" : "draft.review"),
      detailCode: { text: draftReview(tool.draft), lang: "diff" },
      options,
    };
  }
  const input =
    (tc.rawInput ?? tool.rawInput) && typeof (tc.rawInput ?? tool.rawInput) === "object"
      ? ((tc.rawInput ?? tool.rawInput) as Record<string, unknown>)
      : {};

  const diffPart =
    tc.content?.find((c) => c.type === "diff") ??
    tool.content.find((c) => c.type === "diff");
  if (diffPart && diffPart.type === "diff") {
    const res = buildDiffHunks(diffPart.oldText, diffPart.newText);
    if (res.hunks.length > 0) {
      return {
        toolCallId: tc.toolCallId,
        title: tc.title || tool.title || t(locale, "approval.editFile", { path: diffPart.path }),
        notes: [diffPart.path],
        detailDiff: { hunks: res.hunks, lang: guessLangFromPath(diffPart.path) },
        options,
      };
    }
  }

  const cmd =
    typeof input.CommandLine === "string"
      ? input.CommandLine
      : typeof input.command === "string"
        ? input.command
        : typeof input.cmd === "string"
          ? input.cmd
          : undefined;
  if (cmd) {
    return {
      toolCallId: tc.toolCallId,
      title: tc.title || tool.title || t(locale, "approval.runCommand"),
      notes: shellApprovalNotes(cmd, input, locale),
      detailCode: { text: cmd, lang: "bash" },
      options,
    };
  }

  if (Object.keys(input).length > 0) {
    return {
      toolCallId: tc.toolCallId,
      title:
        tc.title ||
        tool.title ||
        t(locale, "approval.allowTool", { name: tc.name || t(locale, "transcript.tool.generic") }),
      detailCode: { text: JSON.stringify(input, null, 2), lang: "json" },
      options,
    };
  }

  return {
    toolCallId: tc.toolCallId,
    title:
      tc.title ||
      tool.title ||
      t(locale, "approval.allowTool", { name: tc.name || t(locale, "transcript.tool.generic") }),
    options,
  };
}

function loadCustomAntigravitySvg(): string | null {
  const iconPath = join(
    homedir(),
    "AppData",
    "Local",
    "Tern",
    "acp",
    "icons",
    "antigravity-acp.svg",
  );
  try {
    if (existsSync(iconPath)) {
      const content = readFileSync(iconPath, "utf8");
      if (content.includes("<svg")) return content;
    }
  } catch {
    // use embedded SVG
  }
  return null;
}

function loadAntigravityLogo(): string {
  return loadCustomAntigravitySvg() ?? ANTIGRAVITY_LOGO_SVG;
}

function extractBlockText(block: AcpContentBlock): string {
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "resource" && block.resource?.text) return block.resource.text;
  return "";
}

function formatCompactAge(iso?: string | null, locale: Locale = "en"): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return t(locale, "time.now");
  if (diffSec < 3600) return t(locale, "time.m", { n: Math.floor(diffSec / 60) });
  if (diffSec < 86400) return t(locale, "time.h", { n: Math.floor(diffSec / 3600) });
  return t(locale, "time.d", { n: Math.floor(diffSec / 86400) });
}

function formatSessionTooltip(iso?: string | null): string | undefined {
  if (!iso) return undefined;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function classifySessionDateGroup(iso?: string | null, locale: Locale = "en"): string {
  if (!iso) return t(locale, "time.earlier");
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return t(locale, "time.earlier");
  const now = new Date();
  const d = new Date(ts);
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const startWeek = startToday - 6 * 86_400_000;
  if (ts >= startToday) return t(locale, "time.today");
  if (ts >= startYesterday) return t(locale, "time.yesterday");
  if (ts >= startWeek) return t(locale, "time.thisWeek");
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function capitalize(s: string): string {
  if (!s) return s;
  return s[0]!.toUpperCase() + s.slice(1);
}

function loadSettings(): UiSettings {
  const parsed = readOmpSettings() as Partial<UiSettings>;
  const merged: UiSettings = { ...DEFAULT_SETTINGS, ...parsed };
  merged.language = normalizeLanguagePreference(parsed.language);
  merged.sandboxMode =
    parsed.sandboxMode === "on" || parsed.sandboxMode === "off" ? parsed.sandboxMode : "inherit";
  merged.splashStyle = normalizeSplashStyle(parsed.splashStyle);
  merged.projectMcpMode = normalizeProjectMcpMode(parsed.projectMcpMode);
  merged.ompPredictionModel = isOmpSelector(parsed.ompPredictionModel) ? parsed.ompPredictionModel : undefined;
  merged.ompPrediction = parsed.ompPrediction === true && !!merged.ompPredictionModel;
  merged.ompAlternatives = parsed.ompAlternatives === true;
  merged.ompPredictionTimeoutMs = normalizePredictionTimeout(parsed.ompPredictionTimeoutMs);
  merged.ompFind = parsed.ompFind === true;
  merged.ompTools = parsed.ompTools === true;
  merged.ompTodo = parsed.ompTodo === true;
  merged.ompBash = parsed.ompBash === true;
  merged.ompWrite = parsed.ompWrite === true;
  merged.ompEdit = parsed.ompEdit === true;
  merged.gitViewMode =
    parsed.gitViewMode === "file" ||
    parsed.gitViewMode === "split" ||
    parsed.gitViewMode === "inline" ||
    parsed.gitViewMode === "hunks"
      ? parsed.gitViewMode
      : "split";
  return merged;
}

function saveSettings(settings: UiSettings): void {
  updateOmpSettings(settings as unknown as Record<string, unknown>);
}

function buildModelMark(nameOrId: string): { text: string; icon?: string } | undefined {
  const low = nameOrId.toLowerCase();
  if (
    low.includes("gemini") ||
    low.includes("google") ||
    low.includes("neon") ||
    low.includes("carbon") ||
    low.includes("hydrogen") ||
    low.includes("argon")
  ) {
    return { text: "Google", icon: "provider:google" };
  }
  if (low.includes("claude") || low.includes("opus") || low.includes("sonnet") || low.includes("haiku")) {
    return { text: "Anthropic", icon: "provider:anthropic" };
  }
  return undefined;
}

function fileCompletionItem(
  file: FileEntry, mention: boolean, hits: Array<[number, number]>, directoryLabel?: string,
): PickerItemData {
  return {
    id: `file:${file.path}`,
    label: file.name,
    detail: file.dir || undefined,
    icon: file.directory ? "folder" : "file",
    insertText: (mention ? "@" : "") + file.path.replaceAll(" ", "\\ ") + (file.directory ? "" : " "),
    keepOpen: file.directory,
    value: file.directory ? directoryLabel : undefined,
    mono: true,
    hits,
  };
}

function classifyFileScope(fileName: string): "code" | "docs" | "images" {
  if (/\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(fileName)) return "images";
  if (/\.(md|mdx|txt|json|jsonc|yml|yaml|toml|csv|xml|ini|conf)$/i.test(fileName)) return "docs";
  return "code";
}

function extractToolCopyText(tool: ToolBlock, locale: Locale): string {
  if (tool.draft) return draftReview(tool.draft);
  if (isOmpBash(tool)) return shellOutput(tool, locale).text;
  const output = ompCopyText(tool);
  if (output !== undefined) return output;
  const chunks: string[] = [];
  let index = 0;
  let mediaIndex = 0;
  for (const part of tool.content) {
    while (tool.media?.[mediaIndex]?.after === index) {
      chunks.push(mediaText(tool.media[mediaIndex++]!, locale));
    }
    index++;
    if (part.type === "diff") {
      const hunks = buildDiffHunks(part.oldText, part.newText).hunks;
      if (hunks.length > 0) {
        chunks.push(
          hunks
            .map((h) => `@@ -${h.oldStart} +${h.newStart} @@\n${h.lines.join("\n")}`)
            .join("\n"),
        );
      } else {
        chunks.push(part.newText);
      }
    } else if (part.type === "content" && part.content.type === "text" && part.content.text) {
      chunks.push(part.content.text);
    }
  }
  while (tool.media && mediaIndex < tool.media.length) {
    chunks.push(mediaText(tool.media[mediaIndex++]!, locale));
  }
  if (chunks.length === 0 && tool.rawOutput !== undefined && tool.rawOutput !== null) {
    chunks.push(
      typeof tool.rawOutput === "string"
        ? tool.rawOutput
        : JSON.stringify(safeToolOutput(tool.rawOutput), null, 2),
    );
  }
  if (
    chunks.length === 0 &&
    tool.rawInput &&
    typeof tool.rawInput === "object" &&
    !Array.isArray(tool.rawInput)
  ) {
    const inp = tool.rawInput as Record<string, unknown>;
    for (const k of ["CommandLine", "command", "cmd"]) {
      const v = inp[k];
      if (typeof v === "string" && v.trim()) {
        chunks.push(v);
        break;
      }
    }
  }
  return chunks.join("\n").trim();
}
