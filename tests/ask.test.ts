import { describe, expect, test } from "bun:test";
import { AgyOmpApp } from "../src/app.ts";
import { AskServer } from "../src/acp/ask.ts";
import { parseAskForm, type AskForm } from "../src/acp/ask-form.ts";
import { buildAskOverlay } from "../src/ui/ask.ts";
import { AskState } from "../src/ui/ask-state.ts";
import type { KeyEvent } from "../src/tsp/types.ts";

function key(name: string, text?: string): KeyEvent {
  return { name, text, ctrl: false, alt: false, shift: false, meta: false };
}

const form = `<form><figure><img src="https://invalid.example/no" alt="Figure A"><figcaption>A &amp; B</figcaption></figure>
  <fieldset other><legend>Colour?</legend><label><input type="radio" name="color" value="red">Red</label>
  <label><input type="radio" name="color" value="green">Green</label></fieldset>
  <label>Extras<select name="extras" multiple><option value="a">A</option><option value="b">B</option></select></label>
  <label for="n">Count</label><input type="number" required name="count" id="n" min="1" max="3">
  <textarea name="reason"></textarea></form>`;

describe("ask card", () => {
  test("keeps native edits separate, validates answers, returns named choices and notes", () => {
    const state = new AskState(parseAskForm(form), "qa");
    const wire = JSON.stringify(buildAskOverlay(state, "zh", true));
    expect(wire).toContain("Figure A A & B");
    expect(wire).not.toContain("https://");
    expect(wire).toContain("其他");
    state.key(key("down"));
    state.key(key("n"));
    state.key(key("paste", "looks good"));
    state.key(key("enter"));
    state.key(key("enter"));
    state.key(key("space"));
    state.key(key("down"));
    state.key(key("space"));
    state.key(key("enter"));
    expect(state.action("submit")).toBeUndefined();
    expect(state.error).toBe("ask.required");
    const input = state.focus!;
    state.event({ ev: "edit", id: input, len: 0, from: 0, to: 0, cursor: 1, text: "5" });
    state.action("submit");
    expect(state.error).toBe("ask.invalid");
    state.event({ ev: "edit", id: input, len: 1, from: 0, to: 1, cursor: 1, text: "2" });
    state.key(key("enter"));
    state.event({ ev: "edit", id: input, len: 0, from: 0, to: 0, cursor: 1, text: "9" });
    state.key(key("paste", "line 1\r\nline 2"));
    state.key(key("enter"));
    expect(state.key(key("enter"))).toEqual({
      data: { color: "green", extras: ["a", "b"], count: 2, reason: "line 1\nline 2" },
      notes: [{ name: "color", question: "Colour?", option: "Green", value: "green", text: "looks good" }],
    });
  });

  test("Other replaces a radio without leaking the old draft; control-C cancels an open note", () => {
    const state = new AskState(parseAskForm(`<group other><input type="radio" name="a" value="x" checked></group>`), "qa");
    state.key(key("down"));
    state.key(key("paste", "more"));
    expect(state.action("submit")).toEqual({ data: { a: "more" } });
    state.key(key("up"));
    state.key(key("space"));
    expect(state.action("submit")).toEqual({ data: { a: "x" } });
    state.key(key("n"));
    expect(state.key({ ...key("c"), ctrl: true })).toBeNull();
  });

  test("swipes emit booleans; a stale swipe cannot answer the next card", () => {
    const state = new AskState(parseAskForm(`<booldeck yes="Keep" no="Drop"><card name="a">A</card><card name="b">B</card><card name="c">C</card></booldeck>`), "qa");
    const swipe = buildAskOverlay(state, "en").c![0].c![0].c![0].p!.actions as { swipe: { right: string } };
    state.event({ ev: "action", act: swipe.swipe.right });
    state.event({ ev: "action", act: swipe.swipe.right });
    expect(state.field?.name).toBe("b");
    state.key(key("up"));
    state.key(key("paste", "not needed"));
    state.key(key("enter"));
    state.key(key("left"));
    state.key(key("s"));
    state.key(key("down"));
    state.key(key("up"));
    state.key(key("paste", "later"));
    state.key(key("enter"));
    state.key(key("s"));
    expect(state.key(key("enter"))).toEqual({ data: { a: true, b: false }, notes: [
      { name: "b", question: "B", option: "Drop", value: false, text: "not needed" },
      { name: "c", question: "C", option: "skip", text: "later" },
    ] });
  });

  test("rejects executable markup, credential fields, ambiguous names and unsafe keys", () => {
    for (const html of ["<script>bad</script><input name=x>", "<input name=x onclick='bad'>", "<input type=password name=p>", "<input name=__proto__>", "<input name=x><textarea name=x></textarea>"]) {
      expect(() => parseAskForm(html)).toThrow();
    }
  });
});

function post(url: string, method: string, id?: number, params?: unknown, headers?: Record<string, string>) {
  return fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", method, id, params }) });
}

test("loopback MCP requires the capability, rejects browser origins, gates calls and drains cancellation", async () => {
  const opened = Promise.withResolvers<AskForm>();
  const next = Promise.withResolvers<AskForm>();
  let current: AskForm | null = null;
  let seen = 0;
  const server = new AskServer(form => {
    if (form) (seen++ ? next : opened).resolve(form);
    current = form;
  });
  const { url } = server.start();
  const params = { name: "ask", arguments: { html: "<input name=x>" } };
  try {
    expect(new URL(url).hostname).toBe("127.0.0.1");
    expect((await post(url + "x", "ping", 1)).status).toBe(403);
    expect((await post(url, "ping", 1, {}, { Origin: "https://example.org" })).status).toBe(403);
    expect(await (await post(url, "initialize", 1, { protocolVersion: "2025-03-26" })).json()).toMatchObject({ result: { protocolVersion: "2025-03-26" } });
    expect(await (await post(url, "tools/list", 2)).json()).toMatchObject({ result: { tools: [{ name: "ask" }] } });
    expect(await (await post(url, "tools/call", 3, params)).json()).toMatchObject({ result: { isError: true } });
    server.beginTurn();
    expect(await (await post(url, "tools/call", 4, { name: "ask", arguments: { html: 2 } })).json()).toMatchObject({ error: { code: -32602 } });
    const first = post(url, "tools/call", 5, params);
    const active = await opened.promise;
    const second = post(url, "tools/call", 6, params);
    server.answer(active, { data: { x: "done" } });
    expect(await (await first).json()).toMatchObject({ result: { structuredContent: { data: { x: "done" } } } });
    await next.promise;
    await post(url, "notifications/cancelled", undefined, { requestId: 6 });
    expect(await (await second).json()).toMatchObject({ result: { isError: true } });
    expect(current).toBeNull();
  } finally {
    server.dispose();
  }
});

test("permission takes priority and cancelling the resumed form leaves the composer intact", async () => {
  const app = new AgyOmpApp({ cwd: process.cwd(), agent: "coder", initialLanguage: "en" });
  const server = app["askServer"];
  const queued = Promise.withResolvers<void>();
  app["scheduleRender"] = () => {
    if (app["askState"]) queued.resolve();
  };
  const statuses: string[] = [];
  app["tsp"].setProgramStatus = status => { statuses.push(status); };
  app["editor"].setText("unsent draft");
  app["settings"].permissionStyle = "modal";
  const decision = app["handlePermissionRequest"]({
    sessionId: "ask-test", toolCall: { toolCallId: "approval", title: "Read data" },
    options: [{ kind: "reject_once", optionId: "deny", name: "Deny" }],
  });
  try {
    server.beginTurn();
    const res = post(server.start().url, "tools/call", 10, { name: "ask", arguments: { html: "<input name=answer>" } });
    await queued.promise;
    expect(app["overlay"].type).not.toBe("ask");
    expect(statuses.at(-1)).toBe("blocked");
    app["handleKey"]({ ...key("c"), ctrl: true });
    expect(await decision).toEqual({ outcome: "selected", optionId: "deny" });
    app["buildRegions"]();
    expect(app["getDesiredFocusTarget"]()).toBe(app["askState"]!.focus);
    app["handlePaste"]("private draft for this answer");
    expect(app["askState"]!.editor?.text).toBe("private draft for this answer");
    app["handleKey"]({ ...key("c"), ctrl: true });
    expect(await (await res).json()).toMatchObject({ result: { isError: true } });
    expect(app["overlay"].type).toBe("none");
    expect(app["editor"].text).toBe("unsent draft");
  } finally {
    app["resolvePermission"]("deny");
    server.dispose();
  }
});

test("turn cancellation settles an outstanding tool, removes the overlay and invalidates stale replies", async () => {
  const visible = Promise.withResolvers<AskForm>();
  let closed = false;
  const server = new AskServer(form => { if (form) visible.resolve(form); else closed = true; });
  try {
    server.beginTurn();
    const res = post(server.start().url, "tools/call", 1, { name: "ask", arguments: { html: form } });
    const old = await visible.promise;
    server.cancelTurn();
    server.answer(old, { data: { count: 2 } });
    expect(await (await res).json()).toMatchObject({ result: { isError: true } });
    expect(closed).toBe(true);
  } finally {
    server.dispose();
  }
});
