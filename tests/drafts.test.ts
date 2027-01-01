import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DraftSession, replayDraft, type DraftHost } from "../src/acp/drafts.ts";
import type { ToolBlock } from "../src/ui/transcript.ts";

let cwd: string;
const signal = new AbortController().signal;
const tempRoot = await realpath(tmpdir());
beforeEach(() => { cwd = mkdtempSync(join(tempRoot, "agy-drafts-")); });
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function tool(rawInput: unknown, name = "mcp_omp_omp_write", id = "call"): ToolBlock {
  return { toolCallId: id, id, name, title: name, kind: "other", status: "in_progress", startedAt: 1,
    content: [], locations: [], rawInput };
}

function write(ticket: string, path = "a", text = "one") {
  return `<<<WRITE ${ticket} ${path}>>>\n${text}\n<<<END ${ticket}>>>\n`;
}

function setup(approve: DraftHost["approve"] = async () => true) {
  let prompts = 0;
  const session = new DraftSession(cwd, { approve: (tool, signal) => { prompts++; return approve(tool, signal); } }, () => true);
  const ticket = session.beginTurn();
  const args = { ticket, paths: ["a"] };
  const block = tool(args);
  session.push(write(ticket));
  return { session, args, block, prompts: () => prompts };
}

test("one ACP decision covers exactly the prepared files and a fresh ticket can edit them", async () => {
  const { session, args, prompts } = setup();
  session.push(write(args.ticket, "b file", "alpha\nbeta") + write(args.ticket, "empty", ""));
  const batch = { ...args, paths: ["a", "b file", "empty"], crlf: ["b file"], noFinalNewline: ["a"] };
  const block = tool({ ...batch, toolSummary: "Create three files" });
  session.observe(block, true);
  expect(block.draft).toMatchObject({ live: false, kind: "write", files: [
    { path: "a", after: "one", finalNewline: false },
    { path: "b file", after: "alpha\nbeta\n", eol: "crlf" },
    { path: "empty", after: "" },
  ] });
  expect(existsSync(join(cwd, "a"))).toBeFalse();
  session.permission("call", batch)!.allowed = true;
  session.observe(block, false);
  const receipt = await session.call("write", batch, signal);
  expect(receipt).toEqual({ paths: batch.paths, nextTicket: expect.stringMatching(/^[a-f0-9]{12}$/) });
  expect(receipt.nextTicket).not.toBe(args.ticket);
  expect(prompts()).toBe(0);
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("one");
  expect(readFileSync(join(cwd, "b file"), "utf8")).toBe("alpha\r\nbeta\r\n");
  expect(readFileSync(join(cwd, "empty"), "utf8")).toBe("");
  await expect(session.call("write", batch, signal)).rejects.toThrow(/ticket.*already used/i);
  const ticket = receipt.nextTicket;
  const edit = { ticket, paths: ["b file"] };
  const change = tool(edit, "mcp_omp_omp_edit", "edit");
  expect(session.push(`Next.\n<<<EDIT ${ticket} b file>>>\nbeta\n<<<WITH ${ticket}>>>\nB\n<<<END ${ticket}>>>`)).toBe("Next.\n");
  session.observe(change, true);
  expect(change.draft?.files).toMatchObject([{ path: "b file", line: 2, before: "beta", after: "B" }]);
  await session.call("edit", edit, signal);
  expect(prompts()).toBe(1);
  expect(readFileSync(join(cwd, "b file"), "utf8")).toBe("alpha\r\nB\r\n");
});

test("plain conversation and unrelated calls before the first frame remain usable", async () => {
  const session = new DraftSession(cwd, { approve: async () => true }, () => true);
  expect(session.push("Hello")).toBe("Hello");
  const ticket = session.beginTurn();
  expect(session.push("Reading.\n") + session.flush()).toBe("Reading.\n");
  session.observe(tool({}, "read_file"), true);
  const args = { ticket, paths: ["a"] };
  session.push(write(ticket));
  session.observe(tool(args), true);
  await session.call("write", args, signal);
  expect(session.push("Saved.\n")).toBe("Saved.\n");
  session.cancelTurn();
  expect(session.push("Done.")).toBe("Done.");
});

test("an interrupted EDIT reports the interruption through ACP and MCP without authorizing a retry", async () => {
  const { session, prompts } = setup();
  const ticket = session.beginTurn();
  const args = { ticket, paths: ["a"] };
  writeFileSync(join(cwd, "a"), "old\n");
  session.push(`<<<EDIT ${ticket} a>>>\nold\n<<<WITH ${ticket}>>>\nnew\n<<<END ${ticket}>>>\n`);
  session.observe(tool({}, "read_file", "other"), true);
  const block = tool(args, "mcp_omp_omp_edit");
  session.observe(block, true);
  expect(block.draft?.error).toMatch(/another tool interrupted/i);
  expect(session.permission("call", args)).toBeUndefined();
  await expect(session.call("edit", { ...args, paths: ["other"] }, signal)).rejects.toThrow(/changed/i);
  await expect(session.call("edit", args, signal)).rejects.toThrow(/another tool interrupted.*do not retry via another tool/i);
  expect(prompts()).toBe(0);
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("old\n");

  const fresh = { ...args, ticket: session.beginTurn() };
  await expect(session.call("edit", args, signal)).rejects.toThrow(/ticket.*expired/i);
  const empty = tool(fresh, "mcp_omp_omp_edit");
  session.observe(empty, true);
  expect(empty.draft?.error).toMatch(/no active draft/i);
  await expect(session.call("edit", fresh, signal)).rejects.toThrow(/no active draft/i);
});

test("trusted Todo preserves only unbound frames, never a prepared or approved draft", async () => {
  const { session, args, block, prompts } = setup();
  session.interruptForTodo();
  session.observe(block, true);
  session.permission("call", args)!.allowed = true;
  session.interruptForTodo();
  expect(block.draft?.error).toMatch(/another tool interrupted/i);
  await expect(session.call("write", args, signal)).rejects.toThrow(/another tool interrupted/i);
  expect(prompts()).toBe(0);
  expect(existsSync(join(cwd, "a"))).toBeFalse();

  const fresh = { ...args, ticket: session.beginTurn() };
  session.push(write(fresh.ticket));
  session.interruptForTodo();
  session.observe(tool(fresh), true);
  await session.call("write", fresh, signal);
  expect(prompts()).toBe(1);
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("one\n");
});

test("a late approval keeps its interruption reason and cannot revoke a newer binding", async () => {
  const decision = Promise.withResolvers<boolean>();
  const { session, args, block, prompts } = setup(() => decision.promise);
  session.observe(block, true);
  const result = session.call("write", args, signal);
  session.interruptForTodo();
  const fresh = { ticket: session.beginTurn(), paths: ["b"] };
  session.push(write(fresh.ticket, "b"));
  session.observe(tool(fresh), true);
  session.permission("call", fresh)!.allowed = true;
  decision.resolve(true);
  await expect(result).rejects.toThrow(/another tool interrupted/i);
  await session.call("write", fresh, signal);
  expect(prompts()).toBe(1);
  expect(existsSync(join(cwd, "a"))).toBeFalse();
  expect(readFileSync(join(cwd, "b"), "utf8")).toBe("one\n");
});

test("a path on WITH ends the edit without echoing the marker or inviting retries", async () => {
  const { session, prompts } = setup();
  const ticket = session.beginTurn();
  const args = { ticket, paths: ["private.txt"] };
  session.push(`<<<EDIT ${ticket} private.txt>>>\nold\n<<<WITH ${ticket} private.txt>>>\nnew\n<<<END ${ticket}>>>`);
  session.observe(tool(args, "mcp_omp_omp_edit"), true);
  await expect(session.call("edit", args, signal)).rejects.toThrow(
    /^Unexpected or malformed draft marker\. Ticket spent\. Stop and report; do not retry, replan or switch tools\.$/,
  );
  expect(prompts()).toBe(0);
});

test("only the matching submission gets the preparation error, without paths, tickets or text", async () => {
  const { session, prompts } = setup();
  const ticket = session.beginTurn();
  const args = { ticket, paths: [ticket] };
  writeFileSync(join(cwd, ticket), "private source\n");
  session.push(`<<<EDIT ${ticket} ${ticket}>>>\nprivate old\n<<<WITH ${ticket}>>>\nprivate new\n<<<END ${ticket}>>>`);
  const block = tool(structuredClone(args), "mcp_omp_omp_edit");
  session.observe(block, true);
  expect(block.draft?.error).toMatch(/no matching whole-line block/i);
  expect(block.draft?.error).toMatch(/ticket spent.*stop and report.*do not retry/i);
  expect(block.draft?.error).not.toContain(ticket);
  expect(block.draft?.error).not.toContain("private");
  expect(session.permission("call", args)).toBeUndefined();
  await expect(session.call("write", args, signal)).rejects.toThrow(/changed/i);
  await expect(session.call("edit", { ...args, paths: ["other"] }, signal)).rejects.toThrow(/changed/i);
  await expect(session.call("edit", args, signal)).rejects.toThrow(new Error(block.draft!.error));
  expect(prompts()).toBe(0);
});

test("unapproved absolute edits never disclose file existence or matching text to MCP", async () => {
  const target = join(cwd, "private note.txt");
  const session = new DraftSession(join(cwd, "workspace"), { approve: async () => false }, () => true);
  mkdirSync(join(cwd, "workspace"));
  for (const content of [undefined, "different\n", "old\n"]) {
    if (content !== undefined) writeFileSync(target, content);
    const ticket = session.beginTurn();
    const args = { ticket, paths: [target] };
    session.push(`<<<EDIT ${ticket} ${target}>>>\nold\n<<<WITH ${ticket}>>>\nnew\n<<<END ${ticket}>>>`);
    const block = tool(args, "mcp_omp_omp_edit");
    session.observe(block, true);
    if (content === "old\n") expect(block.draft?.external).toBeTrue();
    await expect(session.call("edit", args, signal)).rejects.toThrow(new Error("File changes not approved. Do not retry via another tool."));
  }
  expect(readFileSync(target, "utf8")).toBe("old\n");
});

test("frame, ticket and filesystem failures reach MCP without exposing host errors", async () => {
  for (const mode of ["paths", "ticket", "incomplete", "filesystem"]) {
    const { session, args, prompts } = setup();
    const request = { ...args };
    if (mode === "paths") request.paths = ["b"];
    if (mode === "ticket") request.ticket = "invalid";
    if (mode === "incomplete") session.push(`<<<WRITE ${args.ticket} b>>>\n`);
    if (mode === "filesystem") rmSync(cwd, { recursive: true });
    const block = tool(request);
    session.observe(block, true);
    const reason = mode === "paths" ? /paths do not match/i : mode === "ticket" ? /ticket/i :
      mode === "incomplete" ? /incomplete draft/i : /unable to access draft files/i;
    expect(block.draft?.error).toMatch(reason);
    expect(block.draft?.error).not.toContain(cwd);
    expect(block.draft?.error).not.toContain("ENOENT");
    await expect(session.call("write", request, signal)).rejects.toThrow(new Error(block.draft!.error));
    expect(prompts()).toBe(0);
  }
});

test("invalid lists, extra payloads and an edit with write settings never reach approval", async () => {
  for (const bad of [ { paths: ["b", "a"] }, { paths: ["a"] }, { paths: ["a", "a"] }, { paths: ["a", "b", "c"] },
    { crlf: ["c"] }, { noFinalNewline: ["a", "a"] }, { crlf: "a" }, { body: "injected" }, { ticket: "different" } ]) {
    const { session, args, prompts } = setup();
    session.push(write(args.ticket, "b"));
    const request = { ...args, paths: ["a", "b"], ...bad };
    const block = tool(request);
    session.observe(block, true);
    expect(block.draft?.error).toBeTruthy();
    expect(session.permission("call", request)).toBeUndefined();
    await expect(session.call("write", request, signal)).rejects.toThrow();
    expect(prompts()).toBe(0);
  }
  writeFileSync(join(cwd, "a"), "old\n");
  const { session, prompts } = setup();
  const ticket = session.beginTurn();
  session.push(`<<<EDIT ${ticket} a>>>\nold\n<<<WITH ${ticket}>>>\nnew\n<<<END ${ticket}>>>`);
  const args = { ticket, paths: ["a"], crlf: [] };
  session.observe(tool(args, "mcp_omp_omp_edit"), true);
  await expect(session.call("edit", args, signal)).rejects.toThrow();
  expect(prompts()).toBe(0);
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("old\n");
});

test("a malformed, duplicate, denied or unresolved ACP decision cannot fall back to another prompt", async () => {
  for (const mode of ["wrong-id", "different", "missing", "duplicate", "denied", "unresolved"]) {
    const { session, args, block, prompts } = setup();
    session.observe(block, true);
    if (mode === "wrong-id") session.permission("different", args);
    if (mode === "different") session.permission("call", { ...args, crlf: ["a"] });
    if (mode === "missing") session.permission("call", undefined);
    if (mode === "denied") session.permission("call", args)!.allowed = false;
    if (mode === "unresolved") session.permission("call", args);
    if (mode === "duplicate") {
      session.permission("call", args)!.allowed = true;
      expect(session.permission("call", args)).toBeUndefined();
    }
    await expect(session.call("write", args, signal)).rejects.toThrow();
    expect(prompts()).toBe(0);
    expect(existsSync(join(cwd, "a"))).toBeFalse();
  }
});

test("no active binding survives changed MCP arguments, mixed calls, altered ACP input, or a terminal update", async () => {
  for (const mode of ["text-only", "interrupted", "concurrent", "terminal", "rename", "mutate", "flags", "kind", "after", "impostor"]) {
    const { session, args, block, prompts } = setup();
    if (mode === "interrupted") session.observe(tool({}, "read_file", "other"), true);
    if (mode === "impostor") block.name = "omp_write";
    if (mode !== "text-only") session.observe(block, true);
    if (mode === "concurrent") session.observe(tool(args, block.name, "parallel"), true);
    if (mode === "terminal") {
      block.status = "completed";
      session.observe(block, false);
      block.status = "in_progress";
    }
    if (mode === "rename") block.name = "another_tool";
    if (mode === "mutate") args.paths[0] = "b";
    if (mode === "after") session.push(write(args.ticket, "b"));
    if (mode === "flags") {
      await expect(session.call("write", { ...args, noFinalNewline: ["a"] }, signal)).rejects.toThrow(/arguments changed/i);
      expect(block.draft?.error).toMatch(/arguments changed/i);
    }
    if (mode === "kind") await expect(session.call("edit", args, signal)).rejects.toThrow();
    await expect(session.call("write", args, signal)).rejects.toThrow();
    expect(prompts()).toBe(0);
    expect(existsSync(join(cwd, "a"))).toBeFalse();
    expect(existsSync(join(cwd, "b"))).toBeFalse();
  }
});

test("the local approval is single-use, rechecks both requests and cannot outlive its turn", async () => {
  for (const mode of ["switch", "cancel", "abort", "terminal", "permission", "mcp", "acp", "deny", "approve"]) {
    const decision = Promise.withResolvers<boolean>();
    const { session, args, block, prompts } = setup(() => decision.promise);
    session.observe(block, true);
    const stop = new AbortController();
    const request = structuredClone(args);
    const result = session.call("write", request, stop.signal);
    await expect(session.call("write", request, signal)).rejects.toThrow(/already in progress/i);
    expect(prompts()).toBe(1);
    if (mode === "switch") session.beginTurn();
    if (mode === "cancel") session.cancelTurn();
    if (mode === "abort") stop.abort();
    if (mode === "terminal") { block.status = "failed"; session.observe(block, false); }
    if (mode === "permission") session.permission("call", args);
    if (mode === "mcp") request.paths[0] = "b";
    if (mode === "acp") block.rawInput = { ...args, crlf: ["a"] };
    decision.resolve(mode !== "deny");
    if (mode === "approve") await result;
    else if (mode === "switch" || mode === "cancel" || mode === "abort") await expect(result).rejects.toThrow(/cancelled/i);
    else if (mode === "deny") await expect(result).rejects.toThrow(/not approved/i);
    else await expect(result).rejects.toThrow();
    expect(existsSync(join(cwd, "a"))).toBe(mode === "approve");
    await expect(session.call("write", args, signal)).rejects.toThrow();
    expect(prompts()).toBe(1);
  }
});

test("a grant cannot commit a still-pending tool or a changed approval preview", async () => {
  for (const mode of ["pending", "preview"]) {
    const { session, args, block, prompts } = setup();
    session.observe(block, true);
    session.permission("call", args)!.allowed = true;
    if (mode === "pending") block.status = "pending";
    else block.draft = { kind: "write", live: false, files: [{ path: "a", after: "different" }] };
    await expect(session.call("write", args, signal)).rejects.toThrow();
    expect(prompts()).toBe(0);
    expect(existsSync(join(cwd, "a"))).toBeFalse();
  }
});

test.skipIf(process.platform !== "darwin")("unsupported draft volumes explain the refusal without disclosing external capabilities", async () => {
  for (const external of [false, true]) {
    const session = new DraftSession(external ? cwd : "/dev", { approve: async () => false }, () => true);
    const ticket = session.beginTurn();
    const path = external ? "/dev/missing/a" : "missing/a";
    const args = { ticket, paths: [path] };
    const block = tool(args);
    session.push(write(ticket, path));
    session.observe(block, true);
    expect(block.draft?.error).toMatch(/exclusive rename.*Do not retry via another tool\./);
    expect(session.permission("call", args)).toBeUndefined();
    const message = external ? "File changes not approved. Do not retry via another tool." : block.draft!.error;
    await expect(session.call("write", args, signal)).rejects.toThrow(new Error(message));
  }
});

test("a real rollback conflict preserves competing edits and reports recovery instructions through ACP and MCP", async () => {
  const a = join(cwd, "a"), b = join(cwd, "b");
  const { session, args } = setup(async (_, stop) => {
    const check = stop.throwIfAborted.bind(stop);
    stop.throwIfAborted = () => {
      check();
      if (existsSync(a)) {
        writeFileSync(a, "user edit");
        writeFileSync(b, "user creation");
      }
    };
    return true;
  });
  session.push(write(args.ticket, "b"));
  const batch = { ...args, paths: ["a", "b"] };
  const block = tool(batch);
  session.observe(block, true);
  const reason = "Draft rollback incomplete; inspect draft files and .omp- backups. Do not retry via another tool.";
  await expect(session.call("write", batch, signal)).rejects.toThrow(new Error(reason));
  expect(block.draft?.error).toBe(reason);
  expect(readFileSync(a, "utf8")).toBe("user edit");
  expect(readFileSync(b, "utf8")).toBe("user creation");
});

test("a conflict after approval consumes the grant even if the conflicting file disappears", async () => {
  const { session, args, block, prompts } = setup();
  session.observe(block, true);
  session.permission("call", args)!.allowed = true;
  writeFileSync(join(cwd, "a"), "external");
  await expect(session.call("write", args, signal)).rejects.toThrow();
  expect(readFileSync(join(cwd, "a"), "utf8")).toBe("external");
  expect(block.draft?.error).toBeTruthy();
  expect(block.draft?.error).not.toContain(cwd);
  rmSync(join(cwd, "a"));
  await expect(session.call("write", args, signal)).rejects.toThrow();
  expect(prompts()).toBe(0);
  expect(existsSync(join(cwd, "a"))).toBeFalse();
});

test("disabling during approval revokes the batch and approval failures never expose host paths", async () => {
  let enabled = true;
  const session = new DraftSession(cwd, { approve: async () => { enabled = false; return true; } }, () => enabled);
  const ticket = session.beginTurn();
  const request = { ticket, paths: ["a"] };
  session.push(write(ticket));
  session.observe(tool(request), true);
  await expect(session.call("write", request, signal)).rejects.toThrow();
  const bad = setup(async () => { throw new Error(`EACCES ${cwd}`); });
  bad.session.observe(bad.block, true);
  await expect(bad.session.call("write", bad.args, signal)).rejects.toThrow("not approved");
  expect(bad.block.draft?.error).not.toContain(cwd);
  expect(existsSync(join(cwd, "a"))).toBeFalse();
});

test("history replays the exact preview without preparing or authorizing a transaction", async () => {
  const { session, args, prompts } = setup();
  const block = tool({ ...args, crlf: ["a"], noFinalNewline: ["a"] });
  const text = `Progress.\n${write(args.ticket)}`;
  expect(replayDraft(block, text)).toBe("Progress.\n");
  expect(block.draft).toEqual({ kind: "write", live: false, files: [{ path: "a", after: "one", eol: "crlf", finalNewline: false }] });
  session.observe(block, true);
  await expect(session.call("write", args, signal)).rejects.toThrow();
  expect(prompts()).toBe(0);
  const change = tool(args, "mcp_omp_omp_edit");
  const edit = `<<<EDIT ${args.ticket} a>>>\nold\n<<<WITH ${args.ticket}>>>\nnew\n<<<END ${args.ticket}>>>`;
  expect(replayDraft(change, edit)).toBe("");
  expect(change.draft?.files[0]).toMatchObject({ before: "old", after: "new" });
  const bad = tool({ ...args, paths: ["b"] });
  expect(replayDraft(bad, text)).toBe(text);
  expect(bad.draft).toBeUndefined();
  expect(existsSync(join(cwd, "a"))).toBeFalse();
});
