import { describe, expect, test } from "bun:test";
import { AgyOmpApp } from "../src/app.ts";
import { AskServer } from "../src/acp/ask.ts";
import { parseAskForm, type AskForm } from "../src/acp/ask-form.ts";
import { buildAskOverlay } from "../src/ui/ask.ts";
import { AskState } from "../src/ui/ask-state.ts";
import type { KeyEvent, TspNode } from "../src/tsp/types.ts";

function nodes(root: TspNode): TspNode[] {
  return [root, ...(root.c?.flatMap(nodes) ?? [])];
}

function role(root: TspNode, name: string): TspNode {
  const item = nodes(root).find(n => n.p?.role === name);
  if (!item) throw new Error(`Missing ${name}`);
  return item;
}

function action(item: TspNode, ...path: (string | number)[]): string {
  let value: unknown = item.p?.actions;
  for (const key of path) {
    if (!value || typeof value !== "object" || !(key in value)) throw new Error(`Missing ${item.id} action ${key}`);
    value = Reflect.get(value, key);
  }
  if (typeof value !== "string") throw new Error(`Invalid ${item.id} action`);
  return value;
}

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
    expect(wire).toContain("Figure A");
    expect(wire).toContain("A & B");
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
    const right = action(role(buildAskOverlay(state, "en"), "omp.swipe.card"), "swipe", "right");
    state.event({ ev: "action", act: right });
    state.event({ ev: "action", act: right });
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

  test("native select toggles once; the note menu saves on outside click and stale actions do not close a new note", () => {
    const state = new AskState(parseAskForm(`<fieldset><legend>Pick</legend>
      <label><input name=x type=checkbox value=A>A</label><label><input name=x type=checkbox value=B>B</label>
      </fieldset><input name=y>`), "native");
    const list = role(buildAskOverlay(state, "en"), "omp.ask.options");
    const second = list.c![1];
    state.event({ ev: "select", id: list.id, item: second.id });
    state.event({ ev: "activate", id: list.id, item: second.id });
    expect(state.action("submit")).toEqual({ data: { x: ["B"] } });
    state.event({ ev: "action", id: second.id, act: action(second, "menu", 0, "id") });
    state.key(key("paste", "why B"));
    const saved = role(buildAskOverlay(state, "en"), "omp.ask.note.editor");
    const outside = action(saved, "outside");
    state.event({ ev: "action", id: saved.id, act: outside });
    state.action("note:0");
    state.event({ ev: "action", id: saved.id, act: outside });
    expect(state.note?.text).toBe("");
    state.key(key("escape"));
    state.action("next");
    const folded = buildAskOverlay(state, "en", true);
    expect(role(folded, "omp.ask.fold.note").p?.spans).toContainEqual({ s: "em", t: "why B" });
    expect(role(folded, "omp.ask.card.progress").p?.spans).toContainEqual({ s: "muted", t: "1 of 2 answered" });
    const pill = role(folded, "omp.ask.pill");
    state.event({ ev: "action", act: action(pill, "click") });
    expect(state.field?.name).toBe("y");
    expect(state.action("submit")).toEqual({ data: { x: ["A", "B"] }, notes: [
      { name: "x", question: "Pick", option: "B", value: "B", text: "why B" },
    ] });
  });

  test("Other is an inline answer; compact folds retain late choices, skip disabled options, and reopen for more", () => {
    const state = new AskState(parseAskForm(`<select multiple other name=q><option disabled>X</option>
      <option>A</option><option>B</option><option>C</option><option>D</option><option>E</option><option selected>F</option></select>`), "other");
    state.event({ ev: "select", id: state.listId, item: "o0" });
    state.event({ ev: "select", id: state.listId, item: "other" });
    const other = role(buildAskOverlay(state, "en"), "omp.ask.other.check");
    expect(other.c![0].id).toBe(state.focus!);
    state.key(key("paste", "own"));
    state.key(key("tab"));
    const folded = buildAskOverlay(state, "en", true);
    const chosen = nodes(folded).filter(n => n.p?.role === "omp.ask.pill" && n.p.on).map(n => n.p!.text);
    expect(chosen).toEqual(["F", "Other: own"]);
    const more = role(folded, "omp.ask.pill.more");
    expect(more.p?.text).toBe("+3");
    state.event({ ev: "action", act: action(more, "click") });
    expect(state.field?.name).toBe("q");
    expect(state.key(key("enter"))).toEqual({ data: { q: ["F", "own"] } });
  });

  test("safe heading, table, list, pre and inline PNG degrade to text; no external resource or markup reaches the host", () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const huge = Buffer.from(png, "base64");
    huge.writeUInt32BE(50000, 16);
    const state = new AskState(parseAskForm(`<h2>Choose <strong>carefully</strong></h2>
      <ol><li><code>A</code></li><li><mark>B</mark></li></ol><pre>a\tb\n  c</pre>
      <table><thead><tr><th>A</th><th>B</th></tr></thead><tr><td><em>one</em></td><td>two</td></tr></table>
      <figure><img alt="pixel" src="data:image/png;base64,${png}"><figcaption>Caption</figcaption></figure>
      <img alt="too big" src="data:image/png;base64,${huge.toString("base64")}">
      <img src="file:///private/data" alt="local"><img src="https://evil.xyz/pixel" alt="external">
      <a href="javascript:alert(1)">link text</a><input name=answer>`), "media");
    const sent: string[] = [];
    const host = { supportsTableKind: true, supportsCodeKind: true, supportsImageKind: true,
      sendBlob(mime: string, bytes: Uint8Array) {
        sent.push(mime + ":" + Buffer.from(bytes).toString("base64"));
        return "safe-id";
      } };
    const fallback = buildAskOverlay(state, "en");
    expect(nodes(fallback).some(n => ["image", "table", "code"].includes(n.k))).toBe(false);
    expect(JSON.stringify(fallback)).toContain("pixel");
    const rich = buildAskOverlay(state, "en", true, host);
    buildAskOverlay(state, "en", true, host);
    expect(sent).toEqual(["image/png:" + png]);
    expect(role(rich, "omp.ask.heading").p?.spans).toContainEqual({ s: "strong", t: "carefully" });
    expect(role(rich, "omp.ask.bullets").c![0].p?.spans).toContainEqual({ s: "code", t: "A" });
    expect(role(rich, "omp.ask.pre").p?.text).toBe("a   b\n  c");
    expect(role(rich, "omp.ask.table").p?.rows).toEqual([{ id: "r0", cells: { c0: [{ s: "em", t: "one" }], c1: [{ t: "two" }] } }]);
    expect(nodes(rich).find(n => n.k === "image")?.p).toMatchObject({ blob: "safe-id", w: 1, h: 1 });
    for (const surface of [fallback, rich]) expect(JSON.stringify(surface)).not.toMatch(/file:|private\/data|evil\.xyz|javascript:|base64/);
  });

  test("inline diagrams regenerate shapes without CSS, links, event handlers or executable text", () => {
    const state = new AskState(parseAskForm(`<svg viewBox="0 0 120 32" aria-label="safe chart">
      <rect x="1" width="12" height="30" fill="url(https://evil.xyz)" style="background:url(file:///secret)"/>
      <text x="20" y="10" href="file:///tmp/data">&lt;script&gt;</text></svg><input name=q>`), "figure");
    let svg = "";
    const surface = buildAskOverlay(state, "en", true, { supportsImageKind: true, sendBlob(_mime, data) {
      svg = new TextDecoder().decode(data);
      return "diagram";
    } });
    expect(role(surface, "omp.ask.figure").p).toMatchObject({ alt: "safe chart", w: 120, h: 32 });
    expect(svg).toContain('<rect x="1" width="12" height="30">');
    expect(svg).toContain("&lt;script&gt;");
    expect(svg).not.toMatch(/evil|file:|href|style=|<script>/);
    expect(() => parseAskForm(`<svg><image href="file:///private"/></svg><input name=q>`)).toThrow();
    expect(() => parseAskForm(`<svg><g onload="alert(1)"/></svg><input name=q>`)).toThrow();
  });

  test("loose context follows its question; single-select typeahead skips disabled options", () => {
    const state = new AskState(parseAskForm(`<h2>Shared</h2><input name=x><p>Second question</p>
      <select name=y><option>Blue</option><option disabled>Grey</option><option>Green</option></select>`), "context");
    expect(JSON.stringify(buildAskOverlay(state, "en"))).not.toContain("Second question");
    state.key(key("tab"));
    const surface = JSON.stringify(buildAskOverlay(state, "en"));
    expect(surface).toContain("Shared");
    expect(surface).toContain("Second question");
    state.key(key("g", "g"));
    expect(state.action("submit")).toEqual({ data: { y: "Green" } });
  });

  test("deck follows undecided cards, preserves notes on pointer moves and does not animate thrown cards twice", () => {
    const state = new AskState(parseAskForm(`<booldeck yes="Keep" no="Drop"><card name=a>A</card>
      <card name=b>B</card><card name=c>C</card></booldeck>`), "deck");
    const show = () => buildAskOverlay(state, "en", true);
    const first = show();
    const under = role(first, "omp.swipe.next");
    // Translucent Tern cards must not draw two titles at the same point.
    expect(nodes(under).some(node => node.k === "text")).toBe(false);
    const up = action(role(first, "omp.swipe.card"), "swipe", "up");
    state.key(key("y"));
    const second = show();
    expect(role(second, "omp.swipe.card").id).toBe(under.id);
    expect(role(second, "omp.swipe.gone").p?.tone).toBe("success");
    expect(role(second, "omp.swipe.stamp").p?.text).toBe("Keep");
    state.key(key("k"));
    state.key(key("paste", "reason"));
    const dots = nodes(show()).filter(n => n.p?.role === "omp.swipe.pips");
    state.event({ ev: "action", act: action(dots[0], "click") });
    state.event({ ev: "action", act: up });
    expect(state.field?.name).toBe("a");
    expect(state.action("submit")).toEqual({ data: { a: true }, notes: [{ name: "b", question: "B", option: "skip", text: "reason" }] });
    state.key(key("h"));
    state.event({ ev: "action", act: action(role(show(), "omp.swipe.card"), "swipe", "up") });
    expect(nodes(show()).some(n => n.p?.role === "omp.swipe.gone")).toBe(false);
    state.key(key("l"));
    expect(role(show(), "omp.swipe.done.tally").p?.spans).toContainEqual({ s: "error", t: "1 Drop" });
    state.key(key("u"));
    expect(state.field?.name).toBe("c");
    expect(state.key(key("enter"))).toEqual({ data: { a: false, c: true }, notes: [{ name: "b", question: "B", option: "skip", text: "reason" }] });
  });

  test("only owned large pastes collapse; native edits use projected offsets while validation and ACP use the original text", () => {
    const state = new AskState(parseAskForm(`<textarea name=x maxlength=1110></textarea>`), "chips");
    const raw = "a".repeat(1100);
    state.key(key("paste", raw));
    const input = nodes(buildAskOverlay(state, "en")).find(n => n.id === state.focus)!;
    const token = String(input.p!.text);
    expect(input.p!.decor).toEqual([{ from: 0, to: token.length, plain: raw, atom: true, s: "accent" }]);
    state.event({ ev: "edit", id: input.id, len: token.length, from: token.length, to: token.length, text: "!", cursor: token.length + 1 });
    expect(state.action("submit")).toEqual({ data: { x: raw + "!" } });
    state.key(key("paste", token));
    expect(state.action("submit")).toBeUndefined();
    expect(state.error).toBe("ask.invalid");
    state.event({ ev: "edit", id: input.id, len: 2 * token.length + 1, from: 0, to: token.length + 1, text: "", cursor: 0 });
    expect(state.action("submit")).toEqual({ data: { x: token } });
    expect(state.editor?.view.decor).toBeUndefined();
  });

  test("bounded input rejects oversized defaults, entity-hidden secrets and invalid edits", () => {
    expect(() => parseAskForm(`<textarea name=x>${"a".repeat(4097)}</textarea>`)).toThrow();
    expect(() => parseAskForm(`<input name=x value="sk&#45;abcdefghijklmnopqrstuv">`)).toThrow();
    const state = new AskState(parseAskForm(`<input name=x required>`), "bounded");
    state.key(key("paste", "a".repeat(4097)));
    expect(state.error).toBe("ask.limit");
    expect(state.editor?.text).toBe("");
    state.key(key("paste", "sk-abcdefghijklmnopqrstuv"));
    expect(state.error).toBe("ask.secret");
    expect(state.key(key("enter"))).toBeUndefined();
    expect(state.error).toBe("ask.required");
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
