import { randomBytes } from "node:crypto";
import type { AcpMcpServerHttp } from "./types.ts";

type Id = number | string;
interface Definition { name: string; description: string; inputSchema: object }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validId(value: unknown): value is Id {
  return typeof value === "string" ? value.length <= 256 : Number.isSafeInteger(value);
}

// The unguessable URL is a local capability. Never log or persist it in the project inventory.
export abstract class LocalMcp {
  private server?: Bun.Server<undefined>;
  private descriptor?: AcpMcpServerHttp;
  private readonly running = new Map<Id, { name: string; controller: AbortController }>();
  private turn?: symbol;

  constructor(private readonly name: string, private readonly tools: Definition[]) {}

  protected abstract call(name: string, args: Record<string, unknown>, signal: AbortSignal,
    meta?: Record<string, unknown>): Promise<Record<string, unknown> | null>;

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
            this.running.get(params.requestId)?.controller.abort();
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
            capabilities: { tools: {} }, serverInfo: { name: this.name, version: "1.0.0" },
          });
        }
        if (method === "ping") return result({});
        if (method === "tools/list") return result({ tools: this.tools });
        if (method !== "tools/call") return error(-32601, "Method not found");
        if (!record(params) || typeof params.name !== "string" || !this.tools.some(t => t.name === params.name) || !record(params.arguments)) {
          return error(-32602, "Unknown tool or invalid arguments");
        }
        if (!turn || turn !== this.turn || request.signal.aborted || request.url !== this.descriptor?.url) return failure("No active interactive turn");
        if (this.running.size >= 8 || this.running.has(id)) return failure("Too many calls or duplicate request id");
        listener.timeout(request, 0);
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, request.signal]);
        this.running.set(id, { name: params.name, controller });
        try {
          const answer = await this.call(params.name, params.arguments, signal, record(params._meta) ? params._meta : undefined);
          if (signal.aborted || turn !== this.turn) return failure("Call cancelled");
          return answer ? result(answer) : error(-32602, "Invalid arguments");
        } catch (e) {
          // Only application errors may reach the remote model; OS errors can contain local paths.
          return failure(signal.aborted ? "Call cancelled" : e instanceof Error && !("code" in e) ? e.message : "Local tool failed");
        } finally {
          if (this.running.get(id)?.controller === controller) this.running.delete(id);
        }
      },
    });
    server.unref();
    this.server = server;
    return this.descriptor = { type: "http", name: this.name, url: `http://127.0.0.1:${server.port}${path}`, headers: [] };
  }

  beginTurn(): void {
    this.cancelTurn();
    this.turn = Symbol();
  }

  protected cancelCalls(matches?: (name: string) => boolean): void {
    for (const [id, call] of this.running) {
      if (matches && !matches(call.name)) continue;
      this.running.delete(id);
      call.controller.abort();
    }
  }

  cancelTurn(): void {
    this.turn = undefined;
    this.cancelCalls();
  }

  dispose(): void {
    this.cancelTurn();
    void this.server?.stop(true);
    this.server = undefined;
    this.descriptor = undefined;
  }
}
