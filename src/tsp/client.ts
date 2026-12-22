import { createHash } from "node:crypto";
import { AGY_OMP_VERSION } from "../version.ts";
import { deepEqual, diffChildren } from "./differ.ts";
import { PtyInputParser } from "./parser.ts";
import type {
  KeyEvent,
  SurfaceOpenOptions,
  SurfaceRegions,
  TspBlobsReply,
  TspClientOptions,
  TspEvent,
  TspHelloReply,
  TspNode,
  TspOp,
  TspScrollBy,
} from "./types.ts";

const ESC = "\x1b";
const ST = "\x1b\\";
const DA1_QUERY = "\x1b[c";
const KITTY_PUSH = "\x1b[>1u";
const KITTY_POP = "\x1b[<u";
const BRACKETED_PASTE_ON = "\x1b[?2004h";
const BRACKETED_PASTE_OFF = "\x1b[?2004l";
const BLOB_REPLY_MS = 400;
const STALLED_ACK_MS = 5000;

export interface TspClientCallbacks {
  onKey: (key: KeyEvent) => void;
  onPaste: (text: string) => void;
  onEvent: (ev: TspEvent) => void;
  onHello?: (reply: TspHelloReply) => void;
  onError?: (ev: TspEvent) => void;
  onNoTsp?: () => void;
}

export class TspClient {
  private parser = new PtyInputParser();
  private surfaceId: string;
  private surface?: SurfaceOpenOptions;
  private coverSerial = 0;
  private parked?: {
    surface: SurfaceOpenOptions; roots: TspNode[]; seq: number;
    settled: Set<string>; evicted: Set<string>; sheets: Map<string, string | null>;
    missing?: boolean;
  };
  private suspended?: SurfaceOpenOptions;
  private reopening = false;
  private seq = 0;
  private chunkSeq = 0;
  private maxApc = 65536;
  private maxCredits = 2;
  private inFlight = 0;
  private cols = process.stdout.columns || 120;
  private dark = true;
  private reduceMotion = false;
  private visible = true;
  private hour12 = false;
  private locale: string | null = null;
  private supportedFeatures = new Set<string>();
  private supportedKinds = new Set<string>();
  private checkoutShown = false;
  private helloReceived = false;
  private surfaceOpen = false;
  private closed = false;
  private rawModeEnabled = false;
  private escTimer: ReturnType<typeof setTimeout> | null = null;
  private helloTimer: ReturnType<typeof setTimeout> | null = null;
  private blobTimer: ReturnType<typeof setTimeout> | null = null;
  private ackStallTimer: ReturnType<typeof setTimeout> | null = null;
  private stalledAckMs: number;
  private unackedFrames: Array<{ s: number; sentAt: number }> = [];
  private prevRoots: TspNode[] = [];
  private pendingRender: SurfaceRegions | null = null;
  private pendingSettleIds: ReadonlySet<string> | null = null;
  private pendingOps: TspOp[] = [];
  private pendingBlobs: Array<{ id: string; mime: string; b64: string }> = [];
  private blobStore = new Map<string, { mime: string; b64: string }>();
  private heldBlobs = new Set<string>();
  private askingBlobs = new Set<string>();
  private pendingBlobBatches: string[][] = [];
  private settledMainIds = new Set<string>();
  private evictedMainIds = new Set<string>();
  private pendingStylesheets = new Map<string, string | null>();
  private appliedStylesheets = new Map<string, string | null>();
  private callbacks: TspClientCallbacks;
  private appName: string;
  private appVer: string;
  private onDataBound: (chunk: Buffer) => void;

  constructor(
    surfaceId: string,
    callbacks: TspClientCallbacks,
    options: TspClientOptions = {},
  ) {
    this.surfaceId = surfaceId;
    this.callbacks = callbacks;
    this.appName = options.app ?? "agy";
    this.appVer = options.ver ?? AGY_OMP_VERSION;
    this.stalledAckMs = options.stalledAckMs ?? STALLED_ACK_MS;
    this.onDataBound = (chunk: Buffer) => this.handleStdin(chunk.toString("utf8"));
  }

  getSurfaceId(): string {
    return this.surfaceId;
  }

  getCols(): number {
    return this.cols;
  }

  isDark(): boolean {
    return this.dark;
  }

  isHour12(): boolean {
    return this.hour12;
  }

  getLocale(): string | null {
    return this.locale;
  }

  isReduceMotion(): boolean {
    return this.reduceMotion;
  }

  isVisible(): boolean {
    return this.visible;
  }
  hasFeature(name: string): boolean {
    return this.supportedFeatures.has(name);
  }

  getSupportedFeatures(): string[] {
    return [...this.supportedFeatures];
  }

  hasKind(kind: string): boolean {
    if (!this.helloReceived) return true;
    return this.supportedKinds.has(kind);
  }

  isCheckoutShown(): boolean {
    return this.checkoutShown;
  }

  isActive(): boolean {
    return this.surfaceOpen && !this.closed;
  }

  resetSettledState(): void {
    this.parked?.settled.clear();
    this.parked?.evicted.clear();
    this.settledMainIds.clear();
    this.evictedMainIds.clear();
  }

  /**
   * Starts raw TTY mode, performs TSP hello handshake, and opens the surface.
   * Uses optimistic start when `TERM_PROGRAM=tern` (same as `omp`) to eliminate first-paint latency.
   */
  start(openOpts: SurfaceOpenOptions, initialRegions?: SurfaceRegions): void {
    if (process.env.TERN_TSP === "0" || !process.stdin.isTTY || !process.stdout.isTTY) {
      this.callbacks.onNoTsp?.();
      return;
    }

    this.surfaceId = openOpts.id;
    this.closed = false;

    // Enter raw mode before writing hello so replies are never echoed
    process.stdin.setRawMode(true);
    process.stdin.resume();
    this.rawModeEnabled = true;
    process.stdin.on("data", this.onDataBound);

    // Enable kitty keyboard protocol + bracketed paste
    this.writeRaw(KITTY_PUSH + BRACKETED_PASTE_ON);

    // Send hello + DA1 sentinel
    this.sendMessage("q", {
      q: "hello",
      v: [1],
      app: this.appName,
      ver: this.appVer,
      features: ["edit", "undo", "send"],
    });
    this.writeRaw(DA1_QUERY);

    const optimistic =
      process.env.TERM_PROGRAM?.toLowerCase() === "tern" && !process.env.TMUX;

    if (optimistic && !openOpts.adopt) {
      this.openSurface(openOpts);
      if (initialRegions) this.render(initialRegions);
    } else {
      // Wait for hello reply before opening surface
      this.pendingOpen = { openOpts, initialRegions };
    }

    this.helloTimer = setTimeout(() => {
      if (!this.helloReceived && !this.closed) {
        if (this.surfaceOpen) {
          this.sendMessage("x", { id: this.surfaceId, keep: false });
          this.surfaceOpen = false;
        }
        this.callbacks.onNoTsp?.();
      }
    }, 1200);
  }

  private pendingOpen: {
    openOpts: SurfaceOpenOptions;
    initialRegions?: SurfaceRegions;
    initialSettleIds?: ReadonlySet<string>;
  } | null = null;

  private buildOpenPayload(opts: SurfaceOpenOptions): Record<string, unknown> {
    return {
      id: opts.id,
      mode: opts.mode ?? "inline",
      title: opts.title ?? "Antigravity",
      role: opts.role ?? "omp.session",
      ...(opts.chat !== undefined ? { chat: opts.chat } : {}),
      ...(opts.inline && this.hasFeature("inline") ? { inline: true } : {}),
      ...(opts.adopt && this.hasFeature("adopt") ? { adopt: true } : {}),
      ...(opts.font ? { font: opts.font } : {}),
      ...(opts.closable !== undefined ? { closable: opts.closable } : {}),
    };
  }

  private openSurface(opts: SurfaceOpenOptions): void {
    if (this.surfaceOpen) return;
    this.surfaceId = opts.id;
    this.surfaceOpen = true;
    this.surface = opts;
    if (opts.adopt && !this.hasFeature("adopt")) this.forgetDocument();
    this.appliedStylesheets.clear();
    this.sendMessage("o", this.buildOpenPayload(opts));
    if (this.pendingBlobs.length > 0) {
      const queued = this.pendingBlobs;
      this.pendingBlobs = [];
      this.requestOrUploadBlobs(queued.map((blob) => blob.id));
    }
    if (this.pendingStylesheets.size > 0) {
      const sheets = [...this.pendingStylesheets.entries()];
      this.pendingStylesheets.clear();
      if (!this.helloReceived || this.hasFeature("styles")) {
        for (const [name, css] of sheets) {
          this.sendStylesheetMessage(name, css);
        }
      }
    }
  }

  /**
   * Transitions atomically from the current surface (e.g. fullscreen splash) to a new surface
   * (e.g. inline session) by opening, styling, and rendering the target before closing the previous one.
   */
  transitionToSurface(
    nextOpts: SurfaceOpenOptions,
    options?: {
      stylesheet?: { name: string; css: string | null };
      regions?: SurfaceRegions;
      extraOps?: TspOp[];
      settleIds?: ReadonlySet<string>;
      keepPrevious?: boolean;
    },
  ): void {
    if (this.closed) return;

    if (!this.surfaceOpen && this.pendingOpen) {
      this.surfaceId = nextOpts.id;
      this.pendingOpen = {
        openOpts: nextOpts,
        initialRegions: options?.regions,
        initialSettleIds: options?.settleIds,
      };
      this.pendingStylesheets.clear();
      if (options?.stylesheet) {
        const cleanName = sanitizeStylesheetName(options.stylesheet.name);
        if (cleanName) {
          this.pendingStylesheets.set(cleanName, options.stylesheet.css);
        }
      }
      this.pendingOps = options?.extraOps ? [...options.extraOps] : [];
      return;
    }

    const prevId = this.surfaceOpen ? this.surfaceId : null;
    if (!this.surfaceOpen) {
      this.openSurface(nextOpts);
    } else {
      this.surfaceId = nextOpts.id;
      this.surface = nextOpts;
      this.seq = 0;
      this.resetCredits();
      this.prevRoots = [];
      this.pendingRender = null;
      this.pendingSettleIds = null;
      this.pendingOps = [];
      this.settledMainIds.clear();
      this.evictedMainIds.clear();
      this.appliedStylesheets.clear();
      this.sendMessage("o", this.buildOpenPayload(nextOpts));
    }

    if (options?.stylesheet && (!this.helloReceived || this.hasFeature("styles"))) {
      this.sendStylesheet(options.stylesheet.name, options.stylesheet.css);
    }
    if (options?.regions) {
      this.render(options.regions, options.extraOps, options.settleIds);
    } else if (options?.extraOps && options.extraOps.length > 0) {
      this.sendOps(options.extraOps);
    }
    if (prevId !== null && prevId !== nextOpts.id) {
      this.sendMessage("x", { id: prevId, keep: options?.keepPrevious ?? false });
    }
  }

  /**
   * Installs, replaces, or removes a surface-scoped CSS stylesheet (`s` verb).
   */
  sendStylesheet(name: string, css: string | null): void {
    const cleanName = sanitizeStylesheetName(name);
    if (!cleanName || this.closed) return;
    if (!this.surfaceOpen && this.pendingOpen) {
      this.pendingStylesheets.set(cleanName, css);
      return;
    }
    this.sendStylesheetMessage(cleanName, css);
  }

  private sendStylesheetMessage(name: string, css: string | null): void {
    const normalized = css && css.length > 0 ? css : null;
    if (this.appliedStylesheets.has(name) && this.appliedStylesheets.get(name) === normalized) {
      return;
    }
    this.appliedStylesheets.set(name, normalized);
    this.sendMessage("s", {
      sf: this.surfaceId,
      name,
      css: normalized,
    });
  }

  /**
   * Uploads binary data (e.g. SVG/PNG logo) as a content-addressed TSP blob (`b` verb)
   * and returns its lowercase hex SHA-256 digest. Uses `{ q: "blobs", ids }` dedup when supported.
   */
  sendBlob(mime: string, data: Buffer | Uint8Array | string): string {
    const bytes =
      typeof data === "string"
        ? Buffer.from(data, "utf8")
        : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const id = createHash("sha256")
      .update(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      .digest("hex");
    if (this.closed || this.heldBlobs.has(id) || this.askingBlobs.has(id)) return id;

    const b64 = bytes.toString("base64");
    this.blobStore.set(id, { mime, b64 });

    if (!this.surfaceOpen && this.pendingOpen) {
      if (!this.pendingBlobs.some((b) => b.id === id)) {
        this.pendingBlobs.push({ id, mime, b64 });
      }
      return id;
    }

    this.requestOrUploadBlobs([id]);
    return id;
  }

  private requestOrUploadBlobs(ids: string[]): void {
    const fresh: string[] = [];
    for (const id of ids) {
      if (this.heldBlobs.has(id) || this.askingBlobs.has(id) || !this.blobStore.has(id)) continue;
      if (!fresh.includes(id)) fresh.push(id);
    }
    if (fresh.length === 0) return;

    if (this.helloReceived && this.hasFeature("blobs")) {
      for (const id of fresh) this.askingBlobs.add(id);
      this.pendingBlobBatches.push(fresh);
      this.sendMessage("q", { q: "blobs", ids: fresh });
      if (this.blobTimer) clearTimeout(this.blobTimer);
      this.blobTimer = setTimeout(() => {
        this.blobTimer = null;
        this.flushAllAskingBlobs([]);
      }, BLOB_REPLY_MS);
      return;
    }

    for (const id of fresh) {
      this.uploadStoredBlob(id);
    }
  }

  private uploadStoredBlob(id: string): void {
    if (this.heldBlobs.has(id)) return;
    const stored = this.blobStore.get(id);
    if (!stored) return;
    this.heldBlobs.add(id);
    this.writeBlobFrames(stored.mime, stored.b64);
  }

  private answerBlobsReply(have: readonly string[]): void {
    for (const id of have) {
      if (this.askingBlobs.has(id) || this.blobStore.has(id)) {
        this.heldBlobs.add(id);
        this.askingBlobs.delete(id);
      }
    }
    const batch = this.pendingBlobBatches.shift();
    if (batch) {
      for (const id of batch) {
        this.askingBlobs.delete(id);
        if (!this.heldBlobs.has(id)) {
          this.uploadStoredBlob(id);
        }
      }
    } else {
      const remaining = [...this.askingBlobs];
      this.askingBlobs.clear();
      for (const id of remaining) {
        if (!this.heldBlobs.has(id)) {
          this.uploadStoredBlob(id);
        }
      }
    }

    const stillPending = this.pendingBlobBatches.some((b) =>
      b.some((id) => !this.heldBlobs.has(id)),
    );
    if (!stillPending) {
      this.pendingBlobBatches = [];
      this.askingBlobs.clear();
      if (this.blobTimer) {
        clearTimeout(this.blobTimer);
        this.blobTimer = null;
      }
    } else {
      if (this.blobTimer) clearTimeout(this.blobTimer);
      this.blobTimer = setTimeout(() => {
        this.blobTimer = null;
        this.flushAllAskingBlobs([]);
      }, BLOB_REPLY_MS);
    }
  }

  private flushAllAskingBlobs(have: readonly string[]): void {
    for (const id of have) {
      if (this.askingBlobs.has(id) || this.blobStore.has(id)) {
        this.heldBlobs.add(id);
      }
    }
    const remaining = [...this.askingBlobs];
    this.askingBlobs.clear();
    this.pendingBlobBatches = [];
    for (const id of remaining) {
      if (!this.heldBlobs.has(id)) {
        this.uploadStoredBlob(id);
      }
    }
  }

  private writeBlobFrames(mime: string, b64: string): void {
    const limit = Math.max(4096, this.maxApc - 96);
    if (b64.length + mime.length + 16 <= limit) {
      this.writeRaw(`${ESC}_tsp;b;mime=${mime};${b64}${ST}`);
      return;
    }
    const cid = `b${(++this.chunkSeq).toString(36)}`;
    let offset = 0;
    let first = true;
    while (offset < b64.length) {
      const slice = b64.slice(offset, offset + limit);
      offset += slice.length;
      const more = offset < b64.length;
      const params = [
        `c=${cid}`,
        ...(more ? ["m=1"] : []),
        ...(first ? [`mime=${mime}`] : []),
      ].join(";");
      first = false;
      this.writeRaw(`${ESC}_tsp;b;${params};${slice}${ST}`);
    }
  }

  /**
   * Emits Tern's native program status (OSC 7501) and progress bar (OSC 9;4)
   * so tab spinners, Agents widget, inbox notifications, and close-guards work natively.
   */
  setProgramStatus(
    state: "idle" | "working" | "done" | "blocked",
    meta?: { app?: string; model?: string; tokens?: number },
  ): void {
    if (this.closed) return;
    if (state === "working") {
      this.writeRaw(`${ESC}]9;4;3\x07`);
    } else if (state === "idle" || state === "done") {
      this.writeRaw(`${ESC}]9;4;0\x07`);
    }
    const app = sanitizeOscToken(meta?.app ?? this.appName);
    const parts = [`state=${state}`, `app=${app}`];
    if (meta?.model) {
      const cleanModel = sanitizeOscToken(meta.model);
      if (cleanModel) parts.push(`model=${cleanModel}`);
    }
    if (typeof meta?.tokens === "number" && Number.isFinite(meta.tokens) && meta.tokens >= 0) {
      parts.push(`tokens=${Math.round(meta.tokens)}`);
    }
    this.writeRaw(`${ESC}]7501;${parts.join(":")}${ST}`);
  }

  /**
   * Clears Tern's program status record (OSC 7501 `state=clear`) and progress ring (OSC 9;4;0).
   */
  clearProgramStatus(): void {
    if (this.closed) return;
    this.writeRaw(`${ESC}]9;4;0\x07${ESC}]7501;state=clear${ST}`);
  }

  /**
   * Writes an already-framed OSC escape sequence (e.g. OSC 7577 program resume report).
   */
  writeOsc(sequence: string): void {
    if (this.closed || !sequence) return;
    this.writeRaw(sequence);
  }

  /**
   * Copies text to the system clipboard via OSC 52.
   */
  copyToClipboard(text: string): void {
    if (this.closed) return;
    const b64 = Buffer.from(text, "utf8").toString("base64");
    this.writeRaw(`${ESC}]52;c;${b64}${ST}`);
  }

  setTitle(title: string): void {
    if (this.closed) return;
    // Standard OSC 0 sets pane title cleanly alongside TSP
    this.writeRaw(`${ESC}]0;${title.replace(/[\x00-\x1f\x7f]/g, "")}${ST}`);
  }

  render(regions: SurfaceRegions, extraOps?: TspOp[], settleIds?: ReadonlySet<string>): void {
    if (this.closed || !this.surfaceOpen) {
      if (this.pendingOpen) {
        this.pendingOpen.initialRegions = regions;
        this.pendingOpen.initialSettleIds = settleIds;
      }
      return;
    }

    if (extraOps && extraOps.length > 0) {
      this.pendingOps.push(...extraOps);
    }

    if (!this.hasCreditOrScheduleReset()) {
      // Fold renders while waiting for ack credits
      this.pendingRender = regions;
      this.pendingSettleIds = settleIds ?? null;
      return;
    }

    this.flushRender(regions, settleIds);
  }

  sendOps(ops: TspOp[]): void {
    if (this.closed || !this.surfaceOpen || ops.length === 0) return;
    if (!this.hasCreditOrScheduleReset()) {
      this.pendingOps.push(...ops);
      return;
    }
    this.sendFrame(ops);
  }

  focus(nodeId: string | null): void {
    this.sendOps([["focus", nodeId]]);
  }

  reveal(nodeId: string, align: "start" | "end" | "nearest" = "nearest"): void {
    this.sendOps([["reveal", nodeId, align]]);
  }

  scroll(nodeId: string, by: TspScrollBy): boolean {
    if (this.closed || !this.surfaceOpen || !this.hasFeature("scroll")) return false;
    this.sendOps([["scroll", nodeId, by]]);
    return true;
  }

  private forgetDocument(): void {
    this.prevRoots = [];
    this.settledMainIds.clear();
    this.evictedMainIds.clear();
  }

  private clearBacklog(): void {
    this.resetCredits();
    this.pendingOps = [];
    this.pendingRender = null;
    this.pendingSettleIds = null;
    this.reopening = false;
  }

  /** Park the live inline document, not just its text. Tern retains its scroll and disclosures. */
  coverInline(show: boolean): boolean {
    const surface = this.surface;
    if (!surface || !this.isActive()) return false;
    const covered = show && this.hasFeature("inline");
    if (covered === !!this.parked) return false;
    this.clearBacklog();
    if (this.parked) {
      const parked = this.parked;
      this.parked = undefined;
      this.sendMessage("x", { id: this.surfaceId, keep: false });
      this.surface = parked.surface;
      this.surfaceId = parked.surface.id;
      this.seq = parked.seq;
      this.prevRoots = parked.roots;
      this.settledMainIds = parked.settled;
      this.evictedMainIds = parked.evicted;
      this.appliedStylesheets = parked.sheets;
      if (parked.missing) this.reopen();
    } else {
      this.parked = { surface, seq: this.seq, roots: this.prevRoots, settled: this.settledMainIds,
        evicted: this.evictedMainIds, sheets: this.appliedStylesheets };
      this.surfaceId = `${surface.id}-view-${++this.coverSerial}`;
      this.surface = { ...surface, id: this.surfaceId, mode: "screen", inline: true, adopt: false };
      this.seq = 0;
      this.prevRoots = [];
      this.settledMainIds = new Set();
      this.evictedMainIds = new Set();
      this.appliedStylesheets = new Map();
      this.sendMessage("o", this.buildOpenPayload(this.surface));
      if (this.hasFeature("styles")) {
        for (const [name, css] of this.parked.sheets) if (css) this.sendStylesheetMessage(name, css);
      }
    }
    return true;
  }

  // Only the same process has a trustworthy diff baseline. A fresh --resume never adopts.
  suspend(): void {
    if (!this.isActive() || !this.surface) return;
    this.coverInline(false);
    const adopt = this.surface.mode === "inline" && this.hasFeature("adopt");
    this.suspended = { ...this.surface, adopt };
    this.close(adopt);
    this.clearBacklog();
    if (adopt) this.prevRoots = this.prevRoots.filter(root => root.id === "main");
    else this.forgetDocument();
    this.helloReceived = false;
    this.parser = new PtyInputParser();
  }

  resume(): void {
    if (!this.suspended) return;
    const opts = this.suspended;
    this.suspended = undefined;
    this.start(opts);
  }

  private reopen(): void {
    if (!this.surface) return;
    this.clearBacklog();
    this.reopening = true;
    this.forgetDocument();
    this.sendMessage("o", this.buildOpenPayload({ ...this.surface, adopt: false }));
    const sheets = this.appliedStylesheets;
    this.appliedStylesheets = new Map();
    for (const [name, css] of sheets) if (css) this.sendStylesheetMessage(name, css);
  }

  close(keep = false): void {
    if (this.closed) return;
    this.coverInline(false);
    this.closed = true;

    if (this.helloTimer) clearTimeout(this.helloTimer);
    if (this.escTimer) clearTimeout(this.escTimer);
    if (this.blobTimer) {
      clearTimeout(this.blobTimer);
      this.blobTimer = null;
    }
    this.resetCredits();

    if (this.surfaceOpen) {
      this.sendMessage("x", { id: this.surfaceId, keep });
      this.surfaceOpen = false;
    }

    this.writeRaw(BRACKETED_PASTE_OFF + KITTY_POP);

    process.stdin.off("data", this.onDataBound);
    if (this.rawModeEnabled && process.stdin.isTTY) {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // ignore during shutdown
      }
      process.stdin.pause();
      this.rawModeEnabled = false;
    }
  }

  private flushRender(regions: SurfaceRegions, settleIds?: ReadonlySet<string>): void {
    const nextRoots: TspNode[] = [];
    let nextMain: TspNode | undefined;
    if (regions.main) {
      const filteredChildren = regions.main.c
        ? regions.main.c.filter((child) => !this.evictedMainIds.has(child.id))
        : undefined;
      nextMain = {
        ...regions.main,
        id: "main",
        ...(filteredChildren !== undefined ? { c: filteredChildren } : {}),
      };
      nextRoots.push(nextMain);
    }
    if (regions.dock) nextRoots.push({ ...regions.dock, id: "dock" });
    if (regions.layer) nextRoots.push({ ...regions.layer, id: "layer" });

    // Re-describe any previously settled main block that mutated after settling (del + add).
    const preOps: TspOp[] = [];
    const nextMainById = new Map<string, TspNode>();
    for (const child of nextMain?.c ?? []) {
      nextMainById.set(child.id, child);
    }
    const mutatedSettledIds = new Set<string>();
    const prevMain = this.prevRoots.find((r) => r.id === "main");
    if (prevMain?.c) {
      for (const prevChild of prevMain.c) {
        if (!this.settledMainIds.has(prevChild.id)) continue;
        const nextChild = nextMainById.get(prevChild.id);
        if (!nextChild) {
          this.settledMainIds.delete(prevChild.id);
          continue;
        }
        if (prevChild.k !== nextChild.k || !deepEqual(prevChild, nextChild)) {
          this.settledMainIds.delete(prevChild.id);
          mutatedSettledIds.add(prevChild.id);
          preOps.push(["del", prevChild.id]);
        }
      }
    }

    const prevRootsForDiff =
      mutatedSettledIds.size > 0
        ? this.prevRoots.map((root) =>
            root.id === "main" && root.c
              ? { ...root, c: root.c.filter((child) => !mutatedSettledIds.has(child.id)) }
              : root,
          )
        : this.prevRoots;

    const ops: TspOp[] = [...preOps];
    diffChildren(this.surfaceId, prevRootsForDiff, nextRoots, ops);
    if (this.pendingOps.length > 0) {
      ops.push(...this.pendingOps);
      this.pendingOps = [];
    }

    for (const settledId of [...this.settledMainIds]) {
      if (!nextMainById.has(settledId)) {
        this.settledMainIds.delete(settledId);
      }
    }

    if (this.hasFeature("settle") && settleIds && settleIds.size > 0 && nextMain?.c) {
      for (const child of nextMain.c) {
        if (
          settleIds.has(child.id) &&
          !this.settledMainIds.has(child.id) &&
          !this.evictedMainIds.has(child.id)
        ) {
          ops.push(["settle", child.id]);
          this.settledMainIds.add(child.id);
        }
      }
    }

    this.prevRoots = nextRoots;

    if (ops.length > 0) {
      this.sendFrame(ops);
    }
  }

  private handleGoneIds(ids: string[]): void {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    for (const id of ids) {
      this.evictedMainIds.add(id);
      this.settledMainIds.delete(id);
    }
    this.prevRoots = this.prevRoots.map((root) =>
      root.id === "main" && root.c
        ? { ...root, c: root.c.filter((child) => !gone.has(child.id)) }
        : root,
    );
    if (this.pendingRender?.main?.c) {
      this.pendingRender = {
        ...this.pendingRender,
        main: {
          ...this.pendingRender.main,
          c: this.pendingRender.main.c.filter((child) => !gone.has(child.id)),
        },
      };
    }
  }

  private clearAckStallTimer(): void {
    if (this.ackStallTimer) {
      clearTimeout(this.ackStallTimer);
      this.ackStallTimer = null;
    }
  }

  private resetCredits(): void {
    this.unackedFrames = [];
    this.inFlight = 0;
    this.clearAckStallTimer();
  }

  private flushPendingIfCredit(): void {
    if (this.closed || !this.surfaceOpen || this.inFlight >= this.maxCredits) return;
    if (this.pendingRender) {
      const next = this.pendingRender;
      const nextSettle = this.pendingSettleIds ?? undefined;
      this.pendingRender = null;
      this.pendingSettleIds = null;
      this.flushRender(next, nextSettle);
    } else if (this.pendingOps.length > 0) {
      const ops = this.pendingOps;
      this.pendingOps = [];
      this.sendFrame(ops);
    }
  }

  private hasCreditOrScheduleReset(): boolean {
    if (this.inFlight < this.maxCredits) return true;
    const oldest = this.unackedFrames[0];
    if (!oldest) {
      this.inFlight = 0;
      this.clearAckStallTimer();
      return true;
    }
    const waited = Date.now() - oldest.sentAt;
    if (waited >= this.stalledAckMs) {
      this.resetCredits();
      return true;
    }
    if (!this.ackStallTimer) {
      const wait = Math.max(1, this.stalledAckMs - waited);
      this.ackStallTimer = setTimeout(() => {
        this.ackStallTimer = null;
        this.resetCredits();
        this.flushPendingIfCredit();
      }, wait);
      this.ackStallTimer.unref?.();
    }
    return false;
  }

  private sendFrame(ops: TspOp[]): void {
    this.seq += 1;
    this.unackedFrames.push({ s: this.seq, sentAt: Date.now() });
    this.inFlight = this.unackedFrames.length;
    this.sendMessage("f", {
      sf: this.surfaceId,
      s: this.seq,
      ops,
    });
  }

  private sendMessage(verb: string, payload: Record<string, unknown>): void {
    const body = JSON.stringify(payload);
    const bytes = Buffer.from(body, "utf8");
    const limit = Math.max(4096, this.maxApc - 64);

    if (bytes.length <= limit) {
      this.writeRaw(`${ESC}_tsp;${verb};${body}${ST}`);
      return;
    }

    // Chunk message per TSP transport spec: c=<id>;m=1; on all but last chunk
    const cid = `k${(++this.chunkSeq).toString(36)}`;
    let offset = 0;
    while (offset < bytes.length) {
      let end = Math.min(offset + limit, bytes.length);
      // Avoid starting next chunk with a key=value; shape (simple safety: back up if needed)
      const slice = bytes.subarray(offset, end).toString("utf8");
      const more = end < bytes.length;
      const params = more ? `c=${cid};m=1;` : `c=${cid};`;
      this.writeRaw(`${ESC}_tsp;${verb};${params}${slice}${ST}`);
      offset = end;
    }
  }

  private writeRaw(data: string): void {
    try {
      process.stdout.write(data);
    } catch {
      // ignore EPIPE during teardown
    }
  }

  private handleStdin(chunk: string): void {
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }

    const items = this.parser.feed(chunk);
    for (const item of items) {
      this.dispatch(item);
    }

    if (this.parser.hasPendingEscape()) {
      this.escTimer = setTimeout(() => {
        this.escTimer = null;
        for (const item of this.parser.flushPendingEscape()) {
          this.dispatch(item);
        }
      }, 35);
    }
  }

  private dispatch(item: ReturnType<PtyInputParser["feed"]>[number]): void {
    if (this.closed) return;

    if (item.type === "tsp-reply") {
      const payload = item.payload as Record<string, unknown>;
      if (payload.r === "blobs") {
        const blobsReply = payload as unknown as TspBlobsReply;
        this.answerBlobsReply(Array.isArray(blobsReply.have) ? blobsReply.have : []);
        return;
      }
      const reply = payload as unknown as TspHelloReply;
      if (reply.r === "hello") {
        this.helloReceived = true;
        if (this.helloTimer) {
          clearTimeout(this.helloTimer);
          this.helloTimer = null;
        }
        if (typeof reply.apc === "number" && reply.apc >= 4096) this.maxApc = reply.apc;
        if (typeof reply.credits === "number" && reply.credits >= 1) this.maxCredits = reply.credits;
        if (typeof reply.cols === "number") this.cols = reply.cols;
        if (typeof reply.dark === "boolean") this.dark = reply.dark;
        if (typeof reply.reduceMotion === "boolean") this.reduceMotion = reply.reduceMotion;
        if (typeof reply.hour12 === "boolean") this.hour12 = reply.hour12;
        if (typeof reply.locale === "string" && reply.locale.trim()) {
          this.locale = reply.locale.trim();
        }
        if (Array.isArray(reply.features)) {
          this.supportedFeatures = new Set(reply.features);
        }
        if (Array.isArray(reply.kinds)) {
          this.supportedKinds = new Set(reply.kinds);
        }
        if (this.pendingOpen) {
          const { openOpts, initialRegions, initialSettleIds } = this.pendingOpen;
          this.pendingOpen = null;
          this.openSurface(openOpts);
          if (initialRegions) {
            this.render(initialRegions, undefined, initialSettleIds);
          } else if (this.pendingOps.length > 0) {
            this.sendOps(this.pendingOps.splice(0));
          }
        }
        this.callbacks.onHello?.(reply);
      }
      return;
    }

    if (item.type === "da1") {
      if (!this.helloReceived) {
        if (this.helloTimer) {
          clearTimeout(this.helloTimer);
          this.helloTimer = null;
        }
        if (this.surfaceOpen) {
          this.sendMessage("x", { id: this.surfaceId, keep: false });
          this.surfaceOpen = false;
        }
        this.callbacks.onNoTsp?.();
      }
      return;
    }

    if (item.type === "tsp-event") {
      const ev = item.payload;
      if (ev.sf && ev.sf !== this.surfaceId) {
        // A late eviction belongs to the covered main tree, never to the reader.
        const parked = this.parked;
        if (parked && ev.sf === parked.surface.id && ev.ev === "gone" && ev.ids) {
          if (ev.ids.includes(ev.sf)) parked.missing = true;
          for (const id of ev.ids) {
            parked.settled.delete(id);
            parked.evicted.add(id);
          }
          parked.roots = parked.roots.map(root => root.id === "main" && root.c
            ? { ...root, c: root.c.filter(child => !parked.evicted.has(child.id)) } : root);
        }
        return;
      }
      if (ev.ev === "ack") {
        if (ev.s !== undefined && !this.unackedFrames.some(frame => frame.s === ev.s)) return;
        this.reopening = false;
        if (typeof ev.s === "number") {
          this.unackedFrames = this.unackedFrames.filter((f) => f.s > ev.s!);
        } else {
          this.unackedFrames.shift();
        }
        this.inFlight = this.unackedFrames.length;
        if (this.inFlight < this.maxCredits) {
          this.clearAckStallTimer();
        }
        this.flushPendingIfCredit();
        return;
      }
      if (ev.ev === "resize" && typeof ev.cols === "number") {
        this.cols = ev.cols;
      } else if (ev.ev === "theme" && typeof ev.dark === "boolean") {
        this.dark = ev.dark;
      } else if (ev.ev === "motion" && typeof ev.reduce === "boolean") {
        this.reduceMotion = ev.reduce;
      } else if (ev.ev === "locale" && typeof ev.locale === "string" && ev.locale.trim()) {
        this.locale = ev.locale.trim();
      } else if (ev.ev === "visible" && typeof ev.visible === "boolean") {
        this.visible = ev.visible;
      } else if (ev.ev === "features" && Array.isArray(ev.features)) {
        this.supportedFeatures = new Set(ev.features);
      } else if (ev.ev === "checkout" && typeof ev.shown === "boolean") {
        this.checkoutShown = ev.shown;
      } else if (ev.ev === "gone" && Array.isArray(ev.ids) && (!ev.sf || ev.sf === this.surfaceId)) {
        if (ev.ids.includes(this.surfaceId)) this.reopen();
        else this.handleGoneIds(ev.ids.filter((id): id is string => typeof id === "string"));
      } else if (ev.ev === "error") {
        if (ev.sf === this.surfaceId && ev.msg === `unknown surface ${this.surfaceId}`) {
          if (this.reopening || (ev.s !== undefined && !this.unackedFrames.some(frame => frame.s === ev.s))) return;
          this.reopen();
          this.callbacks.onEvent(ev);
          return;
        }
        this.callbacks.onError?.(ev);
      }
      this.callbacks.onEvent(ev);
      return;
    }

    if (item.type === "paste") {
      this.callbacks.onPaste(item.text);
      return;
    }

    if (item.type === "key") {
      this.callbacks.onKey(item.key);
    }
  }
}

function sanitizeOscToken(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, "-")
    .replace(/[:;\x00-\x1f\x7f]/g, "");
}

function sanitizeStylesheetName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
}
