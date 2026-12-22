import { Database } from "bun:sqlite";
import { constants, existsSync, mkdirSync } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { detectSecretsInText, redactSecretsInText } from "../editor/secrets.ts";
import { DEFAULT_AGY_SETTINGS_PATH } from "./agy-settings.ts";

function defaultForkDbPath(env: Record<string, string | undefined> = process.env): string {
  const xdg = env.XDG_STATE_HOME?.trim();
  const baseDir = xdg && xdg.length > 0 ? xdg : join(homedir(), ".local", "state");
  return join(baseDir, "agy-omp", "forks.sqlite");
}

export interface Passage {
  role: "prompt" | "reply";
  text: string;
}

export function publicText(value: string): string {
  const text = value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "").trim();
  return redactSecretsInText(text, detectSecretsInText(text));
}

function passage(line: string): Passage | undefined {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    return;
  }
  if (typeof row?.content !== "string" || row.hideFromUser === true || row.hide_from_user === true) return;
  let text: string = row.content;
  let role: Passage["role"];
  if (row.type === "USER_INPUT" || row.type === "USER_MESSAGE") {
    role = "prompt";
    // agy may append editor state and system metadata outside the prompt envelope.
    const prompt = /<(USER_INPUT|USER_REQUEST)>([\s\S]*?)<\/\1>/i.exec(text);
    text = prompt?.[2] ?? text;
  } else if (row.type === "PLANNER_RESPONSE") {
    role = "reply";
    text = text.replace(/<(think|thinking|thought|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  } else return;
  // Some transcript versions wrap even a visible message together with private editor context.
  text = publicText(text.split(/<(?:ADDITIONAL_METADATA|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE)\b/i, 1)[0]!);
  if (text) return { role, text };
}

/** ACP links identify the parent but not the turn. Only label a fork with a prompt shared by all its branches. */
export function sharedForkPrompt(parent: Passage[], children: (Passage[] | undefined)[]): string | undefined {
  let prompt: string | undefined;
  for (let i = 0; i < parent.length; i++) {
    const entry = parent[i]!;
    if (children.some(child => child?.[i]?.role !== entry.role || child[i]!.text !== entry.text)) break;
    if (entry.role === "prompt") prompt = entry.text;
  }
  return prompt;
}

/** Only read the standard transcript of a listed session. Never load it via ACP (which changes the active session). */
export async function readSessionHistory(
  id: string,
  active: () => boolean,
  base = dirname(DEFAULT_AGY_SETTINGS_PATH),
): Promise<Passage[]> {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) return [];
  const passages: Passage[] = [];
  try {
    const path = join(await realpath(base), "brain", id, ".system_generated", "logs", "transcript.jsonl");
    if (!active() || (await realpath(path)) !== path) return [];
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) return [];
      const decoder = new StringDecoder("utf8");
      const bytes = Buffer.allocUnsafe(Math.min(64 * 1024, stat.size));
      let partial: string | null = "";
      let position = 0;
      while (position < stat.size) {
        const { bytesRead } = await file.read(bytes, 0, Math.min(bytes.length, stat.size - position), position);
        if (!bytesRead || !active()) return [];
        position += bytesRead;
        const chunk = decoder.write(bytes.subarray(0, bytesRead));
        let start = 0;
        while (start < chunk.length) {
          const newline = chunk.indexOf("\n", start);
          const end = newline < 0 ? chunk.length : newline;
          if (partial !== null) {
            if (partial.length + end - start > 2 * 1024 * 1024) partial = null;
            else partial += chunk.slice(start, end);
          }
          if (newline < 0) break;
          const entry = partial && passage(partial);
          if (entry) passages.push(entry);
          partial = "";
          start = newline + 1;
        }
      }
      const last = partial && passage(partial);
      if (last) passages.push(last);
    } finally {
      await file.close();
    }
  } catch (error) {
    // Missing, inaccessible or concurrently removed history leaves a metadata-only row.
    if (!(error as NodeJS.ErrnoException).code) throw error;
    return [];
  }
  return passages;
}

/** This table is shared by panes. Only the two ACP identifiers ever go to disk. */
export class ForkLinks {
  constructor(private readonly path = defaultForkDbPath()) {}

  read(): Map<string, string> {
    const links = new Map<string, string>();
    if (!existsSync(this.path)) return links;
    const db = new Database(this.path, { readonly: true });
    try {
      for (const { child, parent } of db.query<{ child: string; parent: string }, []>("SELECT child, parent FROM forks").all()) {
        links.set(child, parent);
      }
    } finally {
      db.close();
    }
    return links;
  }

  save(child: string, parent: string): void {
    if (!child || !parent || child === parent || detectSecretsInText(child).length || detectSecretsInText(parent).length) return;
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const db = new Database(this.path, { create: true });
    try {
      db.run("CREATE TABLE IF NOT EXISTS forks (child TEXT PRIMARY KEY, parent TEXT NOT NULL)");
      db.run("INSERT OR REPLACE INTO forks VALUES (?, ?)", [child, parent]);
    } finally {
      db.close();
    }
  }

  remove(id: string): void {
    if (!existsSync(this.path)) return;
    const db = new Database(this.path);
    try {
      db.run("DELETE FROM forks WHERE child = ? OR parent = ?", [id, id]);
    } finally {
      db.close();
    }
  }
}
