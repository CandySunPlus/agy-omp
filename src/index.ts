#!/usr/bin/env bun
import { resolve } from "node:path";
import { readSavedLanguage } from "./acp/omp-settings.ts";
import { AgyOmpApp, type AppLaunchOptions } from "./app.ts";
import { type Locale, normalizeLanguagePreference, resolveLocale, t } from "./i18n/index.ts";
import { AGY_OMP_VERSION } from "./version.ts";

function parseArgs(argv: string[]): { opts: AppLaunchOptions; showHelp: boolean; showVersion: boolean } {
  const opts: AppLaunchOptions = {
    cwd: process.cwd(),
    addDirs: [],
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
    } else if (a === "--cwd" && i + 1 < argv.length) {
      opts.cwd = resolve(argv[++i]!);
    } else if (a === "--agent" && i + 1 < argv.length) {
      opts.agent = argv[++i];
    } else if (a === "--add-dir" && i + 1 < argv.length) {
      opts.addDirs!.push(resolve(argv[++i]!));
    } else if (a === "--sandbox") {
      opts.sandbox = true;
    } else if (a === "--dangerously-skip-permissions") {
      opts.skipPermissions = true;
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
      `  --agent <name>                  ${t(locale, "cli.help.agent")}`,
      `  --sandbox                       ${t(locale, "cli.help.sandbox")}`,
      `  --dangerously-skip-permissions  ${t(locale, "cli.help.skipPerms")}`,
      `  -v, --version                   ${t(locale, "cli.help.version")}`,
      `  -h, --help                      ${t(locale, "cli.help.help")}`,
      "",
    ].join("\n"),
  );
}

const { opts, showHelp, showVersion } = parseArgs(process.argv.slice(2));
if (showVersion) {
  process.stdout.write(`agy-omp ${AGY_OMP_VERSION}\n`);
  process.exit(0);
}
if (showHelp) {
  const locale = resolveLocale(opts.initialLanguage ?? readSavedLanguage());
  printHelp(locale);
  process.exit(0);
}

const app = new AgyOmpApp(opts);
await app.run();
