import { describe, expect, test } from "bun:test";
import type { McpInventorySnapshot } from "../src/acp/project-mcp.ts";
import type { TspNode } from "../src/tsp/types.ts";
import {
  buildMcpViewerOverlay,
  createInitialMcpViewerState,
  filterMcpRecords,
  MCP_VIEWER_PICKER_ID,
} from "../src/ui/mcp-viewer.ts";

function collectRoles(node: TspNode, out: string[] = []): string[] {
  const role = node.p?.role;
  if (typeof role === "string") out.push(role);
  for (const child of node.c ?? []) {
    collectRoles(child, out);
  }
  return out;
}

const SAMPLE_SNAPSHOT: McpInventorySnapshot = {
  projectRoot: "/repo",
  cwd: "/repo",
  mode: "trusted",
  projectTrusted: true,
  projectFingerprint: "deadbeef",
  projectConfigFiles: ["/repo/.agents/mcp_config.json"],
  globalConfigFile: "/home/user/.gemini/config/mcp_config.json",
  acpServers: [],
  warnings: [
    {
      code: "global_collision",
      serverName: "postgres",
      message: "Project server \"postgres\" shares a name with a global MCP server.",
    },
  ],
  servers: [
    {
      id: "project:postgres",
      name: "postgres",
      scope: "project",
      transport: "stdio",
      status: "active",
      summary: "npx -y @mcp/postgres",
      sourcePath: "/repo/.agents/mcp_config.json",
      envKeys: ["DATABASE_URL"],
      headerKeys: [],
      redactedConfig: { command: "npx", args: ["-y", "@mcp/postgres"], env: { DATABASE_URL: "••••••" } },
      warnings: ["Project server \"postgres\" shares a name with a global MCP server."],
      mutable: true,
      shadowsGlobal: true,
    },
    {
      id: "global:context7",
      name: "context7",
      scope: "global",
      transport: "http",
      status: "disabled",
      summary: "https://mcp.context7.com/mcp",
      sourcePath: "/home/user/.gemini/config/mcp_config.json",
      envKeys: [],
      headerKeys: ["Authorization"],
      redactedConfig: { url: "https://mcp.context7.com/mcp", disabled: true, headers: { Authorization: "••••••" } },
      warnings: [],
      mutable: true,
    },
    {
      id: "plugin:my-plugin:docs",
      name: "docs",
      scope: "plugin",
      pluginName: "my-plugin",
      transport: "stdio",
      status: "active",
      summary: "docs-mcp",
      sourcePath: "/home/user/.gemini/config/plugins/my-plugin/mcp_config.json",
      envKeys: [],
      headerKeys: [],
      redactedConfig: { command: "docs-mcp" },
      warnings: [],
      mutable: false,
    },
  ],
};

describe("OMP-aligned MCP viewer overlay", () => {
  test("filterMcpRecords filters by scope tab and search query with highlight hits", () => {
    const initial = createInitialMcpViewerState(SAMPLE_SNAPSHOT);
    expect(initial.selectedId).toBe("project:postgres");

    const all = filterMcpRecords(SAMPLE_SNAPSHOT, initial);
    expect(all.counts).toEqual({ all: 3, project: 1, global: 1, plugin: 1, client: 0 });
    expect(all.rows).toHaveLength(3);

    const onlyGlobal = filterMcpRecords(SAMPLE_SNAPSHOT, { ...initial, scopeFilter: "global" });
    expect(onlyGlobal.rows.map((r) => r.record.name)).toEqual(["context7"]);

    const queryMatched = filterMcpRecords(SAMPLE_SNAPSHOT, { ...initial, query: "post" });
    expect(queryMatched.rows.map((r) => r.record.name)).toEqual(["postgres"]);
    expect(queryMatched.rows[0]?.hits).toEqual([[0, 4]]);
  });

  test("buildMcpViewerOverlay renders native picker with side preview, redacted code, zh locale, and zero custom omp roles", () => {
    const state = createInitialMcpViewerState(SAMPLE_SNAPSHOT);
    const node = buildMcpViewerOverlay(state, SAMPLE_SNAPSHOT, "zh");

    expect(node.id).toBe(MCP_VIEWER_PICKER_ID);
    expect(node.k).toBe("picker");
    expect(node.p?.title).toBe("MCP 服务器");
    expect(node.p?.preview).toBe("side");
    expect((node.p?.tabs as Array<{ id: string }>).map((t) => t.id)).toEqual([
      "all",
      "project",
      "global",
      "plugin",
    ]);
    expect((node.p?.columns as Array<{ id: string }>).map((c) => c.id)).toEqual([
      "scope",
      "transport",
      "status",
    ]);

    const items = node.p?.items as Array<Record<string, unknown>>;
    expect(items[0]?.dot).toBe("warning"); // active with collision warning
    expect(items[1]?.dot).toBe("muted"); // disabled
    expect(items[2]?.dot).toBe("success"); // active

    const actionIds = (node.p?.actions as Array<{ id: string }>).map((a) => a.id);
    expect(actionIds).toEqual(["mcp-toggle", "mcp-add", "mcp-reload", "mcp-trust", "mcp-close"]);

    const codeChild = node.c?.find((c) => c.k === "code");
    expect(codeChild?.p?.lang).toBe("json");
    expect(String(codeChild?.p?.text)).toContain("••••••");
    expect(node.c?.some((c) => c.k === "notice")).toBe(true);

    // Ensure zero invented omp.* roles so parity:check stays clean
    expect(collectRoles(node)).toEqual([]);
  });
});
