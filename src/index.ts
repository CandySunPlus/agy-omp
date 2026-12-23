#!/usr/bin/env bun
import { resolve } from "node:path";
import { readAgyCliSettings } from "./acp/agy-settings.ts";
import {
  readProjectMcpMode,
  readSavedLanguage,
  readTrustedMcpProjects,
} from "./acp/omp-settings.ts";
import { formatMcpListMarkdown, loadMcpInventory } from "./acp/project-mcp.ts";
import { AgyOmpApp, type AppLaunchOptions } from "./app.ts";
import {
  type Locale,
  normalizeLanguagePreference,
  readTernHostLocale,
  resolveLocale,
  t,
} from "./i18n/index.ts";
import {
  DEFAULT_UPDATE_REPO,
  detectInstallContext,
  parseUpdateArgs,
  performUpdate,
  type UpdateCliOptions,
} from "./updater.ts";
import {
  collectUsageCliResult,
  formatUsageCliText,
  parseUsageCliArgs,
} from "./usage-cli.ts";
import { AGY_OMP_VERSION } from "./version.ts";

function parseArgs(argv: string[]): { opts: AppLaunchOptions; showHelp: boolean; showVersion: boolean } {
  const opts: AppLaunchOptions = {
    cwd: process.cwd(),
    addDirs: [],
    mcpConfigPaths: [],
  };
  let showHelp = false;
  let showVersion = false;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      showHelp = true;
    } else if (a === "-v" || a === "--version") {
      showVersion = true;
    } else if (a === "-c" || a === "--continue") {
      opts.continueLatest = true;
    } else if (a === "-r" || a === "--resume" || a === "--conversation") {
      opts.resumeSessionId = argv[++i];
    } else if (a === "--model" && i + 1 < argv.length) {
      opts.initialModel = argv[++i];
    } else if (a === "--mode" && i + 1 < argv.length) {
      opts.initialMode = argv[++i];
    } else if (a === "--lang" && i + 1 < argv.length) {
      opts.initialLanguage = normalizeLanguagePreference(argv[++i]);
    } else if (a === "--host-locale" && i + 1 < argv.length) {
      opts.hostLocale = argv[++i];
    } else if (a.startsWith("--host-locale=")) {
      opts.hostLocale = a.slice("--host-locale=".length);
    } else if (a === "--cwd" && i + 1 < argv.length) {
      opts.cwd = resolve(argv[++i]!);
    } else if (a === "--agent" && i + 1 < argv.length) {
      opts.agent = argv[++i];
    } else if (a === "--add-dir" && i + 1 < argv.length) {
      opts.addDirs!.push(resolve(argv[++i]!));
    } else if (a === "--mcp-config" && i + 1 < argv.length) {
      opts.mcpConfigPaths!.push(resolve(argv[++i]!));
    } else if (a.startsWith("--mcp-config=")) {
      const val = a.slice("--mcp-config=".length).trim();
      if (val) opts.mcpConfigPaths!.push(resolve(val));
    } else if (a === "--no-project-mcp") {
      opts.disableProjectMcp = true;
    } else if (a === "--sandbox") {
      opts.sandbox = true;
    } else if (a === "--dangerously-skip-permissions") {
      opts.skipPermissions = true;
    } else if (a === "--no-splash") {
      opts.splash = false;
    } else if (a === "--splash") {
      opts.splash = true;
    } else if (a === "--agy-bin" && i + 1 < argv.length) {
      opts.agyBinary = argv[++i];
    } else if (!a.startsWith("-")) {
      positional.push(a);
    }
  }

  if (positional.length > 0) {
    opts.initialPrompt = positional.join(" ");
  }

  return { opts, showHelp, showVersion };
}

function printHelp(locale: Locale): void {
  process.stdout.write(
    [
      t(locale, "cli.help.tagline"),
      "",
      t(locale, "cli.help.usage"),
      "",
      t(locale, "cli.help.options"),
      `  -c, --continue                  ${t(locale, "cli.help.continue")}`,
      `  -r, --resume <id>               ${t(locale, "cli.help.resume")}`,
      `  --model <id>                    ${t(locale, "cli.help.model")}`,
      `  --mode <id>                     ${t(locale, "cli.help.mode")}`,
      `  --lang <lang>                   ${t(locale, "cli.help.lang")}`,
      `  --cwd <dir>                     ${t(locale, "cli.help.cwd")}`,
      `  --add-dir <dir>                 ${t(locale, "cli.help.addDir")}`,
      `  --mcp-config <path>             ${t(locale, "cli.help.mcpConfig")}`,
      `  --no-project-mcp                ${t(locale, "cli.help.noProjectMcp")}`,
      `  --agent <name>                  ${t(locale, "cli.help.agent")}`,
      `  --sandbox                       ${t(locale, "cli.help.sandbox")}`,
      `  --dangerously-skip-permissions  ${t(locale, "cli.help.skipPerms")}`,
      `  --no-splash                     ${t(locale, "cli.help.noSplash")}`,
      `  -v, --version                   ${t(locale, "cli.help.version")}`,
      `  -h, --help                      ${t(locale, "cli.help.help")}`,
      "",
      t(locale, "cli.help.commands"),
      `  mcp [list] [options]            ${t(locale, "cli.help.mcpCmd")}`,
      `  usage [options]                 ${t(locale, "cli.help.usageCmd")}`,
      `  update [check] [options]        ${t(locale, "cli.help.updateCmd")}`,
      "",
    ].join("\n"),
  );
}

function printUpdateHelp(locale: Locale): void {
  process.stdout.write(
    [
      t(locale, "cli.update.tagline"),
      "",
      t(locale, "cli.update.usage"),
      "",
      t(locale, "cli.update.options"),
      `  check, -c, --check              ${t(locale, "cli.update.optCheck")}`,
      `  -v, --version <ver>             ${t(locale, "cli.update.optVersion")}`,
      `  -f, --force                     ${t(locale, "cli.update.optForce")}`,
      `  --no-plugin                     ${t(locale, "cli.update.optNoPlugin")}`,
      `  --plugin-only                   ${t(locale, "cli.update.optPluginOnly")}`,
      `  --bin-dir <dir>                 ${t(locale, "cli.update.optBinDir")}`,
      `  --install-dir <dir>             ${t(locale, "cli.update.optInstallDir")}`,
      `  --tern-plugin-dir <dir>         ${t(locale, "cli.update.optTernPluginDir")}`,
      `  --repo <owner/repo>             ${t(locale, "cli.update.optRepo")}`,
      `  --archive <path>                ${t(locale, "cli.update.optArchive")}`,
      `  --json                          ${t(locale, "cli.update.optJson")}`,
      `  -h, --help                      ${t(locale, "cli.update.optHelp")}`,
      "",
    ].join("\n"),
  );
}

async function runUpdateCommand(argv: string[]): Promise<number> {
  let updateOpts: UpdateCliOptions;
  try {
    updateOpts = parseUpdateArgs(argv);
  } catch (err) {
    const locale = resolveLocale(readSavedLanguage(), {
      hostLocale: readTernHostLocale(),
    });
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${t(locale, "cli.update.failed", { error: msg })}\n`);
    return 1;
  }

  const locale = resolveLocale(updateOpts.language ?? readSavedLanguage(), {
    hostLocale: readTernHostLocale(),
  });
  if (updateOpts.showHelp) {
    printUpdateHelp(locale);
    return 0;
  }

  const context = detectInstallContext();
  const repo = updateOpts.repo ?? context.repo ?? DEFAULT_UPDATE_REPO;

  try {
    const result = await performUpdate({
      repo,
      targetVersion: updateOpts.targetVersion,
      checkOnly: updateOpts.checkOnly,
      force: updateOpts.force,
      ...(updateOpts.noPlugin ? { noPlugin: true } : {}),
      pluginOnly: updateOpts.pluginOnly,
      binDir: updateOpts.binDir,
      installDir: updateOpts.installDir,
      ternPluginDir: updateOpts.ternPluginDir,
      archivePath: updateOpts.archivePath,
      installerPath: updateOpts.installerPath,
      onStage: updateOpts.json
        ? undefined
        : (stage) => {
            if (stage === "checking") {
              process.stdout.write(`${t(locale, "cli.update.checking", { repo })}\n`);
            } else if (stage === "downloading") {
              process.stdout.write(`${t(locale, "cli.update.downloading")}\n`);
            } else if (stage === "installing") {
              process.stdout.write(`${t(locale, "cli.update.installing")}\n`);
            }
          },
    });

    if (updateOpts.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result.action === "source_checkout" ? 1 : 0;
    }

    if (result.action === "checked" && result.check) {
      const check = result.check;
      process.stdout.write(
        `${t(locale, "cli.update.currentVersion", { version: `v${check.currentVersion}` })}\n`,
      );
      process.stdout.write(
        `${t(locale, updateOpts.targetVersion ? "cli.update.targetRelease" : "cli.update.latestRelease", {
          tag: check.targetTag,
        })}\n`,
      );

      if (check.status === "update_available") {
        process.stdout.write(
          `${t(locale, "cli.update.statusAvailable", {
            current: `v${check.currentVersion}`,
            target: check.targetTag,
          })}\n`,
        );
        process.stdout.write(`${t(locale, "cli.update.runHint")}\n`);
      } else if (check.status === "up_to_date") {
        process.stdout.write(
          `${t(locale, "cli.update.statusUpToDate", { version: `v${check.currentVersion}` })}\n`,
        );
      } else if (check.status === "ahead") {
        process.stdout.write(
          `${t(locale, "cli.update.statusAhead", {
            current: `v${check.currentVersion}`,
            target: check.targetTag,
          })}\n`,
        );
      } else if (check.status === "target_pinned") {
        process.stdout.write(
          `${t(locale, "cli.update.statusPinned", {
            target: check.targetTag,
            current: `v${check.currentVersion}`,
          })}\n`,
        );
        process.stdout.write(`${t(locale, "cli.update.runHint")}\n`);
      }

      process.stdout.write(`${check.releaseUrl}\n`);
      return 0;
    }

    if (result.action === "up_to_date") {
      process.stdout.write(
        `${t(locale, "cli.update.alreadyUpToDate", { version: `v${result.previousVersion}` })}\n`,
      );
      return 0;
    }

    if (result.action === "source_checkout") {
      process.stderr.write(
        `${t(locale, "cli.update.sourceCheckout", {
          root: result.sourceRoot ?? process.cwd(),
          installDir: result.installDir,
        })}\n`,
      );
      return 1;
    }

    process.stdout.write(
      `${t(locale, "cli.update.updated", {
        previous: `v${result.previousVersion}`,
        installed: `v${result.installedVersion ?? result.previousVersion}`,
        installDir: result.installDir,
      })}\n`,
    );
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (updateOpts.json) {
      process.stderr.write(`${JSON.stringify({ error: msg }, null, 2)}\n`);
    } else {
      process.stderr.write(`${t(locale, "cli.update.failed", { error: msg })}\n`);
    }
    return 1;
  }
}

async function runMcpCommand(argv: string[]): Promise<number> {
  let cwd = process.cwd();
  let json = false;
  let showHelp = false;
  let disableProjectMcp = false;
  let language: ReturnType<typeof normalizeLanguagePreference> | undefined;
  const mcpConfigPaths: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") {
      showHelp = true;
    } else if (a === "--json") {
      json = true;
    } else if (a === "--no-project-mcp") {
      disableProjectMcp = true;
    } else if (a === "--cwd" && i + 1 < argv.length) {
      cwd = resolve(argv[++i]!);
    } else if (a === "--mcp-config" && i + 1 < argv.length) {
      mcpConfigPaths.push(resolve(argv[++i]!));
    } else if (a.startsWith("--mcp-config=")) {
      const val = a.slice("--mcp-config=".length).trim();
      if (val) mcpConfigPaths.push(resolve(val));
    } else if (a === "--lang" && i + 1 < argv.length) {
      language = normalizeLanguagePreference(argv[++i]);
    } else if (a === "list" || a === "status") {
      continue;
    }
  }

  const locale = resolveLocale(language ?? readSavedLanguage(), {
    hostLocale: readTernHostLocale(),
  });

  if (showHelp) {
    process.stdout.write(
      [
        t(locale, "cli.mcp.tagline"),
        "",
        t(locale, "cli.mcp.usage"),
        "",
        t(locale, "cli.help.options"),
        `  --cwd <dir>                     ${t(locale, "cli.help.cwd")}`,
        `  --mcp-config <path>             ${t(locale, "cli.help.mcpConfig")}`,
        `  --no-project-mcp                ${t(locale, "cli.help.noProjectMcp")}`,
        `  --json                          ${t(locale, "cli.update.optJson")}`,
        `  -h, --help                      ${t(locale, "cli.help.help")}`,
        "",
      ].join("\n"),
    );
    return 0;
  }

  const snapshot = loadMcpInventory({
    cwd,
    mode: readProjectMcpMode(),
    disableAutoProjectMcp: disableProjectMcp,
    trustedProjects: readTrustedMcpProjects(),
    agySettings: readAgyCliSettings(),
    extraConfigPaths: mcpConfigPaths,
    locale,
  });

  if (json) {
    const safeSnapshot = {
      projectRoot: snapshot.projectRoot,
      cwd: snapshot.cwd,
      mode: snapshot.mode,
      projectTrusted: snapshot.projectTrusted,
      projectFingerprint: snapshot.projectFingerprint,
      projectConfigFiles: snapshot.projectConfigFiles,
      globalConfigFile: snapshot.globalConfigFile,
      servers: snapshot.servers.map(({ acpServer: _omit, ...rest }) => rest),
      warnings: snapshot.warnings,
    };
    process.stdout.write(`${JSON.stringify(safeSnapshot, null, 2)}\n`);
    return 0;
  }

  process.stdout.write(`${formatMcpListMarkdown(snapshot, locale)}\n`);
  return 0;
}

async function runUsageCommand(argv: string[]): Promise<number> {
  const usageArgs = parseUsageCliArgs(argv, normalizeLanguagePreference);
  const locale = resolveLocale(usageArgs.language ?? readSavedLanguage(), {
    hostLocale: readTernHostLocale(),
  });

  if (usageArgs.showHelp) {
    process.stdout.write(
      [
        t(locale, "cli.usage.tagline"),
        "",
        t(locale, "cli.usage.usage"),
        "",
        t(locale, "cli.help.options"),
        `  --model <id>                    ${t(locale, "cli.help.model")}`,
        `  --lang <lang>                   ${t(locale, "cli.help.lang")}`,
        `  --agy-bin <path>                ${t(locale, "cli.usage.optAgyBin")}`,
        `  --json                          ${t(locale, "cli.update.optJson")}`,
        `  -h, --help                      ${t(locale, "cli.help.help")}`,
        "",
      ].join("\n"),
    );
    return 0;
  }

  const nowMs = Date.now();
  const { report, snapshot, ok } = await collectUsageCliResult({
    activeModel: usageArgs.activeModel,
    agyBinary: usageArgs.agyBinary,
    locale,
    nowMs,
  });

  if (usageArgs.json) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return ok ? 0 : 1;
  }

  process.stdout.write(
    `${formatUsageCliText(report, snapshot, usageArgs.activeModel, nowMs, locale)}\n`,
  );
  return ok ? 0 : 1;
}

const rawArgv = process.argv.slice(2);
if (rawArgv[0] === "mcp") {
  const exitCode = await runMcpCommand(rawArgv.slice(1));
  process.exit(exitCode);
}
if (rawArgv[0] === "usage") {
  const exitCode = await runUsageCommand(rawArgv.slice(1));
  process.exit(exitCode);
}
if (rawArgv[0] === "update") {
  const exitCode = await runUpdateCommand(rawArgv.slice(1));
  process.exit(exitCode);
}

const { opts, showHelp, showVersion } = parseArgs(rawArgv);
if (showVersion) {
  process.stdout.write(`agy-omp ${AGY_OMP_VERSION}\n`);
  process.exit(0);
}
if (showHelp) {
  const locale = resolveLocale(opts.initialLanguage ?? readSavedLanguage(), {
    hostLocale: opts.hostLocale?.trim() || readTernHostLocale(),
  });
  printHelp(locale);
  process.exit(0);
}

const app = new AgyOmpApp(opts);
await app.run();
