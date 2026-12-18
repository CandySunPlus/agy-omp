import { win32 } from "node:path";
import { formatShortModelName } from "../acp/agy-settings.ts";
import type { SubagentView } from "../acp/subagents.ts";
import { detectSecretsInText } from "../editor/secrets.ts";
import { record } from "./tool-input.ts";
import type { ToolBlock } from "./transcript.ts";

const routingId = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|agent:\/\//i;
const filename = /^[\p{L}\p{N}_.() -]+$/u;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function compact(text: string, limit: number): string {
  if (text.length <= limit) return text;
  for (const { index, segment } of graphemes.segment(text)) {
    if (index + segment.length >= limit) return text.slice(0, index).trimEnd() + "…";
  }
  return text;
}

const roleIntro = /^(?:请?你(?:现在|将)?(?:担任|扮演|作为|是)|(?:you are|act as|acting as|your role is) (?:(?:a|an|the) )?|(?:角色|role) *[:：]) */i;
const separator = /^[ ，,。.:：;；!！—-]+/;
const project = /^(?:请?(?:对|在|针对)?(?:当前|本)?(?:项目|仓库|工作目录|目录)(?:根目录|路径)?|(?:(?:in|for|on) (?:the )?)?(?:project|repo(?:sitory)?|workspace|cwd|working directory)(?: (?:at|in|root))?) *[:：]? */i;
const cwd = /^(?:[`"'](?:[a-z]:[\\/]|[~/\\])[^`"']+[`"']|(?:[a-z]:[\\/]|[~/\\])[^ ，。；：,;]+)(?:中|内)?/i;

function stripIntro(text: string, role: string): string {
  const intro = roleIntro.exec(text);
  if (intro) {
    const rest = text.slice(intro[0].length);
    const quoted = /^[「『“"'`【][^」』”"'`】]+[」』”"'`】]/.exec(rest);
    const title = quoted?.[0] ?? (rest.toLowerCase().startsWith(role) ? role : rest.split(/[，,。.:：;；!！—]/, 1)[0]);
    text = rest.slice(title.length).replace(separator, "");
  }
  const prefix = project.exec(text);
  if (prefix) {
    const rest = text.slice(prefix[0].length);
    if (cwd.test(rest)) text = rest.replace(cwd, "").replace(separator, "");
  }
  return text.replace(/^(?:(?:任务|task) *[:：]|your task is(?: to)? ) */i, "");
}

function brief(value: unknown, agent: SubagentView): string | undefined {
  if (typeof value !== "string") return;
  const role = agent.role.trim().toLowerCase();
  const clean = value.replace(/\s+/g, " ").replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "").trim();
  const text = stripIntro(clean, role)
    .replace(/^(?:run )?(?:spawn|invoke)[ _-]?subagent\b *[:：-]? */i, "")
    .split(/(?<=[。！？]|[.!?] )/, 1)[0].trimEnd()
    .replace(/`((?:[a-z]:[\\/]|~?\/)[^`]+)`/gi, (source, path: string) => {
      const file = win32.basename(path);
      return filename.test(file) ? file : source;
    });
  const label = text.replace(/^[「“"'`【]+|[」”"'`】。.！!]+$/g, "").toLowerCase();
  if (!/[\p{L}\p{N}]/u.test(label) || label === role || label === agent.typeName?.toLowerCase() ||
      label === agent.id.toLowerCase() || /^(?:run )?(?:subagent|agent|子代理|启动子代理|创建子代理)$/i.test(label)) return;
  // A brief is plain display text. Never turn a path, routing target, code block or credential into a preview.
  if (routingId.test(text) || /[\\/`<>]|\[REDACTED:|(?:token|password|secret|api[_-]?key)\s*[:=]/i.test(text) ||
      detectSecretsInText(text).length) return;
  return compact(text, 72);
}

export function taskBrief(agent: SubagentView, tool?: ToolBlock): string | undefined {
  const input = record(tool?.rawInput);
  return brief(input?.toolSummary, agent) ?? brief(input?.Description, agent) ?? brief(agent.prompt ?? input?.Prompt, agent);
}

export function taskModel(model?: string): string | undefined {
  const name = model?.trim();
  if (!name || /^inherit$/i.test(name) || !/^[\w. ():-]+$/.test(name) || routingId.test(name) || detectSecretsInText(name).length) return;
  if (/^(?:gemini-pro-)?orchestrator(?:-neon| \(neon\))$/i.test(name)) return "Orch Neon";
  if (/^(?:gemini-pro-)?orchestrator(?: \(carbon\))?$/i.test(name)) return "Orch";
  const worker = /^gemini-4-(neon|carbon|hydrogen)(?:-(none|low|medium|high|xhigh|extra|max))?$/i.exec(name);
  if (!worker) return compact(formatShortModelName(name), 24);
  const base = worker[1][0].toUpperCase() + worker[1].slice(1).toLowerCase();
  return worker[2] ? formatShortModelName(`${base} (${worker[2]})`) : base;
}

/** Age is elapsed milliseconds since this public tool event started. */
export function agentTool(agent: SubagentView, now: number): { name: string; intent?: string; age?: number } | null {
  if (agent.state !== "running") return null;
  const event = agent.events?.findLast(e => e.kind === "tool" && e.state === "run" && e.endedAt === undefined);
  const name = event?.tool;
  if (!event || !name || !/^[\w.:-]{1,80}$/.test(name) || routingId.test(name) || detectSecretsInText(name).length) return null;
  const age = Math.max(0, now - event.at);
  // SubagentLog publishes a sanitized basename only for read_file. Other event text isn't a tool intent.
  if (name === "read_file" && event.text.startsWith("read_file ")) {
    const file = event.text.slice(name.length + 1);
    if (filename.test(file) && !routingId.test(file) && !detectSecretsInText(file).length) {
      return { name, intent: compact(file, 32), age };
    }
  }
  return { name, age };
}
