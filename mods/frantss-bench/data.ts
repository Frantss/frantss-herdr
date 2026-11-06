// What the bench reads from a checkout, on its own machine: the project's files, its uncommitted
// changes as hunks, recorded turns and the files each changed, an open file with the lines saved
// turns added traced into it, and its syntax colors. Loads are shared while they run and
// remembered per revision, so the bench's blocks ask Git once.
import { exec, readTextFile } from "herdr";
import { parseNumstat, type ChangedFile } from "./status.ts";
import { loadTurns, turnFiles, validTreeOid, type Turn } from "./turns.ts";
import {
  addedFileHunk,
  errorText,
  lineMapping,
  parseDiffMarks,
  parseWorkingDiff,
  textLines,
  type DiffMarks,
  type Hunk,
} from "./code.ts";
import { NEW_SOURCE, parseAnsi, REVISION_SOURCE, type Span } from "./highlight.ts";
import type { Place } from "./store.ts";

const git = (place: Place, args: string[]) => exec("git", args, { cwd: place.root, on: place.on });

function remember<T>(
  cache: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
  limit = 32,
) {
  let value = cache.get(key);
  if (!value) {
    value = load();
    cache.set(key, value);
    // A failure is asked again next time.
    value.catch(() => {
      if (cache.get(key) === value) cache.delete(key);
    });
    while (cache.size > limit) cache.delete(cache.keys().next().value);
  }
  return value;
}

const places = new Map<string, Promise<Place | null>>();
// The checkout holding a folder on its machine; null when the folder is not in Git. Only a found
// checkout is remembered, so a folder that becomes one is found when asked again.
export function placeFor(cwd: string, on: string | null) {
  const key = JSON.stringify([on, cwd]);
  const found = remember(
    places,
    key,
    async () => {
      const result = await exec(
        "git",
        [
          "rev-parse",
          "--path-format=absolute",
          "--show-toplevel",
          "--absolute-git-dir",
          "--git-common-dir",
        ],
        { cwd, on },
      );
      if (result.code !== 0) return null;
      const [root, gitDir, common] = result.stdout.trim().split("\n");
      return root && gitDir && common
        ? { key: JSON.stringify([on, root]), root, gitDir, common, on }
        : null;
    },
    200,
  );
  void found.then(
    (place) => {
      if (!place && places.get(key) === found) places.delete(key);
    },
    () => undefined,
  );
  return found;
}

export const FILE_LIMIT = 50000;
const projects = new Map<string, Promise<{ paths: string[]; limited: boolean }>>();
// Tracked and not-ignored untracked files, as Git sees the checkout.
export function projectFiles(place: Place, revision: number) {
  return remember(
    projects,
    `${place.key}|${revision}`,
    async () => {
      const result = await git(place, [
        "-c",
        "core.quotepath=false",
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
      ]);
      if (result.code !== 0) throw new Error(result.stderr.trim() || "Git could not list files");
      const paths = [...new Set(result.stdout.split("\0").filter(Boolean))];
      return { paths: paths.slice(0, FILE_LIMIT), limited: paths.length > FILE_LIMIT };
    },
    4,
  );
}

// One changed file of the checkout against its last commit, with its hunks.
export interface DiffFile {
  path: string;
  status: "modified" | "added" | "deleted" | "untracked";
  add: number;
  del: number;
  // Whether add and del were measured; a new file that wasn't read has unknown counts.
  counted: boolean;
  binary: boolean;
  patch: string;
  hunks: Hunk[];
}

// A changed file's line marks: from its patch, or, for a new file Git doesn't track yet, every
// line: as the bulk read counted them, else (past the bulk read limit) of the text the open file
// was read with. Binary files have none.
export function fileMarks(
  file: DiffFile | null | undefined,
  lines: string[] | null = null,
): DiffMarks | null {
  if (!file || file.binary) return null;
  if (file.patch) return parseDiffMarks(file.patch);
  if (file.status !== "untracked") return null;
  const added = file.counted ? (file.hunks[0]?.add ?? 0) : (lines?.length ?? 0);
  return added
    ? { added: new Set(Array.from({ length: added }, (_, index) => index + 1)), removed: new Map() }
    : null;
}

export interface WorktreeDiff {
  files: DiffFile[];
  // New files beyond UNTRACKED_READ are listed without their lines.
  untrackedLimited: boolean;
}

const UNTRACKED_READ = 100;
const diffs = new Map<string, Promise<WorktreeDiff>>();
const DIFF_ARGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames"];

// Everything not yet committed in the checkout: staged and unstaged edits against HEAD (against
// the empty tree before the first commit), and new files Git doesn't ignore.
export function worktreeDiff(place: Place, revision: number) {
  return remember(
    diffs,
    `${place.key}|${revision}`,
    async () => {
      const head = await git(place, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
      let base = head.stdout.trim();
      if (head.code !== 0 || !base) {
        const empty = await exec("sh", ["-c", "git hash-object -t tree /dev/null"], {
          cwd: place.root,
          on: place.on,
        });
        if (empty.code !== 0)
          throw new Error(empty.stderr.trim() || "Git could not read the checkout");
        base = empty.stdout.trim();
      }
      const quiet = ["-c", "core.quotepath=false", "--literal-pathspecs"];
      const [patch, numbers, others] = await Promise.all([
        git(place, [...quiet, "diff", ...DIFF_ARGS, "-U3", base, "--"]),
        git(place, [...quiet, "diff", ...DIFF_ARGS, "--numstat", "-z", base, "--"]),
        git(place, [...quiet, "ls-files", "-z", "--others", "--exclude-standard"]),
      ]);
      for (const result of [patch, numbers, others])
        if (result.code !== 0)
          throw new Error(result.stderr.trim() || "Git could not read the changes");
      const parsed = parseWorkingDiff(patch.stdout),
        stats = parseNumstat(numbers.stdout),
        files: DiffFile[] = [];
      for (const [path, stat] of Object.entries(stats)) {
        const file = parsed.get(path);
        files.push({
          path,
          status: file?.added ? "added" : file?.deleted ? "deleted" : "modified",
          add: stat.add,
          del: stat.del,
          counted: true,
          binary: Boolean(stat.binary || file?.binary),
          patch: file?.patch ?? "",
          hunks: file?.hunks ?? [],
        });
      }
      const untracked = [...new Set(others.stdout.split("\0").filter(Boolean))];
      const read = await Promise.all(
        untracked
          .slice(0, UNTRACKED_READ)
          .map((path) =>
            readTextFile(`${place.root}/${path}`, { on: place.on }).catch((): null => null),
          ),
      );
      untracked.forEach((path, index) => {
        const text = index < UNTRACKED_READ ? read[index] : null,
          binary = text?.includes("\0") ?? false,
          hunk = text && !binary ? addedFileHunk(path, text) : null;
        files.push({
          path,
          status: "untracked",
          add: hunk?.add ?? 0,
          del: 0,
          // Unread (past the read limit, unreadable, gone): its line counts aren't known.
          counted: text != null,
          binary,
          patch: "",
          hunks: hunk && hunk.add ? [hunk] : [],
        });
      });
      files.sort((a, b) => a.path.localeCompare(b.path));
      return { files, untrackedLimited: untracked.length > UNTRACKED_READ };
    },
    8,
  );
}

export interface TurnChange {
  turn: Turn;
  files: ChangedFile[];
}

export interface RecentChanges {
  // Every recorded turn read, oldest first, and the latest with both snapshots and their files,
  // newest first.
  turns: Turn[];
  changes: TurnChange[];
  // Saved turns whose snapshots could not be read (expired or unreadable).
  unreadable: number;
}

// How many recent turns the bench reads the changed files of.
export const RECENT_TURNS = 40;
const turnLists = new Map<string, Promise<Turn[]>>();
const fileLists = new Map<string, Promise<ChangedFile[]>>();
const recents = new Map<string, Promise<RecentChanges>>();

// The latest turns with both snapshots, newest first. A continuation can give a turn a new after
// snapshot, so a turn's files are remembered by its snapshots too. One unreadable turn leaves the
// others.
export function recentChanges(place: Place, revision: number) {
  return remember(recents, `${place.key}|${revision}`, async () => {
    const turns = await remember(turnLists, `${place.key}|${revision}`, async () => {
      const { turns } = await loadTurns(exec, place);
      return turns;
    });
    const saved = turns
      .filter((turn) => validTreeOid(turn.before) && validTreeOid(turn.after))
      .reverse()
      .slice(0, RECENT_TURNS);
    const changes: TurnChange[] = [];
    let unreadable = 0;
    // A few at a time: each is two Git commands, possibly on another machine.
    for (let start = 0; start < saved.length; start += 4) {
      const batch = await Promise.all(
        saved.slice(start, start + 4).map((turn) =>
          remember(
            fileLists,
            JSON.stringify([place.key, turn.id, turn.before, turn.after]),
            () => turnFiles(exec, place, turn),
            400,
          ).then(
            (files) => ({ turn, files }),
            (): null => null,
          ),
        ),
      );
      for (const change of batch)
        if (change) changes.push(change);
        else unreadable++;
    }
    return { turns, changes, unreadable };
  });
}

// The live agent terminal that recorded a turn, as the bench addresses it: the recorder saves the
// bare id hc gives inside that machine; a machine-qualified one must name the same machine.
export function turnAddress(turn: Turn, on: string | null) {
  const terminal = turn.terminal;
  if (!terminal) return null;
  const slash = terminal.indexOf("/");
  if (slash < 0) return on ? `${on}/${terminal}` : terminal;
  return terminal.slice(0, slash) === on ? terminal : null;
}

// Files that an agent's recorded turns changed. Snapshots cover the whole checkout, so this says
// the file changed while that agent worked, not that only it changed the file.
export function agentPaths(recent: RecentChanges | null, address: string, on: string | null) {
  const paths = new Set<string>();
  for (const { turn, files } of recent?.changes ?? [])
    if (turnAddress(turn, on) === address) for (const file of files) paths.add(file.path);
  return paths;
}

// A turn's place among the turns its terminal recorded here, from 1.
export function turnNumber(recent: RecentChanges, turn: Turn) {
  const own = recent.turns.filter((each) =>
    turn.terminal ? each.terminal === turn.terminal : each.session === turn.session,
  );
  return own.findIndex((each) => each.id === turn.id) + 1;
}

export interface TreeEntry {
  mode: string;
  oid: string;
}

// A path's entry in a saved tree; null when the tree has no such file.
export async function treeEntry(place: Place, tree: string, path: string) {
  const result = await git(place, ["--literal-pathspecs", "ls-tree", "-z", tree, "--", path]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Cannot read the saved snapshot");
  const entry = result.stdout.split("\0").find((line) => line.endsWith(`\t${path}`));
  if (!entry) return null;
  const [mode, , oid] = entry.slice(0, entry.indexOf("\t")).split(" ");
  return { mode, oid };
}

export async function blobText(place: Place, oid: string) {
  const result = await git(place, ["cat-file", "blob", oid]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Cannot read the saved file");
  return result.stdout;
}

// A saved turn a current line came from, as far as the saved snapshots show: the turn added the
// line, its unchanged neighbours place it here, and it still reads the same. It says the line
// changed during that turn, not that only that turn touched it.
export interface TurnLine {
  turn: Turn;
  number: number;
}

// How many of the newest turns that changed a file are traced into it.
const TURNS_TRACED = 8;
const ZERO_CONTEXT = ["-U0", "--inter-hunk-context=0"];

// Each current line's traced turns, newest first.
async function turnLines(place: Place, path: string, revision: number, lines: string[]) {
  const recent = await recentChanges(place, revision),
    traced = new Map<number, TurnLine[]>();
  const turns = recent.changes
    .filter(({ files }) => files.some((file) => file.path === path && !file.binary))
    .map(({ turn }) => turn)
    .filter((turn) => turn.before && turn.after)
    .slice(0, TURNS_TRACED);
  for (const turn of turns) {
    const diff = (...trees: string[]) =>
      git(place, [
        "--literal-pathspecs",
        "diff",
        ...DIFF_ARGS,
        ...ZERO_CONTEXT,
        ...trees,
        "--",
        path,
      ]);
    // What the turn added, and how its saved file maps to the file now.
    const [added, since, saved] = await Promise.all([
      diff(turn.before, turn.after),
      diff(turn.after),
      treeEntry(place, turn.after, path),
    ]);
    if (added.code !== 0 || since.code !== 0 || !saved) continue;
    const savedLines = textLines(await blobText(place, saved.oid)),
      toNow = lineMapping(since.stdout),
      number = turnNumber(recent, turn);
    for (const line of parseDiffMarks(added.stdout).added) {
      const now = toNow(line);
      if (now && lines[now - 1] === savedLines[line - 1])
        traced.set(now, [...(traced.get(now) ?? []), { turn, number }]);
    }
  }
  return traced;
}

export interface FileModel {
  path: string;
  // The whole file as read; null when it can't be shown (`error` says why).
  text: string | null;
  error: string | null;
  lines: string[];
  // Lines traced to the saved turns that added them, newest first; several turns can share a line.
  turnLines: Map<number, TurnLine[]>;
  // Why recorded turns could not be checked against this file; the file still shows.
  turnsError: string | null;
}

const models = new Map<string, Promise<FileModel>>();
export function fileModel(place: Place, path: string, revision: number) {
  return remember(models, JSON.stringify([place.key, path, revision]), async () => {
    const text = await readTextFile(`${place.root}/${path}`, { on: place.on }).catch(
      (): undefined => undefined,
    );
    const failed = (error: string): FileModel => ({
      path,
      text: null,
      error,
      lines: [],
      turnLines: new Map(),
      turnsError: null,
    });
    if (text === undefined) return failed("Can't read this file. It may be larger than 1 MiB.");
    if (text === null) return failed("This file no longer exists in the checkout.");
    if (text.includes("\0")) return failed("Binary file. Open it in another program.");
    const lines = textLines(text);
    let traced = new Map<number, TurnLine[]>(),
      turnsError: string | null = null;
    try {
      traced = await turnLines(place, path, revision, lines);
    } catch (error) {
      turnsError = errorText(error);
    }
    return { path, text, error: null, lines, turnLines: traced, turnsError };
  });
}

// The file's lines as bat colors them (spans with terminal color numbers): as it is now, or with
// `committed` as the last commit has it (the lines a diff shows removed). Null when bat isn't
// installed, the file can't be read, or there is no commit with it (a new file, a first commit),
// so the code shows plain. The path is an argument, never part of the script.
const colorings = new Map<string, Promise<Span[][] | null>>();
export function fileColors(place: Place, path: string, revision: number, committed = false) {
  return remember(colorings, JSON.stringify([place.key, path, revision, committed]), async () => {
    const result = await exec(
      "sh",
      committed ? ["-c", REVISION_SOURCE, "bat", path, "HEAD:"] : ["-c", NEW_SOURCE, "bat", path],
      { cwd: place.root, on: place.on },
    ).catch((): null => null);
    return result?.code === 0 ? parseAnsi(result.stdout) : null;
  });
}
