import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureMedia, mediaText, updateToolMedia } from "../src/ui/media.ts";
import { buildMainRegion, type ToolBlock, type TranscriptItem } from "../src/ui/transcript.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const host = {
  hasKind: () => true,
  sendBlob: (_mime: string, bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex"),
};

function read(id: string): ToolBlock {
  return {
    id, name: "read_file", title: "Read", toolCallId: id, kind: "read", status: "completed",
    startedAt: 1, content: [], locations: [],
  };
}

function render(items: TranscriptItem[], cwd = "/workspace") {
  return buildMainRegion({
    agentName: "Antigravity", agentVersion: "1.6", cwd,
    modelLabel: "Test", modeLabel: "Default", effortLabel: null,
    connecting: false, connectionError: null, now: 10, items,
    settings: { diffMode: "auto", foldThinking: true, toolPreviewLines: 6, showRate: true, showUsage: true },
  }).c!.slice(1);
}

test("activity keeps read calls together and shows repeated pixels once per turn, outside the fold", () => {
  const items: TranscriptItem[] = [];
  for (const id of ["a", "b", "c", "d"]) {
    if (id === "d") items.push({ id: "p", kind: "prompt", text: "again", at: 2 });
    const data = read(id);
    updateToolMedia(data, [{ type: "content", content: { type: "image", mimeType: "image/png", data: png } }], "/workspace", host);
    items.push({ id, kind: "tool", data, at: 3 });
  }
  const nodes = render(items);
  expect(nodes[0]?.c?.map(n => n.id)).toEqual(["main.tool:a", "main.tool:b", "main.tool:c"]);
  const galleries = nodes.filter(n => n.p?.role === "omp.reads");
  expect(galleries).toHaveLength(2);
  for (const gallery of galleries) {
    expect(gallery.p).toMatchObject({ chatPart: "note", collapsible: true });
    const pictures = gallery.c![0]!.c!;
    expect(pictures).toHaveLength(1);
    const blob = host.sendBlob("image/png", Buffer.from(png, "base64"));
    expect(pictures[0]).toMatchObject({ k: "image", p: { blob, hovercard: { p: { blob } } } });
    expect(pictures[0]?.p?.actions).toBeUndefined();
  }
  expect(JSON.stringify([items, nodes])).not.toContain(png);
});

test("binary read notices resolve only completed, in-project images, even through symlinks", () => {
  const root = mkdtempSync(join(tmpdir(), "agy-media-"));
  try {
    const cwd = join(root, "repo");
    mkdirSync(cwd);
    const file = join(cwd, 'a" b.png');
    writeFileSync(file, Buffer.from(png, "base64"));
    writeFileSync(join(root, "private.png"), Buffer.from(png, "base64"));
    symlinkSync(join(root, "private.png"), join(cwd, "escape.png"));
    const tool = read("read");
    tool.status = "in_progress";
    tool.locations = [{ path: file }];
    updateToolMedia(tool, [{ type: "content", content: { type: "text", text: "Showing binary file of type image/png" } }], cwd, host);
    expect(tool.media).toBeUndefined();
    tool.status = "completed";
    updateToolMedia(tool, undefined, cwd, host);
    const nodes = render([{ kind: "tool", id: "1", data: tool, at: 1 }], cwd);
    expect(nodes[1]?.c?.[0]?.c?.[0]?.p?.text).toContain('src="./a%22%20b.png"');
    for (const path of ["../private.png", "escape.png", "https://site/image.png"]) {
      tool.locations = [{ path }];
      updateToolMedia(tool, undefined, cwd, host);
      expect(tool.media).toBeUndefined();
    }
    tool.locations = [{ path: file }];
    tool.status = "failed";
    updateToolMedia(tool, undefined, cwd, host);
    expect(tool.media).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resource text stays literal; remote links are explicit and audio is not embedded", () => {
  const text = "![tracking](https://site/image.png)";
  const uri = "https://site/image.png";
  const resources = [
    captureMedia({ type: "resource", resource: { uri: "doc:1", text } }, host)!,
    captureMedia({ type: "resource_link", uri, name: "Download", mimeType: "image/png" }, host)!,
    captureMedia({ type: "audio", mimeType: "audio/wav", data: png }, host)!,
    captureMedia({ type: "resource_link", uri: `data:image/png;base64,${png}` }, host)!,
    captureMedia({ type: "resource", resource: { uri: "doc:2", blob: png, mimeType: "image/png" } }, host)!,
  ];
  const nodes = render(resources.map((data, i) => ({ kind: "media", data, id: `${i}`, at: i })));
  expect(nodes.map(n => n.k)).toEqual(["code", "text", "text", "text", "image"]);
  expect(nodes[0]?.p?.text).toContain(text);
  expect(nodes[1]?.p?.spans).toMatchObject([{ href: uri }]);
  expect(mediaText(resources[2]!, "zh")).toContain("音频");
  expect(JSON.stringify(nodes)).not.toContain(png);
});

test("mixed tool snapshots keep non-media text and terminal labels; replacement clears stale media", () => {
  const tool = read("mixed");
  const text = { type: "content", content: { type: "text", text: "before" } } as const;
  updateToolMedia(tool, [text, { type: "terminal", terminalId: "tty1" }, {
    type: "content", content: { type: "image", data: png, mimeType: "image/png" },
  }], "/workspace", { ...host, hasKind: () => false });
  updateToolMedia(tool, undefined, "/workspace", host);
  expect(tool.content).toEqual([text]);
  expect(tool.media?.map(m => mediaText(m, "en"))).toEqual(["Terminal: tty1", "Image: image/png"]);
  expect(JSON.stringify(tool)).not.toContain(png);
  updateToolMedia(tool, [text], "/workspace", host);
  expect(tool.media).toBeUndefined();
});
