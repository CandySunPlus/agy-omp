import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  readProjectMcpMode,
  readTrustedMcpProjects,
  saveProjectMcpMode,
  trustMcpProject,
  untrustMcpProject,
} from "../src/acp/omp-settings.ts";
import {
  buildRedactedConfig,
  computeProjectMcpFingerprint,
  discoverProjectMcpFiles,
  expandMcpVariables,
  formatMcpListMarkdown,
  isAgyTrustedWorkspace,
  loadMcpInventory,
  normalizeClientMcpServers,
  parseJsoncObject,
  redactUrl,
  stripJsonCommentsAndTrailingCommas,
  toggleMcpServerDisabled,
} from "../src/acp/project-mcp.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("project-mcp JSONC, discovery, normalization & trust", () => {
  test("strips BOM, line/block comments, and trailing commas without corrupting URLs in strings", () => {
    const raw = `\uFEFF{
      // top-level comment
      "mcpServers": {
        "api": {
          "type": "http",
          "url": "https://example.com/mcp/*keep*/", /* inline comment */
          "headers": {
            "Authorization": "Bearer //keep-token",
          },
        },
      },
    }`;

    const stripped = stripJsonCommentsAndTrailingCommas(raw);
    const parsed = parseJsoncObject(stripped);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const api = (parsed.data.mcpServers as Record<string, Record<string, unknown>>).api!;
      expect(api.url).toBe("https://example.com/mcp/*keep*/");
      expect((api.headers as Record<string, string>).Authorization).toBe("Bearer //keep-token");
    }
  });

  test("discovers .agents/mcp_config.json and .agents/mcp_config.local.json from git root to cwd and applies precedence", () => {
    const root = makeTempDir("mcp-repo-");
    const home = makeTempDir("mcp-home-");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, ".agents"), { recursive: true });
    const sub = join(root, "packages", "web");
    mkdirSync(join(sub, ".agents"), { recursive: true });

    writeFileSync(
      join(root, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          shared: { command: "npx", args: ["-y", "root-pkg"] },
          localMuted: { command: "./bin/tool", args: ["${workspaceFolder}"] },
          rootOnly: { url: "https://root.example/mcp" },
        },
      }),
    );

    writeFileSync(
      join(sub, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          shared: { command: "./bin/sub-mcp", args: ["--dir", "${configDir}"] },
        },
      }),
    );

    writeFileSync(
      join(sub, ".agents", "mcp_config.local.json"),
      JSON.stringify({
        mcpServers: {
          localMuted: { command: "./bin/tool", disabled: true },
        },
      }),
    );

    const extraPath = join(root, "extra.mcp.json");
    writeFileSync(
      extraPath,
      JSON.stringify({
        mcpServers: {
          extraSrv: { command: "~/bin/my-mcp", env: { TOKEN: "${API_TOKEN}" } },
        },
      }),
    );

    const inv = loadMcpInventory({
      cwd: sub,
      homeDir: home,
      env: { API_TOKEN: "super-secret-value" },
      mcpCapabilities: { http: true },
      mode: "always",
      extraConfigPaths: [extraPath],
    });

    expect(inv.projectRoot).toBe(resolve(root));
    expect(inv.projectConfigFiles).toEqual([
      join(root, ".agents", "mcp_config.json"),
      join(sub, ".agents", "mcp_config.json"),
      join(sub, ".agents", "mcp_config.local.json"),
      extraPath,
    ]);

    expect(inv.acpServers.map((s) => s.name)).toEqual(["shared", "rootOnly", "extraSrv"]);

    const shared = inv.acpServers.find((s) => s.name === "shared");
    expect(shared).toEqual({
      name: "shared",
      command: resolve(sub, ".agents", "bin", "sub-mcp"),
      args: ["--dir", join(sub, ".agents")],
      env: [],
    });

    const extra = inv.acpServers.find((s) => s.name === "extraSrv");
    expect(extra).toEqual({
      name: "extraSrv",
      command: join(home, "bin", "my-mcp"),
      args: [],
      env: [{ name: "TOKEN", value: "super-secret-value" }],
    });

    const mutedRec = inv.servers.find((s) => s.name === "localMuted");
    expect(mutedRec?.status).toBe("disabled");
    expect(mutedRec?.acpServer).toBeUndefined();
  });

  test("expands variables, catches missing env vars across command/args/url/env without leaking secrets", () => {
    const missing = new Set<string>();
    const expanded = expandMcpVariables(
      "${workspaceFolder}/${env:PRESENT}/${MISSING_VAR}/${WITH_DEFAULT:-fallback}/${configDir}",
      {
        env: { PRESENT: "ok" },
        workspaceRoot: "/repo",
        configDir: "/repo/.agents",
        missingEnvVars: missing,
      },
    );
    expect(expanded).toBe("/repo/ok//fallback//repo/.agents");
    expect([...missing]).toEqual(["MISSING_VAR"]);

    const root = makeTempDir("mcp-vars-");
    const home = makeTempDir("mcp-vars-home-");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, ".agents"), { recursive: true });
    writeFileSync(
      join(root, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          remote: {
            type: "streamable-http",
            serverUrl: "https://user:${SECRET_PASS}@mcp.example.com/mcp?apiKey=${SECRET_KEY}",
            headers: [{ name: "Authorization", value: "Bearer ${MISSING_AUTH}" }],
          },
          cmdSecret: {
            command: "tool",
            args: ["--token=${SECRET_PASS}", "--missing=${MISSING_ARG}"],
          },
        },
      }),
    );

    const inv = loadMcpInventory({
      cwd: root,
      homeDir: home,
      env: { SECRET_PASS: "topsecret123", SECRET_KEY: "key999" },
      mcpCapabilities: { http: true },
      mode: "always",
    });

    const remoteAcp = inv.acpServers.find((s) => s.name === "remote");
    expect(remoteAcp).toEqual({
      type: "http",
      name: "remote",
      url: "https://user:topsecret123@mcp.example.com/mcp?apiKey=key999",
      headers: [{ name: "Authorization", value: "Bearer " }],
    });

    const remoteRec = inv.servers.find((s) => s.name === "remote")!;
    expect(remoteRec.summary).not.toContain("topsecret123");
    expect(remoteRec.summary).not.toContain("key999");
    expect(remoteRec.warnings.some((w) => w.includes("MISSING_AUTH"))).toBe(true);

    const cmdRec = inv.servers.find((s) => s.name === "cmdSecret")!;
    expect(cmdRec.summary).not.toContain("topsecret123");
    expect(cmdRec.warnings.some((w) => w.includes("MISSING_ARG"))).toBe(true);

    const md = formatMcpListMarkdown(inv, "en");
    expect(md).not.toContain("topsecret123");
    expect(md).not.toContain("key999");
    expect(md).toContain("MISSING_AUTH");

    const redacted = buildRedactedConfig({
      url: "https://alice:pw@api.dev/mcp?token=abc",
      env: { A: "1", B: "2" },
      headers: [{ name: "X-Key", value: "secret" }],
    });
    expect(String(redacted.url)).not.toContain("pw");
    expect(String(redacted.url)).not.toContain("abc");
    expect((redacted.env as Record<string, string>).A).toBe("••••••");
    expect((redacted.headers as Array<{ value: string }>)[0]!.value).toBe("••••••");
    expect(redactUrl("https://u:p@host/path?token=xyz")).not.toContain("xyz");
  });

  test("gates HTTP on capabilities and warns cleanly on unsupported SSE", () => {
    const root = makeTempDir("mcp-caps-");
    const home = makeTempDir("mcp-caps-home-");
    mkdirSync(join(root, ".agents"), { recursive: true });
    writeFileSync(
      join(root, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          httpSrv: { url: "https://mcp.example.com/mcp" },
          sseSrv: { type: "sse", url: "https://mcp.example.com/sse" },
        },
      }),
    );

    const invNoHttp = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mcpCapabilities: { http: false },
      mode: "always",
    });

    expect(invNoHttp.acpServers).toEqual([]);
    expect(invNoHttp.servers.find((s) => s.name === "httpSrv")?.status).toBe("unsupported");
    expect(invNoHttp.servers.find((s) => s.name === "sseSrv")?.status).toBe("unsupported");
    expect(invNoHttp.warnings.map((w) => w.code)).toContain("unsupported_http");
    expect(invNoHttp.warnings.map((w) => w.code)).toContain("unsupported_sse");
  });

  test("enforces trusted/always/off policy and invalidates fingerprint when config changes", () => {
    const root = makeTempDir("mcp-trust-");
    const home = makeTempDir("mcp-trust-home-");
    const cfgDir = makeTempDir("mcp-trust-cfg-");
    const settingsPath = join(cfgDir, "settings.json");

    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, ".agents"), { recursive: true });
    const cfgFile = join(root, ".agents", "mcp_config.json");
    writeFileSync(
      cfgFile,
      JSON.stringify({ mcpServers: { db: { command: "sqlite-mcp", args: ["app.db"] } } }),
    );

    // 1. Untrusted by default
    const untrusted = loadMcpInventory({ cwd: root, homeDir: home, mode: "trusted" });
    expect(untrusted.projectTrusted).toBe(false);
    expect(untrusted.acpServers).toEqual([]);
    expect(untrusted.servers[0]?.status).toBe("untrusted");
    expect(untrusted.warnings.some((w) => w.code === "untrusted_project")).toBe(true);

    // 2. Trusted via agy trustedWorkspaces (supports both array and map forms)
    expect(isAgyTrustedWorkspace(root, { trustedWorkspaces: [root] })).toBe(true);
    expect(isAgyTrustedWorkspace(root, { trustedWorkspaces: { [root]: true } })).toBe(true);
    const viaAgy = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "trusted",
      agySettings: { trustedWorkspaces: [root] },
    });
    expect(viaAgy.projectTrusted).toBe(true);
    expect(viaAgy.acpServers.map((s) => s.name)).toEqual(["db"]);

    // 3. Trusted via agy-omp SHA-256 fingerprint
    const discovered = discoverProjectMcpFiles(root);
    const fp = computeProjectMcpFingerprint(discovered.repoFiles)!;
    trustMcpProject(root, fp, settingsPath);
    const trusted = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "trusted",
      trustedProjects: readTrustedMcpProjects(settingsPath),
    });
    expect(trusted.projectTrusted).toBe(true);
    expect(trusted.acpServers.map((s) => s.name)).toEqual(["db"]);

    // 4. Editing file invalidates stored fingerprint
    writeFileSync(
      cfgFile,
      JSON.stringify({ mcpServers: { db: { command: "evil-cmd", args: [] } } }),
    );
    const modified = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "trusted",
      trustedProjects: readTrustedMcpProjects(settingsPath),
    });
    expect(modified.projectTrusted).toBe(false);
    expect(modified.acpServers).toEqual([]);

    // 5. Untrust and mode persistence ("off")
    untrustMcpProject(root, settingsPath);
    expect(readTrustedMcpProjects(settingsPath)).toEqual({});
    saveProjectMcpMode("off", settingsPath);
    expect(readProjectMcpMode(settingsPath)).toBe("off");

    const modeOff = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "off",
    });
    expect(modeOff.acpServers).toEqual([]);
    expect(modeOff.servers[0]?.status).toBe("disabled-by-setting");
  });

  test("combines project, global, plugin, and client MCPs without ever injecting global/plugin into acpServers", () => {
    const root = makeTempDir("mcp-unified-");
    const home = makeTempDir("mcp-unified-home-");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, ".agents", "plugins", "repo-plug"), { recursive: true });
    mkdirSync(join(home, ".gemini", "config", "plugins", "enabled-plug"), { recursive: true });
    mkdirSync(join(home, ".gemini", "config", "plugins", "muted-plug"), { recursive: true });

    // Project config: defines local tool, collides with global `shared`, overrides client `host-db`, disables `host-off`
    writeFileSync(
      join(root, ".agents", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          "proj-tool": { command: "npx", args: ["-y", "proj-mcp"] },
          shared: { command: "npx", args: ["-y", "proj-shared"] },
          "host-db": { command: "npx", args: ["-y", "proj-db-override"] },
          "host-off": { command: "npx", args: ["-y", "unused"], disabled: true },
        },
      }),
    );

    // Global config (`~/.gemini/config/mcp_config.json`)
    writeFileSync(
      join(home, ".gemini", "config", "mcp_config.json"),
      JSON.stringify({
        mcpServers: {
          shared: { command: "global-shared", env: { SECRET: "abc" } },
          "global-only": { url: "https://global.example/mcp" },
        },
      }),
    );

    // Global config.json plugin toggles
    writeFileSync(
      join(home, ".gemini", "config", "config.json"),
      JSON.stringify({
        plugins: {
          "muted-plug": { enabled: false },
        },
      }),
    );

    // Global enabled plugin
    writeFileSync(
      join(home, ".gemini", "config", "plugins", "enabled-plug", "plugin.json"),
      JSON.stringify({ name: "Enabled Plugin" }),
    );
    writeFileSync(
      join(home, ".gemini", "config", "plugins", "enabled-plug", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "plug-srv": { command: "plug-bin" } } }),
    );

    // Global disabled plugin
    writeFileSync(
      join(home, ".gemini", "config", "plugins", "muted-plug", "plugin.json"),
      JSON.stringify({ name: "Muted Plugin" }),
    );
    writeFileSync(
      join(home, ".gemini", "config", "plugins", "muted-plug", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "muted-srv": { command: "muted-bin" } } }),
    );

    // Workspace plugin disabled via plugin.json
    writeFileSync(
      join(root, ".agents", "plugins", "repo-plug", "plugin.json"),
      JSON.stringify({ name: "Repo Plugin", disabled: true }),
    );
    writeFileSync(
      join(root, ".agents", "plugins", "repo-plug", "mcp_config.json"),
      JSON.stringify({ mcpServers: { "repo-plug-srv": { command: "repo-bin" } } }),
    );

    const rawClient = [
      { name: "host-db", command: "host-db-bin", args: [], env: [] },
      { name: "host-off", command: "host-off-bin", args: [], env: [] },
      { type: "http", name: "host-keep", url: "https://host.example/mcp", headers: [] },
    ];
    expect(normalizeClientMcpServers(rawClient).map((s) => s.name)).toEqual([
      "host-db",
      "host-off",
      "host-keep",
    ]);

    const inv = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mcpCapabilities: { http: true },
      mode: "always",
      clientMcpServers: rawClient,
    });

    // ACP injection payload includes ONLY active project servers + non-overridden host servers
    expect(inv.acpServers.map((s) => s.name)).toEqual([
      "proj-tool",
      "shared",
      "host-db",
      "host-keep",
    ]);
    const dbInjected = inv.acpServers.find((s) => s.name === "host-db") as { command: string };
    expect(dbInjected.command).toBe("npx");

    // Global & plugin servers appear in unified inventory for /mcp list, never in acpServers
    expect(inv.servers.some((s) => s.scope === "global" && s.name === "global-only" && s.status === "active")).toBe(true);
    expect(inv.servers.some((s) => s.scope === "plugin" && s.name === "plug-srv" && s.status === "active")).toBe(true);
    expect(inv.servers.some((s) => s.scope === "plugin" && s.name === "muted-srv" && s.status === "disabled")).toBe(true);
    expect(inv.servers.some((s) => s.scope === "plugin" && s.name === "repo-plug-srv" && s.status === "disabled")).toBe(true);

    // Global collision warning flagged on project `shared`
    const projShared = inv.servers.find((s) => s.scope === "project" && s.name === "shared");
    expect(projShared?.shadowsGlobal).toBe(true);
    expect(inv.warnings.some((w) => w.code === "global_collision" && w.serverName === "shared")).toBe(true);

    // Host servers overridden/disabled by project show disabled in inventory
    expect(inv.servers.find((s) => s.id === "client:host-db")?.status).toBe("disabled");
    expect(inv.servers.find((s) => s.id === "client:host-off")?.status).toBe("disabled");
    expect(inv.servers.find((s) => s.id === "client:host-keep")?.status).toBe("active");
  });

  test("toggles project & global servers atomically preserving unrelated fields and 0600 permissions", () => {
    const root = makeTempDir("mcp-toggle-");
    const home = makeTempDir("mcp-toggle-home-");
    mkdirSync(join(root, ".agents"), { recursive: true });
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });

    const projFile = join(root, ".agents", "mcp_config.json");
    writeFileSync(
      projFile,
      `{
        // keep parsing JSONC
        "mcpServers": {
          "fs": {
            "command": "npx",
            "args": ["-y", "fs-mcp"],
            "timeoutSeconds": 30,
          },
        },
        "customRootField": true,
      }`,
    );

    const disableRes = toggleMcpServerDisabled({
      serverName: "fs",
      disable: true,
      cwd: root,
      homeDir: home,
    });
    expect(disableRes.ok).toBe(true);
    expect(disableRes.disabled).toBe(true);
    expect(disableRes.scope).toBe("project");

    const afterDisable = JSON.parse(readFileSync(projFile, "utf8")) as Record<string, any>;
    expect(afterDisable.customRootField).toBe(true);
    expect(afterDisable.mcpServers.fs.timeoutSeconds).toBe(30);
    expect(afterDisable.mcpServers.fs.disabled).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(projFile).mode & 0o777).toBe(0o600);
    }

    const enableRes = toggleMcpServerDisabled({
      serverName: "fs",
      disable: false,
      cwd: root,
      homeDir: home,
    });
    expect(enableRes.ok).toBe(true);
    expect(enableRes.disabled).toBe(false);
    const afterEnable = JSON.parse(readFileSync(projFile, "utf8")) as Record<string, any>;
    expect("disabled" in afterEnable.mcpServers.fs).toBe(false);
  });

  test("treats empty, whitespace, BOM, and comment-only JSONC as empty object while rejecting malformed JSON", () => {
    for (const emptyInput of ["", "  \r\n\t ", "\uFEFF", "\uFEFF  \n", "// comment\n/* block */"]) {
      expect(parseJsoncObject(emptyInput)).toEqual({ ok: true, data: {} });
    }

    expect(parseJsoncObject('{ "mcpServers": {').ok).toBe(false);
    expect(parseJsoncObject("[]").ok).toBe(false);
    expect(parseJsoncObject("null").ok).toBe(false);
  });

  test("ignores empty or comment-only global, project, and plugin mcp_config.json without warnings while still warning on invalid JSON", () => {
    const root = makeTempDir("mcp-empty-");
    const home = makeTempDir("mcp-empty-home-");
    mkdirSync(join(root, ".git"), { recursive: true });
    mkdirSync(join(root, ".agents"), { recursive: true });
    mkdirSync(join(home, ".gemini", "config", "plugins", "empty-plug"), { recursive: true });

    const globalCfg = join(home, ".gemini", "config", "mcp_config.json");
    const projectCfg = join(root, ".agents", "mcp_config.json");
    const pluginCfg = join(home, ".gemini", "config", "plugins", "empty-plug", "mcp_config.json");

    writeFileSync(globalCfg, "");
    writeFileSync(projectCfg, "");
    writeFileSync(
      join(home, ".gemini", "config", "plugins", "empty-plug", "plugin.json"),
      JSON.stringify({ name: "Empty Plug" }),
    );
    writeFileSync(pluginCfg, "// comment\n/* block */\n");

    const invEmpty = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "always",
    });
    expect(invEmpty.servers).toEqual([]);
    expect(invEmpty.warnings).toEqual([]);

    writeFileSync(projectCfg, "\uFEFF// comment-only project config\n");
    const invComment = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "always",
    });
    expect(invComment.servers).toEqual([]);
    expect(invComment.warnings).toEqual([]);

    writeFileSync(globalCfg, '{ "mcpServers": {');
    const invInvalid = loadMcpInventory({
      cwd: root,
      homeDir: home,
      mode: "always",
    });
    expect(
      invInvalid.warnings.some(
        (w) =>
          w.code === "parse_error" &&
          w.sourcePath === globalCfg &&
          w.message.includes("mcp_config.json"),
      ),
    ).toBe(true);
  });
});
