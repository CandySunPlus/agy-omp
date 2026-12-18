import { type Locale, t } from "../i18n/index.ts";
import type { TspDocComment, TspEvent, TspMenuItem, TspNode } from "../tsp/types.ts";
import { buildActionButton, wrapButtonsGroup } from "./composer.ts";
import type { EditorState } from "../editor/state.ts";
import { buildPlanSave } from "./plan-save.ts";

export const PLAN_REVIEW_OVERLAY_ID = "layer.planReview";
export const PLAN_DOC_ID = "layer.planReview.doc";
export const PLAN_TOC_ID = "layer.planReview.toc";
export const PLAN_APPROVE_MENU_ID = "layer.planReview.approveMenu";

export interface PlanHeading {
  index: number;
  level: number;
  title: string;
  startOffset: number;
  endOffset: number;
}

export interface PlanReviewState {
  savePath?: EditorState;
  savedText?: string;
  models?: { id: string; label: string }[];
  modelIndex?: number;
  switching?: boolean;
  title: string;
  sourceLabel: string;
  filePath?: string;
  initialText: string;
  text: string;
  comments: TspDocComment[];
  commentSeq: number;
  tocCursor: number;
  jumpNonce: number;
  jumpHeading: number | null;
  editing: boolean;
  approveMenuOpen: boolean;
  dirtySaved: boolean;
  statusMessage?: string;
}

export interface PlanReviewCapabilities {
  supportsDocKind?: boolean;
  supportsMenuKind?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  locale?: Locale;
}

/**
 * Extracts Markdown ATX headings (outside fenced code blocks) along with UTF-16
 * byte offsets matching Tern `doc.jump.heading` numbering (0-based in doc order).
 */
export function parsePlanHeadings(markdown: string): PlanHeading[] {
  const headings: PlanHeading[] = [];
  const lines = markdown.split("\n");
  let offset = 0;
  let inFence = false;
  let fenceChar = "";

  for (const rawLine of lines) {
    const lineStart = offset;
    offset += rawLine.length + 1;
    const trimmed = rawLine.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (fenceChar === ch) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (inFence) continue;

    const hMatch = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(rawLine);
    if (!hMatch) continue;
    headings.push({
      index: headings.length,
      level: hMatch[1]!.length,
      title: hMatch[2]!.trim(),
      startOffset: lineStart,
      endOffset: lineStart + rawLine.length,
    });
  }

  return headings;
}

/**
 * Resolves each comment's UTF-16 offset in `text` and attributes it to its
 * enclosing heading section. Returns counts keyed by `heading.index`.
 */
export function countCommentsPerHeading(
  headings: readonly PlanHeading[],
  comments: readonly TspDocComment[],
  text: string,
): number[] {
  const counts = new Array<number>(headings.length).fill(0);
  if (headings.length === 0 || comments.length === 0) return counts;

  for (const comment of comments) {
    let at = comment.at;
    if (
      at === undefined ||
      at < 0 ||
      at > text.length ||
      (comment.quote && text.slice(at, at + comment.quote.length) !== comment.quote)
    ) {
      const idx = comment.quote ? text.indexOf(comment.quote) : -1;
      at = idx >= 0 ? idx : 0;
    }

    let owner = 0;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i]!.startOffset <= at) {
        owner = i;
      } else {
        break;
      }
    }
    counts[owner] = (counts[owner] ?? 0) + 1;
  }

  return counts;
}

export function createPlanReviewState(opts: {
  markdown: string;
  sourceLabel: string;
  filePath?: string;
  fallbackTitle?: string;
}): PlanReviewState {
  const headings = parsePlanHeadings(opts.markdown);
  const firstH1 = headings.find((h) => h.level === 1)?.title ?? headings[0]?.title;
  return {
    title: firstH1 || opts.fallbackTitle || "Plan review",
    sourceLabel: opts.sourceLabel,
    ...(opts.filePath ? { filePath: opts.filePath } : {}),
    initialText: opts.markdown,
    text: opts.markdown,
    comments: [],
    commentSeq: 0,
    tocCursor: 0,
    jumpNonce: 0,
    jumpHeading: null,
    editing: false,
    approveMenuOpen: false,
    dirtySaved: false,
  };
}

/**
 * Applies a native `doc` `comment` event (either creating a new comment with
 * `{ quote, at, note }` or updating an existing `{ comment, note }`).
 */
export function applyPlanDocComment(state: PlanReviewState, ev: TspEvent): boolean {
  const note = typeof ev.note === "string" ? ev.note.trim() : "";
  if (typeof ev.comment === "string") {
    const existing = state.comments.find((c) => c.id === ev.comment);
    if (!existing) return false;
    if (!note) {
      state.comments = state.comments.filter((c) => c.id !== ev.comment);
    } else {
      existing.note = note;
    }
    return true;
  }

  const quote = typeof ev.quote === "string" ? ev.quote : "";
  if (!quote && !note) return false;
  const id = `c${++state.commentSeq}`;
  const at = typeof ev.at === "number" && Number.isFinite(ev.at) ? ev.at : undefined;
  state.comments = [
    ...state.comments,
    {
      id,
      quote,
      ...(at !== undefined ? { at } : {}),
      note,
    },
  ];
  return true;
}

export function applyPlanDocUncomment(state: PlanReviewState, commentId: string): boolean {
  const before = state.comments.length;
  state.comments = state.comments.filter((c) => c.id !== commentId);
  return state.comments.length !== before;
}

/**
 * Produces the prompt message submitted to `agy acp` when approving or refining a plan.
 */
export function formatPlanReviewPrompt(
  state: PlanReviewState,
  mode: "approve" | "approve-edits" | "refine",
): string {
  const isEdited = state.text !== state.initialText || !!state.filePath;
  if (mode === "approve" && !isEdited) {
    return "Approved the plan. Proceed with implementing it step by step.";
  }

  if (mode === "approve-edits" || mode === "approve") {
    return [
      "I updated the plan with the edits below. Please proceed with implementing this revised version:",
      "",
      state.text,
    ].join("\n");
  }

  const lines: string[] = [
    "Please revise the plan based on the following review feedback before implementing:",
    "",
  ];

  if (state.comments.length > 0) {
    lines.push("### Inline Review Comments");
    state.comments.forEach((c, idx) => {
      const snippet = c.quote.replace(/\s+/g, " ").trim().slice(0, 120);
      lines.push(`${idx + 1}. On \`${snippet || "(section)"}\`: ${c.note}`);
    });
    lines.push("");
  }

  if (isEdited) {
    lines.push("### Updated Plan Draft");
    lines.push(state.text);
  }

  return lines.join("\n");
}

export function buildPlanReviewOverlay(
  state: PlanReviewState,
  caps: PlanReviewCapabilities = {},
): TspNode {
  const locale = caps.locale ?? "en";
  if (state.savePath) return buildPlanSave(state.savePath, locale, state.statusMessage, caps.supportsButtonKind);
  const headings = parsePlanHeadings(state.text);
  const counts = countCommentsPerHeading(headings, state.comments, state.text);
  const baseLevel = headings.length > 0 ? Math.min(...headings.map((h) => h.level)) : 1;
  const isEdited = state.text !== state.initialText;
  const hasFeedback = isEdited || state.comments.length > 0;

  const docNode: TspNode = caps.supportsDocKind !== false
    ? {
        id: PLAN_DOC_ID,
        k: "doc",
        p: {
          key: "doc",
          role: "omp.plan.doc",
          text: state.text,
          edit: true,
          comment: true,
          ...(state.comments.length > 0 ? { comments: state.comments } : {}),
          ...(state.jumpHeading !== null && state.jumpNonce > 0
            ? { jump: { heading: state.jumpHeading, n: state.jumpNonce } }
            : {}),
        },
      }
    : {
        id: PLAN_DOC_ID,
        k: "md",
        p: {
          key: "doc",
          role: "omp.plan.doc",
          text: state.text,
        },
      };

  const bodyChildren: TspNode[] = [];
  if (headings.length > 0) {
    const selectedTocId = headings[state.tocCursor]
      ? `${PLAN_TOC_ID}.h${state.tocCursor}`
      : `${PLAN_TOC_ID}.h0`;
    bodyChildren.push({
      id: PLAN_TOC_ID,
      k: "list",
      p: {
        key: "toc",
        role: "omp.plan.toc",
        selected: selectedTocId,
        actions: { click: "select", dblclick: "activate" },
      },
      c: headings.map((h, i) => {
        const count = counts[i] ?? 0;
        const depth = Math.max(0, Math.min(5, h.level - baseLevel));
        return {
          id: `${PLAN_TOC_ID}.h${i}`,
          k: "item",
          p: {
            key: `h${i}`,
            label: h.title || "(untitled)",
            role: `omp.plan.toc.depth${depth}`,
            ...(count > 0 ? { value: [{ s: "warning", t: `✎${count}` }] } : {}),
          },
        };
      }),
    });
  }

  bodyChildren.push({
    id: `${PLAN_REVIEW_OVERLAY_ID}.docWrap`,
    k: "col",
    p: { key: "docWrap", grow: 1, shrink: 1 },
    c: [docNode],
  });

  const primaryAct = hasFeedback ? "plan-refine" : "plan-approve";
  const primaryLabel = hasFeedback
    ? t(locale, "planReview.refine")
    : t(locale, "planReview.approve");
  const primaryTitle = hasFeedback
    ? t(locale, "planReview.refineTitle")
    : t(locale, "planReview.approveTitle");

  const menuItems: TspMenuItem[] = [
    {
      id: "plan-approve",
      label: t(locale, "planReview.menuApprove"),
      detail: t(locale, "planReview.menuApproveDetail"),
      icon: "check",
    },
    {
      id: "plan-refine",
      label: t(locale, "planReview.menuRefine"),
      detail: t(locale, "planReview.menuRefineDetail"),
      icon: "edit",
    },
    "-",
    {
      id: "plan-copy",
      label: t(locale, "planReview.menuCopy"),
      detail: t(locale, "planReview.menuCopyDetail"),
      icon: "copy",
    },
    { id: "plan-save", label: t(locale, "planReview.menuSave"), detail: t(locale, "planReview.menuSaveDetail"), icon: "file" },
  ];

  const approveControls: TspNode[] = [];
  if (caps.supportsMenuKind && caps.supportsButtonsKind) {
    approveControls.push({
      id: `${PLAN_REVIEW_OVERLAY_ID}.approveSplit`,
      k: "buttons",
      p: {
        key: "approve",
        role: "omp.plan.approve",
        variant: "split",
        size: "sm",
      },
      c: [
        buildActionButton({
          id: `${PLAN_REVIEW_OVERLAY_ID}.approvePrimary`,
          key: "main",
          label: primaryLabel,
          act: primaryAct,
          keys: ["enter"],
          variant: "primary",
          tone: "accent",
          title: primaryTitle,
          supportsButtonKind: caps.supportsButtonKind,
        }),
        {
          id: PLAN_APPROVE_MENU_ID,
          k: "menu",
          p: {
            key: "more",
            trigger: "primary",
            icon: "chev",
            align: "start",
            open: state.approveMenuOpen,
            title: t(locale, "planReview.menuTitle"),
            items: menuItems,
          },
        },
      ],
    });
  } else {
    approveControls.push(
      buildActionButton({
        id: `${PLAN_REVIEW_OVERLAY_ID}.approvePrimary`,
        key: "main",
        label: primaryLabel,
        act: primaryAct,
        keys: ["enter"],
        variant: "primary",
        tone: "accent",
        title: primaryTitle,
        supportsButtonKind: caps.supportsButtonKind,
      }),
    );
    if (hasFeedback) {
      approveControls.push(
        buildActionButton({
          id: `${PLAN_REVIEW_OVERLAY_ID}.approveAsIs`,
          key: "approveAsIs",
          label: t(locale, "planReview.approve"),
          act: "plan-approve",
          variant: "default",
          supportsButtonKind: caps.supportsButtonKind,
        }),
      );
    }
  }

  if (state.models && state.models.length > 1) {
    const label = state.models[state.modelIndex ?? -1]?.label ?? t(locale, "planReview.model");
    const id = `${PLAN_REVIEW_OVERLAY_ID}.model`;
    approveControls.push(caps.supportsMenuKind ? {
      id, k: "menu", p: {
        key: "model", role: "omp.plan.model", text: label, caret: true, title: t(locale, "planReview.model"),
        items: state.models.map((model, index) => ({
          id: `plan-model:${index}`, label: model.label, checked: state.modelIndex === index, radio: "model",
        })),
      },
    } : buildActionButton({
      id, key: "model", label, act: "plan-model-next", variant: "default", supportsButtonKind: caps.supportsButtonKind,
    }));
  }
  const extraButtons: TspNode[] = [];
  extraButtons.push(
    buildActionButton({
      id: `${PLAN_REVIEW_OVERLAY_ID}.save`,
      key: "save",
      label: t(locale, "planReview.save"),
      act: "plan-save",
      variant: "default",
      supportsButtonKind: caps.supportsButtonKind,
    }),
    buildActionButton({
      id: `${PLAN_REVIEW_OVERLAY_ID}.copy`,
      key: "copy",
      label: t(locale, "common.copy"),
      act: "plan-copy",
      icon: "copy",
      variant: "quiet",
      supportsButtonKind: caps.supportsButtonKind,
    }),
    buildActionButton({
      id: `${PLAN_REVIEW_OVERLAY_ID}.close`,
      key: "close",
      label: t(locale, "common.cancel"),
      act: "plan-close",
      keys: ["escape"],
      variant: "default",
      supportsButtonKind: caps.supportsButtonKind,
    }),
  );

  const hintText = state.statusMessage
    ? state.statusMessage
    : state.editing
      ? t(locale, "planReview.hintsEditing")
      : t(locale, "planReview.hintsDoc");

  const metaParts: string[] = [state.sourceLabel];
  if (isEdited) metaParts.push(t(locale, "planReview.metaEdited"));
  if (state.comments.length > 0) {
    metaParts.push(t(locale, "planReview.metaComments", { count: state.comments.length }));
  }

  return {
    id: PLAN_REVIEW_OVERLAY_ID,
    k: "overlay",
    p: {
      key: "planReview",
      role: "omp.overlay.planReview",
      anchor: "center",
      size: "full",
      modal: true,
      head: state.title || t(locale, "planReview.defaultHead"),
      meta: metaParts.join(" · "),
      foot: `${PLAN_REVIEW_OVERLAY_ID}.dock`,
    },
    c: [
      {
        id: `${PLAN_REVIEW_OVERLAY_ID}.body`,
        k: "row",
        p: { key: "body", role: "omp.plan.body", gap: "md", grow: 1 },
        c: bodyChildren,
      },
      {
        id: `${PLAN_REVIEW_OVERLAY_ID}.dock`,
        k: "row",
        p: { key: "dock", role: "omp.plan.dock", align: "center", gap: "sm" },
        c: [
          ...approveControls,
          {
            id: `${PLAN_REVIEW_OVERLAY_ID}.feedback`,
            k: "text",
            p: {
              key: "feedback",
              role: "omp.plan.feedback",
              grow: 1,
              truncate: "end",
              spans: [{ s: state.comments.length > 0 ? "accent" : "muted", t: hintText }],
            },
          },
          ...wrapButtonsGroup(
            `${PLAN_REVIEW_OVERLAY_ID}.extraButtons`,
            "extraButtons",
            extraButtons,
            caps.supportsButtonsKind,
            t(locale, "planReview.menuTitle"),
            "toolbar",
          ),
        ],
      },
    ],
  };
}
