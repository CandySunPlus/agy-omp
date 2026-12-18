import { MCP_LOCAL_FILE, type McpDraft, type McpField, mcpFieldError, mcpFields, unsafeMcpText } from "../acp/mcp-add.ts";
import type { McpInventorySnapshot } from "../acp/project-mcp.ts";
import { type Locale, type MessageKey, t } from "../i18n/index.ts";
import type { KeyEvent, TspEvent, TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";

const ROOT = "layer.mcp.add";
const transports = ["stdio", "http", "sse"] as const;
type Step = McpField | "review";
type Result = "cancel" | "save" | undefined;
const hints = {
  name: "docs", command: "npx", args: '["-y", "@scope/server"]', url: "https://example.org/mcp",
  env: "API_KEY=${env:MY_KEY}", headers: "Authorization=Bearer ${env:MY_TOKEN}",
};

export class McpAddWizard {
  readonly draft: McpDraft = { name: "", transport: "stdio", command: "", args: "", url: "", env: "", headers: "" };
  step: Step = "name";
  cursor = 0;
  error?: MessageKey;

  constructor(readonly httpSupported: boolean, name = "") {
    this.paste(name);
  }

  get focus(): string | null {
    return this.step === "review" ? null : `${ROOT}.${this.step}`;
  }

  private move(step: Step): void {
    this.step = step;
    this.cursor = step === "review" ? 0 : this.draft[step].length;
    this.error = undefined;
  }

  private back(): Result {
    const fields = mcpFields(this.draft.transport);
    const index = this.step === "review" ? fields.length : fields.indexOf(this.step);
    if (!index) return "cancel";
    this.move(fields[index - 1]!);
  }

  private next(snapshot: McpInventorySnapshot): Result {
    if (this.step === "review") return "save";
    if (this.error === "mcp.add.secret") return;
    this.error = mcpFieldError(this.draft, this.step, snapshot);
    if (this.error) return;
    const fields = mcpFields(this.draft.transport);
    this.move(fields[fields.indexOf(this.step) + 1] ?? "review");
  }

  private edit(from: number, to: number, insert: string, cursor: number): void {
    if (this.step === "review" || this.step === "transport") return;
    const current = this.draft[this.step];
    if (from < 0 || from > to || to > current.length) return;
    const next = current.slice(0, from) + insert.replace(/[\r\n\t]+/g, " ") + current.slice(to);
    if (unsafeMcpText(next) || /[\x00-\x1f]/.test(next) ||
      (this.step === "url" && /[?#]/.test(next))) {
      this.error = "mcp.add.secret";
      return;
    }
    this.draft[this.step] = next;
    this.cursor = Math.max(0, Math.min(next.length, cursor));
    this.error = undefined;
  }

  paste(text: string): void {
    this.edit(this.cursor, this.cursor, text, this.cursor + text.length);
  }

  key(key: KeyEvent, snapshot: McpInventorySnapshot): Result {
    if (key.name === "escape") return this.back();
    if (key.ctrl && key.name === "c") return "cancel";
    if (key.name === "enter") return this.next(snapshot);
    if (this.step === "review") return;
    if (this.step === "transport") {
      const delta = key.name === "up" || key.name === "left" || (key.name === "tab" && key.shift) ? -1
        : key.name === "down" || key.name === "right" || key.name === "tab" ? 1 : 0;
      this.draft.transport = transports[(transports.indexOf(this.draft.transport) + delta + transports.length) % transports.length]!;
      return;
    }
    const value = this.draft[this.step];
    const at = this.cursor;
    if (key.ctrl && key.name === "u") this.edit(0, value.length, "", 0);
    else if (key.name === "home") this.cursor = 0;
    else if (key.name === "end") this.cursor = value.length;
    else if (key.name === "left") this.cursor = Math.max(0, at - 1);
    else if (key.name === "right") this.cursor = Math.min(value.length, at + 1);
    else if (key.name === "backspace") this.edit(at - 1, at, "", at - 1);
    else if (key.name === "delete") this.edit(at, at + 1, "", at);
    else if (key.text && !key.ctrl && !key.alt && !key.meta) this.paste(key.text);
  }

  event(ev: TspEvent, snapshot: McpInventorySnapshot): Result {
    if (ev.ev === "action") {
      if (ev.act === "mcp-add-cancel" || ev.act === "close") return "cancel";
      if (ev.act === "mcp-add-back" || ev.act === "escape") return this.back();
      if (ev.act === `mcp-add-next-${this.step}`) return this.next(snapshot);
      return;
    }
    if (this.step === "review" || ev.id !== this.focus) return;
    if (this.step === "transport") {
      const transport = transports.find(choice => choice === ev.item || `${this.focus}.${choice}` === ev.item);
      if (transport && (ev.ev === "activate" || ev.ev === "select")) {
        this.draft.transport = transport;
        if (ev.ev === "activate") return this.next(snapshot);
      }
    } else if (ev.ev === "edit" && ev.len === this.draft[this.step].length && typeof ev.from === "number" &&
      typeof ev.to === "number" && typeof ev.text === "string" && typeof ev.cursor === "number") {
      this.edit(ev.from, ev.to, ev.text, ev.cursor);
    } else if (ev.ev === "submit") return this.next(snapshot);
  }
}

export function buildMcpAddWizard(wizard: McpAddWizard, snapshot: McpInventorySnapshot, locale: Locale, supportsButtonKind?: boolean): TspNode {
  const { draft, step, focus } = wizard;
  const fields = mcpFields(draft.transport);
  const steps: Step[] = [...fields, "review"];
  const current = steps.indexOf(step);
  const title = (field: Step) => t(locale, `mcp.add.${field}`);
  const text = (role: string, label: string, tone?: string): TspNode => ({
    id: `${ROOT}.${role}`, k: "text", p: { role: `omp.mcpAdd.${role}`, text: label, wrap: "word", tone },
  });
  const children: TspNode[] = [
    { id: `${ROOT}.progress`, k: "row", p: { role: "omp.mcpAdd.progress", gap: "xs" },
      c: steps.map((field, index) => ({ id: `${ROOT}.phase.${field}`, k: "text", p: {
        role: "omp.mcpAdd.phase", text: title(field), tone: index === current ? "accent" : index < current ? "success" : "muted",
      } })) },
    text("title", title(step)),
    text("lead", t(locale, `mcp.add.${step}.lead`)),
  ];
  const unsupported = (transport: McpDraft["transport"]) => transport === "sse" || (transport === "http" && !wizard.httpSupported);
  if (step === "transport") {
    children.push({ id: focus!, k: "list", p: { role: "omp.mcpAdd.choices", selected: `${focus}.${draft.transport}` },
      c: transports.map(choice => ({ id: `${focus}.${choice}`, k: "item", p: {
        key: choice, label: choice, detail: unsupported(choice) ? t(locale, "mcp.add.unsupported") : t(locale, `mcp.add.${choice}`),
      } })) });
  } else if (step === "review") {
    const items = fields.map(field => ({ k: title(field), v: draft[field].trim() || "—" }));
    items.push({ k: t(locale, "mcp.pv.source"), v: `${snapshot.projectRoot}/${MCP_LOCAL_FILE}` });
    children.push({ id: `${ROOT}.summary`, k: "kv", p: { role: "omp.mcpAdd.summary", items } });
    if (unsupported(draft.transport)) children.push(text("status", t(locale, "mcp.add.unsupported"), "warning"));
    else if (snapshot.mode === "off") children.push(text("status", t(locale, "mcp.warn.disabledBySetting"), "warning"));
  } else {
    const value = draft[step];
    // Only show complete, validated references. Partial values may be pasted credentials.
    let shown = value;
    if (step === "env" || step === "headers") {
      shown = value.replace(/[^,]+/g, pair => {
        const separator = pair.indexOf("=");
        if (separator < 0) return "•".repeat(pair.length);
        const val = pair.slice(separator + 1);
        if (/^(?:(?:Basic|Bearer) )?\$\{env:\w+\}$/i.test(val)) return pair;
        return pair.slice(0, separator + 1) + "•".repeat(val.length);
      });
    } else if (step === "args" && /(?:token|secret|password|passwd|api[-_]?key|authorization|credential|bearer)/i.test(value)) {
      shown = "•".repeat(value.length);
    }
    children.push({ id: `${ROOT}.field`, k: "col", p: { role: "omp.mcpAdd.field" }, c: [
      { id: focus!, k: "input", p: { prompt: "> ", text: shown, cursor: wizard.cursor, placeholder: hints[step], sendable: false } },
    ] });
  }
  if (wizard.error) children.push(text("error", t(locale, wizard.error), "error"));
  const button = (act: string, label: MessageKey, keys: string[], tone?: string) => buildActionButton({
    id: `${ROOT}.${act}`, key: act, act: `mcp-add-${act}`, label: t(locale, label), keys, tone, supportsButtonKind,
  });
  children.push({ id: `${ROOT}.actions`, k: "row", p: { role: "omp.actions", gap: "sm", align: "center" }, c: [
    button("cancel", "common.cancel", step === "name" ? ["esc"] : ["ctrl", "c"]),
    { id: `${ROOT}.space`, k: "spacer", p: { grow: 1 } },
    ...(step === "name" ? [] : [button("back", "mcp.add.back", ["esc"])]),
    button(`next-${step}`, step === "review" ? "mcp.add.save" : "mcp.add.next", ["enter"], "accent"),
  ] });
  return { id: ROOT, k: "overlay", p: { role: "omp.overlay.mcpAdd", head: t(locale, "mcp.add.title"), anchor: "center", size: "md", modal: true },
    c: [{ id: `${ROOT}.body`, k: "col", p: { gap: "lg" }, c: children }] };
}
