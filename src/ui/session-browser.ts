import { ForkLinks, type Passage, publicText, readSessionHistory } from "../acp/session-history.ts";
import type { AcpListSessionsResult, AcpSessionInfo } from "../acp/types.ts";
import { fuzzyMatch } from "../editor/files.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent } from "../tsp/types.ts";
import type { ModalPickerState, PickerItemData } from "./overlays.ts";

const WINDOW = 200;
const LOOKAHEAD = 40;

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
    const stack = [{ id: root, depth: 0 }];
    while (stack.length) {
      const node = stack.pop()!;
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      tree.push({ ...this.byId.get(node.id)!, depth: node.depth });
      const children = this.children.get(node.id);
      if (children) {
        for (let i = children.length - 1; i >= 0; i--) stack.push({ id: children[i]!, depth: node.depth + 1 });
      }
    }
    return tree;
  }

  get inGraph(): boolean { return !!this.graphId; }

  private hasFamily(id: string): boolean {
    return this.children.has(id) || this.byId.has(this.parents.get(id) ?? "");
  }

  toggleGraph(): void {
    if (this.state.confirm) return;
    const id = this.state.selectedId;
    if (this.graphId) this.graphId = undefined;
    else if (id && this.hasFamily(id)) this.graphId = id;
    else return;
    this.update(true);
  }

  private update(reset = false): void {
    const state = this.state;
    const query = state.query.trim().toLowerCase();
    if (query !== this.query && !state.confirm) {
      this.query = query;
      this.graphId = undefined;
      state.selectedId = null;
      reset = true;
    }
    state.items = this.graphId ? this.graph(this.graphId) : this.query ? this.search() : this.rows;
    if (!state.selectedId || !state.items.some(it => it.id === state.selectedId)) {
      state.selectedId = state.items[0]?.id ?? null;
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
          !(key.ctrl && (key.name === "p" || key.name === "n"))) return false;
      if (!items.length) return true;
      let index = items.findIndex(item => item.id === selectedId);
      if (key.name === "home") { index = 0; this.count = WINDOW; }
      else if (key.name === "end") index = items.length - 1;
      else if (key.name === "pageup") index = Math.max(0, index - 8);
      else if (key.name === "pagedown") index = Math.min(items.length - 1, index + 8);
      else if (key.name === "up" || (key.ctrl && key.name === "p")) index = (index + items.length - 1) % items.length;
      else index = (index + 1) % items.length;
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
      ? [this.actions[0]!, { id: "family", keys: ["alt+e"], label: t(this.locale, this.graphId ? "picker.sessions.hideGraph" : "picker.sessions.showGraph") }, ...this.actions.slice(1)]
      : this.actions;
    return {
      rows: items.slice(at, at + this.count) as SessionRow[],
      window: windowed ? { at, size: items.length } : undefined,
      total: this.rows.length,
      actions,
      subtitle: this.state.subtitle ?? (this.indexing && this.query ? t(this.locale, "picker.sessions.indexing") : this.paging ? t(this.locale, "picker.sessions.loadingMore") : undefined),
    };
  }

  preview(id: string): { k: string; v: string }[] {
    const entries = this.history.get(id);
    if (!entries && this.sessions.has(id)) void this.read(id);
    const result = [];
    const parent = this.parents.get(id);
    if (parent) result.push({ k: t(this.locale, "picker.sessions.parent"), v: this.byId.get(parent)?.label ?? parent });
    if (entries?.length) {
      const hit = this.query ? entries.findIndex(p => p.text.toLowerCase().includes(this.query)) : -1;
      let start = hit < 0 ? entries.length - 1 : hit;
      while (start > 0 && entries[start]!.role !== "prompt") start--;
      const end = entries.findIndex((p, i) => i > start && p.role === "prompt");
      const reply = hit >= 0 && entries[hit]!.role === "reply" ? hit : (end < 0 ? entries.length : end) - 1;
      for (const index of start === reply ? [start] : [start, reply]) {
        const entry = entries[index]!;
        result.push({ k: t(this.locale, entry.role === "prompt" ? "picker.sessions.prompt" : "picker.sessions.reply"), v: excerpt(entry.text, this.query, 420) });
      }
    }
    return result;
  }
}
