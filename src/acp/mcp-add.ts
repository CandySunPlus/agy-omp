import { randomUUID } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { detectSecretsInText } from "../editor/secrets.ts";
import type { MessageKey } from "../i18n/index.ts";
import { type McpInventorySnapshot, parseJsoncObject } from "./project-mcp.ts";

export const MCP_LOCAL_FILE = ".agents/mcp_config.local.json";
export interface McpDraft {
  name: string;
  transport: "stdio" | "http" | "sse";
  command: string;
  args: string;
  url: string;
  env: string;
  headers: string;
}

export type McpField = keyof McpDraft;
const envReference = /^\$\{env:[A-Za-z_][A-Za-z0-9_]*\}$/;
const headerReference = /^(?:(?:Bearer|Basic) )?\$\{env:[A-Za-z_][A-Za-z0-9_]*\}$/;
const reserved = /^(?:__proto__|constructor|prototype)$/;

// Reject credentials before rendering a paste or persisting a draft. Header and
// environment values are references only: the inventory expands them at launch.
export function unsafeMcpText(text: string): boolean {
  return detectSecretsInText(text).length > 0 || /:\/\/[^/\s]*@|[?&#](?:[^\s=]+)=|\$\{[^}]*:-/i.test(text);
}

function bindings(text: string, headers: boolean): Record<string, string> | null {
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  if (!text.trim()) return result;
  for (const pair of text.split(",")) {
    const at = pair.indexOf("=");
    const key = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    const normalized = headers ? key.toLowerCase() : key;
    if (at < 1 || reserved.test(key) || seen.has(normalized) ||
      !(headers ? /^[A-Za-z0-9_-]+$/ : /^[A-Za-z_][A-Za-z0-9_]*$/).test(key) ||
      !(headers ? headerReference : envReference).test(value)) return null;
    seen.add(normalized);
    result[key] = value;
  }
  return result;
}

function parseArgs(text: string): string[] | null {
  if (!text.trim()) return [];
  let args: unknown;
  try { args = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(args)) return null;
  for (const [index, arg] of args.entries()) {
    if (typeof arg !== "string" || /[\x00-\x1f]/.test(arg) || unsafeMcpText(arg)) return null;
    const flag = /(?:token|secret|password|passwd|api[-_]?key|authorization|credential|bearer)(?:[=: ](.*)|$)/i.exec(arg);
    if (flag && !envReference.test(flag[1] ?? args[index + 1] ?? "")) return null;
  }
  return args;
}

export function mcpFieldError(draft: McpDraft, field: McpField, snapshot: McpInventorySnapshot): MessageKey | undefined {
  const value = draft[field].trim();
  if (unsafeMcpText(value)) return "mcp.add.secret";
  switch (field) {
    case "name":
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value) || reserved.test(value)) return "mcp.add.badName";
      if (snapshot.servers.some(s => s.name === value)) return "mcp.add.duplicate";
      break;
    case "command":
      if (!value || /[\s;&|<>`$]/.test(value)) return "mcp.add.badCommand";
      break;
    case "args": if (!parseArgs(value)) return "mcp.add.badArgs"; break;
    case "url": {
      if (!/^https?:\/\/[^/?#]/i.test(value) || /[\s\\?#$]/.test(value) || !URL.canParse(value)) return "mcp.add.badUrl";
      const url = new URL(value);
      if (url.username || url.password) return "mcp.add.badUrl";
      break;
    }
    case "env": case "headers":
      if (!bindings(value, field === "headers")) return "mcp.add.badBindings";
      break;
  }
}

export function mcpFields(transport: McpDraft["transport"]): McpField[] {
  return transport === "stdio" ? ["name", "transport", "command", "args", "env"] : ["name", "transport", "url", "headers"];
}

// Insert into the existing JSONC map without rewriting comments, number literals,
// formatting, or unrelated settings. Only match a top-level server map.
function insertServer(raw: string, name: string, entry: object): string | null {
  if (!raw.trim()) raw = "{}\n";
  const parsed = parseJsoncObject(raw);
  if (!parsed.ok) return null;
  const obj = parsed.data;
  const key = Object.hasOwn(obj, "mcpServers") ? "mcpServers" : Object.hasOwn(obj, "servers") ? "servers" : null;
  const map = key ? obj[key] : obj;
  if (!map || typeof map !== "object" || Array.isArray(map) || (key && Object.hasOwn(map, name))) return null;
  let depth = 0;
  let start = -1;
  let found = false;
  for (const token of raw.matchAll(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|[{}\[\]]/g)) {
    const s = token[0];
    if (s.startsWith("/")) continue;
    if (s === "{" || s === "[") {
      if ((!key && depth === 0) || (found && depth === 1)) {
        start = token.index! + 1;
        break;
      }
      depth++;
    } else if (s === "}" || s === "]") depth--;
    else if (depth === 1) found = JSON.parse(s) === key;
  }
  if (start < 0) return null;
  const addition = key ? { [name]: entry } : { mcpServers: { [name]: entry } };
  const indent = key ? "  " : "";
  const body = JSON.stringify(addition, null, 2).slice(1, -2).replaceAll("\n", `\n${indent}`);
  const suffix = Object.keys(map).length ? "," : `\n${indent}`;
  const next = raw.slice(0, start) + body + suffix + raw.slice(start);
  const check = parseJsoncObject(next);
  if (!check.ok) return null;
  const updated = check.data[key ?? "mcpServers"] as Record<string, unknown>;
  return JSON.stringify(updated?.[name]) === JSON.stringify(entry) ? next : null;
}

/** Never starts a process, contacts a URL, enables a server, or grants project trust. */
export function saveMcpDraft(draft: McpDraft, snapshot: McpInventorySnapshot): MessageKey | undefined {
  for (const field of mcpFields(draft.transport)) {
    const error = mcpFieldError(draft, field, snapshot);
    if (error) return error;
  }
  const entry = draft.transport === "stdio"
    ? { type: draft.transport, command: draft.command.trim(), args: parseArgs(draft.args), env: bindings(draft.env, false), disabled: true }
    : { type: draft.transport, url: draft.url.trim(), headers: bindings(draft.headers, true), disabled: true };
  const dir = join(snapshot.projectRoot, ".agents");
  let fd: number | undefined;
  let temp: string | undefined;
  try {
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
    if (!lstatSync(dir).isDirectory()) return "mcp.add.unsafe";
    // Pin the directory across reads and the atomic rename on Linux.
    if (process.platform === "linux") fd = openSync(dir, constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const base = fd === undefined ? dir : `/proc/self/fd/${fd}`;
    const path = join(base, "mcp_config.local.json");
    const before = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    let raw = "{}\n";
    if (before) {
      if (!before.isFile() || before.nlink !== 1n) return "mcp.add.unsafe";
      const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (fstatSync(file, { bigint: true }).ino !== before.ino) return "mcp.add.changed";
        raw = readFileSync(file, "utf8");
      } finally { closeSync(file); }
    }
    const next = insertServer(raw, draft.name.trim(), entry);
    if (!next) return "mcp.add.invalidFile";
    const candidate = join(base, `.mcp-${randomUUID()}.tmp`);
    const out = openSync(candidate, "wx", 0o600);
    temp = candidate;
    try { writeFileSync(out, next); } finally { closeSync(out); }
    const current = lstatSync(path, { throwIfNoEntry: false, bigint: true });
    if (before?.ino !== current?.ino || before?.ctimeNs !== current?.ctimeNs) return "mcp.add.changed";
    renameSync(temp, path);
    temp = undefined;
  } catch {
    return "mcp.add.writeFailed";
  } finally {
    if (temp) {
      try { unlinkSync(temp); } catch { /* The directory may already be gone. */ }
    }
    if (fd !== undefined) closeSync(fd);
  }
}
