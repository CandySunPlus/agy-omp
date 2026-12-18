import { expect, test } from "bun:test";
import { lexMarkdown } from "../src/omp/markdown/lexer.ts";
import { renderDirective } from "../src/ui/reply-directives.ts";

const ctx = { cwd: "/project", supportsTreeKind: true, supportsStatsKind: true };

function render(source: string, context: Parameters<typeof renderDirective>[2] = ctx) {
  return renderDirective(lexMarkdown(source)[0]!, "reply.part", context);
}

test("stats split on the final middle dot and compare like units only", () => {
  const result = render(`:::metrics
- 40 ms → **2 ms** · p50 latency
- 10 -> 11.2 · up
- 1.2 GB → 300 MB · memory
- 0 → 5 · zero
- 1000 → 1004 · flat
- a · b · c
- 72
:::`);
  expect(result?.k).toBe("stats");
  expect(result?.p?.items).toEqual([
    { label: "p50 latency", value: "2 ms", sub: "40 ms → 2 ms (−95%)" },
    { label: "up", value: "11.2", sub: "10 → 11.2 (+12%)" },
    { label: "memory", value: "300 MB", sub: "1.2 GB → 300 MB" },
    { label: "zero", value: "5", sub: "0 → 5" },
    { label: "flat", value: "1004", sub: "1000 → 1004" },
    { label: "c", value: "a · b" },
    { label: "", value: "72" },
  ]);
});

test("steps number across prose and preserve nested Markdown and reference links", () => {
  const result = render(`:::timeline
7. ✓ **Reproduced**
8. [x] Fixed
9. [!] Suite failed
   - [log][l]

Next phase

- [ ] Bench
- Unmarked
- ✗ Lint
:::`, { ...ctx, definitions: "[l]: log.txt" });
  const rows = result!.c!;
  expect(rows.map(row => row.k)).toEqual(["row", "row", "row", "md", "row", "row", "row"]);
  expect(rows[3]?.p?.text).toContain("Next phase");
  const steps = rows.filter(row => row.k === "row");
  expect(steps.map(row => row.c?.[0]?.p?.spans)).toEqual([
    [{ t: "✓ 1.", s: "success" }], [{ t: "✓ 2.", s: "success" }], [{ t: "✗ 3.", s: "error" }],
    [{ t: "○ 4.", s: "muted" }], [{ t: "○ 5.", s: "muted" }], [{ t: "✗ 6.", s: "error" }],
  ]);
  expect(steps[2]?.c?.[1]?.p).toMatchObject({ cwd: "/project", text: "[l]: log.txt\n\nSuite failed\n- [log][l]" });
});

test("tree keeps repeated labels distinct and opens nested directories", () => {
  const result = render(":::tree\n- `src/`\n  - index.ts\n  - lib/\n    - index.ts\n- index.ts\n:::");
  expect(result?.k).toBe("tree");
  expect(result?.p?.nodes).toMatchObject([
    { open: true, label: [{ t: "src/", s: "strong accent" }], children: [
      { label: "index.ts" }, { open: true, children: [{ label: "index.ts" }] },
    ] },
    { label: "index.ts" },
  ]);
  interface TreeItem { id: string; children?: TreeItem[] }
  const ids = new Set<string>();
  function visit(nodes: TreeItem[]): void {
    for (const node of nodes) {
      expect(node.id).toBeTruthy();
      expect(ids.has(node.id)).toBe(false);
      ids.add(node.id);
      if (node.children) visit(node.children);
    }
  }
  visit(result?.p?.nodes as TreeItem[]);
});

test("cards attach prose to its panel and preserve body Markdown", () => {
  const group = render(`::::grid
Intro

:::card **First**
- one
  - two
:::
After
:::card Second
\`\`\`ts
const a = 2;
\`\`\`
:::
::::`);
  const panels = group!.c!;
  expect(panels.map(panel => panel.p?.head)).toEqual(["First", "Second"]);
  expect(panels[0]?.c?.[0]?.p?.text).toMatch(/Intro\s+- one\n  - two\s+After/);
  expect(panels[1]?.c?.[0]?.p?.text).toContain("```ts\nconst a = 2;\n```");
  expect(render(":::card Solo\nBody\n:::")?.c?.[0]?.p?.head).toBe("Solo");
});

test("older hosts receive the directive body, not unsupported markers", () => {
  for (const name of ["stats", "tree"]) {
    const body = "Before\n\n- outer\n  - inner\n\nAfter";
    const node = render(`:::${name}\n${body}\n:::`, { cwd: ctx.cwd });
    expect(node?.k).toBe("md");
    expect(String(node?.p?.text).trim()).toBe(body);
  }
});

test("incomplete directives never turn unfinished lists or nested cards into panels", () => {
  for (const source of [":::stats\n- 1", ":::steps\n- [", "::::cards\n:::card Title\nBody\n:::"]) {
    expect(render(source)).toBeUndefined();
    expect(render(`${source}\n::::`)).toBeDefined();
  }
});

test("native Markdown handles callouts, folds, columns, tabs and ordinary code examples", () => {
  for (const name of ["warning", "details", "columns", "tabs"]) {
    expect(render(`:::${name}\nBody\n:::`)).toBeUndefined();
  }
  expect(render("```md\n:::stats\n- 42\n:::\n```")).toBeUndefined();
});
