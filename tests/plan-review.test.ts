import { describe, expect, test } from "bun:test";
import type { TspMenuItem, TspNode } from "../src/tsp/types.ts";
import {
  applyPlanDocComment,
  applyPlanDocUncomment,
  buildPlanReviewOverlay,
  countCommentsPerHeading,
  createPlanReviewState,
  formatPlanReviewPrompt,
  parsePlanHeadings,
  PLAN_APPROVE_MENU_ID,
  PLAN_DOC_ID,
  PLAN_REVIEW_OVERLAY_ID,
  PLAN_TOC_ID,
} from "../src/ui/plan-review.ts";

function findNode(root: TspNode, predicate: (node: TspNode) => boolean): TspNode | undefined {
  if (predicate(root)) return root;
  if (!root.c) return undefined;
  for (const child of root.c) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return undefined;
}

const SAMPLE_PLAN = [
  "# Tier 2 Migration Plan",
  "",
  "Intro paragraph.",
  "",
  "## Step 1: Protocol",
  "",
  "```md",
  "# Not a real heading inside fence",
  "## Also ignored",
  "```",
  "",
  "~~~ts",
  "## Ignored tilde fence",
  "~~~",
  "",
  "### Step 1.1: Doc types",
  "Add `TspDocComment` and `TspMenuItem`.",
  "",
  "## Step 2: Views",
  "Implement overlays.",
].join("\n");

describe("plan-review view", () => {
  test("parsePlanHeadings skips fenced code blocks and records UTF-16 offsets", () => {
    const headings = parsePlanHeadings(SAMPLE_PLAN);
    expect(headings.map((h) => [h.level, h.title])).toEqual([
      [1, "Tier 2 Migration Plan"],
      [2, "Step 1: Protocol"],
      [3, "Step 1.1: Doc types"],
      [2, "Step 2: Views"],
    ]);

    for (const h of headings) {
      expect(SAMPLE_PLAN.slice(h.startOffset, h.endOffset)).toContain(h.title);
    }
    expect(parsePlanHeadings("")).toEqual([]);
  });

  test("applyPlanDocComment, applyPlanDocUncomment, and countCommentsPerHeading manage inline comments", () => {
    const state = createPlanReviewState({
      markdown: SAMPLE_PLAN,
      sourceLabel: "plan.md",
      filePath: "/tmp/plan.md",
    });
    expect(state.title).toBe("Tier 2 Migration Plan");

    const step2Quote = "Implement overlays.";
    const step2Offset = SAMPLE_PLAN.indexOf(step2Quote);

    // Create first comment
    expect(
      applyPlanDocComment(state, {
        ev: "annotate",
        id: PLAN_DOC_ID,
        k: "comment",
        quote: step2Quote,
        at: step2Offset,
        note: "Split views cleanly",
      }),
    ).toBe(true);
    expect(state.comments).toHaveLength(1);
    expect(state.comments[0]!.id).toBe("c1");

    // Empty comment without quote/note is rejected
    expect(
      applyPlanDocComment(state, { ev: "annotate", id: PLAN_DOC_ID, k: "comment", quote: "", note: "  " }),
    ).toBe(false);

    // Update existing comment
    expect(
      applyPlanDocComment(state, {
        ev: "annotate",
        id: PLAN_DOC_ID,
        k: "comment",
        comment: "c1",
        note: "Split into 4 focused modules",
      }),
    ).toBe(true);
    expect(state.comments[0]!.note).toBe("Split into 4 focused modules");

    // Add comment with stale `at` falling back to quote lookup in heading #2
    const docTypesQuote = "Add `TspDocComment` and `TspMenuItem`.";
    expect(
      applyPlanDocComment(state, {
        ev: "annotate",
        id: PLAN_DOC_ID,
        k: "comment",
        quote: docTypesQuote,
        at: 999_999,
        note: "Export from types.ts",
      }),
    ).toBe(true);

    const headings = parsePlanHeadings(state.text);
    expect(countCommentsPerHeading(headings, state.comments, state.text)).toEqual([0, 0, 1, 1]);

    // Updating existing comment with blank note removes it
    expect(
      applyPlanDocComment(state, {
        ev: "annotate",
        id: PLAN_DOC_ID,
        k: "comment",
        comment: "c1",
        note: "   ",
      }),
    ).toBe(true);
    expect(state.comments.map((c) => c.id)).toEqual(["c2"]);

    // Explicit uncomment removes remaining comment
    expect(applyPlanDocUncomment(state, "c2")).toBe(true);
    expect(applyPlanDocUncomment(state, "c2")).toBe(false);
    expect(state.comments).toHaveLength(0);
  });

  test("formatPlanReviewPrompt adapts for plain approve, edited draft, and inline comments", () => {
    const state = createPlanReviewState({
      markdown: "# Plan\nDo X.",
      sourceLabel: "Latest assistant reply",
    });

    expect(formatPlanReviewPrompt(state, "approve")).toBe(
      "Approved the plan. Proceed with implementing it step by step.",
    );

    state.text = "# Plan\nDo X and Y.";
    const editedApprove = formatPlanReviewPrompt(state, "approve");
    expect(editedApprove).toContain("updated the plan with the edits below");
    expect(editedApprove).toContain("Do X and Y.");

    applyPlanDocComment(state, {
      ev: "annotate",
      id: PLAN_DOC_ID,
      k: "comment",
      quote: "Do X and Y.",
      at: 7,
      note: "Verify edge cases",
    });
    const refine = formatPlanReviewPrompt(state, "refine");
    expect(refine).toContain("### Inline Review Comments");
    expect(refine).toContain("On `Do X and Y.`: Verify edge cases");
    expect(refine).toContain("### Updated Plan Draft");
    expect(refine).toContain("Do X and Y.");
  });

  test("buildPlanReviewOverlay emits native doc + split approve menu and degrades without capabilities", () => {
    const state = createPlanReviewState({
      markdown: SAMPLE_PLAN,
      sourceLabel: "docs/plan.md",
      filePath: "/repo/docs/plan.md",
    });
    applyPlanDocComment(state, {
      ev: "annotate",
      id: PLAN_DOC_ID,
      k: "comment",
      quote: "Implement overlays.",
      at: SAMPLE_PLAN.indexOf("Implement overlays."),
      note: "Test zh too",
    });
    state.jumpHeading = 2;
    state.jumpNonce = 3;

    const nativeTree = buildPlanReviewOverlay(state, {
      supportsDocKind: true,
      supportsMenuKind: true,
      supportsButtonKind: true,
      supportsButtonsKind: true,
      locale: "en",
    });
    expect(nativeTree.id).toBe(PLAN_REVIEW_OVERLAY_ID);
    expect(nativeTree.p?.role).toBe("omp.overlay.planReview");
    expect(nativeTree.p?.meta).toContain("docs/plan.md");
    expect(nativeTree.p?.meta).toContain("1 comment");

    const docNode = findNode(nativeTree, (n) => n.id === PLAN_DOC_ID);
    expect(docNode?.k).toBe("doc");
    expect(docNode?.p?.edit).toBe(true);
    expect(docNode?.p?.comment).toBe(true);
    expect(docNode?.p?.jump).toEqual({ heading: 2, n: 3 });

    const toc = findNode(nativeTree, (n) => n.id === PLAN_TOC_ID);
    expect(toc?.k).toBe("list");
    expect(toc?.p?.role).toBe("omp.plan.toc");
    expect(toc?.c?.[3]?.p?.role).toBe("omp.plan.toc.depth1");
    expect(toc?.c?.[3]?.p?.value).toEqual([{ s: "warning", t: "✎1" }]);

    const split = findNode(nativeTree, (n) => n.p?.role === "omp.plan.approve");
    expect(split?.k).toBe("buttons");
    expect(split?.p?.variant).toBe("split");
    const menu = findNode(nativeTree, (n) => n.id === PLAN_APPROVE_MENU_ID);
    expect(menu?.k).toBe("menu");
    const menuItems = menu?.p?.items as TspMenuItem[];
    const saveItem = menuItems.find(
      (item): item is Extract<TspMenuItem, { id: string }> =>
        typeof item !== "string" && "id" in item && item.id === "plan-save",
    );
    expect(saveItem?.disabled).toBe(true);

    // Without edits, save extra button is hidden; after editing, save button appears and menu item unlocks
    expect(findNode(nativeTree, (n) => n.id === `${PLAN_REVIEW_OVERLAY_ID}.save`)).toBeUndefined();
    state.text = `${SAMPLE_PLAN}\nExtra line`;

    const degradedTree = buildPlanReviewOverlay(state, {
      supportsDocKind: false,
      supportsMenuKind: false,
      supportsButtonKind: false,
      supportsButtonsKind: false,
      locale: "zh",
    });
    expect(findNode(degradedTree, (n) => n.id === PLAN_DOC_ID)?.k).toBe("md");
    expect(findNode(degradedTree, (n) => n.id === PLAN_APPROVE_MENU_ID)).toBeUndefined();
    expect(findNode(degradedTree, (n) => n.id === `${PLAN_REVIEW_OVERLAY_ID}.approveAsIs`)).toBeDefined();
    expect(findNode(degradedTree, (n) => n.id === `${PLAN_REVIEW_OVERLAY_ID}.save`)).toBeDefined();
    expect(degradedTree.p?.meta).toContain("已编辑");
  });
});
