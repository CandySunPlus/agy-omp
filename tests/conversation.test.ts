import { expect, test } from "bun:test";
import { newSessionGuidance } from "../src/acp/conversation.ts";

test("new chats describe only registered draft operations and keep lookups separate", () => {
  const original = process.env.AGY_OMP_GUIDANCE;
  try {
    delete process.env.AGY_OMP_GUIDANCE;
    const caps = { _meta: { antigravity: { systemPrompt: { append: true } } } };
    const routes = (tools: Parameters<typeof newSessionGuidance>[3]) =>
      newSessionGuidance(caps, undefined, false, tools)._meta?.antigravity?.systemPrompt?.append;

    const native = routes(["omp_read"]);
    expect(native).toContain("Use native edits/writes");
    expect(native).not.toMatch(/omp-draft|omp_write|omp_edit|nextTicket|resolvedPaths/);

    const create = routes(["omp_write"]);
    expect(create).toMatch(/omp_write.*\n<<<WRITE T path>>>\n[^\n]+\n<<<END T>>>/);
    expect(create).toContain("noFinalNewline");
    expect(create).not.toMatch(/omp_edit|<<<WITH|read-only MCP|Merge next/);

    const edit = routes(["omp_edit"]);
    expect(edit).toMatch(/omp_edit.*\n<<<EDIT T path>>>\n[^\n]+\n<<<WITH T>>>\n[^\n]+\n<<<END T>>>/);
    expect(edit).not.toMatch(/omp_write|<<<WRITE|noFinalNewline|read-only MCP|Merge next/);

    const checklist = routes(["omp_todo", "omp_edit"]);
    expect(checklist).toMatch(/omp_todo.*independent deliverables.*explicit tracking requests/i);
    expect(checklist).toMatch(/skip.*one deliverable.*multi-file.*verification/i);
    expect(checklist).toMatch(/omp_todo.*before.*frame.*after.*success/i);
    expect(checklist).not.toContain("omp_write");
    expect(edit).not.toContain("omp_todo");
    const mixed = routes(["omp_read", "omp_write", "omp_edit"]);
    expect(mixed).toContain("omp_read");
    expect(mixed).toContain("omp_write");
    expect(mixed).toContain("omp_edit");
    expect(mixed).not.toContain("Use native edits/writes");
    expect(mixed).toContain("[omp-draft:T]");
    expect(mixed).toContain("nextTicket");
    expect(mixed).toContain("resolvedPaths");
    expect(mixed).toMatch(/denial.*cancellation.*failure.*stop.*Never bypass/);
  } finally {
    if (original === undefined) delete process.env.AGY_OMP_GUIDANCE;
    else process.env.AGY_OMP_GUIDANCE = original;
  }
});
