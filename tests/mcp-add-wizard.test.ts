import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MCP_LOCAL_FILE, type McpDraft, saveMcpDraft } from "../src/acp/mcp-add.ts";
import { loadMcpInventory, toggleMcpServerDisabled } from "../src/acp/project-mcp.ts";
import { buildMcpAddWizard, McpAddWizard } from "../src/ui/mcp-add-wizard.ts";
import { createInitialMcpViewerState } from "../src/ui/mcp-viewer.ts";
import { buildLayerRegion } from "../src/ui/overlays.ts";

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agy-mcp-add-"));
  mkdirSync(join(root, ".git"));
  file = join(root, MCP_LOCAL_FILE);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function inventory(mode: "trusted" | "always" = "trusted") {
  return loadMcpInventory({ cwd: root, homeDir: root, mode, env: { SAMPLE: "sample-value" }, agySettings: {}, trustedProjects: {} });
}
const draft: McpDraft = {
  name: "docs", transport: "stdio", command: "node", args: '["local server.js", "--port", "8080"]',
  env: "SERVICE=${env:SAMPLE}", url: "https://example.org/mcp", headers: "Authorization=Bearer ${env:SAMPLE}",
};
const key = (name: string) => ({ name, ctrl: false, alt: false, shift: false, meta: false });

describe("MCP add", () => {
  test("keyboard navigation validates, backs up, and requires a distinct confirmation before writing", () => {
    const snapshot = inventory();
    const wizard = new McpAddWizard(true);
    const enter = () => wizard.key(key("enter"), snapshot);
    wizard.paste("../bad");
    enter();
    expect(wizard.error).toBe("mcp.add.badName");
    wizard.key({ ...key("u"), ctrl: true }, snapshot);
    wizard.paste(draft.name);
    enter();
    enter();
    wizard.paste(draft.command);
    enter();
    wizard.paste(draft.args);
    enter();
    wizard.paste(draft.env);
    enter();
    expect(wizard.step).toBe("review");
    expect(existsSync(file)).toBe(false);
    wizard.key(key("escape"), snapshot);
    expect(wizard.draft.env).toBe(draft.env);
    enter();
    expect(enter()).toBe("save");
    expect(saveMcpDraft(wizard.draft, snapshot)).toBeUndefined();
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    expect(inventory("always").acpServers).toEqual([]);
    expect(inventory().servers[0]?.status).toBe("disabled");
    const result = toggleMcpServerDisabled({ cwd: root, homeDir: root, scope: "project", sourcePath: file, serverName: draft.name, disable: false });
    expect(result.ok).toBe(true);
    expect(inventory().servers[0]?.status).toBe("untrusted");
    expect(inventory("always").acpServers).toEqual([{
      name: "docs", command: "node", args: ["local server.js", "--port", "8080"], env: [{ name: "SERVICE", value: "sample-value" }],
    }]);
  });

  test("native transport selection, stale edits, masked header input, cancellation and retry", () => {
    const snapshot = inventory();
    const wizard = new McpAddWizard(true, "remote");
    const next = () => wizard.event({ ev: "action", act: `mcp-add-next-${wizard.step}` }, snapshot);
    next();
    wizard.event({ ev: "activate", id: wizard.focus!, item: "http" }, snapshot);
    wizard.event({ ev: "edit", id: wizard.focus!, from: 0, to: 0, len: 0, text: draft.url, cursor: draft.url.length }, snapshot);
    next();
    wizard.event({ ev: "edit", id: "layer.mcp.add.url", from: 0, to: 0, len: 0, text: "stale", cursor: 5 }, snapshot);
    expect(wizard.draft.headers).toBe("");
    wizard.paste("Authorization=Bearer plain-value");
    next();
    expect(wizard.error).toBe("mcp.add.badBindings");
    const state = createInitialMcpViewerState(snapshot);
    state.wizard = wizard;
    const layer = buildLayerRegion({ overlay: { type: "mcp-viewer", snapshot, state }, completion: null, permission: null, locale: "zh", supportsButtonKind: true });
    expect(JSON.stringify(layer)).toContain("添加 MCP 服务器");
    expect(JSON.stringify(layer)).not.toContain("plain-value");
    wizard.key({ ...key("u"), ctrl: true }, snapshot);
    wizard.paste(draft.headers);
    next();
    expect(wizard.event({ ev: "action", act: "mcp-add-cancel" }, snapshot)).toBe("cancel");
    expect(existsSync(file)).toBe(false);
    expect(saveMcpDraft(wizard.draft, snapshot)).toBeUndefined();
    expect(readFileSync(file, "utf8")).not.toContain("sample-value");
    expect(toggleMcpServerDisabled({ cwd: root, homeDir: root, serverName: "remote", sourcePath: file, scope: "project", disable: false }).ok).toBe(true);
    expect(inventory("always").acpServers).toEqual([{
      type: "http", name: "remote", url: draft.url, headers: [{ name: "Authorization", value: "Bearer sample-value" }],
    }]);
  });

  test("review reports local checks without probing, masks invalid bindings and revalidates on confirmation", () => {
    const snapshot = inventory();
    const wizard = new McpAddWizard(true, draft.name);
    const enter = () => wizard.key(key("enter"), snapshot);
    enter();
    enter();
    wizard.paste(draft.command);
    enter();
    const optional = buildMcpAddWizard(wizard, snapshot, "en");
    expect(JSON.stringify(optional)).toContain("Optional");
    enter();
    wizard.paste(draft.env);
    enter();
    const review = buildMcpAddWizard(wizard, snapshot, "en", true, { supportsIconKind: true, supportsKvKind: true });
    const rows = review.c![0].c!;
    expect(rows.find(n => n.p?.role === "omp.mcpAdd.checks")?.c?.map(n => n.p?.tone)).toEqual(["success", "success"]);
    expect(rows.find(n => n.k === "kv")?.p?.items).toContainEqual({ k: "Environment", v: [{ s: "mono", t: draft.env }] });
    expect(JSON.stringify(review)).not.toContain("sample-value");
    wizard.draft.env = "KEY=unsafe-value";
    const fallback = buildMcpAddWizard(wizard, snapshot, "en");
    expect(JSON.stringify(fallback)).not.toContain("unsafe-value");
    expect(fallback.c![0].c!.some(n => n.k === "kv")).toBe(false);
    expect(enter()).toBeUndefined();
    expect(wizard.step).toBe("env");
    expect(wizard.error).toBe("mcp.add.badBindings");
    expect(existsSync(file)).toBe(false);
  });

  test("unsupported transports are disclosed and never injected", () => {
    const snapshot = inventory("always");
    const wizard = new McpAddWizard(false, draft.name);
    wizard.key(key("enter"), snapshot);
    wizard.key(key("up"), snapshot);
    wizard.key(key("enter"), snapshot);
    wizard.paste(draft.url);
    wizard.key(key("enter"), snapshot);
    wizard.key(key("enter"), snapshot);
    expect(JSON.stringify(buildMcpAddWizard(wizard, snapshot, "en"))).toContain("Not supported");
    expect(saveMcpDraft(wizard.draft, snapshot)).toBeUndefined();
    expect(inventory().servers[0]?.transport).toBe("sse");
    expect(inventory("always").acpServers).toEqual([]);
  });

  test("merges a JSONC servers map without altering unrelated settings, comments or duplicate entries", () => {
    mkdirSync(join(root, ".agents"));
    writeFileSync(file, '{"meta":{"servers":{}},"large":9007199254740993, // keep\n"servers": {"existing":{"command":"old"},},}');
    const snapshot = inventory();
    expect(saveMcpDraft(draft, snapshot)).toBeUndefined();
    const saved = readFileSync(file, "utf8");
    expect(saved).toContain('"large":9007199254740993, // keep');
    expect(inventory().servers.map(server => server.name).sort()).toEqual(["docs", "existing"]);
    expect(saveMcpDraft(draft, inventory())).toBe("mcp.add.duplicate");
    expect(saveMcpDraft(draft, snapshot)).toBe("mcp.add.invalidFile");
    expect(readFileSync(file, "utf8")).toBe(saved);
  });

  test("never overwrites malformed local files or follows linked paths", () => {
    const snapshot = inventory();
    const outside = join(root, "elsewhere");
    mkdirSync(outside);
    symlinkSync(outside, join(root, ".agents"), "dir");
    expect(saveMcpDraft(draft, snapshot)).toBe("mcp.add.unsafe");
    expect(existsSync(join(outside, "mcp_config.local.json"))).toBe(false);
    rmSync(join(root, ".agents"));
    mkdirSync(join(root, ".agents"));
    const other = join(outside, "other.json");
    writeFileSync(other, "{}");
    symlinkSync(other, file);
    expect(saveMcpDraft(draft, snapshot)).toBe("mcp.add.unsafe");
    expect(readFileSync(other, "utf8")).toBe("{}");
    rmSync(file);
    writeFileSync(file, '{"servers": []}');
    expect(saveMcpDraft(draft, snapshot)).toBe("mcp.add.invalidFile");
    expect(readFileSync(file, "utf8")).toBe('{"servers": []}');
  });

  test("rejects secret literals, ambiguous headers and unsafe fields at the persistence boundary", () => {
    const snapshot = inventory();
    for (const change of [
      { args: '["--token", "literal"]' }, { args: "[42]" }, { env: "KEY=literal" }, { name: "__proto__" },
      { transport: "http", headers: "Authorization=Bearer literal" },
      { transport: "http", url: "https://user:pass@example.org/mcp" },
      { transport: "http", url: "https://example.org/mcp?token=value" },
      { transport: "http", headers: "Key=${env:A}, key=${env:B}" },
    ] as const) expect(saveMcpDraft({ ...draft, ...change }, snapshot)).toBeDefined();
    expect(existsSync(file)).toBe(false);
  });
});
