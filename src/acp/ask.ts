import { randomBytes } from "node:crypto";
import { parseAskForm, type AskForm, type AskResult } from "./ask-form.ts";
import type { AcpMcpServerHttp } from "./types.ts";

const tool = {
  name: "ask",
  description: `Ask the user for non-sensitive decisions. Never request credentials or private data. Provide balanced semantic HTML, not scripts or styles. Use <fieldset other><legend>Pick one</legend><label><input type="radio" name="color" value="blue">Blue</label>...</fieldset>. Options can include description, preview and recommended attributes. Same-name checkboxes or <select multiple> allow multiple choices. Use labeled named text, number, email, url inputs or textarea; optional required/min/max/minlength/maxlength. Prompts support headings, lists, tables, pre, strong, em, mark, code and figures. Only simple inline SVG shapes and small inline data:image/png;base64 images can display; supply alt text, never paths or URLs. Alternatively use <booldeck yes="Keep" no="Drop"><card name="first">Keep this?</card></booldeck>. Results: data by name, optional notes. Skipped and undecided cards omitted.`,
  inputSchema: {
    type: "object", properties: { html: { type: "string", minLength: 1, maxLength: 32768 } },
    required: ["html"], additionalProperties: false,
  },
};

type Id = number | string;
interface Pending {
  form: AskForm;
  settle: (answer: AskResult | null) => void;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validId(value: unknown): value is Id {
  return typeof value === "string" ? value.length <= 256 : Number.isSafeInteger(value);
}

// Stateless Streamable HTTP, JSON responses only. The unguessable route is
// a session capability, not an inventory entry; never log or persist it.
export class AskServer {
  private server?: Bun.Server<undefined>;
  private descriptor?: AcpMcpServerHttp;
  private readonly pending = new Map<Id, Pending>();
  private turn?: symbol;

  constructor(private readonly show: (form: AskForm | null) => void) {}

  start(): AcpMcpServerHttp {
    if (this.descriptor) return this.descriptor;
    const path = `/mcp/${randomBytes(32).toString("hex")}`;
    const server = Bun.serve<undefined>({
      hostname: "127.0.0.1", port: 0, development: false, maxRequestBodySize: 131072,
      fetch: async (request, listener) => {
        const host = `127.0.0.1:${listener.port}`;
        if (request.headers.get("host") !== host || request.headers.has("origin") ||
          request.url !== `http://${host}${path}` || request.url !== this.descriptor?.url) {
          return new Response(null, { status: 403 });
        }
        if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
        if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
          return new Response(null, { status: 415 });
        }
        const turn = this.turn;
        const body: unknown = await request.json().catch(() => null);
        if (!record(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
          return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } }, { status: 400 });
        }
        const { id, method, params } = body;
        if (id === undefined && method.startsWith("notifications/")) {
          if (method === "notifications/cancelled" && record(params) && validId(params.requestId) && turn === this.turn) {
            this.pending.get(params.requestId)?.settle(null);
          }
          return new Response(null, { status: 202 });
        }
        if (!validId(id)) return new Response(null, { status: 400 });
        const result = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
        const error = (code: number, message: string) => Response.json({ jsonrpc: "2.0", id, error: { code, message } });
        const failure = (text: string) => result({ isError: true, content: [{ type: "text", text }] });
        if (method === "initialize") {
          const version = record(params) ? params.protocolVersion : null;
          return result({
            protocolVersion: typeof version === "string" && ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"].includes(version) ? version : "2025-06-18",
            capabilities: { tools: {} }, serverInfo: { name: "agy_ask", version: "1.0.0" },
          });
        }
        if (method === "ping") return result({});
        if (method === "tools/list") return result({ tools: [tool] });
        if (method !== "tools/call") return error(-32601, "Method not found");
        if (!record(params) || params.name !== tool.name || !record(params.arguments) ||
          Object.keys(params.arguments).length !== 1 || typeof params.arguments.html !== "string") {
          return error(-32602, "Expected ask with {html: string}");
        }
        if (!turn || turn !== this.turn || request.signal.aborted || request.url !== this.descriptor?.url) return failure("No active interactive turn");
        if (this.pending.size >= 8 || this.pending.has(id)) return failure("Too many pending questions or duplicate request id");
        let form: AskForm;
        try {
          form = parseAskForm(params.arguments.html);
        } catch {
          return failure("Invalid ask form. Use balanced non-sensitive HTML with named controls or a booldeck.");
        }
        listener.timeout(request, 0);
        const { promise, resolve } = Promise.withResolvers<AskResult | null>();
        const cancel = () => pending.settle(null);
        const pending: Pending = {
          form,
          settle: value => {
            if (this.pending.get(id) !== pending) return;
            request.signal.removeEventListener("abort", cancel);
            const visible = this.current === pending;
            this.pending.delete(id);
            resolve(value);
            if (visible && this.turn) this.show(this.current?.form ?? null);
          },
        };
        this.pending.set(id, pending);
        request.signal.addEventListener("abort", cancel, { once: true });
        if (this.pending.size === 1) this.show(form);
        const answer = await promise;
        return answer ? result({ content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer }) : failure("Question cancelled");
      },
    });
    server.unref();
    this.server = server;
    return this.descriptor = { type: "http", name: "agy_ask", url: `http://127.0.0.1:${server.port}${path}`, headers: [] };
  }

  private get current(): Pending | undefined {
    return this.pending.values().next().value;
  }

  answer(form: AskForm, result: AskResult | null): void {
    if (this.current?.form === form) this.current.settle(result);
  }

  beginTurn(): void {
    this.cancelTurn();
    this.turn = Symbol();
  }

  cancelTurn(): void {
    this.turn = undefined;
    if (!this.pending.size) return;
    for (const pending of this.pending.values()) pending.settle(null);
    this.show(null);
  }

  dispose(): void {
    this.cancelTurn();
    void this.server?.stop(true);
    this.server = undefined;
    this.descriptor = undefined;
  }
}
