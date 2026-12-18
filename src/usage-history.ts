import { Database } from "bun:sqlite";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AcpTurnUsage } from "./acp/types.ts";
import { detectSecretsInText } from "./editor/secrets.ts";

export const counters = ["inputTokens", "outputTokens", "cachedReadTokens", "cachedWriteTokens", "thoughtTokens", "totalTokens"] as const;
export interface DailyUsage extends AcpTurnUsage {
  day: string;
  model: string;
  turns: number;
}

export function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function daysAgo(now: number, days: number): Date {
  const date = new Date(now);
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date;
}

// The native calendar starts on Monday, 52 full weeks before this week.
// Use local dates, not multiples of 24 hours across daylight-saving changes.
export function calendarStart(now: number): Date {
  return daysAgo(now, 52 * 7 + (new Date(now).getDay() + 6) % 7);
}

export function modelName(label: string): string {
  const name = label.trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} ._:()+-]{0,95}$/u.test(name) && !detectSecretsInText(name).length ? name : "";
}

export function reported(value: number | undefined | null): value is number {
  return value != null && Number.isSafeInteger(value) && value >= 0;
}

// One atomic upsert per completed visible turn across all panes. NULL means
// unreported, including when a whole day's turns lacked that counter.
const upsert = `INSERT INTO daily (day, model, turns, ${counters.join()})
  VALUES (?, ?, 1, ${counters.map(() => "?").join()})
  ON CONFLICT(day, model) DO UPDATE SET turns = turns + 1,
  ${counters.map(c => `${c} = coalesce(${c} + excluded.${c}, ${c}, excluded.${c})`).join(", ")}`;

export class UsageHistory {
  constructor(private readonly path = join(process.env.XDG_STATE_HOME?.trim() || join(homedir(), ".local", "state"), "agy-omp", "usage.sqlite")) {}

  record(now: number, model: string, usage?: AcpTurnUsage): boolean {
    let db: Database | undefined;
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      // The shared state directory may predate our owner-only permissions.
      if (!existsSync(this.path)) closeSync(openSync(this.path, "a", 0o600));
      db = new Database(this.path, { readwrite: true });
      db.exec(`PRAGMA busy_timeout = 1500;
        CREATE TABLE IF NOT EXISTS daily (day TEXT NOT NULL, model TEXT NOT NULL, turns INTEGER NOT NULL,
          ${counters.map(c => `${c} INTEGER`).join()}, PRIMARY KEY(day, model)) WITHOUT ROWID`);
      const values = counters.map(key => {
        const value = usage?.[key];
        return reported(value) ? value : null;
      });
      db.run(upsert, [localDay(new Date(now)), modelName(model), ...values]);
      return true;
    } catch {
      // State storage may be read-only; never interrupt completion or expose paths.
      return false;
    } finally {
      db?.close();
    }
  }

  read(now: number): DailyUsage[] | null {
    if (!existsSync(this.path)) return [];
    let db: Database | undefined;
    try {
      db = new Database(this.path, { readonly: true });
      db.exec("PRAGMA busy_timeout = 1500");
      const rows = db.query<DailyUsage, [string, string]>("SELECT * FROM daily WHERE day BETWEEN ? AND ? ORDER BY day, model")
        .all(localDay(calendarStart(now)), localDay(new Date(now)));
      for (const row of rows) {
        row.model = modelName(row.model);
        for (const key of counters) if (!reported(row[key])) delete row[key];
      }
      return rows;
    } catch {
      return null;
    } finally {
      db?.close();
    }
  }
}
