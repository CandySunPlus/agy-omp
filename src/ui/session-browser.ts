import { ForkLinks, type Passage, publicText, readSessionHistory, sharedForkPrompt } from "../acp/session-history.ts";
import type { AcpListSessionsResult, AcpSessionInfo } from "../acp/types.ts";
import { fuzzyMatch } from "../editor/files.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent, TspEvent, TspNode } from "../tsp/types.ts";
import type { ModalPickerState, PickerItemData } from "./overlays.ts";
import { type Branch, buildSessionGraph, type FamilyLayout, highlightedPreview, layoutFamily } from "./session-graph.ts";

const WINDOW = 200;
const LOOKAHEAD = 40;
let nextGraphRow = 0;

type SessionRow = PickerItemData & { depth?: number };

function excerpt(text: string, needle: string, size: number): string {
  const index = needle ? text.toLowerCase().indexOf(needle) : 0;
  const start = Math.max(0, index - 54);
  const end = Math.min(text.length, start + size);
  return (start ? "…" : "") + text.slice(start, end).replace(/\s+/g, " ") + (end < text.length ? "…" : "");
}

/** One instance per scope/open. Outstanding pages and local reads only publish to their owning picker. */
export class SessionBrowser {
  readonly sessions = new Map<string, AcpSessionInfo>();
  private readonly rows: PickerItemData[] = [];
  private readonly byId = new Map<string, PickerItemData>();
  private readonly history = new Map<string, Passage[]>();
  private readonly reads = new Map<string, Promise<void>>();
  private readonly parents = new Map<string, string>();
  private readonly children = new Map<string, string[]>();
  private indexed = 0;
  private indexing = false;
  private paging = true;
  private query = "";
  private graphId?: string;
  private family?: FamilyLayout;
  private graphHistory?: FamilyLayout;
  private revealed?: string;
  private at = 0;
  private count = WINDOW;
  private readonly actions;

  constructor(
    private readonly state: ModalPickerState,
    private readonly locale: Locale,
    private readonly active: () => boolean,
    private readonly render: () => void,
    private readonly windowed: () => boolean,
    private readonly readHistory = readSessionHistory,
  ) {
    this.actions = state.customActions ?? [];
  }

  async load(
    list: (cursor?: string) => Promise<AcpListSessionsResult>,
    row: (info: AcpSessionInfo) => PickerItemData,
    links = new ForkLinks(),
  ): Promise<void> {
    let saved: Map<string, string> | undefined;
    try {
      saved = links.read();
    } catch {
      // An inaccessible optional local database must not prevent ACP browsing.
      this.state.subtitle = t(this.locale, "picker.sessions.linkError");
    }
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      let page;
      try {
        page = await list(cursor);
      } catch {
        if (!this.active()) return;
        this.paging = false;
        this.state.loading = false;
        const error = t(this.locale, "picker.sessions.listError");
        if (this.rows.length) this.state.subtitle = error;
        else this.state.error = error;
        this.render();
        return;
      }
      if (!this.active()) return;
      for (const info of page.sessions ?? []) {
        const id = info.sessionId;
        if (!id || this.sessions.has(id)) continue;
        const session = { ...info, title: info.title && publicText(info.title) };
        this.sessions.set(id, session);
        const item = row(session);
        const parent = session.parentSessionId ?? saved?.get(id);
        if (parent && parent !== id) {
          this.parents.set(id, parent);
          const siblings = this.children.get(parent) ?? [];
          siblings.push(id);
          this.children.set(parent, siblings);
          (item.badges ??= []).push({ text: t(this.locale, "picker.sessions.fork") });
        }
        this.byId.set(id, item);
        this.rows.push(item);
      }
      cursor = page.nextCursor || undefined;
      if (cursor && seen.has(cursor)) cursor = undefined;
      if (cursor) seen.add(cursor);
      this.paging = !!cursor;
      this.state.loading = this.paging && !this.rows.length;
      this.family = undefined;
      this.update();
      this.render();
    } while (cursor && this.active());
  }

  private read(id: string): Promise<void> {
    let pending = this.reads.get(id);
    if (!pending) {
      pending = this.readHistory(id, this.active).then(entries => {
        this.reads.delete(id);
        if (this.active()) {
          this.history.set(id, entries);
          if (id === this.state.selectedId) this.render();
        }
      });
      this.reads.set(id, pending);
    }
    return pending;
  }

  private async index(): Promise<void> {
    this.indexing = true;
    let published = performance.now();
    while (this.active() && this.query && this.indexed < this.rows.length) {
      const pending = [];
      for (let i = 0; i < 4 && this.indexed < this.rows.length; i++) {
        const id = this.rows[this.indexed++]!.id;
        if (!this.history.has(id)) pending.push(this.read(id));
      }
      await Promise.all(pending);
      if (this.active() && this.query && performance.now() - published >= 100) {
        this.update();
        this.render();
        published = performance.now();
      }
    }
    this.indexing = false;
    if (this.active() && this.query) {
      this.update();
      this.render();
    }
  }

  private search(): PickerItemData[] {
    const matches = fuzzyMatch(this.rows, this.query, it => `${it.label} ${it.detail ?? ""}`, this.rows.length);
    const exact: PickerItemData[] = [];
    const fuzzy: PickerItemData[] = [];
    const titles = new Set<string>();
    for (const { item, hits } of matches) {
      if (hits.length === 1 && hits[0]![1] - hits[0]![0] === this.query.length) {
        titles.add(item.id);
        exact.push({ ...item, hits: hits.filter(([, end]) => end <= item.label.length) });
      } else fuzzy.push({ ...item, hits: hits.filter(([, end]) => end <= item.label.length) });
    }
    for (const row of this.rows) {
      if (titles.has(row.id)) continue;
      const hit = this.history.get(row.id)?.find(p => p.text.toLowerCase().includes(this.query));
      if (hit) {
        titles.add(row.id);
        exact.push({ ...row, detail: excerpt(hit.text, this.query, 150) });
      }
    }
    for (const item of fuzzy) if (!titles.has(item.id)) exact.push(item);
    return exact;
  }

  private graph(id: string): SessionRow[] {
    if (this.family) return this.state.items;
    const visited = new Set<string>();
    let root = id;
    while (!visited.has(root)) {
      visited.add(root);
      const parent = this.parents.get(root);
      if (!parent || !this.byId.has(parent)) break;
      root = parent;
    }
    visited.clear();
    const tree: SessionRow[] = [];
    const makeBranch = (id: string): Branch => ({ id, nodeId: `layer.sessions.graph.r${++nextGraphRow}`, children: [] });
    const first = makeBranch(root);
    const stack = [{ branch: first, depth: 0 }];
    while (stack.length) {
      const { branch, depth } = stack.pop()!;
      visited.add(branch.id);
      tree.push({ ...this.byId.get(branch.id)!, depth });
      const children = this.children.get(branch.id);
      if (!children) continue;
      for (const child of children) {
        if (!visited.has(child)) branch.children.push(makeBranch(child));
      }
      for (let i = branch.children.length - 1; i >= 0; i--) stack.push({ branch: branch.children[i]!, depth: depth + 1 });
      // The last child in display order continues the main lane.
      if (branch.children.length > 1) branch.children.unshift(branch.children.pop()!);
    }
    this.family = layoutFamily(first);
    return tree;
  }

  private async loadGraphHistory(family: FamilyLayout): Promise<void> {
    this.graphHistory = family;
    let pending: Promise<void>[] = [];
    for (const { branch, split } of family.rows) {
      if (split || this.history.has(branch.id)) continue;
      pending.push(this.read(branch.id));
      if (pending.length < 4) continue;
      await Promise.all(pending);
      if (!this.active() || this.family !== family) return;
      pending = [];
    }
    await Promise.all(pending);
    if (this.active() && this.family === family) this.render();
  }

  graphOverlay(supportsButtonKind?: boolean): TspNode | undefined {
    const { selectedId, currentId, confirm } = this.state;
    if (!this.graphId || !this.family || !selectedId || confirm) return;
    if (this.graphHistory !== this.family) void this.loadGraphHistory(this.family);
    const head = t(this.locale, "picker.sessions.graphTitle", { label: this.byId.get(this.graphId)!.label });
    return buildSessionGraph(this.family, selectedId, currentId, head, this.query, this.locale, supportsButtonKind, (id, split) => {
      const item = this.byId.get(id)!;
      const entries = this.history.get(id);
      if (split) {
        const shared = entries && sharedForkPrompt(entries, this.children.get(id)!.map(child => this.history.get(child)));
        return { title: shared ? excerpt(shared, this.query, 150) : `${t(this.locale, "picker.sessions.parent")} · ${item.label}`, age: "" };
      }
      const exchange = this.exchange(entries, 110);
      const detail = exchange.map(({ role, text }) => role === "reply" ? `→ ${text}` : text).join(" ");
      const age = item.facts?.when;
      return {
        title: item.label, detail: detail || item.detail,
        badge: this.parents.has(id) ? t(this.locale, "picker.sessions.fork") : undefined,
        age: typeof age === "string" ? age : "",
      };
    });
  }

  takeGraphReveal(): string | undefined {
    const row = this.family?.rows.find(row => !row.split && row.branch.id === this.state.selectedId);
    const id = this.state.confirm ? undefined : row?.branch.nodeId;
    if (this.revealed === id) return;
    this.revealed = id;
    return id;
  }

  graphEvent(ev: TspEvent): "resume" | "handled" | undefined {
    const root = "layer.sessions.graph";
    if (!this.family || this.state.confirm || ev.ev !== "action") return;
    if (ev.act === "back" && (ev.id === root || ev.id === `${root}.back`)) {
      this.toggleGraph();
      return "handled";
    }
    if (ev.act === "resume" && (ev.id === root || ev.id === `${root}.resume`)) return "resume";
    if (ev.act !== "pick-branch" && ev.act !== "resume-branch") return;
    const row = this.family.rows.find(row => !row.split && row.branch.nodeId === ev.id);
    if (!row || !this.select(row.branch.id)) return;
    return ev.act === "resume-branch" ? "resume" : "handled";
  }

  get inGraph(): boolean { return !!this.graphId; }

  private hasFamily(id: string): boolean {
    return this.children.has(id) || this.byId.has(this.parents.get(id) ?? "");
  }

  toggleGraph(): void {
    if (this.state.confirm) return;
    const id = this.state.selectedId;
    const previous = this.graphId;
    if (previous) this.graphId = undefined;
    else if (id && this.hasFamily(id)) this.graphId = id;
    else return;
    this.update(true, previous);
  }

  private update(reset = false, previous?: string): void {
    const state = this.state;
    const query = state.query.trim().toLowerCase();
    if (query !== this.query && !state.confirm) {
      this.query = query;
      this.graphId = undefined;
      state.selectedId = null;
      reset = true;
    }
    if (!this.graphId) {
      this.family = undefined;
      this.graphHistory = undefined;
      this.revealed = undefined;
    }
    state.items = this.graphId ? this.graph(this.graphId) : this.query ? this.search() : this.rows;
    if (!state.selectedId || !state.items.some(it => it.id === state.selectedId)) {
      state.selectedId = previous && state.items.some(it => it.id === previous) ? previous : state.items[0]?.id ?? null;
      reset = true;
    }
    if (reset) {
      this.count = WINDOW;
      this.at = 0;
      if (state.selectedId) this.select(state.selectedId);
    }
    if (this.query && !this.indexing && this.indexed < this.rows.length) void this.index();
  }

  syncQuery(): void {
    if (!this.state.confirm && this.state.query.trim().toLowerCase() !== this.query) this.update();
  }

  select(id: string): boolean {
    if (this.state.confirm) return false;
    const index = this.state.items.findIndex(it => it.id === id);
    if (index < 0) return false;
    this.state.selectedId = id;
    if (!this.windowed()) {
      if (index >= this.count - LOOKAHEAD) this.count = Math.max(this.count + WINDOW, index + WINDOW);
    } else if (index < this.at + LOOKAHEAD || index >= this.at + this.count - LOOKAHEAD) {
      this.range(index, index + 1);
    }
    return true;
  }

  range(from: number, to: number): void {
    if (!this.windowed() || !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || from >= this.state.items.length) return;
    const size = this.state.items.length;
    to = Math.min(size, to);
    this.count = Math.max(WINDOW, to - from);
    this.at = Math.max(0, Math.min(size - this.count, Math.floor((from + to - this.count) / 2)));
  }

  move(key: KeyEvent): boolean {
    const { items, selectedId } = this.state;
    if (key.alt && key.name === "e") this.toggleGraph();
    else if (key.name === "escape" && this.graphId) this.toggleGraph();
    else {
      if (!["home", "end", "pageup", "pagedown", "up", "down"].includes(key.name) &&
          !(key.ctrl && (key.name === "p" || key.name === "n"))) {
        return this.inGraph && (key.name === "backspace" || !!key.text && !key.ctrl && !key.alt && !key.meta && key.name !== "enter");
      }
      if (!items.length) return true;
      let index = items.findIndex(item => item.id === selectedId);
      if (key.name === "home") { index = 0; this.count = WINDOW; }
      else if (key.name === "end") index = items.length - 1;
      else if (key.name === "pageup") index = Math.max(0, index - 8);
      else if (key.name === "pagedown") index = Math.min(items.length - 1, index + 8);
      else if (key.name === "up" || (key.ctrl && key.name === "p")) index = this.inGraph ? Math.max(0, index - 1) : (index + items.length - 1) % items.length;
      else index = this.inGraph ? Math.min(items.length - 1, index + 1) : (index + 1) % items.length;
      this.select(items[index]!.id);
    }
    return true;
  }

  view() {
    this.syncQuery();
    const { items, selectedId } = this.state;
    const windowed = this.windowed();
    const at = windowed ? Math.min(this.at, Math.max(0, items.length - this.count)) : 0;
    const actions = selectedId && this.hasFamily(selectedId)
      ? [...this.actions.slice(0, 1), { id: "family", keys: ["alt+e"], label: t(this.locale, this.graphId ? "picker.sessions.hideGraph" : "picker.sessions.showGraph") }, ...this.actions.slice(1)]
      : this.actions;
    return {
      rows: items.slice(at, at + this.count) as SessionRow[],
      window: windowed ? { at, size: items.length } : undefined,
      total: this.rows.length,
      actions,
      subtitle: this.state.subtitle ?? (this.indexing && this.query ? t(this.locale, "picker.sessions.indexing") : this.paging ? t(this.locale, "picker.sessions.loadingMore") : undefined),
    };
  }

  private exchange(entries: Passage[] | undefined, size: number): Passage[] {
    const result: Passage[] = [];
    if (entries?.length) {
      const hit = this.query ? entries.findIndex(p => p.text.toLowerCase().includes(this.query)) : -1;
      let start = hit < 0 ? entries.length - 1 : hit;
      while (start > 0 && entries[start]!.role !== "prompt") start--;
      const end = entries.findIndex((p, i) => i > start && p.role === "prompt");
      const reply = hit >= 0 && entries[hit]!.role === "reply" ? hit : (end < 0 ? entries.length : end) - 1;
      for (const index of start === reply ? [start] : [start, reply]) {
        const entry = entries[index]!;
        result.push({ role: entry.role, text: excerpt(entry.text, this.query, size) });
      }
    }
    return result;
  }

  preview(id: string): { k: string; v: string }[] {
    const entries = this.history.get(id);
    if (!entries && this.sessions.has(id)) void this.read(id);
    const result = [];
    const parent = this.byId.get(this.parents.get(id) ?? "");
    if (parent) result.push({ k: t(this.locale, "picker.sessions.parent"), v: parent.label });
    for (const entry of this.exchange(entries, 420)) {
      result.push({ k: t(this.locale, entry.role === "prompt" ? "picker.sessions.prompt" : "picker.sessions.reply"), v: entry.text });
    }
    return result;
  }

  previewHighlights(id: string): TspNode[] {
    return this.query ? highlightedPreview(this.preview(id), this.query) : [];
  }
}
