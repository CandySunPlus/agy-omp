import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OmpTools, registeredTools } from "../src/acp/omp-tools.ts";
import { ompToolNode } from "../src/ui/omp-tools.ts";

async function read(url: string, path = "sample.ts") {
  const res = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "omp_read", arguments: { path, start: 2 } } }),
  });
  return JSON.parse(await res.text()).result;
}

test("only the active workspace can answer its own tool calls; disabling revokes a live capability", async () => {
  const a = await mkdtemp(join(tmpdir(), "agy-mcp-a-"));
  const b = await mkdtemp(join(tmpdir(), "agy-mcp-b-"));
  const settings = { ompTools: true };
  const first = OmpTools.create(a, () => settings)!;
  const second = OmpTools.create(b, () => settings)!;
  try {
    expect(OmpTools.create(a, () => ({}))).toBeUndefined();
    await writeFile(join(a, "sample.ts"), "// first\nconst a = 1;\n");
    await writeFile(join(b, "sample.ts"), "// second\nconst b = 2;\n");
    const one = first.start(), two = second.start();
    expect(registeredTools([{ ...one }])).toBeUndefined();
    expect(registeredTools([one])).toContain("omp_read");
    expect(registeredTools([one])).not.toContain("omp_find");
    expect((await read(one.url)).isError).toBeTrue();
    first.beginTurn();
    second.beginTurn();
    const [left, right] = await Promise.all([read(one.url), read(two.url)]);
    expect(left.structuredContent).toMatchObject({ tool: "omp_read", text: "const a = 1;", start: 2, totalLines: 2 });
    expect(right.structuredContent.text).toBe("const b = 2;");
    expect((await read(one.url, join(b, "sample.ts"))).isError).toBeTrue();
    first.cancelTurn();
    expect((await read(one.url)).isError).toBeTrue();
    settings.ompTools = false;
    expect((await read(two.url)).isError).toBeTrue();
    await writeFile(join(a, "sample.ts"), "// changed\nconst c = 3;\n");
    const replay = ompToolNode("main.t", {
      id: "t", toolCallId: "1", name: "other", title: "Run mcp_omp_omp_read", kind: "other", status: "completed",
      startedAt: 0, locations: [], content: [{ type: "content", content: left.content[0] }],
    }, a, false, "en");
    expect(replay?.c?.[0].p).toMatchObject({ text: "const a = 1;", start: 2 });
  } finally {
    first.dispose();
    second.dispose();
    await Promise.all([a, b].map(dir => rm(dir, { recursive: true, force: true })));
  }
});
