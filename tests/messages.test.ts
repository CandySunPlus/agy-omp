import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AcpSessionUpdate } from "../src/acp/types.ts";
import { AgyOmpApp } from "../src/app.ts";
import type { AttachedImage, PastedTextChip } from "../src/editor/clipboard.ts";
import type { EditorState } from "../src/editor/state.ts";
import type { TspEvent } from "../src/tsp/types.ts";
import { buildMainRegion, type TranscriptItem, type UiSettings } from "../src/ui/transcript.ts";

function messages(items: TranscriptItem[] = []) {
  const app = new AgyOmpApp({ cwd: "/workspace", initialLanguage: "en", splash: false }) as unknown as {
    settings: UiSettings;
    items: TranscriptItem[];
    editor: EditorState;
    attachedImages: AttachedImage[];
    pastedTexts: PastedTextChip[];
    scheduleRender(): void;
    tsp: { copyToClipboard(text: string): void };
    handleTspEvent(event: TspEvent): void;
    handleSessionUpdate(session: string, update: AcpSessionUpdate): void;
    tryRunBuiltinCommand(command: string, arg: string): Promise<boolean>;
  };
  app.items = items;
  app.settings.useToasts = false;
  app.scheduleRender = () => {};
  const copied: string[] = [];
  app.tsp.copyToClipboard = (text) => copied.push(text);
  const render = () => buildMainRegion({
    agentName: "Antigravity", agentVersion: "1.6", cwd: "/workspace", locale: "en",
    modelLabel: "Test", modeLabel: "Default", effortLabel: null,
    connecting: false, connectionError: null, now: 10, settings: app.settings, items,
  }).c!;
  return { app, copied, render };
}

test("copy pickers preserve code, ignore code-like links, and do not send to the agent", async () => {
  const { app, copied } = messages([{ kind: "reply", id: "answer", at: 4, live: false,
    text: "```js\n  run('https://hidden.invalid')\n```\n\n[Documentation](https://example.org/docs)" }]);
  app.handleTspEvent({ ev: "action", act: "pick-block=answer" });
  app.handleTspEvent({ ev: "activate", id: "layer.blocks", item: "0" });
  await app.tryRunBuiltinCommand("copy", "links");
  app.handleTspEvent({ ev: "activate", id: "layer.links", item: "0" });
  expect(copied).toEqual(["  run('https://hidden.invalid')", "https://example.org/docs"]);
});

test("sent prompt keeps a recoverable paste and an image, without losing the current draft", () => {
  const paste = { n: 7, token: "[Paste #7, +2 lines]", content: "one\ntwo", lineCount: 2, charCount: 7 };
  const image: AttachedImage = {
    id: "img12", name: "test.png", path: "/workspace/test.png", blobId: "blob12",
    mimeType: "image/png", data: "YQ==", size: 1,
  };
  const text = `/skill:review @src/foo.ts ${paste.token}`;
  const { app, copied, render } = messages([
    { kind: "prompt", id: "p", at: 1, text, pastedTexts: [paste], images: [image], isSteer: true },
  ]);
  const prompt = render()[1]!;
  expect(prompt.c?.find(node => node.p?.role === "omp.user.badges")?.c?.[0]?.p?.text).toBe("Steered");
  expect(prompt.c?.find((node) => node.k === "md")?.p?.marks).toEqual(expect.arrayContaining([
    expect.objectContaining({ t: paste.token, expansion: paste.content }),
    expect.objectContaining({ t: "@src/foo.ts", href: pathToFileURL(resolve("/workspace/src/foo.ts")).href }),
    expect.objectContaining({ t: "/skill:review", s: "accent" }),
  ]));
  app.handleTspEvent({ ev: "action", act: "copy-message=p", id: prompt.id });
  expect(copied).toEqual(["/skill:review @src/foo.ts one\ntwo\n/workspace/test.png"]);
  app.editor.setText("draft");
  app.attachedImages.push(image);
  app.handleTspEvent({ ev: "action", act: "edit-message", id: "main.p.tools.edit" });
  expect(app.editor.text).toBe(`${text}\n\ndraft`);
  expect(app.attachedImages).toEqual([image]);
  expect(app.pastedTexts).toEqual([paste]);
});

test("reply actions select one answer, the surrounding turn, or just the latest final response", async () => {
  const { app, copied, render } = messages([
    { kind: "prompt", id: "p", at: 1, text: "question" },
    { kind: "reply", id: "a", at: 2, text: "progress", live: false },
    { kind: "media", id: "m", at: 3, data: { kind: "resource", name: "foo", text: "excerpt" } },
    { kind: "reply", id: "b", at: 4, text: "result", live: false },
    { kind: "prompt", id: "q", at: 5, text: "next" },
    { kind: "reply", id: "c", at: 6, text: "intermediate", live: false },
    { kind: "reply", id: "d", at: 7, text: "final", live: false, durationMs: 512 },
  ]);
  const nodes = render();
  expect(nodes.find((n) => n.id === "main.b")?.p?.actions).toMatchObject({
    hold: expect.arrayContaining([expect.objectContaining({ id: "retry-turn=p" })]),
  });
  const progress = nodes.find(n => n.id === "main.c")!;
  expect(progress.c?.map(n => n.k)).toEqual(["md"]);
  expect(progress.p?.actions).toMatchObject({
    menu: expect.arrayContaining([expect.objectContaining({ id: "retry-turn=q" }), expect.objectContaining({ id: "copy-turn=c" })]),
  });
  const footer = nodes.find(n => n.id === "main.d")?.c?.at(-1);
  expect(footer?.p?.role).toBe("omp.turn.usage");
  expect(footer?.c?.filter(n => n.k === "icon").map(n => n.p?.actions)).toEqual([{ click: "copy-answer=d" }]);
  app.handleTspEvent({ ev: "action", act: "copy-answer=a" });
  app.handleTspEvent({ ev: "action", act: "copy-turn=b" });
  await app.tryRunBuiltinCommand("copy", "");
  expect(copied[0]).toBe("progress");
  expect(copied[1]).toMatch(/^progress\n\n[^\n]*foo\nexcerpt\n\nresult$/);
  expect(copied[2]).toBe("final");
});

test("interleaved compaction summaries retain separate collapsed Markdown bodies", () => {
  const { app, render } = messages();
  for (const [compactionId, text] of [["a", "A"], ["b", "B"], ["a", "1"]] as const) {
    app.handleSessionUpdate("s", {
      sessionUpdate: "compaction_summary_chunk", compactionId, content: { type: "text", text },
    });
  }
  const summaries = render().filter((n) => n.p?.role === "omp.compaction");
  expect(summaries.map((n) => n.c?.find((child) => child.k === "md")?.p?.text)).toEqual(["A1", "B"]);
  for (const summary of summaries) expect(summary.p).toMatchObject({ collapsible: true, collapsed: true });
});
