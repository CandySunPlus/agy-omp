export type LogLevel = "error" | "warn" | "info" | "debug";

export interface LogEntry {
  id: number;
  ts: number;
  timestamp: string;
  level: LogLevel;
  pid: number;
  source: string;
  message: string;
  fields?: Record<string, unknown>;
  raw: string;
}

const DEFAULT_MAX_ENTRIES = 2000;

/**
 * Lightweight in-memory JSONL ring buffer capturing ACP, TSP, permission,
 * quota, git, and session lifecycle diagnostic entries for `/logs`.
 */
export class DiagnosticLogger {
  private readonly maxEntries: number;
  private entries: LogEntry[] = [];
  private seq = 0;
  private readonly pid: number;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES, pid = process.pid) {
    this.maxEntries = Math.max(50, maxEntries);
    this.pid = pid;
  }

  log(
    level: LogLevel,
    source: string,
    message: string,
    fields?: Record<string, unknown>,
    ts = Date.now(),
  ): LogEntry {
    const id = ++this.seq;
    const timestamp = new Date(ts).toISOString();
    const record: Record<string, unknown> = {
      timestamp,
      level,
      pid: this.pid,
      source,
      message,
      ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
    };
    const entry: LogEntry = {
      id,
      ts,
      timestamp,
      level,
      pid: this.pid,
      source,
      message,
      ...(fields && Object.keys(fields).length > 0 ? { fields } : {}),
      raw: JSON.stringify(record),
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
    return entry;
  }

  error(source: string, message: string, fields?: Record<string, unknown>): LogEntry {
    return this.log("error", source, message, fields);
  }

  warn(source: string, message: string, fields?: Record<string, unknown>): LogEntry {
    return this.log("warn", source, message, fields);
  }

  info(source: string, message: string, fields?: Record<string, unknown>): LogEntry {
    return this.log("info", source, message, fields);
  }

  debug(source: string, message: string, fields?: Record<string, unknown>): LogEntry {
    return this.log("debug", source, message, fields);
  }

  getEntries(): readonly LogEntry[] {
    return this.entries;
  }

  getTail(limit: number): LogEntry[] {
    if (limit <= 0) return [];
    return this.entries.slice(-limit);
  }

  clear(): void {
    this.entries = [];
  }
}

/**
 * Formats a diagnostic log entry as pretty-printed JSON for Tern's code preview pane.
 */
export function formatLogEntryJson(entry: LogEntry): string {
  const payload = {
    timestamp: entry.timestamp,
    level: entry.level,
    pid: entry.pid,
    source: entry.source,
    message: entry.message,
    ...(entry.fields ? entry.fields : {}),
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Serializes log entries as newline-delimited JSONL for clipboard export.
 */
export function formatLogEntriesJsonl(entries: readonly LogEntry[]): string {
  return entries.map((e) => e.raw).join("\n");
}
