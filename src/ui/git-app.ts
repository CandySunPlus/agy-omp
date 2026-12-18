import type {
  GitArea,
  GitChangedFile,
  GitFileDiff,
  GitFileKind,
  GitSnapshot,
} from "../git/client.ts";
import { type Locale, t } from "../i18n/index.ts";
import type { KeyEvent, TspEvent, TspNode } from "../tsp/types.ts";
import { buildActionButton } from "./composer.ts";
import { gitMediaBody } from "./git-media.ts";
import { buildGitReview, type GitReview } from "./git-review.ts";

export const GIT_APP_OVERLAY_ID = "layer.git";
export const GIT_VIEW_TABS_ID = "layer.git.viewTabs";
export const GIT_STYLE_TABS_ID = "layer.git.styleTabs";
export const GIT_STAGED_LIST_ID = "layer.git.list.staged";
export const GIT_UNSTAGED_LIST_ID = "layer.git.list.unstaged";
export const GIT_HEAD_LIST_ID = "layer.git.list.head";
export const GIT_SUMMARY_INPUT_ID = "layer.git.commit.summary";
export const GIT_DESC_EDITOR_ID = "layer.git.commit.desc";

export const GIT_SUMMARY_LIMIT = 72;

export type GitViewMode = "file" | "split" | "inline" | "hunks";
export type GitSidebarStyle = "path" | "tree";
export type GitFocusArea = "sidebar" | "diff" | "summary" | "description" | "staged" | "unstaged";

export interface GitAppState {
  review?: GitReview;
  snapshot: GitSnapshot;
  selectedKey: string | null;
  currentDiff: GitFileDiff | null;
  viewMode: GitViewMode;
  viewStyle: GitSidebarStyle;
  foldedSections: { staged: boolean; unstaged: boolean };
  collapsedDirs: Record<string, boolean>;
  wrap: boolean;
  ignoreWhitespace: boolean;
  hunkCursor: number;
  confirmDiscardKey: string | null;
  focusArea: GitFocusArea;
  editingField: "summary" | "description" | null;
  summary: string;
  summaryCursor: number;
  description: string;
  descriptionCursor: number;
  amend: boolean;
  showHelp: boolean;
  statusMessage?: string;
}

export interface GitAppCapabilities {
  columns?: number;
  rows?: number;
  supportsMediaKind?: boolean;
  supportsTabsKind?: boolean;
  supportsButtonKind?: boolean;
  supportsButtonsKind?: boolean;
  locale?: Locale;
}

const KIND_LETTER: Record<GitFileKind, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  untracked: "?",
  unmerged: "!",
};

const KIND_TONE: Record<GitFileKind, string | undefined> = {
  modified: "warning",
  added: "success",
  deleted: "error",
  renamed: "accent",
  copied: "accent",
  untracked: "info",
  unmerged: "error",
};

export function buildGitFileKey(area: GitArea, path: string): string {
  return `${area}:${path}`;
}

export function orderedGitFiles(snapshot: GitSnapshot): GitChangedFile[] {
  if (!snapshot.isRepo) return [];
  if (snapshot.staged.length > 0 || snapshot.unstaged.length > 0) {
    return [...snapshot.staged, ...snapshot.unstaged];
  }
  return snapshot.headCommit ? [...snapshot.headCommit.files] : [];
}

export function findSelectedGitFile(state: GitAppState): GitChangedFile | undefined {
  const all = orderedGitFiles(state.snapshot);
  if (all.length === 0) return undefined;
  if (state.selectedKey) {
    const exact = all.find((f) => buildGitFileKey(f.area, f.path) === state.selectedKey);
    if (exact) return exact;
  }
  return all[0];
}

export function createInitialGitAppState(
  snapshot: GitSnapshot,
  initialDiff: GitFileDiff | null,
  initialViewMode: GitViewMode = "split",
): GitAppState {
  const first = orderedGitFiles(snapshot)[0];
  return {
    snapshot,
    selectedKey: first ? buildGitFileKey(first.area, first.path) : null,
    currentDiff: initialDiff,
    viewMode: initialViewMode,
    viewStyle: "path",
    foldedSections: { staged: false, unstaged: false },
    collapsedDirs: {},
    wrap: true,
    ignoreWhitespace: false,
    hunkCursor: 0,
    confirmDiscardKey: null,
    focusArea: "sidebar",
    editingField: null,
    summary: "",
    summaryCursor: 0,
    description: "",
    descriptionCursor: 0,
    amend: false,
    showHelp: false,
  };
}

interface SidebarEntryDir {
  entryType: "dir";
  section: GitArea;
  dirPath: string;
  name: string;
  depth: number;
  collapsed: boolean;
}

interface SidebarEntryFile {
  entryType: "file";
  file: GitChangedFile;
  depth: number;
}

type SidebarEntry = SidebarEntryDir | SidebarEntryFile;

function buildSidebarEntries(
  files: readonly GitChangedFile[],
  style: GitSidebarStyle,
  collapsedDirs: Record<string, boolean>,
): SidebarEntry[] {
  if (style === "path") {
    return files.map((file) => ({ entryType: "file", file, depth: 0 }));
  }

  interface DirBucket {
    dirs: Map<string, DirBucket>;
    files: GitChangedFile[];
  }
  const root: DirBucket = { dirs: new Map(), files: [] };

  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    if (parts.length <= 1) {
      root.files.push(file);
      continue;
    }
    let cur = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      let child = cur.dirs.get(seg);
      if (!child) {
        child = { dirs: new Map(), files: [] };
        cur.dirs.set(seg, child);
      }
      cur = child;
    }
    cur.files.push(file);
  }

  const section = files[0]?.area ?? "unstaged";
  const out: SidebarEntry[] = [];
  const walk = (bucket: DirBucket, prefix: string, depth: number): void => {
    for (const [name, sub] of [...bucket.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const dirPath = prefix ? `${prefix}/${name}` : name;
      const collapsed = Boolean(collapsedDirs[`${section}:${dirPath}`]);
      out.push({ entryType: "dir", section, dirPath, name, depth, collapsed });
      if (!collapsed) {
        walk(sub, dirPath, depth + 1);
      }
    }
    for (const file of [...bucket.files].sort((a, b) => a.path.localeCompare(b.path))) {
      out.push({ entryType: "file", file, depth });
    }
  };
  walk(root, "", 0);
  return out;
}

/** Use the same visible order as the sidebar, not staging order or hidden tree entries. */
export function gitSidebarKey(state: GitAppState, key: KeyEvent): TspEvent | true | undefined {
  if (key.ctrl || key.meta || state.editingField || state.review?.active) return;
  const action = (act: string): TspEvent => ({ ev: "action", act });
  if (key.alt) {
    if (key.name === "up" || key.name === "down") return action(key.name === "up" ? "git-prev-hunk" : "git-next-hunk");
    return;
  }
  const k = key.text || key.name;
  if (k === "b") return action("git-toggle-ws");
  const snap = state.snapshot;
  const dirty = snap.staged.length + snap.unstaged.length > 0;
  if (key.name === "tab") return dirty ? action(key.shift ? "git-edit-description" : "git-edit-summary") : true;
  const focus = state.focusArea;
  if (dirty && (focus === "unstaged" || focus === "staged")) {
    if (key.name === "enter" || k === " " || key.name === "space") return action(`git-fold-${focus}`);
    if (key.name === "left" || key.name === "right") {
      return state.foldedSections[focus] === (key.name === "left") ? true : action(`git-fold-${focus}`);
    }
    if (k === "s") return true;
  }
  const delta = key.name === "up" || k === "k" ? -1 : key.name === "down" || k === "j" ? 1 : 0;
  if (!delta) return;
  const visible = (files: GitChangedFile[]) => state.viewStyle === "path" ? files
    : buildSidebarEntries(files, "tree", state.collapsedDirs).flatMap(entry => entry.entryType === "file" ? [entry.file] : []);
  const unstaged = dirty && !state.foldedSections.unstaged ? visible(snap.unstaged) : [];
  const staged = dirty && !state.foldedSections.staged ? visible(snap.staged) : [];
  const head = !dirty && snap.headCommit ? visible(snap.headCommit.files) : [];
  const count = dirty ? unstaged.length + staged.length + 2 : head.length;
  if (!count) return true;
  const stagedHeader = unstaged.length + 1;
  const selected = (file: GitChangedFile) => buildGitFileKey(file.area, file.path) === state.selectedKey;
  let current = -1;
  if (!dirty) current = head.findIndex(selected);
  else if (focus === "unstaged") current = 0;
  else if (focus === "staged") current = stagedHeader;
  else if (state.selectedKey?.startsWith("staged:")) {
    const index = staged.findIndex(selected);
    current = index < 0 ? stagedHeader : stagedHeader + 1 + index;
  } else current = unstaged.findIndex(selected) + 1;
  const index = current < 0 ? 0 : (current + delta + count) % count;
  const next = !dirty ? head[index]! : index === 0 ? "unstaged" : index === stagedHeader ? "staged"
    : index < stagedHeader ? unstaged[index - 1]! : staged[index - stagedHeader - 1]!;
  state.confirmDiscardKey = null;
  if (typeof next === "string") {
    state.focusArea = next;
    return true;
  }
  state.focusArea = "sidebar";
  const id = next.area === "head" ? GIT_HEAD_LIST_ID : next.area === "staged" ? GIT_STAGED_LIST_ID : GIT_UNSTAGED_LIST_ID;
  return { ev: "select", id, item: buildGitFileKey(next.area, next.path) };
}

function buildFileEntryItem(entry: SidebarEntry, tree: boolean): TspNode {
  if (entry.entryType === "dir") {
    const key = `dir:${entry.section}:${entry.dirPath}`;
    return {
      id: key,
      k: "item",
      p: {
        key,
        label: [{ t: entry.name }],
        icon: "folder",
        role: `omp.app.git.dir-d${Math.min(entry.depth, 8)}`,
        ...(entry.collapsed ? { tone: "muted" } : {}),
      },
    };
  }

  const file = entry.file;
  const key = buildGitFileKey(file.area, file.path);
  const slash = file.path.lastIndexOf("/");
  const label =
    tree || slash < 0
      ? [{ t: file.path.slice(slash + 1) }]
      : [{ s: "dim", t: file.path.slice(0, slash + 1) }, { t: file.path.slice(slash + 1) }];

  const stats: Array<{ s: string; t: string }> = [];
  if (file.additions > 0) stats.push({ s: "ins num", t: `+${file.additions}` });
  if (file.deletions > 0) {
    stats.push({ s: "del num", t: `${stats.length > 0 ? " " : ""}−${file.deletions}` });
  }

  return {
    id: key,
    k: "item",
    p: {
      key,
      label,
      ...(file.origPath ? { detail: [{ s: "dim", t: `from ${file.origPath}` }] } : {}),
      ...(stats.length > 0 ? { value: stats } : {}),
      hint: [KIND_LETTER[file.kind]],
      ...(KIND_TONE[file.kind] ? { tone: KIND_TONE[file.kind] } : {}),
      role: `omp.app.git.file-d${tree ? Math.min(entry.depth, 8) : 0}`,
      title: `${file.kind}: ${file.path}`,
    },
  };
}

function buildSidebarSection(opts: {
  state: GitAppState;
  area: "staged" | "unstaged";
  listId: string;
  files: readonly GitChangedFile[];
  locale: Locale;
  caps: GitAppCapabilities;
}): TspNode[] {
  const { state, area, listId, files, locale, caps } = opts;
  const folded = area === "staged" ? state.foldedSections.staged : state.foldedSections.unstaged;
  const foldAct = area === "staged" ? "git-fold-staged" : "git-fold-unstaged";
  const allAct = area === "staged" ? "git-unstage-all" : "git-stage-all";
  const allLabel =
    area === "staged" ? t(locale, "git.btn.unstageAll") : t(locale, "git.btn.stageAll");

  const nodes: TspNode[] = [
    {
      id: `${GIT_APP_OVERLAY_ID}.side.${area}.head`,
      k: "row",
      p: {
        key: `${area}-head`,
        role: state.focusArea === area ? "omp.app.git.sechead.on" : "omp.app.git.sechead",
        justify: "between",
        align: "center",
      },
      c: [
        {
          id: `${GIT_APP_OVERLAY_ID}.side.${area}.fold`,
          k: "row",
          p: { key: "fold", gap: "xs", align: "center", actions: { click: foldAct } },
          c: [
            {
              id: `${GIT_APP_OVERLAY_ID}.side.${area}.chev`,
              k: "icon",
              p: { key: "chev", name: folded ? "chev-r" : "chev" },
            },
            {
              id: `${GIT_APP_OVERLAY_ID}.side.${area}.title`,
              k: "text",
              p: {
                key: "title",
                text:
                  area === "staged"
                    ? t(locale, "git.section.staged")
                    : t(locale, "git.section.unstaged"),
              },
            },
            {
              id: `${GIT_APP_OVERLAY_ID}.side.${area}.count`,
              k: "text",
              p: {
                key: "count",
                role: "omp.app.git.count",
                spans: [{ s: "num", t: String(files.length) }],
              },
            },
          ],
        },
        ...(files.length > 0
          ? [
              {
                id: `${GIT_APP_OVERLAY_ID}.side.${area}.acts`,
                k: "row",
                p: { key: "acts", role: "omp.app.git.acts", gap: "xs", align: "center" },
                c: [
                  buildActionButton({
                    id: `${GIT_APP_OVERLAY_ID}.side.${area}.allBtn`,
                    key: "all",
                    label: allLabel,
                    act: allAct,
                    variant: "quiet",
                    supportsButtonKind: caps.supportsButtonKind,
                  }),
                ],
              } satisfies TspNode,
            ]
          : []),
      ],
    },
  ];

  if (!folded) {
    const entries = buildSidebarEntries(files, state.viewStyle, state.collapsedDirs);
    const tree = state.viewStyle === "tree";
    const selected = state.focusArea === "sidebar" && entries.some(
      (e) => e.entryType === "file" && buildGitFileKey(e.file.area, e.file.path) === state.selectedKey,
    )
      ? state.selectedKey
      : null;

    nodes.push({
      id: listId,
      k: "list",
      p: {
        key: area,
        role: "omp.app.git.files",
        selected,
        empty:
          area === "staged"
            ? t(locale, "git.empty.staged")
            : t(locale, "git.empty.unstaged"),
        actions: { click: "select", dblclick: "activate" },
      },
      c: entries.map((e) => buildFileEntryItem(e, tree)),
    });
  }

  return nodes;
}

interface IconButtonOptions {
  id: string;
  key: string;
  icon: string;
  act: string;
  title: string;
  aria?: string;
  on?: boolean;
  supportsButtonKind?: boolean;
}

function buildIconButton(opts: IconButtonOptions): TspNode {
  const role = opts.on ? "omp.app.ibtn.set" : "omp.app.ibtn";
  const aria = opts.aria ?? opts.title;
  const actions = { click: opts.act };
  if (opts.supportsButtonKind) {
    return {
      id: opts.id,
      k: "button",
      p: {
        key: opts.key,
        role,
        variant: "quiet",
        icon: opts.icon,
        title: opts.title,
        aria,
        actions,
        ...(opts.on ? { on: true } : {}),
      },
    };
  }
  return {
    id: opts.id,
    k: "icon",
    p: {
      key: opts.key,
      role,
      name: opts.icon,
      title: opts.title,
      aria,
      actions,
    },
  };
}

function buildDiffBody(
  state: GitAppState,
  selectedFile: GitChangedFile | undefined,
  locale: Locale,
  caps: GitAppCapabilities,
): TspNode {
  if (state.showHelp) {
    return {
      id: `${GIT_APP_OVERLAY_ID}.diff.help`,
      k: "col",
      p: { key: "help", role: "omp.app.git.help", gap: "sm", grow: 1 },
      c: [
        {
          id: `${GIT_APP_OVERLAY_ID}.diff.help.table`,
          k: "table",
          p: {
            key: "table",
            cols: [
              { id: "keys", head: t(locale, "help.col.key") },
              { id: "action", head: t(locale, "help.col.action"), grow: 1 },
            ],
            rows: [
              { id: "h0", cells: { keys: [{ s: "key", t: "↑ / ↓" }], action: [{ t: "Prev / next file" }] } },
              { id: "h1", cells: { keys: [{ s: "key", t: "space / s" }], action: [{ t: "Stage or unstage selected file" }] } },
              { id: "h2", cells: { keys: [{ s: "key", t: "[ / ]" }], action: [{ t: "Prev / next diff hunk" }] } },
              { id: "h3", cells: { keys: [{ s: "key", t: "1 2 3 4" }], action: [{ t: "Switch File / Split / Inline / Hunks" }] } },
              { id: "h4", cells: { keys: [{ s: "key", t: "w" }], action: [{ t: "Toggle line wrap" }] } },
              { id: "h5", cells: { keys: [{ s: "key", t: "r" }], action: [{ t: "Refresh repository status & diff" }] } },
              { id: "h6", cells: { keys: [{ s: "key", t: "q / esc" }], action: [{ t: "Close Git view" }] } },
              { id: "h7", cells: { keys: [{ s: "key", t: "v" }], action: [{ t: t(locale, "git.review.title") }] } },
            ],
          },
        },
      ],
    };
  }

  if (!state.snapshot.isRepo) {
    return {
      id: `${GIT_APP_OVERLAY_ID}.diff.notRepo`,
      k: "notice",
      p: {
        key: "notRepo",
        tone: "warning",
        title: t(locale, "git.notRepo"),
        ...(state.snapshot.error ? { body: state.snapshot.error } : {}),
      },
    };
  }

  const diff = state.currentDiff;
  const empty = (detail: string): TspNode => ({
    id: `${GIT_APP_OVERLAY_ID}.diff.empty`, k: "col",
    p: { key: "empty", gap: "xs", role: "omp.app.git.empty" },
    c: [
      { id: "layer.git.empty.title", k: "text", p: { spans: [{ s: "strong", t: t(locale, "git.noChanges") }] } },
      { id: "layer.git.empty.detail", k: "text", p: { spans: [{ s: "muted", t: detail }] } },
    ],
  });
  if (!selectedFile || !diff) {
    const clean = !state.snapshot.staged.length && !state.snapshot.unstaged.length;
    return empty(t(locale, clean ? "git.clean" : "git.emptyDiff"));
  }

  if (diff.isBinary || diff.previewBlocked || state.viewMode === "split" || !diff.hunks.length) {
    const media = gitMediaBody(diff, locale, caps.supportsMediaKind);
    if (media) return media;
  }

  if (diff.isBinary) {
    return {
      id: `${GIT_APP_OVERLAY_ID}.diff.binary`,
      k: "notice",
      p: {
        key: "binary",
        role: "omp.app.git.state",
        tone: "info",
        title: diff.path,
        body: t(locale, "git.binaryFile"),
      },
    };
  }

  if (state.viewMode === "file") {
    return {
      id: `${GIT_APP_OVERLAY_ID}.diff.code`,
      k: "code",
      p: {
        key: "code",
        role: "omp.app.git.diff",
        text: diff.fileContent ?? diff.unifiedText,
        lang: diff.fileContent !== undefined ? diff.lang : "diff",
        wrap: state.wrap,
      },
    };
  }

  if (state.viewMode === "hunks" && diff.hunks.length > 0) {
    return {
      id: `${GIT_APP_OVERLAY_ID}.diff.hunks`,
      k: "col",
      p: { key: "hunks", role: "omp.app.git.diff", gap: "sm", grow: 1 },
      c: diff.hunks.map((h, idx) => {
        const isCurrent = idx === state.hunkCursor;
        const canToggleHunk = selectedFile.area === "staged" || selectedFile.area === "unstaged";
        const hunkActLabel =
          selectedFile.area === "staged"
            ? t(locale, "git.btn.unstageHunk")
            : t(locale, "git.btn.stageHunk");
        return {
          id: `${GIT_APP_OVERLAY_ID}.diff.hunk:${idx}`,
          k: "col",
          p: {
            key: `hunk:${idx}`,
            role: "omp.app.git.hunk",
            gap: "xs",
            ...(isCurrent ? { tone: "accent" } : {}),
          },
          c: [
            {
              id: `${GIT_APP_OVERLAY_ID}.diff.hunk:${idx}.head`,
              k: "row",
              p: { key: "head", align: "center", justify: "between", gap: "sm" },
              c: [
                {
                  id: `${GIT_APP_OVERLAY_ID}.diff.hunk:${idx}.title`,
                  k: "text",
                  p: {
                    key: "title",
                    grow: 1,
                    truncate: "end",
                    spans: [{ s: isCurrent ? "accent mono" : "muted mono", t: h.header }],
                  },
                },
                ...(canToggleHunk
                  ? [
                      buildActionButton({
                        id: `${GIT_APP_OVERLAY_ID}.diff.hunk:${idx}.toggle`,
                        key: `toggle-${idx}`,
                        label: hunkActLabel,
                        act: `git-hunk-toggle:${idx}`,
                        variant: isCurrent ? "primary" : "default",
                        ...(isCurrent ? { tone: "accent" } : {}),
                        supportsButtonKind: caps.supportsButtonKind,
                      }),
                    ]
                  : []),
              ],
            },
            {
              id: `${GIT_APP_OVERLAY_ID}.diff.hunk:${idx}.diff`,
              k: "diff",
              p: {
                key: "diff",
                path: diff.path,
                lang: diff.lang,
                mode: "unified",
                wrap: state.wrap,
                hunks: [
                  {
                    oldStart: h.oldStart,
                    newStart: h.newStart,
                    lines: h.lines,
                  },
                ],
              },
            },
          ],
        };
      }),
    };
  }

  if (!diff.hunks.length) return empty(diff.unifiedText || selectedFile.path);

  return {
    id: `${GIT_APP_OVERLAY_ID}.diff.view`,
    k: "diff",
    p: {
      key: "diff",
      role: "omp.app.git.diff",
      path: diff.path,
      lang: diff.lang,
      mode: state.viewMode === "split" ? "split" : "unified",
      wrap: state.wrap,
      hunks: diff.hunks.map((h) => ({
        oldStart: h.oldStart,
        newStart: h.newStart,
        lines: h.lines,
      })),
    },
  };
}

/**
 * Builds the `/git` full-screen overlay matching OMP's `apps/git` layout:
 * top toolbar with view mode tabs & hunk/stage actions, diff pane, and sidebar with
 * Staged/Unstaged file sections + Commit form (or HEAD commit inspector when clean).
 */
export function buildGitAppOverlay(
  state: GitAppState,
  caps: GitAppCapabilities = {},
): TspNode {
  const locale = caps.locale ?? "en";
  if (state.review?.active) return buildGitReview(state, state.review, locale, caps);
  const snap = state.snapshot;
  const selectedFile = findSelectedGitFile(state);
  const diff = state.currentDiff;
  const narrow = caps.columns !== undefined && caps.columns < 100;

  const canStage = selectedFile?.area === "unstaged";
  const canUnstage = selectedFile?.area === "staged";
  const canDiscard = selectedFile?.area === "unstaged";
  const isDiscardArmed =
    selectedFile !== undefined &&
    state.confirmDiscardKey === buildGitFileKey(selectedFile.area, selectedFile.path);

  const viewModeItems = [
    { id: "file", label: t(locale, "git.tab.file") },
    { id: "split", label: t(locale, "git.tab.split") },
    { id: "inline", label: t(locale, "git.tab.inline") },
    { id: "hunks", label: t(locale, "git.tab.hunks") },
  ];

  const viewSwitcherNode: TspNode = caps.supportsTabsKind !== false
    ? {
        id: GIT_VIEW_TABS_ID,
        k: "tabs",
        p: {
          key: "view",
          role: "omp.app.seg",
          variant: "segmented",
          size: "sm",
          active: state.viewMode,
          items: viewModeItems,
        },
      }
    : {
        id: GIT_VIEW_TABS_ID,
        k: "row",
        p: { key: "view", gap: "xs" },
        c: viewModeItems.map((vm) =>
          buildActionButton({
            id: `${GIT_VIEW_TABS_ID}.${vm.id}`,
            key: vm.id,
            label: vm.label,
            act: `git-view:${vm.id}`,
            variant: state.viewMode === vm.id ? "primary" : "quiet",
            ...(state.viewMode === vm.id ? { tone: "accent" } : {}),
            supportsButtonKind: caps.supportsButtonKind,
          }),
        ),
      };

  const toolButtons: TspNode[] = [];
  if (selectedFile || state.review?.notes.length) toolButtons.push(buildActionButton({
    id: "layer.git.bar.review", key: "review", label: t(locale, "git.review.title"),
    act: "git-review", variant: "quiet", title: `${t(locale, "git.review.title")}  v`,
    supportsButtonKind: caps.supportsButtonKind,
  }));
  if (diff && diff.hunks.length > 0) {
    toolButtons.push({
      id: `${GIT_APP_OVERLAY_ID}.bar.hunkNav`,
      k: "row",
      p: { key: "hunkNav", gap: "none", align: "center" },
      c: [
        buildIconButton({
          id: `${GIT_APP_OVERLAY_ID}.bar.prevHunk`,
          key: "prev-hunk",
          icon: "chev-up",
          act: "git-prev-hunk",
          title: t(locale, "git.tip.prevHunk"),
          supportsButtonKind: caps.supportsButtonKind,
        }),
        buildIconButton({
          id: `${GIT_APP_OVERLAY_ID}.bar.nextHunk`,
          key: "next-hunk",
          icon: "chev",
          act: "git-next-hunk",
          title: t(locale, "git.tip.nextHunk"),
          supportsButtonKind: caps.supportsButtonKind,
        }),
      ],
    });
  }
  toolButtons.push(viewSwitcherNode);
  if (!narrow) toolButtons.push(
    buildIconButton({
      id: `${GIT_APP_OVERLAY_ID}.bar.ws`,
      key: "whitespace",
      icon: "type",
      act: "git-toggle-ws",
      title: t(locale, "git.tip.ws"),
      on: state.ignoreWhitespace,
      supportsButtonKind: caps.supportsButtonKind,
    }),
    buildIconButton({
      id: `${GIT_APP_OVERLAY_ID}.bar.wrap`,
      key: "wrap",
      icon: "corner-down-right",
      act: "git-toggle-wrap",
      title: t(locale, "git.tip.wrap"),
      on: state.wrap,
      supportsButtonKind: caps.supportsButtonKind,
    }),
  );
  if (canStage || canUnstage) {
    toolButtons.push(
      buildActionButton({
        id: `${GIT_APP_OVERLAY_ID}.bar.stage`,
        key: "stage",
        label: canUnstage ? t(locale, "git.btn.unstage") : t(locale, "git.btn.stage"),
        act: "git-toggle-stage-file",
        variant: "default",
        supportsButtonKind: caps.supportsButtonKind,
      }),
    );
  }
  if (canDiscard) {
    toolButtons.push(
      buildActionButton({
        id: `${GIT_APP_OVERLAY_ID}.bar.discard`,
        key: "discard",
        label: isDiscardArmed
          ? t(locale, "git.btn.discardConfirm")
          : t(locale, "git.btn.discard"),
        act: "git-discard-file",
        variant: isDiscardArmed ? "danger" : "quiet",
        ...(isDiscardArmed ? { tone: "error" } : {}),
        supportsButtonKind: caps.supportsButtonKind,
      }),
    );
  }
  toolButtons.push(
    buildIconButton({
      id: `${GIT_APP_OVERLAY_ID}.bar.refresh`,
      key: "refresh",
      icon: "refresh",
      act: "git-refresh",
      title: `${t(locale, "common.refresh")} (r)`,
      supportsButtonKind: caps.supportsButtonKind,
    }),
    buildIconButton({
      id: `${GIT_APP_OVERLAY_ID}.bar.help`,
      key: "help",
      icon: "keyboard",
      act: "git-toggle-help",
      title: `${t(locale, "git.help.title")} (?)`,
      on: state.showHelp,
      supportsButtonKind: caps.supportsButtonKind,
    }),
    buildIconButton({
      id: `${GIT_APP_OVERLAY_ID}.bar.close`,
      key: "close",
      icon: "x",
      act: "git-close",
      title: `${t(locale, "common.close")} (Esc)`,
      supportsButtonKind: caps.supportsButtonKind,
    }),
  );

  const whereChildren: TspNode[] = selectedFile
    ? [
        {
          id: `${GIT_APP_OVERLAY_ID}.bar.path`,
          k: "text",
          p: {
            key: "path",
            role: "omp.app.git.path",
            shrink: 1,
            truncate: "start",
            spans: (() => {
              const slash = selectedFile.path.lastIndexOf("/");
              return slash >= 0
                ? [
                    { s: "dim", t: selectedFile.path.slice(0, slash + 1) },
                    { s: "strong", t: selectedFile.path.slice(slash + 1) },
                  ]
                : [{ s: "strong", t: selectedFile.path }];
            })(),
            title: selectedFile.origPath
              ? `${selectedFile.origPath} → ${selectedFile.path}`
              : selectedFile.path,
          },
        },
        ...(diff && !diff.isBinary && !diff.previewBlocked
          ? [
              {
                id: `${GIT_APP_OVERLAY_ID}.bar.stat`,
                k: "text",
                p: {
                  key: "stat",
                  role: "omp.app.git.stat",
                  shrink: 0,
                  spans: [{ s: "ins num", t: `+${diff.additions}` }, { t: " " }, { s: "del num", t: `−${diff.deletions}` }],
                },
              } satisfies TspNode,
            ]
          : []),
        {
          id: `${GIT_APP_OVERLAY_ID}.bar.area`,
          k: "badge",
          p: {
            key: "area",
            text:
              selectedFile.area === "staged"
                ? t(locale, "git.section.staged")
                : selectedFile.area === "head"
                  ? snap.headCommit?.shortHash ?? "HEAD"
                  : t(locale, selectedFile.kind === "untracked" ? "git.untracked" : "git.section.unstaged"),
            tone: selectedFile.area === "staged" ? "success" : selectedFile.area === "head" ? "accent" : "warning",
          },
        },
      ]
    : [
        {
          id: `${GIT_APP_OVERLAY_ID}.bar.path`,
          k: "text",
          p: {
            key: "path",
            role: "omp.app.git.path",
            shrink: 1,
            truncate: "middle",
            spans: [{ s: "muted", t: snap.branch || snap.root }],
          },
        },
      ];

  const toolbar: TspNode = {
    id: `${GIT_APP_OVERLAY_ID}.bar`,
    k: "row",
    p: { key: "bar", role: "omp.app.git.bar", align: "center", justify: "between", gap: "sm" },
    c: [
      {
        id: `${GIT_APP_OVERLAY_ID}.bar.where`,
        k: "row",
        p: { key: "where", role: "omp.app.git.where", align: "center", gap: "sm", grow: 1, shrink: 1 },
        c: whereChildren,
      },
      {
        id: `${GIT_APP_OVERLAY_ID}.bar.tools`,
        k: "row",
        p: { key: "tools", role: "omp.app.git.tools", align: "center", gap: "xs", shrink: 0 },
        c: toolButtons,
      },
    ],
  };

  const styleItems = [
    { id: "path", label: t(locale, "git.style.path") },
    { id: "tree", label: t(locale, "git.style.tree") },
  ];
  const styleToggle: TspNode = caps.supportsTabsKind !== false
    ? {
        id: GIT_STYLE_TABS_ID,
        k: "tabs",
        p: {
          key: "style",
          role: "omp.app.seg",
          variant: "segmented",
          size: "sm",
          active: state.viewStyle,
          items: styleItems,
        },
      }
    : {
        id: GIT_STYLE_TABS_ID,
        k: "row",
        p: { key: "style", gap: "xs" },
        c: styleItems.map((si) =>
          buildActionButton({
            id: `${GIT_STYLE_TABS_ID}.${si.id}`,
            key: si.id,
            label: si.label,
            act: `git-style:${si.id}`,
            variant: state.viewStyle === si.id ? "primary" : "quiet",
            supportsButtonKind: caps.supportsButtonKind,
          }),
        ),
      };

  const sidebarChildren: TspNode[] = [];
  const totalChanges = snap.staged.length + snap.unstaged.length;
  const isCleanTree = snap.isRepo && totalChanges === 0;

  if (isCleanTree && snap.headCommit) {
    const hc = snap.headCommit;
    const initials = hc.author.trim().split(/\s+/, 2).map(word => Array.from(word)[0]?.toUpperCase()).join("");
    const facts: { k: string; v: string | { s: string; t: string }[] }[] = [];
    const date = hc.authorDate ? new Date(hc.authorDate) : undefined;
    const authored = date && !Number.isNaN(date.getTime()) ? date.toLocaleString(locale) : hc.relativeTime;
    if (authored) facts.push({ k: t(locale, "git.authored"), v: authored });
    if (hc.parents?.length) facts.push({
      k: t(locale, hc.parents.length === 1 ? "git.parent" : "git.parents"),
      v: [{ s: "mono accent", t: hc.parents.map(hash => hash.slice(0, 8)).join(" ") }],
    });
    let additions = 0, deletions = 0;
    for (const file of hc.files) { additions += file.additions; deletions += file.deletions; }
    const headSelected = hc.files.some(
      (f) => buildGitFileKey(f.area, f.path) === state.selectedKey,
    )
      ? state.selectedKey
      : null;
    const entries = buildSidebarEntries(hc.files, state.viewStyle, state.collapsedDirs);
    const tree = state.viewStyle === "tree";

    sidebarChildren.push(
      {
        id: `${GIT_APP_OVERLAY_ID}.side.headInfo`,
        k: "col",
        p: { key: "headInfo", role: "omp.app.git.commit-info", gap: "sm" },
        c: [
          {
            id: `${GIT_APP_OVERLAY_ID}.side.headInfo.subject`,
            k: "text",
            p: {
              key: "subject",
              role: "omp.app.git.subject",
              wrap: "word",
              spans: [{ s: "strong", t: hc.subject }],
            },
          },
          ...(hc.body?.trim() ? [{
            id: "layer.git.side.message", k: "text",
            p: { text: hc.body.trim(), wrap: "word", lines: 8, role: "omp.app.git.message" },
          }] : []),
          {
            id: "layer.git.side.author", k: "row", p: { role: "omp.app.git.author", gap: "sm", align: "center" },
            c: [
              { id: "layer.git.side.avatar", k: "text", p: { text: initials || "?", role: "omp.app.git.avatar", title: hc.authorEmail } },
              { id: "layer.git.side.identity", k: "col", p: { gap: "none", shrink: 1 }, c: [
                { id: "layer.git.side.name", k: "text", p: { spans: [{ s: "strong", t: hc.author }], truncate: "end" } },
                ...(hc.authorEmail ? [{ id: "layer.git.side.email", k: "text", p: {
                  spans: [{ s: "dim", t: hc.authorEmail }], truncate: "end",
                } }] : []),
              ] },
            ],
          },
          ...(facts.length ? [{ id: "layer.git.side.facts", k: "kv", p: { items: facts, layout: "grid" } }] : []),
        ],
      },
      {
        id: `${GIT_APP_OVERLAY_ID}.side.headBar`,
        k: "row",
        p: { key: "headBar", role: "omp.app.git.head", justify: "between", align: "center" },
        c: [
          {
            id: `${GIT_APP_OVERLAY_ID}.side.headBar.count`,
            k: "text",
            p: {
              key: "count",
              spans: [
                {
                  s: "strong",
                  t: t(locale, "git.head.files", { count: hc.files.length, sha: hc.shortHash }),
                },
                { s: "ins num", t: `  +${additions}` },
                { s: "del num", t: ` −${deletions}` },
              ],
            },
          },
          styleToggle,
        ],
      },
      {
        id: GIT_HEAD_LIST_ID,
        k: "list",
        p: {
          key: "commit-files",
          role: "omp.app.git.files",
          selected: headSelected,
          actions: { click: "select", dblclick: "activate" },
        },
        c: entries.map((e) => buildFileEntryItem(e, tree)),
      },
    );
  } else if (isCleanTree) {
    sidebarChildren.push({ id: "layer.git.side.empty", k: "text", p: {
      role: "omp.app.git.empty", spans: [{ s: "muted", t: t(locale, "git.noCommits") }],
    } });
  } else if (snap.isRepo) {
    sidebarChildren.push(
      {
        id: `${GIT_APP_OVERLAY_ID}.side.head`,
        k: "row",
        p: { key: "head", role: "omp.app.git.head", justify: "between", align: "center" },
        c: [
          {
            id: `${GIT_APP_OVERLAY_ID}.side.title`,
            k: "row",
            p: { key: "title", role: "omp.app.git.title", gap: "xs", align: "center" },
            c: [
              {
                id: `${GIT_APP_OVERLAY_ID}.side.title.n`,
                k: "text",
                p: { key: "n", spans: [{ s: "strong", t: `${totalChanges}` }] },
              },
              ...(snap.branch
                ? [
                    {
                      id: `${GIT_APP_OVERLAY_ID}.side.title.br`,
                      k: "text",
                      p: {
                        key: "branch",
                        role: "omp.app.git.branch",
                        truncate: "middle",
                        spans: [{ s: "mono muted", t: snap.branch }],
                      },
                    } satisfies TspNode,
                  ]
                : []),
            ],
          },
          styleToggle,
        ],
      },
      {
        id: `${GIT_APP_OVERLAY_ID}.side.changes`,
        k: "col",
        p: { key: "changes", role: "omp.app.git.changes", gap: "sm" },
        c: [
          ...buildSidebarSection({
            state,
            area: "unstaged",
            listId: GIT_UNSTAGED_LIST_ID,
            files: snap.unstaged,
            locale,
            caps,
          }),
          ...buildSidebarSection({
            state,
            area: "staged",
            listId: GIT_STAGED_LIST_ID,
            files: snap.staged,
            locale,
            caps,
          }),
        ],
      },
    );

    const remaining = GIT_SUMMARY_LIMIT - state.summary.length;
    const summaryField: TspNode =
      state.editingField === "summary"
        ? {
            id: `${GIT_APP_OVERLAY_ID}.commit.summaryRow`,
            k: "row",
            p: { key: "summary", role: "omp.app.git.summary.on", gap: "sm", align: "center" },
            c: [
              {
                id: GIT_SUMMARY_INPUT_ID,
                k: "input",
                p: {
                  key: "input",
                  text: state.summary,
                  cursor: state.summaryCursor,
                  sendable: false,
                  placeholder: t(locale, "git.commit.summary"),
                  grow: 1,
                },
              },
              {
                id: `${GIT_APP_OVERLAY_ID}.commit.summaryCount`,
                k: "text",
                p: {
                  key: "count",
                  role: "omp.app.git.count",
                  spans: [{ s: remaining < 0 ? "warning num" : "num", t: String(remaining) }],
                },
              },
            ],
          }
        : {
            id: GIT_SUMMARY_INPUT_ID,
            k: "text",
            p: {
              key: "summary",
              role: state.focusArea === "summary" ? "omp.app.git.summary.on" : "omp.app.git.summary",
              truncate: "end",
              ...(state.summary
                ? { text: state.summary }
                : { spans: [{ s: "dim", t: t(locale, "git.commit.summary") }] }),
              actions: { click: "git-edit-summary" },
            },
          };

    const descPreview =
      state.description.split("\n", 1)[0]! + (state.description.includes("\n") ? " …" : "");
    const descField: TspNode =
      state.editingField === "description"
        ? {
            id: GIT_DESC_EDITOR_ID,
            k: "editor",
            p: {
              key: "body",
              role: "omp.app.git.body.on",
              text: state.description,
              cursor: state.descriptionCursor,
              sendable: false,
              placeholder: t(locale, "git.commit.description"),
              maxLines: 5,
            },
          }
        : {
            id: GIT_DESC_EDITOR_ID,
            k: "text",
            p: {
              key: "body",
              role: state.focusArea === "description" ? "omp.app.git.body.on" : "omp.app.git.body",
              truncate: "end",
              ...(descPreview
                ? { text: descPreview }
                : { spans: [{ s: "dim", t: t(locale, "git.commit.description") }] }),
              actions: { click: "git-edit-description" },
            },
          };

    const commitLabel =
      snap.staged.length > 0
        ? t(locale, "git.btn.commit")
        : t(locale, "git.btn.stageAndCommit");
    const canCommit =
      snap.isRepo &&
      (snap.staged.length > 0 || snap.unstaged.length > 0 || state.amend) &&
      (state.summary.trim().length > 0 || state.amend);

    sidebarChildren.push({
      id: `${GIT_APP_OVERLAY_ID}.commit`,
      k: "col",
      p: { key: "commit", role: "omp.app.git.commit", gap: "sm" },
      c: [
        summaryField,
        descField,
        {
          id: `${GIT_APP_OVERLAY_ID}.commit.foot`,
          k: "row",
          p: { key: "foot", role: "omp.app.git.foot", justify: "between", align: "center" },
          c: [
            {
              id: `${GIT_APP_OVERLAY_ID}.commit.amend`,
              k: "row",
              p: {
                key: "amend",
                role: state.amend ? "omp.app.git.toggle.set" : "omp.app.git.toggle",
                gap: "xs",
                align: "center",
                actions: { click: "git-toggle-amend" },
              },
              c: [
                {
                  id: `${GIT_APP_OVERLAY_ID}.commit.amend.ic`,
                  k: "icon",
                  p: { key: "ic", name: state.amend ? "check" : "commit" },
                },
                {
                  id: `${GIT_APP_OVERLAY_ID}.commit.amend.t`,
                  k: "text",
                  p: { key: "t", text: t(locale, "git.commit.amend") },
                },
              ],
            },
            buildActionButton({
              id: `${GIT_APP_OVERLAY_ID}.commit.submit`,
              key: "commitBtn",
              label: commitLabel,
              act: "git-commit",
              variant: canCommit ? "primary" : "default",
              ...(canCommit ? { tone: "accent" } : {}),
              supportsButtonKind: caps.supportsButtonKind,
            }),
          ],
        },
      ],
    });
  }

  const mainChildren: TspNode[] = [toolbar];
  if (state.statusMessage) {
    mainChildren.push({
      id: `${GIT_APP_OVERLAY_ID}.status`,
      k: "text",
      p: {
        key: "status",
        role: "omp.app.status",
        truncate: "end",
        spans: [{ s: "muted", t: state.statusMessage }],
      },
    });
  }
  mainChildren.push(buildDiffBody(state, selectedFile, locale, caps));

  const appNode: TspNode = {
    id: `${GIT_APP_OVERLAY_ID}.app`,
    k: narrow ? "col" : "row",
    p: { key: "app", role: narrow ? "omp.app.git-narrow" : "omp.app.git" },
    c: [
      {
        id: `${GIT_APP_OVERLAY_ID}.main`,
        k: "col",
        p: { key: "main", role: "omp.app.git.main", grow: 1, shrink: 1 },
        c: mainChildren,
      },
      {
        id: `${GIT_APP_OVERLAY_ID}.side`,
        k: "col",
        p: { key: "side", role: "omp.app.git.side", gap: "sm", ...(narrow ? { shrink: 1 } : {}) },
        c: sidebarChildren,
      },
    ],
  };

  return {
    id: GIT_APP_OVERLAY_ID,
    k: "overlay",
    p: {
      key: "git",
      anchor: "center",
      size: "full",
      modal: true,
    },
    c: [appNode],
  };
}
