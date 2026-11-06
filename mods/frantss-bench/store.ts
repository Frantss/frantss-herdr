// The bench's state that its blocks share (Herdr's shared state, kept across restarts): what each
// worktree shows (its selected agent or terminal tab, subtab, drawer, file and change), reviewed
// changes, the notes you sent agents about lines (read only now), and a revision the refresher
// raises when the checkout changes on disk, which makes every block read it again.
import { setShared, shared } from "herdr";
import { visit } from "./navigation.ts";

// A checkout on a machine: `key` is JSON [machine, root]. `common` is the repository's shared Git
// folder, the same for every worktree of one repository.
export interface Place {
  key: string;
  root: string;
  gitDir: string;
  common: string;
  on: string | null;
}

export type Sub = "chat" | "files";
// The selected tab in a worktree's agent and terminal row: an agent (its Chat), a terminal (shown
// full size) or the new-agent composer. `id` is the full terminal address.
export type TabRef = { kind: "agent" | "terminal"; id: string } | { kind: "new" };

export interface WorktreeView {
  tab: TabRef | null;
  // The agent a full terminal was opened from, for Back.
  back: string | null;
  sub: Sub | null;
  // The terminal drawer under the subtabs, and the terminal it shows.
  drawer: boolean;
  drawerTerminal: string | null;
  // Files: the tree's filter (all files, or changed files with their diff), the open file and its
  // selected line, and in Changed the selected change.
  filter: "all" | "changed";
  hunk: string | null;
  file: string | null;
  line: number | null;
  // Chat: the file a tool row opened beside the conversation, and that row.
  code: { path: string; line: number | null; item: string | null } | null;
  // Chat: earlier turns shown.
  earlier: boolean;
  at: number;
}

const VIEWS = "frantss-bench.worktrees";
const KEPT = "frantss-bench.kept";
const NOTES = "frantss-bench.notes";
const REVISION = "frantss-bench.revision";
const LAST_SPACE = "frantss-bench.lastSpace";
const WORKTREES_KEPT = 60;
const KEPT_LIMIT = 1000;

export const EMPTY_VIEW: WorktreeView = {
  tab: null,
  back: null,
  sub: null,
  drawer: false,
  drawerTerminal: null,
  filter: "all",
  hunk: null,
  file: null,
  line: null,
  code: null,
  earlier: false,
  at: 0,
};

// A view as stored, in today's shape: a stored Changes subtab is now Files with its Changed filter,
// and the old Changes scope is dropped.
function stored(view: Record<string, unknown> = {}): WorktreeView {
  const { sub, scope: _scope, ...rest } = view;
  return sub === "changes"
    ? { ...EMPTY_VIEW, ...rest, sub: "files", filter: "changed" }
    : { ...EMPTY_VIEW, ...rest, sub: (sub as Sub | null) ?? null };
}
const views = () => (shared(VIEWS) as Record<string, Record<string, unknown>> | null) ?? {};

// One worktree's view, by its space id.
export function worktreeView(space: string | null | undefined): WorktreeView {
  return (space && stored(views()[space])) || EMPTY_VIEW;
}

export function updateWorktree(
  space: string,
  change: (view: WorktreeView) => Partial<WorktreeView>,
) {
  const all = views(),
    current = stored(all[space]),
    next = { ...current, ...change(current), at: Date.now() };
  // Keeps the most recently used worktrees.
  const kept = Object.entries({ ...all, [space]: next })
    .sort((a, b) => Number(b[1].at ?? 0) - Number(a[1].at ?? 0))
    .slice(0, WORKTREES_KEPT);
  setShared(VIEWS, Object.fromEntries(kept));
}

// The worktree last shown in each project, and when, so choosing the project returns there. A
// project can be remembered under several workspace keys (a workspace joins its repository's
// project once Git answers), so the newest visit decides, not the key. Entries stored before the
// time was kept read as visited at 0: older than any visit since.
export interface Remembered {
  space: string;
  at: number;
}
export function lastSpaces(): Record<string, Remembered> {
  const all = (shared(LAST_SPACE) as Record<string, string | Remembered> | null) ?? {};
  return Object.fromEntries(
    Object.entries(all).map(([key, entry]) => [
      key,
      typeof entry === "string" ? { space: entry, at: 0 } : entry,
    ]),
  );
}

// Records a visit unless it is already the newest one (see `visit`).
export function rememberSpace(project: string, space: string) {
  const next = visit(lastSpaces(), project, space, Date.now());
  if (next) setShared(LAST_SPACE, next);
}

// A reviewed change: one hunk's exact text in one file of one checkout. Any later edit to the
// hunk makes it a different change, which is then not reviewed.
export const keptKey = (place: Place, path: string, hunk: string) =>
  JSON.stringify([place.on, place.gitDir, path, hunk]);

export const isKept = (key: string) => ((shared(KEPT) as string[] | null) ?? []).includes(key);

export function setKept(key: string, kept: boolean) {
  const all = ((shared(KEPT) as string[] | null) ?? []).filter((entry) => entry !== key);
  setShared(KEPT, kept ? [...all, key].slice(-KEPT_LIMIT) : all);
}

// A note you sent an agent about one line, as the line read when you sent it. Notes are no longer
// written; the ones sent before still show under their lines.
export interface LineNote {
  id: string;
  place: string;
  path: string;
  line: number;
  quote: string;
  text: string;
  // The agent's full terminal address, its name and program then.
  agent: string;
  agentName: string;
  agentKind: string;
  sentAt: number;
}

export const lineNotes = () => (shared(NOTES) as LineNote[] | null) ?? [];

// Where the keyboard should go next, latched so a block that is shown (or first starts) after the
// request still takes it. A request names exactly who it is for: the worktree (space id) and a
// full terminal address: the agent whose composer it is, or the terminal to type in (taken once
// the Bench's terminal block shows exactly it); null for the worktree's New agent task or view.
// Only that block takes it, once, so a request (and its reply or send-back mode) never moves to
// another worktree, agent or terminal, nor to whichever one shows after it ended.
const FOCUS = "frantss-bench.focus";
// A request older than this is stale: a block shown much later doesn't take the keyboard.
const FOCUS_MS = 5000;
export type FocusTarget = "composer" | "view" | "terminal";
export interface FocusFor {
  space: string;
  address: string | null;
}
interface FocusRequest extends FocusFor {
  target: FocusTarget;
  mode: string | null;
  at: number;
}
const focusMatches = (request: FocusRequest | null, target: FocusTarget, to: FocusFor) =>
  request?.target === target && request.space === to.space && request.address === to.address;

export const requestFocus = (target: FocusTarget, to: FocusFor, mode: string | null = null) =>
  setShared(FOCUS, { target, space: to.space, address: to.address, mode, at: Date.now() });

// The request for this target and recipient newer than `seen`, or null.
export function focusRequest(
  target: FocusTarget,
  seen: number,
  to: FocusFor,
): { at: number; mode: string | null } | null {
  const request = shared(FOCUS) as FocusRequest | null;
  return focusMatches(request, target, to) &&
    request.at > seen &&
    Date.now() - request.at < FOCUS_MS
    ? { at: request.at, mode: request.mode ?? null }
    : null;
}

// Whether `at` is still the newest focus request, and still for this target and recipient: a
// later one, for any block, supersedes it.
export function focusStillLatest(target: FocusTarget, at: number, to: FocusFor) {
  const request = shared(FOCUS) as FocusRequest | null;
  return focusMatches(request, target, to) && request.at === at;
}

export const revision = (place: Place | null) =>
  (place && ((shared(REVISION) as Record<string, number> | null) ?? {})[place.key]) || 0;

export function bumpRevision(place: Place) {
  const all = (shared(REVISION) as Record<string, number> | null) ?? {};
  setShared(REVISION, { ...all, [place.key]: (all[place.key] ?? 0) + 1 });
}
