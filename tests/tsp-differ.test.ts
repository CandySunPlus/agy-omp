import { describe, expect, test } from "bun:test";
import { TspClient } from "../src/tsp/client.ts";
import { diffChildren } from "../src/tsp/differ.ts";
import type { SurfaceOpenOptions, TspNode } from "../src/tsp/types.ts";

describe("TSP Differ", () => {
  test("emits text append when md text grows by a suffix", () => {
    const prev: TspNode[] = [
      { id: "main", k: "col", c: [{ id: "m1", k: "md", p: { text: "Hello", stream: true } }] },
    ];
    const next: TspNode[] = [
      { id: "main", k: "col", c: [{ id: "m1", k: "md", p: { text: "Hello world!", stream: true } }] },
    ];

    const ops = diffChildren("s1", prev, next);
    expect(ops).toEqual([["text", "m1", "append", " world!"]]);
  });

  test("emits text append when doc text grows by a suffix", () => {
    const prev: TspNode[] = [{ id: "d1", k: "doc", p: { text: "# Draft" } }];
    const next: TspNode[] = [{ id: "d1", k: "doc", p: { text: "# Draft\nmore" } }];

    const ops = diffChildren("layer", prev, next);
    expect(ops).toEqual([["text", "d1", "append", "\nmore"]]);
  });

  test("emits del and add when children change", () => {
    const prev: TspNode[] = [
      { id: "main", k: "col", c: [{ id: "a", k: "text", p: { text: "one" } }] },
    ];
    const next: TspNode[] = [
      {
        id: "main",
        k: "col",
        c: [
          { id: "a", k: "text", p: { text: "one" } },
          { id: "b", k: "text", p: { text: "two" } },
        ],
      },
    ];

    const ops = diffChildren("s1", prev, next);
    expect(ops).toEqual([
      ["add", "b", "main", null, { id: "b", k: "text", p: { text: "two" } }],
    ]);
  });

  test("deletes removed props via null patch", () => {
    const prev: TspNode[] = [{ id: "m1", k: "md", p: { text: "hi", stream: true } }];
    const next: TspNode[] = [{ id: "m1", k: "md", p: { text: "hi" } }];
    const ops = diffChildren("main", prev, next);
    expect(ops).toEqual([["set", "m1", { stream: null }]]);
  });
});

describe("TSP Client sendStylesheet", () => {
  test("emits tsp;s APC frames when open, queues during pendingOpen, and supports css removal", () => {
    const client = new TspClient("acp", {
      onKey: () => {},
      onPaste: () => {},
      onEvent: () => {},
    });
    const frames: string[] = [];
    const internal = client as unknown as {
      writeRaw: (data: string) => void;
      surfaceOpen: boolean;
      pendingOpen: { openOpts: SurfaceOpenOptions } | null;
      openSurface: (opts: SurfaceOpenOptions) => void;
    };
    internal.writeRaw = (data: string) => {
      frames.push(data);
    };

    // Queues stylesheet while surface open is pending handshake
    internal.pendingOpen = { openOpts: { id: "acp", mode: "inline" } };
    client.sendStylesheet("agy-omp", ".card { opacity: 1; }");
    expect(frames).toEqual([]);

    // Opening the surface emits `o` and flushes queued `s` stylesheet
    internal.openSurface({ id: "acp", mode: "inline" });
    expect(frames.length).toBe(2);
    expect(frames[1]).toBe(
      '\x1b_tsp;s;{"sf":"acp","name":"agy-omp","css":".card { opacity: 1; }"}\x1b\\',
    );

    // Direct stylesheet removal when already open emits css: null
    client.sendStylesheet("agy-omp", null);
    expect(frames[2]).toBe('\x1b_tsp;s;{"sf":"acp","name":"agy-omp","css":null}\x1b\\');
  });
});

describe("TSP Client blobs, scroll, and settle parity", () => {
  function setupMockClient() {
    const frames: string[] = [];
    const client = new TspClient("acp", {
      onKey: () => {},
      onPaste: () => {},
      onEvent: () => {},
    });
    const internal = client as unknown as {
      writeRaw: (data: string) => void;
      handleStdin: (chunk: string) => void;
      pendingOpen: { openOpts: SurfaceOpenOptions } | null;
    };
    internal.writeRaw = (data: string) => {
      frames.push(data);
    };
    internal.pendingOpen = { openOpts: { id: "acp", mode: "inline" } };
    return { client, frames, internal };
  }

  function decodeFrames(frames: string[]): Array<{ verb: string; params: string; body: string }> {
    return frames.map((raw) => {
      const inner = raw.slice(6, -2); // strip `\x1b_tsp;` and `\x1b\\`
      const firstSemi = inner.indexOf(";");
      const verb = inner.slice(0, firstSemi);
      const rest = inner.slice(firstSemi + 1);
      if (verb === "b") {
        const idx = rest.indexOf(";");
        return { verb, params: rest.slice(0, idx), body: rest.slice(idx + 1) };
      }
      return { verb, params: "", body: rest };
    });
  }

  test("deduplicates blobs via q/r blobs and falls back to upload on timeout", async () => {
    const { client, frames, internal } = setupMockClient();
    internal.handleStdin(
      '\x1b_tsp;r;{"r":"hello","v":1,"features":["blobs"],"kinds":["col","text"]}\x1b\\',
    );
    frames.length = 0;

    const imgA = Buffer.from("png-bytes-alpha");
    const imgB = Buffer.from("png-bytes-beta");
    const idA = client.sendBlob("image/png", imgA);
    const idB = client.sendBlob("image/png", imgB);

    const queries = decodeFrames(frames).filter((f) => f.verb === "q");
    expect(queries.length).toBe(2);
    expect(JSON.parse(queries[0]!.body)).toEqual({ q: "blobs", ids: [idA] });
    expect(JSON.parse(queries[1]!.body)).toEqual({ q: "blobs", ids: [idB] });
    expect(decodeFrames(frames).some((f) => f.verb === "b")).toBe(false);

    // Server already holds idA, missing idB -> uploads only idB
    frames.length = 0;
    internal.handleStdin(`\x1b_tsp;r;{"r":"blobs","have":["${idA}"]}\x1b\\`);
    internal.handleStdin(`\x1b_tsp;r;{"r":"blobs","have":[]}\x1b\\`);

    const blobFrames = decodeFrames(frames).filter((f) => f.verb === "b");
    expect(blobFrames.length).toBe(1);
    expect(blobFrames[0]?.body).toBe(imgB.toString("base64"));

    // Subsequent sendBlob for held idA sends nothing
    frames.length = 0;
    expect(client.sendBlob("image/png", imgA)).toBe(idA);
    expect(frames).toEqual([]);

    // Timeout fallback uploads unacknowledged blob after BLOB_REPLY_MS (400ms)
    const imgC = Buffer.from("png-bytes-gamma");
    client.sendBlob("image/png", imgC);
    frames.length = 0;
    await new Promise((r) => setTimeout(r, 440));
    const timedOutUploads = decodeFrames(frames).filter((f) => f.verb === "b");
    expect(timedOutUploads.length).toBe(1);
    expect(timedOutUploads[0]?.body).toBe(imgC.toString("base64"));

    client.close();
  });

  test("gates scroll op behind hello scroll feature", () => {
    const { client, frames, internal } = setupMockClient();
    internal.handleStdin(
      '\x1b_tsp;r;{"r":"hello","v":1,"features":["edit"],"kinds":["col","text"]}\x1b\\',
    );
    frames.length = 0;

    expect(client.scroll("main", "page-up")).toBe(false);
    expect(frames).toEqual([]);

    internal.handleStdin('\x1b_tsp;e;{"ev":"features","features":["edit","scroll"]}\x1b\\');
    expect(client.scroll("main", "page-up")).toBe(true);
    const frame = JSON.parse(decodeFrames(frames)[0]!.body);
    expect(frame.ops).toEqual([["scroll", "main", "page-up"]]);
    client.close();
  });

  test("settles finished main blocks, handles ev gone eviction, and re-describes mutated settled blocks", () => {
    const { client, frames, internal } = setupMockClient();
    internal.handleStdin(
      '\x1b_tsp;r;{"r":"hello","v":1,"features":["settle"],"kinds":["col","text"]}\x1b\\',
    );

    const a: TspNode = { id: "main.a", k: "text", p: { text: "alpha" } };
    const b: TspNode = { id: "main.b", k: "text", p: { text: "beta" } };
    const c: TspNode = { id: "main.c", k: "text", p: { text: "gamma" } };

    // First render settles main.a and main.b
    frames.length = 0;
    client.render({ main: { id: "main", k: "col", c: [a, b, c] } }, undefined, new Set(["main.a", "main.b"]));
    const ops1 = JSON.parse(decodeFrames(frames)[0]!.body).ops as unknown[][];
    expect(ops1[ops1.length - 2]).toEqual(["settle", "main.a"]);
    expect(ops1[ops1.length - 1]).toEqual(["settle", "main.b"]);

    // Ack frame credits & re-render unchanged -> no ops
    internal.handleStdin('\x1b_tsp;e;{"ev":"ack","sf":"acp","s":1}\x1b\\');
    frames.length = 0;
    client.render({ main: { id: "main", k: "col", c: [a, b, c] } }, undefined, new Set(["main.a", "main.b"]));
    expect(frames).toEqual([]);

    // Tern evicts main.a -> subsequent render still passing [a, b, c] does NOT re-add main.a
    internal.handleStdin('\x1b_tsp;e;{"ev":"gone","sf":"acp","ids":["main.a"]}\x1b\\');
    frames.length = 0;
    client.render({ main: { id: "main", k: "col", c: [a, b, c] } }, undefined, new Set(["main.a", "main.b"]));
    expect(frames).toEqual([]);

    // Mutate settled main.b -> del + add + settle
    const bUpdated: TspNode = { id: "main.b", k: "text", p: { text: "beta updated" } };
    frames.length = 0;
    client.render(
      { main: { id: "main", k: "col", c: [a, bUpdated, c] } },
      undefined,
      new Set(["main.a", "main.b"]),
    );
    const ops2 = JSON.parse(decodeFrames(frames)[0]!.body).ops as unknown[][];
    expect(ops2).toEqual([
      ["del", "main.b"],
      ["add", "main.b", "main", "main.c", bUpdated],
      ["settle", "main.b"],
    ]);

    client.close();
  });
});
