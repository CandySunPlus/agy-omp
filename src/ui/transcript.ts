import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { QueuedMessageMode } from "../acp/agy-settings.ts";
import type { DraftView } from "../acp/draft-stream.ts";
import { draftKind } from "../acp/drafts.ts";
import type { ShellJobs } from "../acp/jobs.ts";
import type { ProjectMcpMode } from "../acp/omp-settings.ts";
import { ompToolNode } from "./omp-tools.ts";
import type { SubagentView } from "../acp/subagents.ts";
import type { TodoEntry } from "../acp/todo.ts";
import type {
  AcpPermissionOption,
  AcpToolCallContent,
  AcpToolCallLocation,
  AcpToolKind,
  AcpToolStatus,
} from "../acp/types.ts";
import { type AttachedImage, formatImageMeta, type PastedTextChip } from "../editor/clipboard.ts";
import { assistantMediaNode, type MediaBlock, toolGallery } from "./media.ts";
import {
  getIntlLocaleTag,
  type LanguagePreference,
  type Locale,
  localeFromSettings,
  t,
} from "../i18n/index.ts";
import type { TspNode } from "../tsp/types.ts";
import { AGY_OMP_VERSION } from "../version.ts";
import { buildActivity, extractToolExitCode, toolAction, toolCancelled, toolDenied, toolFailed } from "./activity.ts";
import { formatDiffStat, getToolDiff } from "./diff-util.ts";
import { draftBody } from "./draft.ts";
import { type McpCall, type ReadLocation, readLocation, record } from "./tool-input.ts";
import { argumentSummary, jsonResult, outputValue, readExcerpt, searchResults, toolErrorText, webResults } from "./tool-results.ts";
import { buildJobWait } from "./jobs.ts";
import { checklistPhases } from "./todo.ts";
import { buildTaskBatch, taskBatchEnd, taskState } from "./task-batch.ts";
import { agentTool, taskBrief, taskModel } from "./task-brief.ts";
import { replyFigures, writtenFigure } from "./reply-figures.ts";
import { isOmpBash, shellCwd, shellInput, type ShellOutput, shellOutput, shellText } from "./shell.ts";
import type { FleetState } from "./fleet.ts";
import { appendThread, buildFleetReceipt, buildFleetSent, type FleetIndex, fleetIndex, markFleetReferences } from "./fleet-thread.ts";
import type { SplashStyle } from "./splash/art.ts";
import { buildProgressNode, buildTurnFooter, buildWaitingNode, type TurnSummary, type TurnTrace } from "./turn.ts";

export const ANTIGRAVITY_LOGO_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="M14.1452 14.6818C14.9937 15.3182 16.2664 14.894 15.0997 13.7273C11.5998 10.3333 12.3421 1 7.99366 1C3.64518 1 4.3876 10.3333 0.887603 13.7273C-0.385123 15 0.993664 15.3182 1.84215 14.6818C5.13002 12.4545 4.9179 8.5303 7.99366 8.5303C11.0694 8.5303 10.8573 12.4545 14.1452 14.6818Z" fill="currentColor"/>
</svg>
`;

export interface ThoughtBlock {
  id: string;
  text: string;
  startedAt: number;
  endedAt?: number;
  live: boolean;
}

export interface ToolBlock {
  draft?: DraftView;
  jobWait?: readonly import("../acp/jobs.ts").ShellJob[];
  openJob?: string;
  id: string;
  toolCallId: string;
  name: string;
  title: string;
  kind: AcpToolKind;
  status: AcpToolStatus | "cancelled";
  startedAt: number;
  endedAt?: number;
  content: AcpToolCallContent[];
  media?: MediaBlock[];
  locations: AcpToolCallLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
  subagent?: SubagentView;
  approved?: "once" | "session" | "always" | "denied";
  exitCode?: number;
  intent?: string;
  note?: string;
  pendingApproval?: {
    title: string;
    options: AcpPermissionOption[];
    selectedOptionId: string;
  };
}

export type TranscriptItem =
  | {
      id: string;
      kind: "prompt";
      at: number;
      text: string;
      images?: AttachedImage[];
      pastedTexts?: PastedTextChip[];
      isSteer?: boolean;
      marks?: PromptMark[];
    }
  | { id: string; kind: "thought"; at: number; data: ThoughtBlock }
  | { id: string; kind: "plan"; at: number; entries: TodoEntry[]; status: "running" | "done" | "unfinished" }
  | { id: string; kind: "turn"; at: number; durationMs: number; turn: TurnSummary }
  | { id: string; kind: "tool"; at: number; data: ToolBlock }
  | { id: string; kind: "receipt"; at: number; agent: SubagentView }
  | { id: string; kind: "sent"; at: number; agent: SubagentView; text: string }
  | { id: string; kind: "media"; at: number; data: MediaBlock }
  | {
      id: string;
      kind: "reply";
      at: number;
      text: string;
      live: boolean;
      durationMs?: number;
      turn?: TurnSummary;
      interrupted?: boolean;
    }
  | {
      id: string;
      kind: "agent-notice";
      compaction?: boolean;
      at: number;
      severity: "info" | "warning" | "error";
      title: string;
      description?: string;
    }
  | {
      id: string;
      kind: "notice";
      at: number;
      severity: "info" | "warning" | "error";
      text: string;
      action?: { label: string; act: string };
    };

export interface UiSettings {
  diffMode: "auto" | "unified" | "split";
  gitViewMode?: "file" | "split" | "inline" | "hunks";
  foldThinking: boolean;
  toolPreviewLines: number;
  showRate: boolean;
  showUsage: boolean;
  language?: LanguagePreference;
  syncAgySettings?: boolean;
  queuedMessages?: QueuedMessageMode;
  recentCommands?: string[];
  permissionStyle?: "inline" | "dock" | "modal";
  sandboxMode?: "inherit" | "on" | "off";
  showTodoHud?: boolean;
  useToasts?: boolean;
  startupSplash?: boolean;
  splashStyle?: SplashStyle;
  compactThinkingLevel?: boolean;
  secretPasteGuard?: boolean;
  attachmentStyle?: "tile" | "chip" | "pill";
  autocompleteStyle?: "bar" | "list";
  hostChips?: Array<"place" | "git" | "pull">;
  defaultMode?: string;
  projectMcpMode?: ProjectMcpMode;
  ompPredictionModel?: string;
  ompPrediction?: boolean;
  ompAlternatives?: boolean;
  ompPredictionTimeoutMs?: number;
  ompFind?: boolean;
  ompTools?: boolean;
  ompTodo?: boolean;
  ompBash?: boolean;
  ompWrite?: boolean;
  ompEdit?: boolean;
}

export interface ToastData {
  id: number;
  text: string;
  sub?: string;
  tone: "success" | "info" | "warning" | "error";
  ttl?: number;
  action?: string;
  label?: string;
}

export interface TranscriptContext {
  jobs?: Pick<ShellJobs, "get">;
  reader?: TspNode[];
  supportsAnsiKind?: boolean;
  supportsCodeKind?: boolean;
  fleet?: FleetState;
  agentIndex?: FleetIndex;
  subagents?: readonly SubagentView[];
  agentName: string;
  agentVersion: string;
  appVersion?: string;
  cwd: string;
  modelLabel: string;
  modeLabel: string;
  effortLabel: string | null;
  isOrchestrator?: boolean;
  orchestratorSummary?: string | null;
  skillCount?: number;
  logoBlobId?: string | null;
  hour12?: boolean;
  toolsExpandedAll?: boolean;
  planCollapsed?: boolean;
  connecting: boolean;
  connectionError: string | null;
  items: TranscriptItem[];
  settings: UiSettings;
  locale?: Locale;
  toast?: ToastData | null;
  supportsJsonKind?: boolean;
  supportsImageKind?: boolean;
  supportsMediaKind?: boolean;
  supportsShellKind?: boolean;
  supportsMdKind?: boolean;
  supportsSectionKind?: boolean;
  supportsAgentKind?: boolean;
  autoGraph?: boolean;
  supportsWebKind?: boolean;
  supportsStatsKind?: boolean;
  supportsTreeKind?: boolean;
  supportsButtonKind?: boolean;
  request?: TurnTrace;
  now: number;
}

export function buildMainRegion(ctx: TranscriptContext): TspNode {
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const children = ctx.reader ?? [buildWelcomeCard(ctx, locale)];

  let seenMedia: Set<string> | undefined;
  const index = ctx.agentIndex ?? fleetIndex(ctx.subagents);
  const renderTool = (tool: ToolBlock) => buildToolNode(tool, ctx, index);
  let promptId: string | undefined;
  let plan: Extract<TranscriptItem, { kind: "plan" }> | undefined;
  for (let i = 0; !ctx.reader && i < ctx.items.length; i++) {
    const item = ctx.items[i]!;
    switch (item.kind) {
      case "prompt":
        promptId = item.id;
        plan = undefined;
        seenMedia?.clear();
        children.push(buildPromptNode(item, ctx, locale));
        break;
      case "thought":
        children.push(buildThoughtReplyNode(item.id, item.at, item.data, ctx, locale));
        break;
      case "plan":
        plan = item;
        children.push(buildPlanToolNode(item, ctx, locale));
        break;
      case "turn":
        children.push(buildTurnFooter(`main.${item.id}`, item.durationMs, item.turn, ctx, locale));
        break;
      case "tool": {
        if (item.data.subagent && ctx.supportsAgentKind) {
          const end = taskBatchEnd(ctx.items, i);
          if (end > i + 1) {
            children.push(buildTaskBatch(ctx.items, i, end, locale, ctx.now, renderTool));
            i = end - 1;
            break;
          }
        }
        const activity = buildActivity(ctx.items, i, locale, renderTool);
        children.push(activity?.node ?? renderTool(item.data));
        if (activity || item.data.media) {
          const gallery = toolGallery(ctx, i, activity?.count ?? 1, seenMedia ??= new Set(), locale);
          if (gallery) children.push(gallery);
        }
        if (activity) i += activity.count - 1;
        break;
      }
      case "media":
        children.push(assistantMediaNode(item, ctx, locale));
        break;
      case "sent":
        children.push(buildFleetSent(item, locale, index));
        break;
      case "receipt":
        children.push(buildFleetReceipt(item, ctx, locale, index));
        break;
      case "reply":
        children.push(buildTextReplyNode(item, ctx, locale, promptId, index));
        break;
      case "agent-notice":
        children.push(buildAgentNoticeNode(item));
        break;
      case "notice":
        children.push(buildNoticeRowNode(item));
        break;
    }
  }

  if (!ctx.reader && ctx.request) {
    const step = plan?.status === "running" ? plan.entries.find(e => e.status === "in_progress")?.content : undefined;
    const progress = buildProgressNode(ctx.request, ctx.now, locale, step);
    if (progress) children.push(progress);
    const wait = buildWaitingNode(ctx.request, ctx, locale);
    if (wait) children.push(wait);
  }
  if (ctx.toast) {
    children.push({
      id: `main.toast.${ctx.toast.id}`,
      k: "toast",
      p: {
        key: `toast-${ctx.toast.id}`,
        role: "omp.toast.status",
        text: ctx.toast.text,
        ...(ctx.toast.sub ? { sub: ctx.toast.sub.slice(0, 120) } : {}),
        tone: ctx.toast.tone,
        ...(ctx.toast.ttl !== undefined ? { ttl: ctx.toast.ttl } : {}),
        ...(ctx.toast.action ? { action: ctx.toast.action } : {}),
        ...(ctx.toast.label ? { label: ctx.toast.label } : {}),
      },
    });
  }

  return {
    id: "main",
    k: "col",
    c: children,
  };
}

export function formatWelcomeVersion(opts: {
  connecting: boolean;
  agentVersion: string;
  appVersion?: string;
  locale: Locale;
}): string {
  const appVer = (opts.appVersion ?? AGY_OMP_VERSION).trim().replace(/^v/, "");
  const agentVer = opts.agentVersion.trim().replace(/^v/, "");
  if (opts.connecting) {
    return appVer
      ? `${t(opts.locale, "common.connecting")} · agy-omp ${appVer}`
      : t(opts.locale, "common.connecting");
  }
  if (agentVer && appVer) {
    return `agy ${agentVer} · agy-omp ${appVer}`;
  }
  if (agentVer) {
    return `agy ${agentVer}`;
  }
  if (appVer) {
    return `agy-omp ${appVer}`;
  }
  return "";
}

function buildWelcomeCard(ctx: TranscriptContext, locale: Locale): TspNode {
  const lockupChildren: TspNode[] = [];

  if (ctx.logoBlobId) {
    lockupChildren.push({
      id: "main.e0.lockup.logo",
      k: "image",
      p: {
        key: "logo",
        role: "omp.welcome.logo",
        blob: ctx.logoBlobId,
        alt: "Antigravity",
        w: 52,
        h: 52,
      },
    });
  }

  const markChildren: TspNode[] = [
    {
      id: "main.e0.lockup.mark.wordmark",
      k: "text",
      p: {
        spans: [{ t: "Antigravity", s: "strong" }],
        key: "wordmark",
        role: "omp.welcome.wordmark",
        wrap: "none",
      },
    },
  ];

  const landing = ctx.items.length === 0 && !ctx.connectionError;
  const versionText = landing
    ? (ctx.connecting ? t(locale, "common.connecting") : ctx.agentVersion.trim())
    : formatWelcomeVersion({
        connecting: ctx.connecting,
        agentVersion: ctx.agentVersion,
        appVersion: ctx.appVersion,
        locale,
      });
  if (versionText) {
    markChildren.push({
      id: "main.e0.lockup.mark.version",
      k: "text",
      p: {
        spans: [{ t: versionText, s: landing ? "dim" : "dim mono" }],
        key: "version",
        role: "omp.welcome.version",
        wrap: "none",
      },
    });
  }

  lockupChildren.push({
    id: "main.e0.lockup.mark",
    k: "col",
    p: {
      key: "mark",
      role: "omp.welcome.mark",
    },
    c: markChildren,
  });

  const cardChildren: TspNode[] = [
    {
      id: "main.e0.lockup",
      k: "row",
      p: {
        key: "lockup",
        role: "omp.welcome.lockup",
        align: "center",
        gap: "md",
      },
      c: lockupChildren,
    },
  ];

  // Tern recognizes the empty session by its top-level welcome card.
  if (landing) {
    return {
      id: "main.e0",
      k: "card",
      p: { key: "e0", role: "omp.welcome" },
      c: cardChildren,
    };
  }

  cardChildren.push(
    {
      id: "main.e0.tip",
      k: "row",
      p: {
        key: "tip",
        role: "omp.welcome.tip",
        align: "start",
        gap: "sm",
      },
      c: [
        {
          id: "main.e0.tip.icon",
          k: "icon",
          p: {
            name: "lightbulb",
            key: "icon",
            role: "omp.welcome.tip-icon",
          },
        },
        {
          id: "main.e0.tip.text",
          k: "text",
          p: {
            text: t(locale, "transcript.welcome.tip"),
            key: "text",
            role: "omp.welcome.tip-text",
            wrap: "word",
          },
        },
      ],
    },
  );

  if (ctx.connectionError) {
    cardChildren.push({
      id: "main.e0.err",
      k: "text",
      p: {
        key: "err",
        role: "omp.errorBanner",
        tone: "error",
        text: ctx.connectionError,
        wrap: "word",
      },
    });
  }

  return {
    id: "main.e0",
    k: "col",
    p: {
      key: "e0",
      role: "omp.welcome.block",
      chatPart: "welcome",
    },
    c: [
      { id: "main.e0.top", k: "spacer", p: { key: "top", size: "sm" } },
      {
        id: "main.e0.card",
        k: "card",
        p: {
          key: "welcome",
          role: "omp.welcome",
        },
        c: cardChildren,
      },
      { id: "main.e0.bot", k: "spacer", p: { key: "bot", size: "sm" } },
    ],
  };
}

type PromptMark = { t: string; s: string; href?: string; expansion?: string };

export function promptMarks(
  text: string,
  cwd: string,
  pastes?: PastedTextChip[],
  skillPath?: (name: string) => string | undefined,
): PromptMark[] {
  const marks: PromptMark[] = [];
  if (pastes) {
    for (const paste of pastes) {
      marks.push({ t: paste.token, s: "code", expansion: paste.content });
    }
  }
  if (!text.includes("@") && !text.includes("/")) return marks;
  const seen = new Set<string>();
  for (const match of text.matchAll(/(?:^|\s)(@[^\s@]+|\/[\w:-]+)(?=\s|$|[.,!?;])/g)) {
    const token = match[1]!.replace(/[.,!?;]+$/, "");
    if (seen.has(token)) continue;
    seen.add(token);
    if (token.startsWith("@")) {
      if (token.length > 1) {
        marks.push({ t: token, s: "path", href: buildFileHref(token.slice(1), cwd) });
      }
    } else {
      const path = skillPath?.(token.replace(/^\/(?:skill:)?/i, ""));
      if (path || /^\/skill:/i.test(token)) {
        marks.push({ t: token, s: "accent", ...(path ? { href: buildFileHref(path, cwd) } : {}) });
      }
    }
  }
  return marks;
}

function buildPromptNode(
  item: Extract<TranscriptItem, { kind: "prompt" }>,
  ctx: TranscriptContext,
  locale: Locale,
): TspNode {
  const baseId = `main.${item.id}`;
  const children: TspNode[] = [
    {
      id: `${baseId}.tools`,
      k: "row",
      p: {
        key: "tools",
        role: "omp.user.tools",
        gap: "xs",
        align: "center",
      },
      c: [
        {
          id: `${baseId}.tools.copy`,
          k: "icon",
          p: {
            name: "copy",
            key: "copy",
            role: "omp.user.tool",
            title: t(locale, "transcript.prompt.copy"),
            aria: t(locale, "transcript.prompt.copy"),
            actions: { click: "copy-message" },
          },
        },
        {
          id: `${baseId}.tools.edit`,
          k: "icon",
          p: {
            name: "pen",
            key: "edit",
            role: "omp.user.tool",
            title: t(locale, "transcript.prompt.edit"),
            aria: t(locale, "transcript.prompt.edit"),
            actions: { click: "edit-message" },
          },
        },
        {
          id: `${baseId}.tools.dot`,
          k: "text",
          p: {
            text: "·",
            key: "dot",
          },
        },
        {
          id: `${baseId}.tools.time`,
          k: "text",
          p: {
            spans: [{ t: formatClockTime(item.at, ctx.hour12, locale), s: "dim" }],
            key: "time",
            role: "omp.user.time",
            title: formatFullTimestamp(item.at, locale),
          },
        },
      ],
    },
  ];

  if (item.isSteer) {
    children.push({
      id: `${baseId}.badges`, k: "row",
      p: { key: "badges", role: "omp.user.badges", gap: "xs", justify: "end" },
      c: [{ id: `${baseId}.steered`, k: "badge",
        p: { key: "steered", text: t(locale, "transcript.prompt.steered"), tone: "accent" } }],
    });
  }

  if (item.images && item.images.length > 0) {
    children.push({
      id: `${baseId}.images`,
      k: "row",
      p: {
        key: "images",
        role: "omp.user.images",
        gap: "sm",
        wrap: true,
        align: "start",
      },
      c: item.images.map((img, idx) => ({
        id: `${baseId}.images.${img.id}`,
        k: "image",
        p: {
          key: img.id,
          role: "omp.user.image",
          blob: img.blobId,
          alt: img.name || `#${idx + 1}`,
          title: `${img.name} · ${formatImageMeta(img)}`,
          ...(img.width ? { w: img.width } : {}),
          ...(img.height ? { h: img.height } : {}),
        },
      })),
    });
  }

  if (item.text.length > 0 || !item.images || item.images.length === 0) {
    const marks = item.marks ?? promptMarks(item.text, ctx.cwd, item.pastedTexts);
    children.push({
      id: `${baseId}.body`,
      k: "md",
      p: {
        text: item.text,
        key: "body",
        ...(marks.some(mark => mark.s === "accent" && mark.t.startsWith("/")) ? { role: "omp.skill.prompt" } : {}),
        ...(marks.length ? { marks } : {}),
      },
    });
  }

  return {
    id: baseId,
    k: "card",
    p: {
      key: item.id,
      role: "omp.user",
      tone: "user",
      chatPart: "prompt",
      at: item.at,
      actions: {
        hold: [
          { id: `copy-message=${item.id}`, label: t(locale, "transcript.prompt.copy"), icon: "copy" },
          { id: `edit-message=${item.id}`, label: t(locale, "transcript.prompt.edit"), icon: "pen" },
        ],
      },
    },
    c: children,
  };
}

function buildThoughtReplyNode(
  itemId: string,
  at: number,
  thought: ThoughtBlock,
  ctx: TranscriptContext,
  locale: Locale,
): TspNode {
  const replyId = `main.${itemId}`;
  const secId = `${replyId}.th`;
  const took = thought.endedAt ? Math.max(0, thought.endedAt - thought.startedAt) : undefined;

  const headNode: TspNode = thought.live
    ? {
        id: `${secId}.head`,
        k: "row",
        p: {
          key: "head",
          gap: "sm",
        },
        c: [
          {
            id: `${secId}.head.spin`,
            k: "spinner",
            p: {
              key: "spin",
              role: "omp.thinking.spin",
              style: "starburst",
            },
          },
          {
            id: `${secId}.head.label`,
            k: "text",
            p: {
              spans: [{ t: t(locale, "transcript.thought.live"), s: "muted" }],
              key: "label",
            },
          },
          {
            id: `${secId}.head.age`,
            k: "elapsed",
            p: {
              key: "age",
              format: "short",
              age: Math.max(0, ctx.now - thought.startedAt),
            },
          },
        ],
      }
    : {
        id: `${secId}.head`,
        k: "text",
        p: {
          spans: [{ t: t(locale, "transcript.thought.done"), s: "muted" }],
          key: "head",
        },
      };

  const collapsed = ctx.settings.foldThinking ? true : !thought.live;

  return {
    id: replyId,
    k: "col",
    p: {
      key: itemId,
      role: "omp.assistant",
      chatPart: "reply",
      at,
    },
    c: [
      {
        id: secId,
        k: "section",
        p: {
          key: "th",
          role: thought.live ? "omp.thinking.live" : "omp.thinking",
          chatPart: "thought",
          live: thought.live,
          collapsible: true,
          collapsed,
          head: `${secId}.head`,
          ...(took !== undefined ? { took } : {}),
        },
        c: [
          headNode,
          {
            id: `${secId}.body`,
            k: "md",
            p: {
              text: thought.text,
              key: "body",
              ...(thought.live ? { stream: true } : {}),
            },
          },
        ],
      },
    ],
  };
}

function buildPlanToolNode(
  item: Extract<TranscriptItem, { kind: "plan" }>,
  ctx: TranscriptContext,
  locale: Locale,
): TspNode {
  const baseId = `main.${item.id}`;
  const doneCount = item.entries.filter((e) => e.status === "completed").length;
  const totalCount = item.entries.length;
  const next = item.status === "unfinished" && item.entries.find(entry => entry.status !== "completed");

  return {
    id: baseId,
    k: "tool",
    p: {
      name: "todo",
      key: item.id,
      role: "omp.tool.todo",
      title: t(locale, "transcript.plan.title"),
      target: `${doneCount}/${totalCount}${item.status === "unfinished" ? ` · ${t(locale, "turn.unfinished")}` : ""}`,
      targetKind: "text",
      status: item.status === "unfinished" ? "cancelled" : item.status,
      frame: "card",
      collapsible: true,
      collapsed: Boolean(ctx.planCollapsed),
      preview: "none",
    },
    c: [
      {
        id: `${baseId}.list`,
        k: "checklist",
        p: {
          key: "list",
          mode: "full",
          phases: checklistPhases(item.entries, { locale, running: item.status === "running" }),
        },
      },
      ...(next ? [{ id: `${baseId}.remaining`, k: "text", p: {
        role: "omp.notice.todo", tone: "warning", wrap: "word", text: `${t(locale, "turn.unfinished")} · ${next.content}`,
      } }] : []),
    ],
  };
}

// Count logical rows without allocating one string per line. A final LF ends
// the last row; it does not add another empty row.
function lineCount(text: string): number {
  let count = text && !text.endsWith("\n") ? 1 : 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) count++;
  return count;
}

function lineLabel(locale: Locale, count: number): string {
  return count === 1 ? t(locale, "git.review.oneLine") : t(locale, "git.review.lines", { count });
}

function buildDraftNode(
  base: string, tool: ToolBlock, kind: DraftView["kind"], ctx: TranscriptContext, locale: Locale,
): TspNode {
  const view = tool.draft;
  const denied = toolDenied(tool);
  const cancelled = !denied && toolCancelled(tool);
  const failed = !cancelled && (!!view?.error || toolFailed(tool));
  const discarded = cancelled || failed;
  const approval = !discarded && view && tool.pendingApproval;
  const streaming = !!view?.live && !approval && !discarded;
  const status = cancelled ? "cancelled" : failed ? "error" : streaming ? "running" : mapToolStatus(tool.status);
  const finished = !approval && (discarded || status === "done");
  const children = view ? draftBody(base, view, ctx, streaming, guessLangFromPath) : [];
  const title = t(locale, kind === "edit" ? "draft.edit" : "draft.write");
  const reason = denied ? t(locale, "transcript.tool.denied") : view?.error ||
    (failed ? t(locale, "transcript.tool.failed") : undefined);
  return {
    id: base, k: "tool",
    p: {
      key: base, name: kind, role: `omp.tool.${kind}`, frame: "card",
      title: discarded ? `${title} · ${t(locale, "draft.discarded")}` :
        streaming ? `${title} · ${t(locale, "draft.streaming")}` : title,
      status, at: tool.startedAt,
      ...(reason ? { intent: reason } : {}),
      ...(discarded ? { tone: cancelled ? "info" : denied ? "warning" : "error" } : {}),
      ...(denied ? { approved: "denied" } : tool.approved ? { approved: tool.approved } : {}),
      collapsible: finished && children.length > 0,
      collapsed: finished && !ctx.toolsExpandedAll,
      preview: finished && children.length ? { lines: Math.max(3, ctx.settings.toolPreviewLines || 10) } : "none",
      ...(approval ? buildInlineApprovalProps({
        ...approval, title: t(locale, view?.external ? "draft.reviewExternal" : "draft.review"),
      }, locale) : {}),
    },
    c: children,
  };
}

// A draft is mounted before ACP allocates a call ID. Keep its local identity
// distinct from the call namespace and stable through approval and completion.
export function toolNodeId(tool: ToolBlock): string {
  return tool.draft ? `main.draft:${tool.id}` : `main.tool:${tool.toolCallId}`;
}

export function buildToolNode(tool: ToolBlock, ctx: TranscriptContext, index?: FleetIndex): TspNode {
  const locale = localeFromSettings(ctx.settings, ctx.locale);
  const baseId = toolNodeId(tool);
  const draft = tool.draft?.kind ?? draftKind(tool.name);
  if (draft) return buildDraftNode(baseId, tool, draft, ctx, locale);
  if (tool.subagent) return buildTaskNode(baseId, tool, tool.subagent, ctx, locale, index ?? fleetIndex(ctx.subagents ?? [tool.subagent]));
  if (tool.jobWait?.length && !tool.pendingApproval && !tool.media?.length && tool.status !== "failed" && tool.status !== "cancelled") {
    return buildJobWait(baseId, tool, tool.jobWait, ctx, locale);
  }
  const enhanced = ompToolNode(baseId, tool, ctx.cwd, !!ctx.toolsExpandedAll, locale);
  if (enhanced) return enhanced;
  const mapped = mapToolPresentation(tool, ctx.cwd, locale);
  const shell = mapped.ompName === "bash" ? shellOutput(tool, locale) : undefined;
  const exitCode = shell ? shell.exitCode : extractToolExitCode(tool);
  const denied = toolDenied(tool);
  const cancelled = !denied && toolCancelled(tool);
  const output = record(tool.rawOutput);
  const tspStatus = cancelled ? "cancelled" : toolFailed(tool, exitCode ?? 0) ? "error" : mapToolStatus(tool.status);
  let previewLines = Math.max(3, ctx.settings.toolPreviewLines || 10);
  const took = tool.endedAt !== undefined ? Math.max(0, tool.endedAt - tool.startedAt) : undefined;
  const age =
    tspStatus === "running" || tspStatus === "pending"
      ? Math.max(0, ctx.now - tool.startedAt)
      : undefined;

  if (shell) {
    return buildBashToolNode(
      baseId,
      tool,
      mapped,
      tspStatus,
      shell,
      previewLines,
      age,
      took,
      ctx,
      locale,
    );
  }

  const bodyChildren: TspNode[] = [];
  const meta: string[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  const firstDiff = tool.content.findIndex((part) => part.type === "diff");
  const hasDiff = firstDiff !== -1;
  const multiDiff = hasDiff && firstDiff !== tool.content.findLastIndex((part) => part.type === "diff");
  const diffPaths = multiDiff ? new Set<string>() : undefined;
  let childIdx = 0;

  const failed = tspStatus === "error" || cancelled;
  const canPreview = !hasDiff && !tool.pendingApproval && tspStatus === "done" && !tool.media?.length;
  const search = mapped.ompName === "grep" || mapped.ompName === "find" || mapped.ompName === "glob";
  const tone = cancelled ? "info" : denied ? "warning" : failed ? "error" : undefined;
  let intent = tool.intent;
  if (failed) {
    const fallback = t(locale, denied ? "transcript.tool.denied" : cancelled ? "transcript.tool.cancelled" : "transcript.tool.failed");
    const message = denied || cancelled ? fallback : toolErrorText(tool, fallback);
    const first = message.split("\n", 1)[0].trim();
    const gist = first.length > 120 ? `${first.slice(0, 119)}…` : first;
    // Tern's folded work line shows intent instead of the head, not its meta.
    // Keep short errors visible even when there's no body to expand.
    const label = intent || (mapped.target ? `${mapped.verb} ${mapped.target}` : mapped.verb);
    intent = label === gist ? label : `${label} · ${gist}`;
    if (mapped.ompName === "read" || search || denied || cancelled) meta.push(gist);
    if (!meta.length || gist !== message || search) {
      const json = message.includes("\n") && /^[{[]/.test(message);
      bodyChildren.push({
        id: `${baseId}.error`, k: json ? "code" : "text",
        p: { key: "error", role: "omp.tool.error", text: message, tone, ...(json ? { lang: "json" } : { wrap: "word" }) },
      });
    }
  } else if (canPreview && search) {
    const results = searchResults(tool, mapped.ompName, ctx.cwd, locale, baseId);
    if (results) {
      for (const node of results.nodes) bodyChildren.push(node);
      meta.push(results.summary);
    }
  } else if (canPreview && mapped.ompName === "web" && tool.rawOutput != null &&
             (!tool.content.length || typeof tool.rawOutput === "object")) {
    const results = webResults(tool.rawOutput, baseId, ctx.cwd, ctx.supportsMdKind);
    if (results) {
      let sources = 0;
      for (const node of results) {
        if (node.p?.role === "omp.tool.source") sources++;
        bodyChildren.push(node);
      }
      if (sources) meta.push(t(locale, "transcript.tool.sources", { count: sources }));
    }
  }
  const richOutput = bodyChildren.length > 0;
  const hasWebBody = mapped.ompName === "web" && bodyChildren.some(node => node.p?.role === "omp.tool.excerpt");
  const mcpOutput = mapped.mcp ? record(output?.result) ?? output : undefined;
  const structured = mcpOutput?.structuredContent ?? mcpOutput?.structured_content;

  function appendText(value: string, key: string) {
    const id = `${baseId}.${key}`;
    const text = value.replace(/\r?\n$/, "");
    if (!text) return;
    if (mapped.ompName === "web") {
      bodyChildren.push({
        id, k: ctx.supportsMdKind === false ? "text" : "md",
        p: { key, text, cwd: ctx.cwd, stream: tspStatus === "running" },
      });
    } else if (hasDiff && mapped.ompName === "edit") {
      bodyChildren.push({ id, k: ctx.supportsMdKind ? "md" : "text", p: {
        key, role: "omp.tool.edit.change", text, stream: tspStatus === "running", wrap: "word",
      } });
    } else if (mapped.mcp) {
      bodyChildren.push(jsonResult(text, id, key, ctx.supportsJsonKind));
    } else if (mapped.ompName === "read" && mapped.file) {
      const excerpt = readExcerpt(text);
      const lang = guessLangFromPath(mapped.file.path);
      bodyChildren.push({
        id, k: "code", p: {
          key, text: excerpt?.text ?? text, numbers: true, start: excerpt?.start ?? mapped.file.start ?? 1,
          ...(lang ? { lang } : {}),
        },
      });
    } else {
      bodyChildren.push({ id, k: "text", p: { key, text, wrap: "word", ...(hasDiff ? { role: "omp.tool.notice" } : {}) } });
    }
  }

  // A rejected operation can accompany successful changes. Keep the ACP
  // diffs beside the error, never reconstruct them from attempted input.
  const failedEdit = failed && !denied && !cancelled && mapped.ompName === "edit" && hasDiff;
  let showWriteSource = !failed && !multiDiff && mapped.ompName === "write" && !tool.media?.length;
  for (const part of tool.content) {
    if (failedEdit) {
      if (part.type !== "diff") continue;
    } else if (failed || (richOutput && (mapped.ompName !== "web" || hasWebBody))) break;
    if (part.type === "diff") {
      // A creation's all-additions diff would repeat the entire source.
      if (showWriteSource && !part.oldText && !part.newText.includes("\0")) continue;
      const diff = getToolDiff(part);
      totalAdded += diff.added;
      totalRemoved += diff.removed;
      if (diff.hunks.length > 0) {
        showWriteSource = false;
        const lang = guessLangFromPath(part.path);
        if (diffPaths) {
          diffPaths.add(resolve(ctx.cwd, part.path));
          const key = `file.${childIdx}`;
          bodyChildren.push({
            id: `${baseId}.${key}`, k: "text",
            p: { key, role: "omp.tool.edit.file", spans: [
              { t: toRelativePath(part.path, ctx.cwd), href: pathToFileURL(resolve(ctx.cwd, part.path)).href, s: "path" },
              { t: `  ${formatDiffStat(diff.added, diff.removed) ?? ""}`, s: "muted" },
            ] },
          });
        }
        bodyChildren.push({
          id: `${baseId}.diff${childIdx === 0 ? "" : `.${childIdx}`}`,
          k: "diff",
          p: {
            key: childIdx === 0 ? "diff" : `diff.${childIdx}`,
            hunks: diff.hunks,
            path: part.path,
            ...(lang ? { lang } : {}),
            ...(ctx.settings.diffMode !== "auto" ? { mode: ctx.settings.diffMode } : {}),
            ...(tspStatus === "running" || tspStatus === "pending" ? { stream: true } : {}),
          },
        });
        childIdx++;
      }
    } else if (part.type === "content" && part.content.type === "text" && part.content.text) {
      if (structured == null) appendText(part.content.text, `c${++childIdx}`);
    }
  }

  if (!failed && !bodyChildren.length && !tool.media?.length && tool.rawOutput != null) {
    const value = outputValue(tool.rawOutput, mapped.ompName);
    if (typeof value === "string") {
      appendText(value.length > 16000 ? `${value.slice(0, 16000)}\n${t(locale, "transcript.truncated")}` : value, "raw");
    } else if (value != null && (typeof value !== "object" || Object.keys(value).length)) {
      bodyChildren.push(jsonResult(value, `${baseId}.raw`, "raw", ctx.supportsJsonKind));
    }
  }

  if (!failed && tspStatus === "done" && !tool.pendingApproval && !tool.media?.length && ctx.supportsMdKind !== false) {
    if (hasDiff && !showWriteSource) {
      for (const part of tool.content) {
        if (part.type !== "diff") continue;
        const figure = writtenFigure(`${baseId}.figure.${bodyChildren.length}`, part.path, part.newText);
        if (figure) bodyChildren.push(figure);
      }
    }
  }
  if (showWriteSource) {
    const part = tool.content[firstDiff];
    const diff = part?.type === "diff" ? part : undefined;
    const input = record(tool.rawInput);
    const path = diff?.path ?? mapped.rawFilePath;
    const text = diff?.newText ?? input?.CodeContent ?? input?.Content ?? input?.content;
    if (typeof text === "string" && !text.includes("\0")) {
      const count = lineCount(text);
      meta.push(lineLabel(locale, count));
      if (diff && !diff.oldText) totalAdded = count;
      if (count) {
        const lang = guessLangFromPath(path);
        bodyChildren.unshift({
          id: `${baseId}.source`, k: "code",
          p: { key: "source", role: "omp.tool.write.source", numbers: true, text, ...(lang ? { lang } : {}) },
        });
        const figure = path && tspStatus === "done" && !tool.pendingApproval && ctx.supportsMdKind !== false &&
          writtenFigure(`${baseId}.figure`, path, text);
        if (figure) bodyChildren.unshift(figure);
        previewLines = figure ? 26 : 8;
      }
    }
  }
  const hasResult = bodyChildren.length > 0;
  if (!hasResult && canPreview && (mapped.mcp || mapped.ompName === "tool")) {
    bodyChildren.push({
      id: `${baseId}.empty`, k: "text", p: { key: "empty", text: t(locale, "transcript.tool.empty"), tone: "muted" },
    });
  }
  if (mapped.mcp?.args != null && !cancelled && !denied) {
    const tree = jsonResult(mapped.mcp.args, `${baseId}.args`, "args", true);
    const visible = record(tree.p?.value);
    if (visible) mapped.target = argumentSummary(visible, locale);
    if (mapped.target) {
      const args = ctx.supportsJsonKind ? tree : {
        id: tree.id, k: "code", p: { key: "args", lang: "json", text: JSON.stringify(visible, null, 2) },
      };
      const label = t(locale, "transcript.tool.args");
      if (ctx.supportsSectionKind) {
        bodyChildren.push({
          id: `${baseId}.argsSection`, k: "section",
          p: { key: "argsSection", head: [{ s: "muted", t: label }], collapsible: true, collapsed: true }, c: [args],
        });
      } else {
        bodyChildren.push({ id: `${baseId}.argsLabel`, k: "text", p: { key: "argsLabel", text: label, tone: "muted" } }, args);
      }
    }
  }
  if (diffPaths && diffPaths.size > 1) meta.push(t(locale, "transcript.tool.files", { count: diffPaths.size }));
  const diffStat = formatDiffStat(totalAdded, totalRemoved);
  if (diffStat) meta.push(diffStat);

  const isCard = (!failed && hasDiff) || mapped.ompName === "tool" || mapped.ompName === "edit" ||
    mapped.ompName === "write" || Boolean(tool.pendingApproval);
  const collapsed = !ctx.toolsExpandedAll;
  const preview = isCard || failed || mapped.ompName === "web" || (mapped.mcp && hasResult) || search;
  const approvalProps = tool.pendingApproval ? buildInlineApprovalProps(tool.pendingApproval, locale) : {};

  return {
    id: baseId,
    k: "tool",
    p: {
      name: mapped.ompName,
      key: `tool:${tool.toolCallId}`,
      role: `omp.tool.${mapped.ompName}`,
      title: mapped.verb,
      status: tspStatus,
      frame: isCard ? "card" : "inline",
      collapsible: bodyChildren.length > 0,
      ...(tone ? { tone } : {}),
      ...(mapped.target ? { target: mapped.target, targetKind: mapped.targetKind } : {}),
      ...(mapped.href ? { href: mapped.href } : {}),
      ...(mapped.access ? { access: mapped.access } : {}),
      ...(meta.length > 0 ? { meta } : {}),
      collapsed,
      preview: preview && bodyChildren.length ? { lines: mapped.mcp ? Math.min(4, previewLines) : previewLines } : "none",
      ...(exitCode !== undefined && exitCode !== 0 ? { exit: exitCode } : {}),
      ...(intent ? { intent } : {}),
      ...(tool.note ? { note: tool.note } : {}),
      ...(hasResult && (tool.content.length || tool.rawOutput != null)
        ? { tools: [{ id: "copy", label: t(locale, "common.copy") }] } : {}),
      ...(age !== undefined ? { age } : {}),
      ...(took !== undefined ? { took } : {}),
      at: tool.startedAt,
      ...(denied ? { approved: "denied" } : tool.approved ? { approved: tool.approved } : {}),
      ...approvalProps,
    },
    ...(bodyChildren.length > 0 ? { c: bodyChildren } : {}),
  };
}

const AGENT_STATUS = {
  delegated: "pending",
  running: "running",
  reported: "done",
  idle: "idle",
  stopped: "aborted",
  failed: "failed",
};
const TASK_STATUS = {
  running: "running",
  reported: "done",
  idle: "done",
  stopped: "cancelled",
  failed: "error",
};

// replyFigures caches by reply identity. A child can report more than once.
const taskReplies = new WeakMap<SubagentView, Extract<TranscriptItem, { kind: "reply" }>>();

// The ACP invocation can finish before its child starts. Only a failed or
// cancelled invocation overrides the child's independently observed state.
function buildTaskNode(
  baseId: string,
  tool: ToolBlock | undefined,
  agent: SubagentView,
  ctx: TranscriptContext,
  locale: Locale,
  index: FleetIndex | undefined,
  depth = 0,
): TspNode {
  const state = taskState(agent, tool);
  const thread = ctx.fleet?.thread === agent.id;
  const current = state === "running" ? agentTool(agent, ctx.now) : null;
  const recent = state === "running" && !current ? agent.activities.at(-1) : undefined;
  const age = state === "running" && agent.startedAt !== undefined
    ? Math.max(0, ctx.now - agent.startedAt) : undefined;
  const took = state !== "running" && agent.startedAt !== undefined && agent.endedAt !== undefined
    ? Math.max(0, agent.endedAt - agent.startedAt) : undefined;
  const tokens = agent.inputTokens + agent.outputTokens;
  const name = index?.labels.get(agent.id) ?? agent.role;
  const summary = taskBrief(agent, tool);
  const model = taskModel(agent.model);
  const assignment = agent.prompt
    ? { k: "md", p: { role: "omp.task.assignment", text: agent.prompt } }
    : undefined;
  const children: TspNode[] = [];
  if (assignment) children.push({ id: `${baseId}.assignment`, ...assignment });
  if (agent.activities.length && !(thread && agent.events?.length)) {
    children.push({
      id: `${baseId}.activity`,
      k: "text",
      p: {
        key: "activity",
        wrap: "word",
        spans: [{ s: "muted", t: agent.timeline ?? agent.activities.join("\n") }],
      },
    });
  }
  if (agent.result && state !== "failed" && state !== "stopped") {
    let reply = taskReplies.get(agent);
    if (!reply || reply.text !== agent.result) {
      reply = {
        id: `${baseId.slice("main.".length)}.output`, kind: "reply", live: false,
        at: agent.endedAt ?? agent.startedAt ?? tool?.startedAt ?? 0, text: agent.result,
      };
      taskReplies.set(agent, reply);
    }
    // A background report should never open a live page on its own.
    const figures = replyFigures(reply, ctx.supportsWebKind ? { ...ctx, supportsWebKind: false } : ctx);
    for (const figure of figures) {
      children.push(figure.k === "md"
        ? { ...figure, p: { ...figure.p, role: "omp.task.output" } }
        : figure);
    }
  } else if (agent.result) {
    children.push({
      id: `${baseId}.output`,
      k: "md",
      p: {
        key: "output",
        role: "omp.task.output",
        text: agent.result,
        ...(state === "failed" ? { tone: "error" } : {}),
      },
    });
  }
  const usage = tokens ? t(locale, "subagent.tokens", { input: agent.inputTokens, output: agent.outputTokens }) : "";
  if (usage) {
    children.push({
      id: `${baseId}.stats`,
      k: "text",
      p: { key: "stats", role: "omp.tool.stats", spans: [{ s: "muted", t: usage }] },
    });
  }
  let open = thread;
  const nested = index?.children.get(agent.id);
  if (nested && depth < 8) {
    for (const child of nested) {
      const node = buildTaskNode(`main.child:${child.id}`, undefined, child, ctx, locale, index, depth + 1);
      children.push(node);
      if (node.p?.open) open = true; // expand every ancestor of the reveal target
    }
  }
  if (thread) appendThread(children, baseId, agent, ctx, locale);
  const common = {
    key: tool ? `tool:${tool.toolCallId}` : `child:${agent.id}`,
    at: agent.startedAt ?? tool?.startedAt,
    collapsible: children.length > 0,
    collapsed: !ctx.toolsExpandedAll && !open,
    ...(open ? { open: true } : {}),
    ...(thread && ctx.fleet && ctx.fleet.reveal > 0 ? { reveal: ctx.fleet.reveal } : {}),
    ...(assignment ? { hovercard: assignment } : {}),
  };
  // Only tool nodes have Tern's permission controls and approval receipts.
  if (ctx.supportsAgentKind && !tool?.pendingApproval && !tool?.approved) {
    return {
      id: baseId,
      k: "agent",
      p: {
        ...common,
        name,
        status: AGENT_STATUS[state],
        ...(agent.typeName ? { agent: agent.typeName } : {}),
        ...(depth ? { depth } : {}),
        tool: current,
        task: recent && recent !== summary ? [
          ...(summary ? [{ t: summary }] : []), { t: summary ? ` · ${recent}` : recent, s: "muted" },
        ] : summary,
        ...(model ? { model } : {}),
        actions: {
          click: `fleet.thread=${agent.id}`,
          menu: [
            { id: `fleet.thread=${agent.id}`, label: t(locale, "hub.thread") },
            { id: `tray.open=${agent.id}`, label: t(locale, "hub.open") },
          ],
        },
        stats: {
          ...(agent.toolCount ? { tools: agent.toolCount } : {}),
          ...(agent.requests ? { requests: agent.requests } : {}),
          ...(tokens ? { tokens } : {}),
          ...(age !== undefined ? { age } : {}),
          ...(took !== undefined ? { took } : {}),
        },
      },
      c: children,
    };
  }
  return {
    id: baseId,
    k: "tool",
    p: {
      ...common,
      name: "task",
      role: "omp.tool.task",
      title: t(locale, "transcript.tool.agent"),
      target: summary ? `${name}: ${summary}` : name,
      targetKind: "text",
      frame: "card",
      preview: "none",
      status: state === "delegated" ? mapToolStatus(tool?.status ?? "pending") : TASK_STATUS[state],
      meta: [model, t(locale, `subagent.${state}`), usage].filter(Boolean),
      ...(age !== undefined ? { age } : {}),
      ...(took !== undefined ? { took } : {}),
      ...(tool?.approved ? { approved: tool.approved } : {}),
      ...(tool?.pendingApproval ? buildInlineApprovalProps(tool.pendingApproval, locale) : {}),
    },
    c: children,
  };
}

function buildBashToolNode(
  baseId: string,
  tool: ToolBlock,
  mapped: ReturnType<typeof mapToolPresentation>,
  tspStatus: string,
  output: ShellOutput,
  previewLines: number,
  age: number | undefined,
  took: number | undefined,
  ctx: TranscriptContext,
  locale: Locale,
): TspNode {
  const text = output.text;
  const runChildren: TspNode[] = [];
  if (text) {
    runChildren.push({
      id: `${baseId}.run.output`,
      k: "ansi",
      p: { text, key: "output", role: "omp.tool.bash.output", follow: true, preview: { lines: previewLines } },
    });
  }
  if (output.page) {
    return {
      id: baseId, k: "tool",
      p: {
        name: "bash", key: `tool:${tool.toolCallId}`, role: "omp.tool.bash",
        title: t(locale, "transcript.tool.bash"), target: t(locale, "jobs.output"), targetKind: "text",
        status: tspStatus, access: "read", frame: "card", collapsible: true,
        collapsed: !ctx.toolsExpandedAll, preview: "children",
        tools: [{ id: "copy", label: t(locale, "common.copy") }],
        ...(tool.pendingApproval ? buildInlineApprovalProps(tool.pendingApproval, locale) : {}),
      },
      c: runChildren,
    };
  }
  const input = record(tool.rawInput) ?? {};
  const raw = record(tool.rawOutput) ?? {};
  const local = isOmpBash(tool);
  const command = local && typeof input.command === "string" ? input.command :
    mapped.command ?? strField(input, ["commandLine", "command_line", "script"]) ??
    (typeof tool.rawInput === "string" ? tool.rawInput : undefined);
  // Do not trim, unwrap or silently strip part of the source being approved.
  const commandText = local && command
    ? command.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
    : shellText(command || tool.title || t(locale, "transcript.bash.commandFallback"));
  const summary = shellText(tool.intent ?? strField(input, ["toolSummary", "description", "intent"]) ?? "");
  const cwd = shellCwd(ctx.cwd, strField(raw, ["cwd"]) ?? strField(input, ["Cwd", "cwd", "WorkingDirectory", "workingDirectory", "working_directory"]));
  let exitCode = output.exitCode;
  const timedOut = raw.timedOut === true || raw.timed_out === true;
  const note = tool.note ?? (timedOut ? t(locale, "transcript.bash.timedOut") : undefined);
  // A completed launch can still have a running process. Only the session's
  // job registry can resolve links (by ACP call id, not by command handle).
  const job = (local || tool.name === "run_command") && !tool.pendingApproval ? ctx.jobs?.get(tool.toolCallId) : undefined;
  const bash = output.bash;
  // Saved background acknowledgements have no attached process to follow.
  const dispatched = bash?.status === "running" && !job && tool.status === "completed" && bash !== tool.rawOutput;
  if (bash && !tool.pendingApproval && tool.approved !== "denied") {
    tspStatus = dispatched ? "done" : bash.status === "running" ? "running" : bash.status === "cancelled" ? "cancelled"
      : bash.status === "failed" || exitCode ? "error" : "done";
    took = tspStatus === "running" ? undefined : bash.elapsedMs;
    age = took === undefined ? Math.max(bash.elapsedMs, ctx.now - (job?.startedAt ?? tool.startedAt)) : undefined;
  } else if (job && (tspStatus === "done" || tspStatus === "running")) {
    tspStatus = job.status === "failed" ? "error" : job.status === "completed" ? "done"
      : job.status === "cancelled" ? "cancelled" : "running";
    exitCode = job.exitCode;
    took = job.endedAt === undefined ? undefined : Math.max(0, job.endedAt - job.startedAt);
    age = took === undefined ? Math.max(0, ctx.now - job.startedAt) : undefined;
  }
  const source = shellInput(`${baseId}.run.input`, tool, commandText, cwd, !!ctx.supportsShellKind && !!command, tspStatus === "running");
  runChildren.unshift(source);

  const failed = tspStatus === "error";
  const tone = failed ? (timedOut ? "warning" : "error") : undefined;
  let intent = summary;
  if (!tool.pendingApproval && tspStatus !== "pending") {
    const word = failed
      ? timedOut ? t(locale, "transcript.bash.timedOut")
        : exitCode ? t(locale, "transcript.tool.exit", { code: exitCode }) : t(locale, "transcript.bash.failed")
      : dispatched ? t(locale, "jobs.dispatched")
      : tspStatus === "done" ? t(locale, "transcript.bash.done")
      : tspStatus === "cancelled" ? t(locale, "transcript.bash.cancelled")
      : job?.status === "queued" ? t(locale, "jobs.queued") : t(locale, "transcript.bash.running");
    if (failed) intent = `${summary || t(locale, "transcript.tool.bash")} · ${word}`;
    const stateTone = tone ?? (tspStatus === "done" ? "success" : tspStatus === "cancelled" ? "muted" : "pending");
    const foot: TspNode[] = [{
      id: `${baseId}.run.foot.0`, k: "text",
      p: { key: "state", role: "omp.run.state", spans: [{ t: word }], tone: stateTone },
    }];
    const elapsed = took ?? age;
    if (elapsed !== undefined) {
      foot.push({
        id: `${baseId}.run.foot.1`, k: "elapsed",
        p: { key: "time", role: "omp.run.time", age: elapsed, format: "short", ...(took !== undefined ? { stopped: took } : {}) },
      });
    }
    const facts: string[] = [];
    if (cwd && source.k !== "shell") facts.push(shellText(cwd));
    const pid = bash?.pid ?? raw.pid;
    if (typeof pid === "number") facts.push(`PID ${pid}`);
    const handle = job?.commandId ?? bash?.jobId ?? job?.id ?? strField(raw, ["command_id", "commandId", "CommandId", "task_id", "taskId", "TaskId"]);
    if (handle) {
      const label = t(locale, "transcript.bash.job", { id: shellText(handle) });
      if (job) foot.push({
        id: `${baseId}.run.foot.job`, k: "text",
        p: { key: "job", role: "omp.run.job", spans: [{ t: label, s: "accent" }], actions: { click: `jobs.open=${job.id}` } },
      });
      else facts.push(label);
    }
    // Tern's ANSI follow + child preview clips from the head and keeps the
    // entire snapshot available for per-card expansion.
    if (text && !ctx.toolsExpandedAll) {
      const hidden = lineCount(text) - previewLines;
      if (hidden > 0) facts.push(`↑ ${lineLabel(locale, hidden)}`);
    }
    const spans: { t: string; s: string }[] = [];
    if (facts.length) spans.push({ t: facts.join(" · "), s: "muted" });
    if (output.truncated) spans.push({ t: t(locale, "transcript.truncated"), s: "warning" });
    if (spans.length) foot.push({
      id: `${baseId}.run.foot.2`, k: "text",
      p: { key: "facts", role: "omp.run.facts", spans, wrap: "word" },
    });
    runChildren.push({
      id: `${baseId}.run.foot`, k: "row",
      p: { key: "foot", role: "omp.run.foot", gap: "sm", align: "center" }, c: foot,
    });
  }

  const approvalProps = tool.pendingApproval ? buildInlineApprovalProps(tool.pendingApproval, locale) : {};

  return {
    id: baseId,
    k: "tool",
    p: {
      name: "bash",
      key: `tool:${tool.toolCallId}`,
      role: "omp.tool.bash",
      title: t(locale, "transcript.tool.bash"),
      status: tspStatus,
      frame: "card",
      collapsible: true,
      command: commandText,
      ...(summary && summary !== commandText ? { target: summary, targetKind: "text" } : {}),
      access: "execute",
      collapsed: !ctx.toolsExpandedAll,
      preview: "children",
      tools: [{ id: "copy", label: t(locale, "common.copy") }],
      ...(exitCode !== undefined ? { exit: exitCode } : {}),
      ...(intent ? { intent } : {}),
      ...(note ? { note: shellText(note) } : {}),
      ...(timedOut ? { tone: "warning" } : {}),
      ...(age !== undefined ? { age } : {}),
      ...(took !== undefined ? { took } : {}),
      at: tool.startedAt,
      ...(tool.approved ? { approved: tool.approved } : {}),
      ...approvalProps,
    },
    c: [
      {
        id: `${baseId}.run`,
        k: "col",
        p: {
          key: "run",
          role: "omp.run",
          gap: "none",
          ...(tone ? { tone } : {}),
        },
        c: runChildren,
      },
    ],
  };
}

export function buildInlineApprovalProps(
  approval: NonNullable<ToolBlock["pendingApproval"]>,
  locale: Locale = "en",
): Record<string, unknown> {
  const allowOpts = approval.options.filter(
    (o) => o.kind !== "reject_once" && o.kind !== "reject_always",
  );
  const primaryAllow = allowOpts.find((o) => o.kind === "allow_once") ?? allowOpts[0];

  if (allowOpts.length > 1) {
    return {
      status: "ask",
      confirm: "scopes",
      collapsed: false,
      ask: {
        text: approval.title || t(locale, "approval.allowThisAction"),
        allow: primaryAllow?.name ?? t(locale, "common.allow"),
        deny: t(locale, "common.deny"),
        scopes: allowOpts.map((o) => ({ id: o.optionId, label: o.name })),
        scope: approval.selectedOptionId || primaryAllow?.optionId || allowOpts[0]!.optionId,
      },
    };
  }

  return {
    status: "ask",
    confirm: "card",
    collapsed: false,
    ask: {
      text: approval.title || t(locale, "approval.allowThisAction"),
      allow: primaryAllow?.name ?? t(locale, "common.allow"),
      deny: t(locale, "common.deny"),
      always: false,
    },
  };
}

type Reply = Extract<TranscriptItem, { kind: "reply" }>;

function isGraphic(node: TspNode): boolean {
  const role = node.p?.role;
  return role === "omp.figure.svg" || role === "omp.figure" || role === "omp.figure.chart";
}

function buildTextReplyNode(
  item: Reply,
  ctx: TranscriptContext,
  locale: Locale,
  promptId?: string,
  index?: FleetIndex,
): TspNode {
  const baseId = `main.${item.id}`;
  const figures = replyFigures(item, ctx);
  const children: TspNode[] = [];
  for (const part of figures) {
    const node = index ? markFleetReferences(part, index) : part;
    // Keep live block IDs at their original depth until streaming ends.
    const previous = children.at(-1);
    if (!item.live && previous && isGraphic(node)) {
      if (previous.p?.role === "omp.figures") {
        previous.c!.push(node);
        continue;
      }
      if (isGraphic(previous)) {
        children[children.length - 1] = { id: `${previous.id}.group`, k: "row",
          p: { role: "omp.figures", wrap: true, gap: "sm" }, c: [previous, node] };
        continue;
      }
    }
    children.push(node);
  }
  const actions = [
    { id: `copy-answer=${item.id}`, label: t(locale, "transcript.reply.copy"), icon: "copy" },
    { id: `copy-turn=${item.id}`, label: t(locale, "transcript.reply.copyTurn"), icon: "layers" },
  ];
  if (!item.live && item.text.trim()) {
    actions.push({ id: `pick-block=${item.id}`, label: t(locale, "transcript.blocks"), icon: "copy" },
      { id: `review-answer=${item.id}`, label: t(locale, "transcript.review"), icon: "edit" });
  }
  if (promptId && !item.live) {
    actions.push({ id: `retry-turn=${promptId}`, label: t(locale, "transcript.reply.retry"), icon: "refresh" });
  }
  if (!item.live && item.durationMs !== undefined) {
    children.push(buildTurnFooter(`${baseId}.usage`, item.durationMs, item.turn, ctx, locale, item.id));
  }

  return {
    id: baseId,
    k: "col",
    p: {
      key: item.id,
      role: "omp.assistant",
      chatPart: "reply",
      at: item.at,
      actions: { menu: actions, hold: actions },
      ...(item.interrupted ? { interrupted: true } : {}),
    },
    c: children,
  };
}

function buildAgentNoticeNode(
  item: Extract<TranscriptItem, { kind: "agent-notice" }>,
): TspNode {
  const baseId = `main.${item.id}`;
  const tone =
    item.severity === "error" ? "error" : item.severity === "warning" ? "warning" : "info";
  const iconName =
    item.severity === "error" ? "x-circle" : item.severity === "warning" ? "warn" : "info";

  const children: TspNode[] = [
    {
      id: `${baseId}.head`,
      k: "row",
      p: {
        key: "head",
        gap: "sm",
        align: "center",
      },
      c: [
        {
          id: `${baseId}.head.icon`,
          k: "icon",
          p: {
            name: iconName,
            key: "icon",
            tone,
          },
        },
        {
          id: `${baseId}.head.title`,
          k: "text",
          p: {
            spans: [{ t: item.title, s: tone }],
            ...(item.compaction ? { role: "omp.compaction.caption" } : {}),
            key: "title",
            truncate: "end",
          },
        },
      ],
    },
  ];

  if (item.description) {
    children.push({
      id: `${baseId}.body`,
      k: "md",
      p: {
        text: item.description,
        key: "body",
        tone: "muted",
      },
    });
  }

  return {
    id: baseId,
    k: "section",
    p: {
      key: item.id,
      role: item.compaction ? "omp.compaction" : "omp.notice.agent",
      ...(item.compaction ? { collapsible: true, collapsed: true } : {}),
      tone,
      head: `${baseId}.head`,
      chatPart: "notice",
    },
    c: children,
  };
}

function buildNoticeRowNode(item: Extract<TranscriptItem, { kind: "notice" }>): TspNode {
  const baseId = `main.${item.id}`;
  const tone =
    item.severity === "error" ? "error" : item.severity === "warning" ? "warning" : "info";
  const role =
    item.severity === "error"
      ? "omp.notice.error"
      : item.severity === "warning"
        ? "omp.notice.warn"
        : "omp.notice.info";
  const iconName =
    item.severity === "error" ? "x-circle" : item.severity === "warning" ? "warn" : "info";
  const noticeChatPart =
    item.severity === "info" ? { chatPart: "note" } : { chatPart: "notice" };

  return {
    id: baseId,
    k: "row",
    p: {
      role,
      tone,
      gap: "sm",
      align: "start",
      key: item.id,
      ...noticeChatPart,
    },
    c: [
      {
        id: `${baseId}.icon`,
        k: "icon",
        p: {
          name: iconName,
          key: "icon",
        },
      },
      {
        id: `${baseId}.text`,
        k: "text",
        p: {
          spans: [{ t: item.text }],
          key: "text",
          wrap: "word",
          grow: 1,
          shrink: 1,
        },
      },
      ...(item.action
        ? [
            {
              id: `${baseId}.action`,
              k: "button" as const,
              p: {
                label: item.action.label,
                act: item.action.act,
                variant: "outline" as const,
                size: "sm" as const,
              },
            },
          ]
        : []),
    ],
  };
}

function mapToolStatus(status: ToolBlock["status"]): string {
  switch (status) {
    case "pending":
      return "pending";
    case "in_progress":
      return "running";
    case "completed":
      return "done";
    case "failed":
      return "error";
    case "cancelled":
      return "cancelled";
    default:
      return "pending";
  }
}

export function toRelativePath(rawPath: string, cwd: string): string {
  const normPath = rawPath.replace(/\\/g, "/");
  const normCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normCwd && normPath.toLowerCase().startsWith(`${normCwd.toLowerCase()}/`)) {
    return normPath.slice(normCwd.length + 1);
  }
  return rawPath;
}

export function buildFileHref(rawPath: string, cwd: string): string {
  return pathToFileURL(resolve(cwd, rawPath)).href;
}

function mapToolPresentation(
  tool: ToolBlock,
  cwd: string,
  locale: Locale = "en",
): {
  ompName: string;
  verb: string;
  target?: string;
  targetKind: "command" | "path" | "pattern" | "query" | "text";
  command?: string;
  href?: string;
  access?: "read" | "write" | "execute";
  mcp?: McpCall;
  file?: ReadLocation;
  rawFilePath?: string;
} {
  const rawName = (tool.name ?? "").toLowerCase();
  const input =
    tool.rawInput && typeof tool.rawInput === "object"
      ? (tool.rawInput as Record<string, unknown>)
      : {};

  let ompName = "tool";
  let englishVerb = "Tool";
  let verb = tool.title || tool.name || t(locale, "transcript.tool.generic");
  let access: "read" | "write" | "execute" | undefined;
  let targetKind: "command" | "path" | "pattern" | "query" | "text" = "text";
  let target: string | undefined;
  let command: string | undefined;
  let href: string | undefined;

  const action = toolAction(tool);
  if (typeof action === "object") {
    const mcp = action;
    return {
      ompName: "mcp", verb: mcp.server ? `${mcp.server}/${mcp.method}` : mcp.method, targetKind: "text", mcp,
      access: tool.kind === "execute" ? "execute" : tool.kind === "edit" ? "write" : undefined,
    };
  }
  if (action === "web") {
    const search = rawName.includes("search");
    const url = strField(input, ["url", "Url", "URL"]);
    const target = (search ? strField(input, ["query", "Query", "SearchQuery"]) : url) ?? tool.title;
    return {
      ompName: "web", verb: t(locale, search ? "transcript.tool.webSearch" : "transcript.tool.fetch"),
      target, targetKind: search ? "query" : "text", access: "read", href: url && /^https?:\/\//i.test(url) ? url : undefined,
    };
  }

  if (action === "bash") {
    ompName = "bash";
    englishVerb = "Bash";
    verb = t(locale, "transcript.tool.bash");
    access = "execute";
    targetKind = "command";
    const cmd = strField(input, ["CommandLine", "command", "cmd"]);
    if (cmd) {
      target = cmd;
      command = cmd;
    }
  } else if (tool.kind === "delete" || tool.kind === "move") {
    ompName = "edit";
    englishVerb = tool.kind === "move" ? "Move" : "Delete";
    verb = t(locale, tool.kind === "move" ? "transcript.tool.move" : "transcript.tool.delete");
    access = "write";
    targetKind = "path";
  } else if (action === "write") {
    ompName = "write";
    englishVerb = "Write";
    verb = t(locale, "transcript.tool.write");
    access = "write";
    targetKind = "path";
  } else if (action === "edit") {
    ompName = "edit";
    englishVerb = "Edit";
    verb = t(locale, "transcript.tool.edit");
    access = "write";
    targetKind = "path";
  } else if (/^list_dir(?:ectory)?$/.test(rawName)) {
    ompName = "read";
    englishVerb = "List";
    verb = t(locale, "transcript.tool.list");
    access = "read";
    targetKind = "path";
  } else if (tool.kind === "search" || /grep|search|glob|^find(?:_|$)/.test(rawName)) {
    ompName = rawName.includes("glob") ? "glob" : rawName.includes("find") ? "find" : "grep";
    englishVerb = ompName === "grep" ? "Search" : "Find";
    verb = t(locale, ompName === "grep" ? "transcript.tool.search" : "transcript.tool.find");
    access = "read";
    targetKind = ompName === "grep" ? "query" : "pattern";
    target = strField(input, ["Query", "query", "pattern", "Pattern", "glob", "Glob", "SearchQuery"]);
  } else if (tool.kind === "read" || rawName.includes("read") || rawName.includes("view")) {
    ompName = "read";
    englishVerb = "Read";
    verb = t(locale, "transcript.tool.read");
    access = "read";
    targetKind = "path";
  } else if (rawName.includes("subagent") || rawName.includes("agent") || rawName.includes("task")) {
    ompName = "task";
    englishVerb = "Agent";
    verb = t(locale, "transcript.tool.agent");
  } else if (rawName.includes("todo") || rawName.includes("step")) {
    ompName = "todo";
    englishVerb = "Todo";
    verb = t(locale, "transcript.tool.todo");
  }

  const file = ompName === "read" ? readLocation(tool) : undefined;
  const loc = tool.locations[0];
  const diffPart = tool.content.find((c) => c.type === "diff");
  const rawFilePath =
    file?.path ??
    loc?.path ??
    (diffPart?.type === "diff" ? diffPart.path : undefined) ??
    strField(input, ["Path", "path", "TargetFile", "file_path", "filePath", "AbsolutePath", "SourcePath", "source", "file"]);

  if (rawFilePath) {
    if (!target && (targetKind === "path" || loc || diffPart)) {
      const rel = toRelativePath(rawFilePath, cwd);
      const selector = file?.selector ?? loc?.line;
      target = selector ? `${rel}:${selector}` : rel;
      targetKind = "path";
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(rawFilePath)) href = pathToFileURL(resolve(cwd, rawFilePath)).href;
      else if (/^(?:https?|file):\/\//i.test(rawFilePath)) href = rawFilePath;
      if (tool.kind === "move") {
        const to = strField(input, ["DestinationPath", "destination", "newPath", "to"]) ?? tool.locations[1]?.path;
        if (to && to !== rawFilePath) {
          target += ` → ${toRelativePath(to, cwd)}`;
          href = pathToFileURL(resolve(cwd, to)).href;
        }
      }
    }
  }

  if (ompName === "tool" && !target) {
    target = strField(input, ["toolSummary", "query", "Query", "pattern", "Pattern", "name"]);
    if (target === verb || target === tool.intent) target = undefined;
    if (target && target.length > 160) target = `${target.slice(0, 159)}…`;
  }

  if (
    !target &&
    tool.title &&
    tool.title !== tool.name &&
    tool.title.toLowerCase() !== verb.toLowerCase() &&
    tool.title.toLowerCase() !== englishVerb.toLowerCase()
  ) {
    target = tool.title;
  }

  return { ompName, verb, target, targetKind, command, href, access, file, rawFilePath };
}

function strField(obj: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return undefined;
}

export function guessLangFromPath(path?: string): string | undefined {
  if (!path) return undefined;
  const ext = path.split(".").pop()?.toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "jsx",
    json: "json",
    md: "markdown",
    rs: "rust",
    py: "python",
    go: "go",
    lua: "lua",
    luau: "lua",
    css: "css",
    html: "html",
    sh: "bash",
    ps1: "powershell",
    toml: "toml",
    yaml: "yaml",
    yml: "yaml",
    sql: "sql",
  };
  return ext ? map[ext] : undefined;
}

function formatClockTime(ts: number, hour12 = true, locale: Locale = "en"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocaleTag(locale), {
      hour: "numeric",
      minute: "2-digit",
      hour12,
    }).format(new Date(ts));
  } catch {
    const d = new Date(ts);
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
}

function formatFullTimestamp(ts: number, locale: Locale = "en"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocaleTag(locale), {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString();
  }
}

