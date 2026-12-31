import { parseAskForm, type AskForm, type AskResult } from "./ask-form.ts";
import { LocalMcp } from "./local-mcp.ts";

const tool = {
  name: "ask",
  description: `Ask the user for non-sensitive decisions. Never request credentials or private data. Provide balanced semantic HTML, not scripts or styles. Use <fieldset other><legend>Pick one</legend><label><input type="radio" name="color" value="blue">Blue</label>...</fieldset>. Options can include description, preview and recommended attributes. Same-name checkboxes or <select multiple> allow multiple choices. Use labeled named text, number, email, url inputs or textarea; optional required/min/max/minlength/maxlength. Prompts support headings, lists, tables, pre, strong, em, mark, code and figures. Only simple inline SVG shapes and small inline data:image/png;base64 images can display; supply alt text, never paths or URLs. Alternatively use <booldeck yes="Keep" no="Drop"><card name="first">Keep this?</card></booldeck>. Results: data by name, optional notes. Skipped and undecided cards omitted.`,
  inputSchema: {
    type: "object", properties: { html: { type: "string", minLength: 1, maxLength: 32768 } },
    required: ["html"], additionalProperties: false,
  },
};

export class AskServer extends LocalMcp {
  private readonly pending = new Map<AskForm, (answer: AskResult | null) => void>();

  constructor(private readonly show: (form: AskForm | null) => void) {
    super("agy_ask", [tool]);
  }

  protected async call(_name: string, args: Record<string, unknown>, signal: AbortSignal) {
    if (Object.keys(args).length !== 1 || typeof args.html !== "string") return null;
    let form: AskForm;
    try {
      form = parseAskForm(args.html);
    } catch {
      throw new Error("Invalid ask form. Use balanced non-sensitive HTML with named controls or a booldeck.");
    }
    const { promise, resolve } = Promise.withResolvers<AskResult | null>();
    const cancel = () => this.answer(form, null);
    this.pending.set(form, resolve);
    signal.addEventListener("abort", cancel, { once: true });
    if (this.pending.size === 1) this.show(form);
    const answer = await promise;
    signal.removeEventListener("abort", cancel);
    if (!answer) throw new Error("Question cancelled");
    return { content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer };
  }

  answer(form: AskForm, result: AskResult | null): void {
    const resolve = this.pending.get(form);
    if (!resolve) return;
    const visible = this.pending.keys().next().value === form;
    this.pending.delete(form);
    resolve(result);
    if (visible) this.show(this.pending.keys().next().value ?? null);
  }

  override cancelTurn(): void {
    const visible = this.pending.size > 0;
    for (const resolve of this.pending.values()) resolve(null);
    this.pending.clear();
    super.cancelTurn();
    if (visible) this.show(null);
  }
}
