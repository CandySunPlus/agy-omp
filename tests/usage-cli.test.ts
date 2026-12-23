import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgyQuotaSnapshot } from "../src/acp/agy-usage.ts";
import {
  buildUsageReport,
  formatCompactResetCountdown,
  formatCompactTokens,
  formatUsageCliText,
  parseUsageCliArgs,
} from "../src/usage-cli.ts";
import { type DailyUsage, daysAgo, localDay, UsageHistory } from "../src/usage-history.ts";
import { normalizeLanguagePreference } from "../src/i18n/index.ts";

const REPO_ROOT = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NOW_MS = Date.parse("2026-12-24T12:00:00Z");

const SAMPLE_SNAPSHOT: AgyQuotaSnapshot = {
  fetchedAt: NOW_MS,
  groups: [
    {
      name: "Gemini Models",
      description: "Gemini 4 Neon, Gemini 4 Carbon",
      buckets: [
        {
          id: "gemini-5h",
          name: "Five Hour Limit Remaining",
          window: "5h",
          remainingFraction: 0.93,
          usedFraction: 0.07,
          remainingPct: 93,
          usedPct: 7,
          resetTime: "2026-12-24T14:30:00Z",
        },
        {
          id: "gemini-weekly",
          name: "Weekly Limit Remaining",
          window: "weekly",
          remainingFraction: 0.43,
          usedFraction: 0.57,
          remainingPct: 43,
          usedPct: 57,
          resetTime: "2026-12-26T12:00:00Z",
        },
      ],
    },
    {
      name: "Claude and GPT models",
      description: "Claude Opus 5.5, Claude Sonnet 5.5",
      buckets: [
        {
          id: "3p-5h",
          name: "Five Hour Limit Remaining",
          window: "5h",
          remainingFraction: 0.08,
          usedFraction: 0.92,
          remainingPct: 8,
          usedPct: 92,
          resetTime: "2026-12-24T13:00:00Z",
        },
      ],
    },
  ],
};

describe("buildUsageReport", () => {
  test("aggregates quota snapshot, active group, and 7-day history series", () => {
    const today = localDay(new Date(NOW_MS));
    const twoDaysAgo = localDay(daysAgo(NOW_MS, 2));
    const tenDaysAgo = localDay(daysAgo(NOW_MS, 10));
    const rows: DailyUsage[] = [
      { day: today, model: "Gemini 4 Neon", turns: 4, totalTokens: 12500, inputTokens: 8000, outputTokens: 4500 },
      { day: today, model: "Claude Opus 5.5", turns: 2 },
      { day: twoDaysAgo, model: "Gemini 4 Neon", turns: 12, totalTokens: 40000 },
      { day: tenDaysAgo, model: "Gemini 4 Neon", turns: 3 },
    ];

    const report = buildUsageReport({
      snapshot: SAMPLE_SNAPSHOT,
      rows,
      activeModel: "Gemini 4 Neon",
      nowMs: NOW_MS,
      locale: "en",
    });

    expect(report.activeGroup).toBe("Gemini Models");
    expect(report.primaryRemainingPct).toBe(43);
    expect(report.primaryRemainingFraction).toBe(0.43);
    expect(report.tone).toBe("accent");
    expect(report.summaryText).toBe("5h 93% · wk 43%");
    expect(report.historyAvailable).toBe(true);
    expect(report.today).toEqual({
      turns: 6,
      inputTokens: 8000,
      outputTokens: 4500,
      totalTokens: 12500,
    });
    expect(report.total7Days.turns).toBe(18);
    expect(report.total7Days.totalTokens).toBe(52500);
    expect(report.total7Days.cachedReadTokens).toBeUndefined();
    expect(report.activeDays30).toBe(3);
    expect(report.last7Days).toHaveLength(7);
    expect(report.last7Days[6]?.day).toBe(today);
    expect(report.last7Days[6]?.turns).toBe(6);
    expect(report.last7Days[6]?.intensity).toBe(0.5);
    expect(report.last7Days[4]?.day).toBe(twoDaysAgo);
    expect(report.last7Days[4]?.intensity).toBe(1);
    expect(report.series).toEqual([0, 0, 0, 0, 1, 0, 0.5]);
    expect(report.groups[0]?.active).toBe(true);
    expect(report.groups[0]?.buckets[0]?.resetsIn).toBe("2h 30m");
    expect(report.groups[0]?.buckets[0]?.resetsInCompact).toBe("2h30m");
    expect(report.groups[0]?.buckets[1]?.resetsInCompact).toBe("2d");
    expect(report.groups[1]?.active).toBe(false);
  });

  test("applies warn and error thresholds based on lowest remaining bucket", () => {
    const warnReport = buildUsageReport({
      snapshot: {
        fetchedAt: NOW_MS,
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "g-5h",
                name: "5h",
                window: "5h",
                remainingFraction: 0.25,
                usedFraction: 0.75,
                remainingPct: 25,
                usedPct: 75,
                resetTime: null,
              },
            ],
          },
        ],
      },
      rows: [],
      nowMs: NOW_MS,
      locale: "en",
    });
    expect(warnReport.tone).toBe("warn");

    const errorReport = buildUsageReport({
      snapshot: SAMPLE_SNAPSHOT,
      rows: [],
      activeModel: "Claude Opus 5.5",
      nowMs: NOW_MS,
      locale: "en",
    });
    expect(errorReport.activeGroup).toBe("Claude and GPT models");
    expect(errorReport.primaryRemainingPct).toBe(8);
    expect(errorReport.tone).toBe("error");
  });

  test("falls back cleanly to local turns when quota fetch fails", () => {
    const today = localDay(new Date(NOW_MS));
    const report = buildUsageReport({
      snapshot: { fetchedAt: NOW_MS, groups: [], error: "agy not found" },
      rows: [{ day: today, model: "Gemini 4 Neon", turns: 3 }],
      nowMs: NOW_MS,
      locale: "zh",
    });
    expect(report.activeGroup).toBeNull();
    expect(report.primaryRemainingPct).toBeNull();
    expect(report.primaryRemainingFraction).toBeNull();
    expect(report.tone).toBe("muted");
    expect(report.summaryText).toBe("3t");
    expect(report.quotaError).toBe("agy not found");
    expect(report.today.turns).toBe(3);

    const text = formatUsageCliText(
      report,
      { fetchedAt: NOW_MS, groups: [], error: "agy not found" },
      "",
      NOW_MS,
      "zh",
    );
    expect(text).toContain("agy not found");
    expect(text).toContain("今日：3 轮");
  });

  test("formats compact countdowns, tokens, and parses CLI flags", () => {
    expect(formatCompactResetCountdown("2026-12-27T20:00:00Z", NOW_MS)).toBe("3d8h");
    expect(formatCompactResetCountdown("2026-12-24T14:30:00Z", NOW_MS)).toBe("2h30m");
    expect(formatCompactResetCountdown("2026-12-24T12:45:00Z", NOW_MS)).toBe("45m");
    expect(formatCompactResetCountdown("2026-12-24T12:00:30Z", NOW_MS)).toBe("<1m");
    expect(formatCompactResetCountdown("2026-12-24T11:59:00Z", NOW_MS)).toBe("");
    expect(formatCompactResetCountdown(null, NOW_MS)).toBe("");

    expect(formatCompactTokens(950)).toBe("950");
    expect(formatCompactTokens(1500)).toBe("1.5k");
    expect(formatCompactTokens(2_000_000)).toBe("2M");
    expect(formatCompactTokens(1_250_000_000)).toBe("1.3B");

    const parsed = parseUsageCliArgs(
      ["--json", "--model=claude-sonnet", "--agy-bin", "/tmp/agy", "--lang", "zh"],
      normalizeLanguagePreference,
    );
    expect(parsed).toEqual({
      json: true,
      showHelp: false,
      activeModel: "claude-sonnet",
      agyBinary: "/tmp/agy",
      language: "zh",
    });
  });
});

describe("agy-omp usage CLI end-to-end", () => {
  test("returns JSON combining fake agy quota and isolated SQLite usage history", () => {
    const dir = makeTempDir("agy-usage-cli-");
    const xdgState = join(dir, "state");
    const dbPath = join(xdgState, "agy-omp", "usage.sqlite");
    const history = new UsageHistory(dbPath);
    const nowMs = Date.now();
    expect(history.record(nowMs, "Gemini 4 Neon", { totalTokens: 2500, inputTokens: 1800, outputTokens: 700 })).toBe(true);

    const fixturePath = join(dir, "usage.json");
    writeFileSync(
      fixturePath,
      JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                description: "Gemini 4 Neon",
                buckets: [
                  {
                    id: "g-5h",
                    name: "Five Hour Limit Remaining",
                    window: "5h",
                    remaining_fraction: 0.8,
                    reset_time: "2026-12-25T00:00:00Z",
                  },
                  {
                    id: "g-wk",
                    name: "Weekly Limit Remaining",
                    window: "weekly",
                    remaining_fraction: 0.5,
                    reset_time: "2026-12-30T00:00:00Z",
                  },
                ],
              },
            ],
          },
        },
      }),
      "utf8",
    );
    const fakeAgy = join(dir, process.platform === "win32" ? "fake-agy.cmd" : "fake-agy");
    if (process.platform === "win32") {
      writeFileSync(
        fakeAgy,
        `@echo off\r\nif "%~1"=="usage" if "%~2"=="--json" (\r\n  type "%~dp0usage.json"\r\n  exit /b 0\r\n)\r\nexit /b 1\r\n`,
        "utf8",
      );
    } else {
      writeFileSync(
        fakeAgy,
        `#!/usr/bin/env bash\nif [ "$1" = "usage" ] && [ "$2" = "--json" ]; then\n  cat "$(dirname "$0")/usage.json"\n  exit 0\nfi\nexit 1\n`,
        "utf8",
      );
      chmodSync(fakeAgy, 0o755);
    }

    const proc = Bun.spawnSync(
      [process.execPath, "run", join(REPO_ROOT, "src/index.ts"), "usage", "--json", "--agy-bin", fakeAgy, "--lang", "en"],
      {
        env: {
          ...process.env,
          XDG_STATE_HOME: xdgState,
          TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(0);
    const json = JSON.parse(proc.stdout.toString()) as {
      activeGroup: string;
      primaryRemainingPct: number;
      summaryText: string;
      tone: string;
      historyAvailable: boolean;
      today: { turns: number; totalTokens: number };
      series: number[];
    };
    expect(json.activeGroup).toBe("Gemini Models");
    expect(json.primaryRemainingPct).toBe(50);
    expect(json.summaryText).toBe("5h 80% · wk 50%");
    expect(json.tone).toBe("accent");
    expect(json.historyAvailable).toBe(true);
    expect(json.today.turns).toBe(1);
    expect(json.today.totalTokens).toBe(2500);
    expect(json.series).toEqual([0, 0, 0, 0, 0, 0, 1]);
  });

  test("returns partial JSON with exit 0 when agy fails but local history is readable", () => {
    const dir = makeTempDir("agy-usage-cli-err-");
    const xdgState = join(dir, "state");
    const fakeAgy = join(dir, "missing-agy");

    const proc = Bun.spawnSync(
      [process.execPath, "run", join(REPO_ROOT, "src/index.ts"), "usage", "--json", "--agy-bin", fakeAgy],
      {
        env: { ...process.env, XDG_STATE_HOME: xdgState },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(proc.exitCode).toBe(0);
    const json = JSON.parse(proc.stdout.toString()) as {
      quotaError?: string;
      historyAvailable: boolean;
      today: { turns: number };
      tone: string;
    };
    expect(typeof json.quotaError).toBe("string");
    expect(json.quotaError!.length).toBeGreaterThan(0);
    expect(json.historyAvailable).toBe(true);
    expect(json.today.turns).toBe(0);
    expect(json.tone).toBe("muted");
  });
});

describe("Tern usage widget plugin files", () => {
  test("plugin.toml declares styles and host.luau registers usage widget + refresh action", () => {
    const toml = readFileSync(join(REPO_ROOT, "plugin", "plugin.toml"), "utf8");
    const host = readFileSync(join(REPO_ROOT, "plugin", "host.luau"), "utf8");
    const css = readFileSync(join(REPO_ROOT, "plugin", "widget.css"), "utf8");

    expect(toml).toContain('styles = ["widget.css"]');
    expect(host).toContain('tern.chrome.widget("usage"');
    expect(host).not.toContain('tern.chrome.widget("usage-5h"');
    expect(host).not.toContain('tern.chrome.widget("usage-weekly"');
    expect(host).toContain('styles = { "bar" }');
    expect(host).toContain('tern.on("widget_action"');
    expect(host).toContain("tern.chrome.refresh()");
    expect(host).toContain('"agy-omp", "usage", "--json"');
    expect(host).toContain('table.concat(parts, "  ")');
    expect(host).not.toContain('table.concat(parts, "  |  ")');
    expect(host).not.toContain("bucket.resetsInCompact");
    expect(css).toContain("[data-widget='agy-omp/usage']");
    expect(css).not.toContain("data-style=");
    expect(css).not.toContain("usage-5h");
    expect(css).not.toContain("usage-weekly");
    expect(css).toContain("color: var(--t2)");
    expect(css).toContain("--wg-fill: var(--t2)");
    expect(css).toContain("background: var(--l2)");
    expect(css).toContain(".wg-ico");
    expect(css).toContain("display: none");
  });
});
