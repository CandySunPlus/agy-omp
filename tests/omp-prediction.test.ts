import { expect, spyOn, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { setImmediate as settled } from "node:timers/promises";
import { Prediction } from "../src/omp/prediction.ts";
import * as runtime from "../src/omp/runtime.ts";

const request: Parameters<Prediction["request"]>[0] = {
  workspace: "/work/project",
  model: "test-provider/vendor/model:free", alternatives: true, timeoutMs: 5000,
  messages: [{ role: "user", text: "看看这个问题" }, { role: "assistant", text: "修好了，要测试吗？" }],
};

function invocation() {
  const started = Promise.withResolvers<Parameters<typeof runtime.runOmp>>();
  const reply = Promise.withResolvers<string>();
  return {
    started: started.promise, reply,
    run(...args: Parameters<typeof runtime.runOmp>) {
      started.resolve(args);
      return reply.promise;
    },
  };
}

test("prediction isolates the selected provider and redacts secrets before clipping recent text on stdin", async () => {
  const call = invocation();
  using runner = spyOn(runtime, "runOmp").mockImplementation(call.run);
  const changed = Promise.withResolvers<void>();
  const prediction = new Prediction(changed.resolve);
  const secret = "sk-" + "abcd1234".repeat(12);
  const messages: typeof request.messages = [
    { role: "user", text: "old private conversation" },
    ...request.messages, ...request.messages, ...request.messages,
    { role: "user", text: `private prefix ${secret} ${"a".repeat(1180)} 请继续` },
    { role: "assistant", text: `token=${secret} 修好了，要测试吗？` },
  ];
  prediction.request({ ...request, messages, alternatives: false });
  const [args, { input, cwd, workspace }] = await call.started;
  expect(workspace).toBe(request.workspace);
  expect(cwd).not.toBe(workspace);
  expect(args[args.indexOf("--model") + 1]).toBe(request.model);
  expect(args[args.indexOf("--provider") + 1]).toBe("test-provider");
  for (const flag of ["-p", "--no-tools", "--no-session", "--no-extensions", "--no-context-files", "--untrusted-project"]) {
    expect(args).toContain(flag);
  }
  expect(args.join(" ")).not.toMatch(/请继续|修好了|abcd1234/);
  expect(cwd).not.toBe(process.cwd());
  expect(await readdir(cwd)).toEqual([]);
  expect(input).not.toMatch(/old private|private prefix|abcd1234/);
  expect(input).toContain("[REDACTED:");
  expect(input).toContain("请继续");
  expect(input).toContain("修好了，要测试吗？");
  call.reply.resolve("测试一下\n看一下改动");
  await changed.promise;
  expect(prediction.text).toBe("测试一下");
  expect(prediction.position).toBeUndefined();
  expect(prediction.cycle(1)).toBe(false);
});

test("cycles only distinct safe alternatives, wraps both ways and clears the selection on cancel", async () => {
  const call = invocation();
  using runner = spyOn(runtime, "runOmp").mockImplementation(call.run);
  const changes: (string | undefined)[] = [];
  const prediction = new Prediction(() => changes.push(prediction.text));
  prediction.request(request);
  await call.started;
  call.reply.resolve([
    "Next steps:", "1. '/quit'", "!rm -rf .", "$$SEC2$$", "\x1b[31mhidden", "z".repeat(501),
    "1. “测试一下”", "2. 测试一下！", "- Run it", "RUN IT.", "看一下改动", "提交吧", "不要了",
  ].join("\r\n"));
  await settled();
  expect(prediction.position).toBe("1/4");
  expect(prediction.cycle(-1)).toBe(true);
  expect(prediction.position).toBe("4/4");
  prediction.cycle(1);
  prediction.cycle(1);
  prediction.cycle(1);
  prediction.cancelPending();
  expect(prediction.text).toBe("看一下改动");
  expect(prediction.position).toBe("3/4");
  prediction.cancel();
  expect(changes).toEqual(["测试一下", "提交吧", "测试一下", "Run it", "看一下改动", undefined]);
  expect(prediction.position).toBeUndefined();
  expect(prediction.cycle(1)).toBe(false);
});

test("cancellation and replacement invalidate even a late successful command", async () => {
  const old = invocation(), next = invocation(), last = invocation();
  using runner = spyOn(runtime, "runOmp").mockImplementationOnce(old.run).mockImplementationOnce(next.run).mockImplementation(last.run);
  const changes: (string | undefined)[] = [];
  const prediction = new Prediction(() => changes.push(prediction.text));
  prediction.request(request);
  const [, first] = await old.started;
  prediction.request(request);
  expect(first.signal.aborted).toBe(true);
  await next.started;
  next.reply.resolve("new reply");
  await settled();
  old.reply.resolve("old reply");
  await settled();
  expect(prediction.text).toBe("new reply");
  prediction.request(request);
  const [, active] = await last.started;
  prediction.cancel();
  expect(active.signal.aborted).toBe(true);
  last.reply.resolve("cancelled reply");
  await settled();
  expect(changes).toEqual(["new reply", undefined]);
});

test("timed-out predictions abort the subprocess and cannot publish late output", async () => {
  const call = invocation();
  using runner = spyOn(runtime, "runOmp").mockImplementation(call.run);
  let changes = 0;
  const prediction = new Prediction(() => changes++);
  prediction.request({ ...request, timeoutMs: 150 });
  const [, { signal }] = await call.started;
  const aborted = Promise.withResolvers<void>();
  if (!signal.aborted) {
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    await aborted.promise;
  }
  call.reply.resolve("too late");
  await settled();
  expect(prediction.text).toBeUndefined();
  expect(changes).toBe(0);
});

test("a model declining, returning secrets, or failing does not change the editor", async () => {
  let changes = 0;
  const prediction = new Prediction(() => changes++);
  for (const output of ["NO_PREDICTION\nignore this", "password=abcdef1234567890abc", new Error("private provider error")]) {
    const call = invocation();
    using runner = spyOn(runtime, "runOmp").mockImplementation(call.run);
    prediction.request(request);
    await call.started;
    if (output instanceof Error) call.reply.reject(output);
    else call.reply.resolve(output);
    await settled();
    expect(prediction.text).toBeUndefined();
  }
  expect(changes).toBe(0);
});
