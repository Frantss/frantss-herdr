// Files: two floating panels. The tree lists the project (All files) or only the changed files
// (Changed), with each changed file's line counts and its M, A or D chip. The code panel shows the
// open file: in All files its source, where lines the latest recorded turn changed carry a mark at
// the left and the agent and turn at the right while the file still reads as that turn left it; in
// Changed the file as a diff, with the change you are on, its place among them and Keep change (a
// review mark, not a commit). Edit file edits the whole file in place and saves it only if it
// hasn't changed since it was read.
import type { Color, Context, Element } from "gpui-kit";
import { div, image } from "gpui-kit";
import {
  h_flex,
  v_flex,
  v_virtual_list,
  Editor,
  EditorState,
  Scrollbar,
  VirtualListScrollHandle,
} from "gpui-base";
import type { VirtualListScrollHandle as ScrollHandle } from "gpui-base";
import { agents, appHome, notify, readTextFile, writeTextFile } from "herdr";
import { TURN_AGENT_NAMES } from "./agents.ts";
import {
  addedFileHunk,
  ancestors,
  changedTreeRows,
  codeRows,
  errorText,
  fileListRows,
  folderChanges,
  textLines,
  treeIndex,
  treeRows,
  type FolderChange,
  type Hunk,
  type TreeIndex,
  type TreeRow,
} from "./code.ts";
import {
  fileMarks,
  fileModel,
  projectFiles,
  turnAddress,
  type DiffFile,
  type FileModel,
} from "./data.ts";
import { editorLanguage } from "./editor-preview.ts";
import { iconFile, type IconManifest } from "./icons.ts";
import {
  agentName,
  decisionFor,
  noteStatus,
  reply,
  type Worktree,
  type WorktreeData,
} from "./shell.ts";
import {
  changeLook,
  CodeView,
  codeHead,
  emptyState,
  FileColors,
  withNotes,
  type Author,
} from "./source.ts";
import {
  bumpRevision,
  isKept,
  keptKey,
  lineNotes,
  revision,
  setKept,
  updateWorktree,
  type Place,
} from "./store.ts";
import { Loader } from "./track.ts";
import {
  codeFont,
  codeFontSize,
  colors,
  control,
  icon,
  identityColor,
  isDark,
  keyButton,
  panel,
  tokens,
  type Theme,
} from "./ui.ts";

const ROW = 24;
const STEP = ROW + 1;
type ChangedView = "tree" | "list";

interface Project {
  paths: string[];
  limited: boolean;
  index: TreeIndex;
}

interface Editing {
  key: string;
  place: Place;
  path: string;
  // The text the edit started from; the save only replaces exactly this.
  original: string;
  model: FileModel;
  state: EditorState;
  saving: boolean;
  error: string | null;
}

function codePanel(head: Element, body: Element): Element {
  return panel(true)
    .id("bench-files-code-panel")
    .flex_1()
    .min_w(0)
    .h_full()
    .child(head)
    .child(v_flex().id("bench-files-code-body").flex_1().min_h(0).bg(colors().surface).child(body));
}

export class FilesView {
  project = new Loader<Project>();
  model = new Loader<FileModel>();
  icons = new Loader<IconManifest>();
  syntax = new FileColors();
  code = new CodeView();
  scroll: ScrollHandle = VirtualListScrollHandle.new();
  // Open folders, per checkout (kept in this copy's storage).
  open = new Set<string>();
  openFor: string | null = null;
  revealed: string | null = null;
  changedView: ChangedView = "tree";
  changedViewFor: string | null = null;
  collapsedChanged = new Set<string>();
  collapsedChangedFor: string | null = null;
  // Unsaved edits by [checkout, path]: switching file or worktree keeps them.
  edits = new Map<string, Editing>();
  // The tree's keyboard row, the rows drawn, and the file shown with its model, as last drawn.
  cursor: string | null = null;
  rows: TreeRow[] = [];
  shown: { place: Place; path: string; model: FileModel | null; wt: Worktree } | null = null;
  focusView: (() => void) | null = null;
  focused = () => false;

  release() {
    this.code.release();
    this.scroll.release();
    for (const editing of this.edits.values()) editing.state.release();
  }

  // The changes Changed steps through: every uncommitted change in the checkout (an agent's own
  // review and commit stay limited to its files elsewhere); the open file, and the selected change
  // in it.
  state(wt: Worktree, data: WorktreeData) {
    const place = data.place,
      files = data.changes?.files ?? [],
      bulk = files.flatMap((file) => file.hunks),
      kept = (hunk: Hunk) => Boolean(place) && isKept(keptKey(place, hunk.path, hunk.key)),
      path =
        files.find((file) => file.path === wt.view.file)?.path ??
        bulk.find((hunk) => hunk.key === wt.view.hunk)?.path ??
        (bulk.find((hunk) => !kept(hunk)) ?? bulk[0])?.path ??
        files[0]?.path ??
        null;
    // A new file past the bulk read limit has no change of its own there; once it is open and read
    // in full for this revision, its text makes the same change the bulk read would have.
    const open = files.find((file) => file.path === path),
      read =
        place && open?.status === "untracked" && !open.counted && !open.binary
          ? this.model.valueKey === JSON.stringify([place.key, path, revision(place)])
            ? this.model.value
            : null
          : null,
      own = read?.text ? addedFileHunk(path, read.text) : null,
      hunks = own?.add ? files.flatMap((file) => (file === open ? [own] : file.hunks)) : bulk,
      chosen = hunks.find((hunk) => hunk.key === wt.view.hunk) ?? null,
      inFile = hunks.filter((hunk) => hunk.path === path),
      selected =
        (chosen?.path === path ? chosen : null) ??
        inFile.find((hunk) => !kept(hunk)) ??
        inFile[0] ??
        null;
    return { place, files, hunks, kept, path, selected };
  }

  select(wt: Worktree, hunk: Hunk | null) {
    if (hunk) updateWorktree(wt.space.id, () => ({ hunk: hunk.key, file: hunk.path, line: null }));
  }

  step(wt: Worktree, data: WorktreeData, by: number) {
    const { hunks, selected } = this.state(wt, data);
    if (!hunks.length) return;
    const at = Math.max(0, hunks.indexOf(selected));
    this.select(wt, hunks[Math.max(0, Math.min(hunks.length - 1, at + by))]);
  }

  // Keep marks the change reviewed (or not); it never stages or changes the file. Keeping moves on
  // to the next change not yet kept.
  keep(wt: Worktree, data: WorktreeData) {
    const { place, hunks, selected, kept } = this.state(wt, data);
    if (!place || !selected) return;
    const now = !kept(selected);
    setKept(keptKey(place, selected.path, selected.key), now);
    if (now) {
      const at = hunks.indexOf(selected),
        next = [...hunks.slice(at + 1), ...hunks.slice(0, at)].find(
          (hunk) => hunk !== selected && !kept(hunk),
        );
      if (next) this.select(wt, next);
    }
  }

  // A changed file opens at its first change not yet kept.
  openChanged(wt: Worktree, data: WorktreeData, path: string) {
    const { hunks, kept } = this.state(wt, data),
      own = hunks.filter((hunk) => hunk.path === path),
      first = own.find((hunk) => !kept(hunk)) ?? own[0] ?? null;
    updateWorktree(wt.space.id, () => ({ file: path, hunk: first?.key ?? null, line: null }));
  }

  loadOpen(place: Place) {
    if (this.openFor === place.key) return;
    this.openFor = place.key;
    try {
      this.open = new Set(JSON.parse(localStorage.getItem(`open:${place.key}`) ?? "[]"));
    } catch {
      this.open = new Set();
    }
  }

  getChangedView(place: Place): ChangedView {
    if (this.changedViewFor !== place.key) {
      this.changedViewFor = place.key;
      try {
        this.changedView =
          JSON.parse(localStorage.getItem(`changed-view:${place.key}`) ?? '"tree"') === "list"
            ? "list"
            : "tree";
      } catch {
        this.changedView = "tree";
      }
    }
    return this.changedView;
  }

  setChangedView(place: Place, mode: ChangedView) {
    this.changedViewFor = place.key;
    this.changedView = mode;
    localStorage.setItem(`changed-view:${place.key}`, JSON.stringify(mode));
  }

  loadCollapsedChanged(place: Place) {
    if (this.collapsedChangedFor === place.key) return;
    this.collapsedChangedFor = place.key;
    try {
      this.collapsedChanged = new Set(
        JSON.parse(localStorage.getItem(`collapsed-changed:${place.key}`) ?? "[]"),
      );
    } catch {
      this.collapsedChanged = new Set();
    }
  }

  toggleChangedFolder(place: Place, path: string) {
    this.loadCollapsedChanged(place);
    if (this.collapsedChanged.has(path)) this.collapsedChanged.delete(path);
    else this.collapsedChanged.add(path);
    localStorage.setItem(
      `collapsed-changed:${place.key}`,
      JSON.stringify([...this.collapsedChanged]),
    );
  }

  toggle(place: Place, path: string) {
    if (this.open.has(path)) this.open.delete(path);
    else this.open.add(path);
    localStorage.setItem(`open:${place.key}`, JSON.stringify([...this.open]));
  }

  // The open file's folders open once, so the tree shows where it is.
  reveal(place: Place, path: string | null) {
    const key = JSON.stringify([place.key, path]);
    if (!path || this.revealed === key) return;
    this.revealed = key;
    for (const folder of ancestors(path)) this.open.add(folder);
    localStorage.setItem(`open:${place.key}`, JSON.stringify([...this.open]));
  }

  // Edit file: the whole file in the native editor, from the text as read now. A file already
  // being edited keeps its edit.
  startEdit(place: Place, model: FileModel | null) {
    if (model?.text == null) return;
    if (place.on) {
      notify({
        title: "Edit files on this computer only",
        body: "Herdr can check and replace a file only on this computer. Edit this one in its terminal.",
        level: "warning",
      });
      return;
    }
    const key = JSON.stringify([place.key, model.path]);
    if (this.edits.has(key)) return;
    const syntax = tokens().syntax;
    this.edits.set(key, {
      key,
      place,
      path: model.path,
      original: model.text,
      model,
      state: EditorState.new({
        value: model.text,
        language: editorLanguage(model.path),
        font_family: codeFont(),
        font_size: codeFontSize(),
        soft_wrap: false,
        syntax: {
          keyword: syntax[5],
          string: syntax[2],
          "string.escape": syntax[2],
          comment: syntax[8],
          function: syntax[4],
          type: syntax[3],
          number: syntax[3],
          constant: syntax[6],
          boolean: syntax[5],
          operator: colors().muted,
          punctuation: colors().muted,
        },
      }),
      saving: false,
      error: null,
    });
  }

  // E: edits the file shown, with the model drawn for exactly that checkout and path.
  editShown() {
    const shown = this.shown;
    if (shown?.wt.view.filter !== "changed" && shown?.model && shown.model.path === shown.path)
      this.startEdit(shown.place, shown.model);
  }

  endEdit(editing: Editing) {
    editing.state.release();
    this.edits.delete(editing.key);
  }

  // Saves only while the file still reads as it did when the edit started (or was last saved);
  // otherwise the edit stays open with the reason, so nothing typed is lost. Text typed while a
  // save runs stays in the editor, and the next save expects the text just saved.
  save(editing: Editing, cx: Context) {
    if (editing.saving) return;
    const text = editing.state.value();
    if (text === editing.original) {
      this.endEdit(editing);
      return;
    }
    editing.saving = true;
    editing.error = null;
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(`${editing.place.root}/${editing.path}`, text, editing.original);
        const saved: FileModel = {
          ...editing.model,
          text,
          lines: textLines(text),
          error: null,
          turnLines: new Map(),
        };
        editing.model = saved;
        const prefix = JSON.stringify([editing.place.key, editing.path]).slice(0, -1);
        if (this.model.for(prefix)) this.model.value = saved;
        editing.original = text;
        if (this.edits.get(editing.key) === editing && editing.state.value() === text)
          this.endEdit(editing);
        bumpRevision(editing.place);
      } catch (error) {
        editing.error = errorText(error);
      } finally {
        editing.saving = false;
        cx.notify();
      }
    });
  }

  // A tree row chosen by click or key: a folder opens or closes; a file opens at its first
  // change in Changed.
  activate(row: TreeRow, data: WorktreeData) {
    const shown = this.shown;
    if (!shown) return;
    if (row.folder) {
      if (shown.wt.view.filter === "all") this.toggle(shown.place, row.path);
      else this.toggleChangedFolder(shown.place, row.path);
    } else if (shown.wt.view.filter === "changed") this.openChanged(shown.wt, data, row.path);
    else updateWorktree(shown.wt.space.id, () => ({ file: row.path, line: null }));
  }

  // Enter on the file already open has nothing left to open: while the agent waits on a decision,
  // it opens that agent's Chat, like Enter on the decision band.
  answersDecision(row: TreeRow, data: WorktreeData) {
    const shown = this.shown;
    return !row.folder && row.path === shown?.path && Boolean(decisionFor(shown.wt, data));
  }

  // Keyboard in the tree: Up/Down/Home/End move, Right/Left open/close a folder (or go to its
  // parent), Enter/Space open a file or toggle a folder (Enter on the open file: see above).
  // Returns whether the key was taken.
  key(event: { key: string }, data: WorktreeData, cx: Context): boolean {
    const rows = this.rows;
    if (!this.shown || !rows.length) return false;
    const at = Math.max(
        0,
        rows.findIndex((row) => row.path === this.cursor),
      ),
      current = rows[at];
    const move = (index: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, index))];
      this.cursor = next.path;
      this.scroll.scroll_to_item(rows.indexOf(next));
    };
    if (event.key === "down") move(at + 1);
    else if (event.key === "up") move(at - 1);
    else if (event.key === "home") move(0);
    else if (event.key === "end") move(rows.length - 1);
    else if (event.key === "enter" && this.answersDecision(current, data))
      reply(this.shown.wt, "reply");
    else if (event.key === "enter" || event.key === "space") this.activate(current, data);
    else if (event.key === "right" && current.folder) {
      if (!current.open) this.activate(current, data);
      else move(at + 1);
    } else if (event.key === "left") {
      if (current.folder && current.open) this.activate(current, data);
      else {
        const parent = ancestors(current.path).at(-1),
          index = rows.findIndex((row) => row.path === parent);
        if (index >= 0) move(index);
      }
    } else return false;
    cx.notify();
    return true;
  }

  // A file or folder's Material Icon Theme icon, once the theme's list has loaded.
  fileIcon(row: TreeRow) {
    const manifest = this.icons.value;
    if (!manifest) return div().size(16).flex_none();
    return image(
      `mods/frantss-bench/icons/${iconFile(manifest, { name: row.name, dir: row.folder, open: row.open }, !isDark())}`,
    )
      .size(16)
      .flex_none();
  }

  treeRow(
    t: Theme,
    row: TreeRow,
    active: string | null,
    changed: Map<string, DiffFile>,
    folders: Map<string, FolderChange>,
    cursor: boolean,
  ) {
    const d = tokens(),
      current = !row.folder && row.path === active,
      file = row.folder ? undefined : changed.get(row.path),
      look = changeLook(file),
      folder = row.folder ? folders.get(row.path) : undefined,
      folderTone = folder === "deleted" ? d.removed : folder ? d[folder] : null,
      stat = !file
        ? null
        : file.binary
          ? "binary"
          : file.counted
            ? `+${file.add} −${file.del}`
            : "lines not read";
    return v_flex()
      .h(STEP)
      .child(
        h_flex()
          .id(`p:${row.path}`)
          .h(ROW)
          // A file's icon lines up with its folder's name, past the chevron.
          .pl(row.directory !== undefined ? 8 : 8 + row.depth * 14 + (row.folder ? 0 : 21))
          .pr(10)
          .gap(7)
          .items_center()
          .rounded(6)
          .border_1()
          .border_color(current || cursor ? t.accent : "#00000000")
          .when(current, (el) => el.bg(t.selected))
          .when(!current, (el) => el.hover((s) => s.bg(t.hover)))
          .cursor_pointer()
          .role("tree_item")
          .accessibility_label(
            `${row.path}, ${row.folder ? (row.open ? "folder, open" : "folder, closed") : "file"}${current ? ", open" : ""}${file ? `, ${file.status}, ${stat}` : ""}`,
          )
          .aria_selected(current)
          .when(cursor, (el) => el.aria_active_descendant())
          .when(row.folder, (el) =>
            el.child(icon(row.open ? "chevron-down" : "chevron-right", 14, t.dim)),
          )
          .child(this.fileIcon(row))
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(7)
              .items_center()
              .child(
                div()
                  .min_w(0)
                  .flex_1()
                  .truncate()
                  .text_size(13)
                  .text_color(folderTone ?? look?.tone ?? (current ? t.foreground : t.muted))
                  .child(row.name),
              )
              .when(Boolean(row.directory), (el) =>
                el.child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(11)
                    .text_color(t.muted)
                    .child(row.directory ?? ""),
                ),
              ),
          )
          .when(Boolean(file?.counted) && !file?.binary, (el) =>
            el
              .child(
                div()
                  .flex_none()
                  .font_family(codeFont())
                  .text_size(11)
                  .text_color(file.add ? d.added : t.dim)
                  .child(`+${file.add}`),
              )
              .child(
                div()
                  .flex_none()
                  .font_family(codeFont())
                  .text_size(11)
                  .text_color(file.del ? d.removed : t.dim)
                  .child(`−${file.del}`),
              ),
          )
          .when(Boolean(look), (el) =>
            el.child(
              h_flex()
                .size(16)
                .flex_none()
                .rounded(4)
                .border_1()
                .border_color(look.edge)
                .bg(look.bg)
                .items_center()
                .justify_center()
                .font_family(codeFont())
                .text_size(11)
                .text_color(look.tone)
                .child(look.chip),
            ),
          ),
      );
  }

  tree(wt: Worktree, data: WorktreeData, place: Place, active: string | null): Element {
    const t = colors(),
      diff = data.changes,
      files = diff?.files ?? [],
      filter = wt.view.filter,
      changed = new Map(files.map((file) => [file.path, file])),
      folders = folderChanges(files),
      project = this.project.for(place.key);
    const changedView = this.getChangedView(place);
    let rows: TreeRow[] = [];
    if (filter === "changed") {
      if (changedView === "list") rows = fileListRows(files.map((file) => file.path));
      else {
        this.loadCollapsedChanged(place);
        rows = changedTreeRows(
          files.map((file) => file.path),
          this.collapsedChanged,
        );
      }
    } else if (project) rows = treeRows(project.index, this.open);
    this.rows = rows;
    // The keyboard row shows while the view has the keyboard: the chosen row, else the open file's.
    const visible = new Set(rows.map((row) => row.path));
    if (!this.cursor || !visible.has(this.cursor))
      this.cursor =
        (active && visible.has(active) ? active : null) ??
        ancestors(active ?? "")
          .reverse()
          .find((folder) => visible.has(folder)) ??
        rows[0]?.path ??
        null;
    const cursor = this.focused() ? this.cursor : null;
    const note =
      filter === "changed"
        ? !diff
          ? // The code panel says why the list is empty.
            null
          : !files.length
            ? "No uncommitted changes"
            : diff.untrackedLimited
              ? "Only the first 100 new files were read; the others show no line counts"
              : null
        : !project
          ? this.project.error
            ? `Can't list files: ${this.project.error}`
            : "Listing files…"
          : !project.paths.length
            ? "No files in this checkout"
            : project.limited
              ? "Showing the first 50,000 files"
              : null;
    const segment = (value: "all" | "changed", text: string, label: string) =>
      control(
        `bench-filter-${value}`,
        div()
          .text_size(12)
          .text_color(filter === value ? t.foreground : t.muted)
          .child(text),
        () => updateWorktree(wt.space.id, () => ({ filter: value })),
        { label: `${label}${filter === value ? ", shown" : ""}` },
      )
        .role("tab")
        .selected(filter === value)
        .flex_1()
        .h(26)
        .justify_center()
        .rounded(4)
        .when(filter === value, (el) => el.bg(t.selected));
    return panel()
      .w(280)
      .flex_none()
      .h_full()
      .p(12)
      .child(
        h_flex()
          .h(32)
          .flex_none()
          .p(3)
          .gap(2)
          .items_center()
          .rounded(6)
          .bg(t.chrome)
          .role("tab_list")
          .accessibility_label("Which files")
          .child(segment("all", "All files", "All files"))
          .child(
            segment(
              "changed",
              diff ? `Changed ${files.length}` : "Changed",
              diff
                ? `Changed: every uncommitted change, ${files.length} files`
                : "Changed: every uncommitted change, still being read",
            ),
          ),
      )
      .child(div().h(8).flex_none())
      .when(filter === "changed", (el) =>
        el
          .child(
            h_flex()
              .h(32)
              .flex_none()
              .p(3)
              .gap(2)
              .rounded(6)
              .bg(t.chrome)
              .role("tab_list")
              .accessibility_label("Changed file presentation")
              .children(
                (["tree", "list"] as const).map((mode) =>
                  control(
                    `bench-changed-view-${mode}`,
                    div()
                      .text_size(12)
                      .text_color(changedView === mode ? t.foreground : t.muted)
                      .child(mode === "tree" ? "Tree" : "List"),
                    () => this.setChangedView(place, mode),
                    { label: `Show changed files as a ${mode}` },
                  )
                    .role("tab")
                    .selected(changedView === mode)
                    .flex_1()
                    .h(26)
                    .justify_center()
                    .rounded(4)
                    .when(changedView === mode, (item) => item.bg(t.selected)),
                ),
              ),
          )
          .child(div().h(8).flex_none()),
      )
      .when(Boolean(note), (el) =>
        el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child(note)),
      )
      .child(
        div()
          .id("bench-tree")
          .flex_1()
          .min_h(0)
          .relative()
          .role("tree")
          .accessibility_label("Files")
          .child(
            v_virtual_list(
              "bench-tree-rows",
              rows.length,
              STEP,
              (index) => `p:${rows[index].path}`,
              (range) =>
                rows
                  .slice(range.start, range.end)
                  .map((row) =>
                    this.treeRow(t, row, active, changed, folders, cursor === row.path),
                  ),
            )
              .size_full()
              .track_scroll(this.scroll)
              .on_item_click((key, cx) => {
                const row = rows.find((each) => `p:${each.path}` === key);
                if (!row) return;
                this.focusView?.();
                this.cursor = row.path;
                this.activate(row, data);
                cx.notify();
              }),
          )
          .child(Scrollbar.vertical("bench-tree-rows").absolute().inset_0()),
      );
  }

  // "Ada, turn 3" on the first line of each run traced to the same turns, in the agent's identity
  // color while it runs, with "+1" when older turns also changed the line. The number is the turn's
  // place among that terminal's saved turns, not the agent's own count.
  authors(model: FileModel, wt: Worktree, place: Place) {
    const marked = new Set(model.turnLines.keys()),
      authors = new Map<number, Author>(),
      ids = (line: number) =>
        (model.turnLines.get(line) ?? []).map((each) => each.turn.id).join(" ");
    for (const [line, traced] of model.turnLines) {
      if (ids(line - 1) === ids(line)) continue;
      const { turn, number } = traced[0],
        address = turnAddress(turn, place.on),
        live = address ? agents().find((agent) => agent.address === address) : null,
        name = live ? agentName(wt, live) : TURN_AGENT_NAMES[turn.agent],
        older = traced.length - 1;
      authors.set(line, {
        label: `${name}, turn ${number}${older ? ` +${older}` : ""}`,
        color: live ? (identityColor(name).fg as Color) : null,
      });
    }
    return { marked, authors };
  }

  // Changed's code panel: the open file as a diff, on the selected change.
  changedCode(wt: Worktree, data: WorktreeData, cx: Context): Element {
    const t = colors(),
      { place, files, hunks, kept, path, selected } = this.state(wt, data);
    // Until this worktree's changes have been read once, nothing says there are none.
    if (!data.changes)
      return codePanel(
        codeHead(path ?? "", []),
        emptyState(
          data.diff.error ? `Can't read the changes: ${data.diff.error}` : "Reading the changes…",
        ),
      );
    if (!path)
      return codePanel(codeHead("", []), emptyState(files.length ? "" : "Nothing to review"));
    const file = files.find((each) => each.path === path),
      look = changeLook(file),
      rev = revision(place);
    this.model.want(JSON.stringify([place.key, path, rev]), () => fileModel(place, path, rev), cx);
    const model = this.model.for(JSON.stringify([place.key, path]).slice(0, -1)),
      deleted = file?.status === "deleted",
      marks = fileMarks(file, model?.text != null ? model.lines : null),
      head = selected
        ? [
            div()
              .flex_none()
              .text_size(12)
              .text_color(t.muted)
              .child(`Change ${hunks.indexOf(selected) + 1} of ${hunks.length}`),
            keyButton(
              "bench-keep-change",
              kept(selected) ? "Kept" : "Keep change",
              () => this.keep(wt, data),
              {
                key: "K",
                label: kept(selected)
                  ? "Kept. Press to mark it not reviewed"
                  : "Keep change: mark it reviewed",
                tooltip: "Marks this change reviewed. It doesn't stage, commit or change the file.",
              },
            ),
          ]
        : [];
    const body = file?.binary
      ? emptyState("A binary file: its changes aren't shown as lines")
      : !model
        ? emptyState(
            this.model.error ? `Can't open ${path}: ${this.model.error}` : `Opening ${path}…`,
          )
        : model.error && !deleted
          ? emptyState(`Can't show this change in its file: ${model.error}`)
          : this.code.render({
              id: "bench-diff",
              rows: withNotes(
                codeRows(deleted ? [] : model.lines, marks),
                lineNotes().filter((note) => note.place === place.key && note.path === path),
              ),
              diff: true,
              selected: null,
              target: JSON.stringify([place.key, selected?.key ?? path]),
              targetLine: selected?.line ?? null,
              ...this.syntax.for(place, path, rev, file, marks, cx),
              noteStatus,
            });
    return codePanel(codeHead(path, head, look?.tone ?? null), body);
  }

  // All files' code panel: the open file's source, or its editor while you edit it.
  sourceCode(wt: Worktree, data: WorktreeData, place: Place, active: string | null, cx: Context) {
    const t = colors(),
      rev = revision(place),
      editing = this.edits.get(JSON.stringify([place.key, active])) ?? null;
    let model: FileModel | null = null;
    if (active) {
      this.model.want(
        JSON.stringify([place.key, active, rev]),
        () => fileModel(place, active, rev),
        cx,
      );
      model =
        this.model.for(JSON.stringify([place.key, active]).slice(0, -1)) ?? editing?.model ?? null;
    }
    this.shown = active
      ? { place, path: active, model: model?.path === active ? model : null, wt }
      : null;
    const file = data.changes?.files.find((each) => each.path === active),
      tone = changeLook(file)?.tone ?? null,
      note = !wt.agents.length ? "No agent attached" : null;
    if (!active) return codePanel(codeHead("", []), emptyState("Choose a file"));
    const syntax = this.syntax.for(place, active, rev, null, null, cx);
    if (!model)
      return codePanel(
        codeHead(active, [], tone, note),
        emptyState(
          this.model.error ? `Can't open ${active}: ${this.model.error}` : `Opening ${active}…`,
        ),
      );
    if (model.error && !editing)
      return codePanel(codeHead(active, [], tone, note), emptyState(model.error));
    const head = editing
      ? [
          editing.error
            ? div()
                .min_w(0)
                .truncate()
                .text_size(12)
                .text_color(t.blocked)
                .child(`Not saved: ${editing.error}`)
            : div().flex_none().text_size(12).text_color(t.muted).child("Editing the whole file"),
          keyButton("bench-edit-cancel", "Discard", () => this.endEdit(editing), {
            label: "Discard your edits to this file",
          }),
          keyButton(
            "bench-edit-save",
            editing.saving ? "Saving…" : "Save",
            (cx) => this.save(editing, cx),
            {
              key: "⌘S",
              primary: true,
              disabled: editing.saving,
              label: "Save the file, if it hasn't changed since you started editing",
            },
          ),
        ]
      : [
          keyButton("bench-edit", "Edit file", () => this.startEdit(place, model), {
            key: "E",
            label: `Edit ${active}`,
            disabled: model.text == null || Boolean(place.on),
            tooltip: place.on ? "Files on other machines are edited in their terminal" : undefined,
          }),
        ];
    // The gutter marks every line the uncommitted diff adds or changes; turns only add authors.
    const { marked: traced, authors } = this.authors(model, wt, place),
      marked = new Set([
        ...traced,
        ...(fileMarks(file, model.text != null ? model.lines : null)?.added ?? []),
      ]);
    return codePanel(
      codeHead(active, head, tone, note),
      editing
        ? div()
            .id("bench-editor")
            .flex_1()
            .min_h(0)
            .bg(t.surface)
            .on_key_down((event, cx) => {
              if (event.key === "s" && event.modifiers.platform) {
                cx.stop_propagation();
                this.save(editing, cx);
              }
            })
            .child(Editor.new(editing.state).size_full().bg(t.surface))
        : this.code.render({
            id: "bench-source",
            rows: codeRows(model.lines, null),
            diff: false,
            selected: wt.view.line,
            marked,
            authors,
            target: JSON.stringify([place.key, active, wt.view.line]),
            targetLine: wt.view.line ?? (marked.size ? Math.min(...marked) : null),
            colors: syntax.colors,
            onLine: (line) => {
              this.focusView?.();
              updateWorktree(wt.space.id, () => ({ line }));
            },
          }),
    );
  }

  // `drawer`: the drawer's slot sits under the panels and keeps their bottom margin.
  render(wt: Worktree, data: WorktreeData, drawer: boolean, cx: Context): Element {
    const place = data.place;
    if (!place)
      return emptyState(
        data.tracker.status === "loading"
          ? "Finding the checkout…"
          : data.tracker.status === "error"
            ? `Can't reach this worktree: ${data.tracker.error}`
            : "This worktree's folder is not in a Git checkout",
      );
    const rev = revision(place);
    this.loadOpen(place);
    this.icons.want(
      "material",
      async () => {
        const text = await readTextFile(`${appHome()}/mods/frantss-bench/material-icons.json`);
        if (!text) throw new Error("The file icons are missing");
        return JSON.parse(text) as IconManifest;
      },
      cx,
    );
    this.project.want(
      `${place.key}|${rev}`,
      async () => {
        const { paths, limited } = await projectFiles(place, rev);
        return { paths, limited, index: treeIndex(paths) };
      },
      cx,
    );
    const changedMode = wt.view.filter === "changed",
      state = this.state(wt, data),
      changed = data.changes?.files ?? [],
      // Without a choice, the first changed file, else none.
      active = changedMode
        ? state.path
        : (wt.view.file ?? changed.find((file) => !file.binary)?.path ?? null);
    if (!changedMode) this.reveal(place, active);
    if (changedMode) this.shown = active ? { place, path: active, model: null, wt } : null;
    return h_flex()
      .size_full()
      .p(6)
      .gap(6)
      .when(drawer, (el) => el.pb(0))
      .child(this.tree(wt, data, place, active))
      .child(
        changedMode ? this.changedCode(wt, data, cx) : this.sourceCode(wt, data, place, active, cx),
      );
  }
}
