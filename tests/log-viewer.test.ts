import { describe, expect, test } from "bun:test";
import {
  DiagnosticLogger,
  formatLogEntriesJsonl,
  formatLogEntryJson,
} from "../src/diagnostics/logger.ts";
import type { TspNode } from "../src/tsp/types.ts";
import {
  buildLogViewerOverlay,
  createInitialLogViewerState,
  filterLogEntries,
  LOG_VIEWER_PICKER_ID,
} from "../src/ui/log-viewer.ts";

describe("diagnostic logger & log-viewer", () => {
  test("DiagnosticLogger maintains bounded ring buffer and formats JSON / JSONL", () => {
    const logger = new DiagnosticLogger(50, 4242);
    for (let i = 1; i <= 60; i++) {
      logger.log(i % 2 === 0 ? "info" : "warn", "tsp", `msg-${i}`, { seq: i }, 1_700_000_000_000 + i * 1000);
    }

    const entries = logger.getEntries();
    expect(entries).toHaveLength(50);
    expect(entries[0]!.message).toBe("msg-11");
    expect(entries[49]!.message).toBe("msg-60");
    expect(entries[49]!.pid).toBe(4242);
    expect(logger.getTail(2).map((e) => e.message)).toEqual(["msg-59", "msg-60"]);

    const pretty = formatLogEntryJson(entries[49]!);
    const parsed = JSON.parse(pretty);
    expect(parsed.source).toBe("tsp");
    expect(parsed.seq).toBe(60);

    const jsonlLines = formatLogEntriesJsonl(logger.getTail(2)).split("\n");
    expect(jsonlLines).toHaveLength(2);
    expect(JSON.parse(jsonlLines[0]!).message).toBe("msg-59");

    logger.clear();
    expect(logger.getEntries()).toHaveLength(0);
  });

  test("filterLogEntries orders newest-first, counts levels, and matches message or metadata", () => {
    const logger = new DiagnosticLogger(100, 100);
    logger.info("acp", "Session started", { sessionId: "s-1" });
    logger.warn("tsp", "Unknown event handled");
    logger.error("git", "Commit failed on hook", { code: 128 });
    logger.debug("prompt", "Queued steer delivery");

    const entries = logger.getEntries();
    const state = createInitialLogViewerState(entries);
    expect(state.selectedId).toBe(`log:${entries[3]!.id}`);

    const all = filterLogEntries(entries, state);
    expect(all.counts).toEqual({ all: 4, error: 1, warn: 1, info: 1, debug: 1 });
    expect(all.rows.map((r) => r.entry.level)).toEqual(["debug", "error", "warn", "info"]);

    // Level tab filter
    const onlyErrors = filterLogEntries(entries, { ...state, levelFilter: "error" });
    expect(onlyErrors.rows).toHaveLength(1);
    expect(onlyErrors.rows[0]!.entry.source).toBe("git");

    // Substring match with highlight range on message
    const commitMatch = filterLogEntries(entries, { ...state, query: "hook" });
    expect(commitMatch.rows).toHaveLength(1);
    expect(commitMatch.rows[0]!.hits).toEqual([[17, 21]]);

    // Match inside fields/source when message does not contain query
    const fieldMatch = filterLogEntries(entries, { ...state, query: "s-1" });
    expect(fieldMatch.rows).toHaveLength(1);
    expect(fieldMatch.rows[0]!.hits).toEqual([]);
    expect(fieldMatch.rows[0]!.entry.message).toBe("Session started");
  });

  test("buildLogViewerOverlay renders OMP picker sheet with below JSON preview, tabs, columns, and zh localization", () => {
    const logger = new DiagnosticLogger(100, 999);
    logger.info("app", "Boot ready");
    logger.error("acp", "Connection lost", { code: "ECONNRESET" });

    const entries = logger.getEntries();
    const state = createInitialLogViewerState(entries);
    state.checkedIds = [`log:${entries[1]!.id}`];

    const picker = buildLogViewerOverlay(state, entries, "en");
    expect(picker.id).toBe(LOG_VIEWER_PICKER_ID);
    expect(picker.k).toBe("picker");
    expect(picker.p?.role).toBe("omp.app.logs");
    expect(picker.p?.preview).toBe("below");
    expect(picker.p?.layout).toBe("rows");
    expect(picker.p?.subtitle).toContain("2/2 entries");
    expect(picker.p?.subtitle).toContain("1 selected");
    expect((picker.p?.tabs as Array<{ id: string; count: number }>).map((tab) => [tab.id, tab.count])).toEqual([
      ["all", 2],
      ["error", 1],
      ["warn", 0],
      ["info", 1],
      ["debug", 0],
    ]);
    expect((picker.p?.columns as Array<{ id: string }>).map((col) => col.id)).toEqual([
      "source",
      "time",
    ]);

    const items = picker.p?.items as Array<{ id: string; dot: string; detail?: string }>;
    expect(items[0]!.dot).toBe("error");
    expect(items[0]!.detail).toContain("code=ECONNRESET");

    const previewNode = picker.c?.[0] as TspNode | undefined;
    expect(previewNode?.k).toBe("code");
    expect(previewNode?.p?.lang).toBe("json");
    expect(String(previewNode?.p?.text)).toContain("Connection lost");

    const actions = picker.p?.actions as Array<{ id: string }>;
    expect(actions.map((a) => a.id)).toEqual([
      "logs-copy",
      "logs-select-all",
      "logs-refresh",
      "logs-clear",
      "logs-close",
    ]);

    // Empty state omits child code preview and localizes title
    const emptyPicker = buildLogViewerOverlay(createInitialLogViewerState([]), [], "zh");
    expect(emptyPicker.p?.preview).toBe("none");
    expect(emptyPicker.p?.title).toBe("近期日志");
    expect(emptyPicker.c).toBeUndefined();
  });
});
