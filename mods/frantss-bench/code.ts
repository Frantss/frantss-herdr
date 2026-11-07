// Pure helpers for the bench: diff hunks and code rows, the project tree, and unsent drafts. No
// Herdr calls, so tests run them as is.

// One file's whole-file diff as current line numbers: lines added or changed, and the lines
// removed, placed before the current line they preceded (with the old line number they had).
export interface DiffMarks {
  added: Set<number>;
  removed: Map<number, { old: number; text: string }[]>;
}

// `git diff` output for one file, with or without context lines. Binary diffs and files without
// hunks give no marks.
export function parseDiffMarks(diff: string): DiffMarks {
  const marks: DiffMarks = { added: new Set(), removed: new Map() };
  // The current line the next diff line stands at: removed lines precede it.
  let next = 0,
    old = 0,
    inHunk = false;
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      const start = Number(hunk[3]);
      old = hunk[2] === "0" ? Number(hunk[1]) + 1 : Number(hunk[1]);
      // A hunk that adds nothing names the line before its removal.
      next = hunk[4] === "0" ? start + 1 : start;
      inHunk = true;
    } else if (!inHunk || line.startsWith("\\")) continue;
    else if (line.startsWith("+")) marks.added.add(next++);
    else if (line.startsWith("-")) {
      const removed = marks.removed.get(next) ?? [];
      removed.push({ old: old++, text: line.slice(1) });
      marks.removed.set(next, removed);
    } else if (line.startsWith(" ")) {
      next++;
      old++;
    }
  }
  return marks;
}

// A `git diff -U0` from a saved file to the file now, as each saved line's number now: lines
// outside its hunks move by the hunks before them; lines it removed or changed have none.
export function lineMapping(diff: string): (line: number) => number | null {
  const hunks: { from: number; removed: number; to: number; added: number }[] = [];
  for (const line of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk)
      hunks.push({
        from: Number(hunk[1]),
        removed: hunk[2] === undefined ? 1 : Number(hunk[2]),
        to: Number(hunk[3]),
        added: hunk[4] === undefined ? 1 : Number(hunk[4]),
      });
  }
  return (line) => {
    let shift = 0;
    for (const { from, removed, to, added } of hunks) {
      // A hunk that removes nothing inserts after `from`; one that adds nothing follows `to`.
      const lastBefore = removed ? from - 1 : from;
      if (line <= lastBefore) break;
      if (line < from + removed) return null;
      shift = (added ? to + added - 1 : to) - (removed ? from + removed - 1 : from);
    }
    return line + shift;
  };
}

export type CodeRow =
  | { kind: "line"; key: string; number: number; text: string; added: boolean }
  | { kind: "removed"; key: string; before: number; old: number; text: string };

// The file's lines with the diff's removed lines between them.
export function codeRows(lines: string[], marks: DiffMarks | null): CodeRow[] {
  const rows: CodeRow[] = [];
  for (let index = 0; index <= lines.length; index++) {
    const number = index + 1;
    (marks?.removed.get(number) ?? []).forEach(({ old, text }, at) =>
      rows.push({ kind: "removed", key: `r${number}:${at}`, before: number, old, text }),
    );
    if (index < lines.length)
      rows.push({
        kind: "line",
        key: `l${number}`,
        number,
        text: lines[index],
        added: Boolean(marks?.added.has(number)),
      });
  }
  return rows;
}

// Splits text into lines the way an editor numbers them: a final newline ends the last line.
export function textLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

// One hunk of the checkout's uncommitted diff: the unit Files' Changed steps through and keeps.
export interface Hunk {
  // Stable while its text is: the path, a hash of its lines, and which of equal hunks it is.
  key: string;
  path: string;
  oldStart: number;
  newStart: number;
  lines: string[];
  add: number;
  del: number;
  // The current line the change starts at.
  line: number;
  // Its first changed line, trimmed, as the change's name.
  title: string;
}

export interface ParsedFile {
  path: string;
  added: boolean;
  deleted: boolean;
  binary: boolean;
  // The file's section of the patch, for its line marks.
  patch: string;
  hunks: Hunk[];
}

// FNV-1a: a short, stable name for a hunk's text.
function hash(text: string) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value.toString(36);
}

// Git's quoting of unusual paths ("a\tb", octal bytes) back to the path; null when it isn't valid.
export function unquotePath(raw: string): string | null {
  if (!raw.startsWith('"')) return raw;
  if (!raw.endsWith('"') || raw.length < 2) return null;
  const bytes: number[] = [],
    body = raw.slice(1, -1),
    escapes: Record<string, number> = {
      n: 10,
      t: 9,
      r: 13,
      '"': 34,
      "\\": 92,
      a: 7,
      b: 8,
      f: 12,
      v: 11,
    };
  const encoder = new TextEncoder();
  for (let index = 0; index < body.length; index++) {
    const character = body[index];
    if (character !== "\\") {
      bytes.push(...encoder.encode(character));
      continue;
    }
    const next = body[++index];
    if (/[0-7]/.test(next ?? "")) {
      bytes.push(parseInt(body.slice(index, index + 3), 8));
      index += 2;
    } else if (next in escapes) bytes.push(escapes[next]);
    else return null;
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function hunkTitle(lines: string[]) {
  const changed =
    lines.find((line) => line.startsWith("+") && line.slice(1).trim()) ??
    lines.find((line) => line.startsWith("-") && line.slice(1).trim());
  const text = changed?.slice(1).trim() ?? "Blank lines";
  return text.length > 72 ? `${text.slice(0, 71)}…` : text;
}

function makeHunk(
  path: string,
  oldStart: number,
  newStart: number,
  lines: string[],
  seen: Map<string, number>,
): Hunk {
  const body = lines.join("\n"),
    name = `${path}\0${hash(body)}`,
    count = seen.get(name) ?? 0;
  seen.set(name, count + 1);
  let line = newStart,
    first: number | null = null;
  for (const text of lines) {
    if (text.startsWith("+") || text.startsWith("-")) {
      first ??= line;
      if (text.startsWith("-")) continue;
    }
    if (!text.startsWith("\\")) line++;
  }
  return {
    key: `${path}#${hash(body)}#${count}`,
    path,
    oldStart,
    newStart,
    lines,
    add: lines.filter((text) => text.startsWith("+")).length,
    del: lines.filter((text) => text.startsWith("-")).length,
    line: Math.max(1, first ?? newStart),
    title: hunkTitle(lines),
  };
}

// `git diff` patch text for many files, by path. A file whose path can't be read is left out.
export function parseWorkingDiff(patch: string): Map<string, ParsedFile> {
  const files = new Map<string, ParsedFile>(),
    seen = new Map<string, number>();
  const sections = patch
    .split(/^(?=diff --git )/m)
    .filter((section) => section.startsWith("diff --git "));
  for (const section of sections) {
    const lines = section.split("\n");
    const minus = lines.find((line) => line.startsWith("--- ")),
      plus = lines.find((line) => line.startsWith("+++ "));
    const side = (line: string | undefined, prefix: string) => {
      if (!line) return null;
      const raw = unquotePath(line.slice(4).replace(/\t$/, ""));
      return raw?.startsWith(prefix) ? raw.slice(prefix.length) : null;
    };
    const path = side(plus, "b/") ?? side(minus, "a/");
    if (!path) continue;
    const file: ParsedFile = {
      path,
      added: lines.some((line) => line.startsWith("new file mode")),
      deleted: lines.some((line) => line.startsWith("deleted file mode")),
      binary: lines.some((line) => /^Binary files .* differ$/.test(line)),
      patch: section,
      hunks: [],
    };
    let current: { oldStart: number; newStart: number; lines: string[] } | null = null;
    const close = () => {
      if (current)
        file.hunks.push(makeHunk(path, current.oldStart, current.newStart, current.lines, seen));
      current = null;
    };
    for (const line of lines) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (header) {
        close();
        current = { oldStart: Number(header[1]), newStart: Number(header[2]), lines: [] };
      } else if (current && /^[ +\-\\]/.test(line)) current.lines.push(line);
    }
    close();
    files.set(path, file);
  }
  return files;
}

// A new file not yet in Git, as one hunk that adds every line.
export function addedFileHunk(path: string, text: string): Hunk {
  const lines = textLines(text).map((line) => `+${line}`);
  return makeHunk(path, 0, 1, lines, new Map());
}

export interface TreeIndex {
  // Each folder's direct child folders and files, by full relative path ("" is the root).
  folders: Map<string, string[]>;
  files: Map<string, string[]>;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

export function treeIndex(paths: string[]): TreeIndex {
  const folders = new Map<string, Set<string>>([["", new Set()]]),
    files = new Map<string, string[]>();
  for (const path of paths) {
    const parts = path.split("/");
    let parent = "";
    for (let depth = 0; depth < parts.length - 1; depth++) {
      const folder = parent ? `${parent}/${parts[depth]}` : parts[depth];
      if (!folders.has(parent)) folders.set(parent, new Set());
      folders.get(parent).add(folder);
      parent = folder;
    }
    if (!files.has(parent)) files.set(parent, []);
    files.get(parent).push(path);
  }
  const sorted = new Map<string, string[]>();
  for (const [folder, children] of folders) sorted.set(folder, [...children].sort(byName));
  for (const list of files.values()) list.sort(byName);
  return { folders: sorted, files };
}

export interface TreeRow {
  path: string;
  name: string;
  depth: number;
  folder: boolean;
  open: boolean;
  directory?: string;
}

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function fileListRows(paths: string[]): TreeRow[] {
  return [...new Set(paths)].sort(byName).map((path) => ({
    path,
    name: baseName(path),
    directory: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
    depth: 0,
    folder: false,
    open: false,
  }));
}

// Folders first, then files, each level in name order; only open folders show their children.
export function treeRows(index: TreeIndex, open: Set<string>, folder = "", depth = 0): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const child of index.folders.get(folder) ?? []) {
    const expanded = open.has(child);
    rows.push({ path: child, name: baseName(child), depth, folder: true, open: expanded });
    if (expanded) rows.push(...treeRows(index, open, child, depth + 1));
  }
  for (const file of index.files.get(folder) ?? [])
    rows.push({ path: file, name: baseName(file), depth, folder: false, open: false });
  return rows;
}

// The folders that hold a path, outermost first.
export function ancestors(path: string): string[] {
  const parts = path.split("/"),
    found: string[] = [];
  for (let depth = 1; depth < parts.length; depth++) found.push(parts.slice(0, depth).join("/"));
  return found;
}

export function changedTreeRows(paths: string[], collapsed: Set<string>): TreeRow[] {
  const open = new Set<string>();
  for (const path of paths)
    for (const folder of ancestors(path)) if (!collapsed.has(folder)) open.add(folder);
  return treeRows(treeIndex(paths), open);
}

export type FolderChange = "added" | "modified" | "deleted";

export function folderChanges(
  files: readonly { path: string; status: string }[],
): Map<string, FolderChange> {
  const folders = new Map<string, FolderChange>();
  for (const file of files) {
    const status: FolderChange =
      file.status === "added" || file.status === "untracked"
        ? "added"
        : file.status === "deleted"
          ? "deleted"
          : "modified";
    for (const folder of ancestors(file.path)) {
      const previous = folders.get(folder);
      folders.set(folder, previous && previous !== status ? "modified" : status);
    }
  }
  return folders;
}

// Where unsent drafts outlive the view (Chat keeps them per agent across restarts).
export interface DraftStore {
  get(key: string): string | null;
  set(key: string, text: string): void;
  remove(key: string): void;
}

// Unsent drafts by what they are for (an agent's chat), one of them open in the input. Every
// edit makes a new generation, so a send that finishes late clears only the draft it sent: a
// draft typed since, even with the same words, stays.
export class Drafts {
  key: string | null = null;
  text = "";
  version = 0;
  private generation = 0;
  private saved = new Map<string, { text: string; version: number }>();
  // Text the view put into the input; its change event is not an edit.
  private restored: string | null = null;

  private store: DraftStore | null;

  constructor(store: DraftStore | null = null) {
    this.store = store;
  }

  // The view finished putting text into the input: from now on every change is an edit. A
  // change event that arrives later counts as an edit, which keeps the draft rather than drop it.
  settle() {
    this.restored = null;
  }

  // The input changed to `text`.
  edit(text: string) {
    if (this.restored !== null && text === this.restored) {
      this.restored = null;
      return;
    }
    this.restored = null;
    this.text = text;
    this.version = ++this.generation;
    if (this.key !== null) this.store?.set(this.key, text);
  }

  // Opens the draft for `key`, keeping the open one; returns the text to put in the input. While
  // open, the draft lives only here, so a send that finishes late compares with this one.
  open(key: string): string {
    if (this.key === key) return this.text;
    this.close();
    const saved = this.saved.get(key);
    this.saved.delete(key);
    this.key = key;
    this.text = saved?.text ?? this.store?.get(key) ?? "";
    this.version = saved?.version ?? ++this.generation;
    this.restored = this.text;
    return this.text;
  }

  close() {
    if (this.key === null) return;
    this.saved.set(this.key, { text: this.text, version: this.version });
    this.key = null;
  }

  // A send of `key` at `version` succeeded: that draft goes, wherever it is now, and only that
  // generation. Returns whether the open input held it (and should be emptied).
  sent(key: string, version: number): boolean {
    if (this.key === key) {
      if (this.version !== version) return false;
      this.text = "";
      this.version = ++this.generation;
      this.restored = "";
      this.store?.remove(key);
      return true;
    }
    if (this.saved.get(key)?.version === version) {
      this.saved.delete(key);
      this.store?.remove(key);
    }
    return false;
  }
}

// "45s", "14m", "2m 14s" (working), "3h", "2d".
export function elapsed(ms: number, seconds = false) {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return seconds ? `${minutes}m ${total % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return seconds ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

// A failure as a sentence to show: an Error's message, a string as is, anything else as JSON.
export function errorText(error: unknown): string {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : (JSON.stringify(error) ?? "Unknown error");
  return text.replace(/^Error: /, "").trim();
}
