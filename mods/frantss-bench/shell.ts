// The bench's frame of reference: the projects (repositories) and their worktrees (spaces), and
// in the shown worktree its agents and terminals, the selected tab and subtab, and the terminal
// drawer. Every block derives the same answer from Herdr's live state and the shared view.
import type { Context } from "gpui-kit";
import type { AgentInfo, PaneInfo, SpaceInfo } from "herdr";
import { agents, machines, notify, panes, run, spaces, terminals } from "herdr";
import { loadAgentTranscript, type TranscriptSnapshot } from "./agent-transcript.ts";
import { agentLabel, STATUS_PHRASES } from "./agents.ts";
import {
  cleanWorkspaces,
  openCleanWorkspace,
  workspaceHidden,
  workspacePresentation,
  type CleanWorkspace,
} from "./clean-workspaces.ts";
import {
  agentPaths,
  recentChanges,
  turnAddress,
  worktreeDiff,
  type DiffFile,
  type RecentChanges,
  type WorktreeDiff,
} from "./data.ts";
import type { Hunk } from "./code.ts";
import { chatTurns } from "./conversation.ts";
import { editedPaths } from "./decision-queue.ts";
import { lastVisited, shownTab } from "./navigation.ts";
import { paneName } from "./pane-names.ts";
import {
  isKept,
  keptKey,
  lastSpaces,
  requestFocus,
  revision,
  updateWorktree,
  worktreeView,
  type LineNote,
  type Place,
  type Sub,
  type TabRef,
  type WorktreeView,
} from "./store.ts";
import { Loader, PlaceTracker } from "./track.ts";

// The layout's blocks the bench shows and hides. The slot is the floating panel that holds the
// drawer's head and the terminal block, under the view or (for a full terminal) in its place.
export const VIEW = "bench-view";
export const SLOT = "bench-drawer-slot";
export const PANEL = "bench-drawer-panel";
export const DRAWER = "bench-drawer";
export const TERMINAL = "bench-terminal";
export const SUBNAV = "bench-subnav";
export const DECISION = "bench-decision";
// The drawer slot's height: its 6px padding above and below the panel, which is 232px (its 40px
// head over the terminal), or 170px in a worktree without agents.
export const DRAWER_SLOT = 6 + 232 + 6;
export const DRAWER_SLOT_EMPTY = 6 + 170 + 6;

export interface Worktree {
  space: SpaceInfo;
  view: WorktreeView;
  agents: AgentInfo[];
  // Terminal panes that are not agents, in tab order.
  terminals: PaneInfo[];
  tab: TabRef | null;
  agent: AgentInfo | null;
  terminal: PaneInfo | null;
  sub: Sub;
  full: boolean;
}

export const activeSpace = () => spaces().find((space) => space.active) ?? null;

// The terminal panes of a space that are not agents.
function terminalPanes(space: SpaceInfo) {
  const order = new Map(space.tabs.map((tab) => [tab.id, tab.index]));
  return panes()
    .filter(
      (pane) =>
        order.has(pane.tab) &&
        pane.terminal &&
        !pane.mod &&
        pane.status == null &&
        !pane.program?.agent,
    )
    .sort((a, b) => order.get(a.tab) - order.get(b.tab));
}

export function worktreeOf(space: SpaceInfo): Worktree {
  const view = worktreeView(space.id),
    here = agents().filter((agent) => agent.space === space.id),
    terminals = terminalPanes(space);
  const tab = shownTab(
    view.tab,
    view.back,
    here.map((agent) => agent.address),
    terminals.map((pane) => pane.terminal),
  );
  const agent = tab?.kind === "agent" ? here.find((each) => each.address === tab.id) : null,
    terminal = tab?.kind === "terminal" ? terminals.find((pane) => pane.terminal === tab.id) : null,
    chat = tab?.kind === "agent" || tab?.kind === "new";
  let sub: Sub = view.sub ?? (chat ? "chat" : "files");
  if (sub === "chat" && !chat) sub = "files";
  return {
    space,
    view,
    agents: here,
    terminals,
    tab,
    agent: agent ?? null,
    terminal: terminal ?? null,
    sub,
    full: Boolean(terminal),
  };
}

export const activeWorktree = () => {
  const space = activeSpace();
  return space ? worktreeOf(space) : null;
};

export const terminalName = (pane: PaneInfo) => paneName(pane) || pane.program?.name || "terminal";
export const agentName = (wt: Worktree, agent: AgentInfo) => agentLabel(agent, wt.agents);

// Where a sent note stands, from what Herdr knows: the agent's status now, or that it ended.
export function noteStatus(note: LineNote) {
  const live = agents().find((agent) => agent.address === note.agent);
  return live ? `${note.agentName} ${STATUS_PHRASES[live.status]}` : `${note.agentName} has ended`;
}

// The tab the drawer shows: the one chosen there while it lives, else the first terminal, else
// the selected agent's own terminal.
export function drawerPane(wt: Worktree): PaneInfo | null {
  const all = panes();
  const chosen = wt.view.drawerTerminal
    ? all.find((pane) => pane.terminal === wt.view.drawerTerminal)
    : null;
  if (chosen && wt.space.tabs.some((tab) => tab.id === chosen.tab)) return chosen;
  return (
    wt.terminals[0] ??
    (wt.agent ? all.find((pane) => pane.terminal === wt.agent.address) : null) ??
    null
  );
}

// The side code panel belongs to the agent's conversation, so another agent starts without it.
export function selectAgent(wt: Worktree, address: string) {
  updateWorktree(wt.space.id, (view) => ({
    tab: { kind: "agent", id: address },
    code: wt.agent?.address === address ? view.code : null,
  }));
}

// The New agent composer, with the keyboard in its task box (that worktree's, not another's).
export function selectNewAgent(wt: Worktree) {
  updateWorktree(wt.space.id, () => ({ tab: { kind: "new" }, sub: "chat" }));
  requestFocus("composer", { space: wt.space.id, address: null });
}

// Reply and Send back: the selected agent's Chat with the keyboard in that agent's composer. The
// request names the agent, so it never lands in another agent's composer.
export function reply(wt: Worktree, mode: "reply" | "send-back") {
  if (!wt.agent) return;
  selectSub(wt, "chat");
  requestFocus("composer", { space: wt.space.id, address: wt.agent.address }, mode);
}

// A terminal tab shows that terminal full size, in place of the subtabs. The worktree bar, which
// owns the terminal block, binds it.
export function selectTerminal(wt: Worktree, pane: PaneInfo) {
  updateWorktree(wt.space.id, (view) => ({
    tab: { kind: "terminal", id: pane.terminal },
    back: wt.agent?.address ?? view.back,
  }));
}

// The agent a full terminal returns to: the one it was opened from while it lives, else the first.
export function backAgent(wt: Worktree) {
  return wt.agents.find((agent) => agent.address === wt.view.back) ?? wt.agents[0] ?? null;
}

export function leaveTerminal(wt: Worktree) {
  const back = backAgent(wt);
  updateWorktree(wt.space.id, () => ({ tab: back ? { kind: "agent", id: back.address } : null }));
}

export function selectSub(wt: Worktree, sub: Sub) {
  const back = wt.full ? backAgent(wt) : null;
  updateWorktree(wt.space.id, () => ({
    sub,
    // From a full terminal, a subtab goes back to the worktree's agent.
    ...(wt.full ? { tab: back ? { kind: "agent" as const, id: back.address } : null } : {}),
  }));
}

export function toggleDrawer(wt: Worktree, open = !wt.view.drawer) {
  updateWorktree(wt.space.id, () => ({ drawer: open }));
}

export function chooseDrawerTerminal(wt: Worktree, pane: PaneInfo) {
  updateWorktree(wt.space.id, () => ({ drawer: true, drawerTerminal: pane.terminal }));
}

// Type here: the keyboard in a terminal the Bench shows, named exactly: the full view's terminal,
// else the drawer's, which opens on it. Worktrees.sync gives the keyboard only once the Bench's
// terminal block shows exactly that terminal, never its pane in a hidden tab.
export function typeHere(
  wt: Worktree,
  pane: PaneInfo | null = wt.full ? wt.terminal : drawerPane(wt),
) {
  if (!pane?.terminal) return;
  if (!wt.full) chooseDrawerTerminal(wt, pane);
  requestFocus("terminal", { space: wt.space.id, address: pane.terminal });
}

const tabKey = (tab: TabRef | null) => (tab ? `${tab.kind}:${"id" in tab ? tab.id : ""}` : "");

// The selected tab moves by `step` through agents, then terminals.
export function stepTab(wt: Worktree, step: number) {
  const tabs: { kind: "agent" | "terminal"; id: string }[] = [
    ...wt.agents.map((agent) => ({ kind: "agent" as const, id: agent.address })),
    ...wt.terminals.map((pane) => ({ kind: "terminal" as const, id: pane.terminal })),
  ];
  if (!tabs.length) return;
  const at = tabs.findIndex((tab) => tabKey(tab) === tabKey(wt.tab));
  const next = tabs[(at + step + tabs.length) % tabs.length];
  if (next.kind === "terminal") {
    const pane = wt.terminals.find((each) => each.terminal === next.id);
    if (pane) selectTerminal(wt, pane);
  } else selectAgent(wt, next.id);
}

// A project: the workspaces of one repository on one machine (all its worktrees), or one folder.
// `key` is its first workspace's; `keys` are all of its workspaces', since a workspace can join
// the project only once its repository is known.
export interface Project {
  key: string;
  keys: string[];
  workspace: CleanWorkspace;
  machine: string | null;
  spaceIds: string[];
}

// The rail's workspaces, with those whose open worktrees share a repository joined: worktrees
// opened from another tool can start as their own workspace until the clean layout has seen them.
// `commonOf` gives a space's resolved repository folder, or null while unknown.
export function projectList(commonOf: (space: string) => string | null): Project[] {
  const active = activeSpace()?.id;
  const projects: (Project & { commons: Set<string> })[] = [];
  for (const workspace of cleanWorkspaces()) {
    if (workspaceHidden(workspace) && !workspace.spaceIds.includes(active)) continue;
    const commons = workspace.spaceIds.map(commonOf).filter(Boolean);
    const same = projects.find(
      (project) =>
        project.machine === workspace.machine &&
        commons.some((common) => project.commons.has(common)),
    );
    if (same) {
      same.keys.push(workspace.key);
      same.spaceIds.push(...workspace.spaceIds);
      for (const common of commons) same.commons.add(common);
      continue;
    }
    projects.push({
      key: workspace.key,
      keys: [workspace.key],
      workspace,
      machine: workspace.machine,
      spaceIds: [...workspace.spaceIds],
      commons: new Set(commons),
    });
  }
  return projects;
}

// Whether a project's machine is offline or its layout can't be reached from here.
export const machineUnavailable = (machine: string | null) =>
  machines().find((each) => each.name === machine)?.layout === "unavailable";

// Shows a project: the worktree you visited last there (remembered under any of its workspaces'
// keys), else its first open one. With none open, opens its folder on its machine, unless that
// machine is unavailable (it would fail there).
export function openProject(project: Project) {
  const open = spaces().filter((space) => project.spaceIds.includes(space.id)),
    last = lastVisited(project.keys, lastSpaces(), (id) => open.some((space) => space.id === id)),
    target = open.find((space) => space.id === last) ?? open[0];
  if (target) run("space.select", { id: target.id });
  else if (machineUnavailable(project.machine))
    notify({
      title: `Can't open ${workspacePresentation(project.workspace).name}`,
      body: `${project.machine ?? "This Mac"} is unavailable.`,
      level: "error",
    });
  else openCleanWorkspace(project.workspace);
}

// Resolves each open space's repository once per checkout, for projectList.
export class Commons {
  trackers = new Map<string, PlaceTracker>();

  of(space: string, cx: Context) {
    const info = spaces().find((each) => each.id === space);
    let tracker = this.trackers.get(space);
    if (!tracker) {
      tracker = new PlaceTracker();
      this.trackers.set(space, tracker);
    }
    return tracker.current(info, cx)?.common ?? null;
  }

  prune() {
    const live = new Set(spaces().map((space) => space.id));
    for (const id of this.trackers.keys()) if (!live.has(id)) this.trackers.delete(id);
  }
}

// One read per session state, shared by every block's data; the oldest go past this many.
const sessionReads = new Map<string, Promise<TranscriptSnapshot>>();
const SESSION_READS = 32;

// What the shown worktree's checkout holds: its uncommitted changes and its recorded turns, and
// the sessions of its agents whose harness records no turns. Navigation needs only the checkout
// (`locate`); content blocks also read its changes (`load`).
export class WorktreeData {
  tracker = new PlaceTracker();
  diff = new Loader<WorktreeDiff>();
  recent = new Loader<RecentChanges>();
  // By agent terminal address: the session of a stopped agent with no turn recorded here.
  sessions = new Map<string, Loader<TranscriptSnapshot>>();
  place: Place | null = null;
  // The space `place` was found for.
  space: string | null = null;

  // The checkout of the worktree's folder on its machine, without reading Git's changes or turns.
  locate(space: SpaceInfo | null, cx: Context) {
    this.place = this.tracker.current(space, cx);
    this.space = this.place ? space.id : null;
    return this.place;
  }

  load(space: SpaceInfo | null, cx: Context) {
    const place = this.locate(space, cx);
    if (!place) return null;
    const rev = revision(place);
    this.diff.want(`${place.key}|${rev}`, () => worktreeDiff(place, rev), cx);
    this.recent.want(`${place.key}|${rev}`, () => recentChanges(place, rev), cx);
    this.readSessions(space, place, cx);
    return place;
  }

  // A stopped agent whose turns aren't recorded here answers for the files its own edit tools
  // touched, so its session is read again whenever its status changes.
  readSessions(space: SpaceInfo, place: Place, cx: Context) {
    if (!this.turns) return;
    const records = new Map(terminals().map((record) => [record.address, record])),
      stopped = new Set<string>();
    for (const agent of agents()) {
      if (agent.space !== space.id || agent.status === "working" || agent.status === "blocked")
        continue;
      if (this.recorded(agent.address)) continue;
      stopped.add(agent.address);
      let session = this.sessions.get(agent.address);
      if (!session) {
        session = new Loader<TranscriptSnapshot>();
        this.sessions.set(agent.address, session);
      }
      const record = records.get(agent.address),
        key = JSON.stringify([
          agent.address,
          agent.status,
          agent.seq,
          place.on,
          record?.labels?.["frantss.session"] ?? null,
          record?.labels?.["frantss.session.leaf"] ?? null,
        ]);
      session.want(
        key,
        () => {
          let pending = sessionReads.get(key);
          if (!pending) {
            pending = loadAgentTranscript(record ?? { address: agent.address, app: agent.app }, {
              on: place.on,
            });
            sessionReads.set(key, pending);
            if (sessionReads.size > SESSION_READS)
              sessionReads.delete(sessionReads.keys().next().value);
          }
          return pending;
        },
        cx,
      );
    }
    for (const address of this.sessions.keys())
      if (!stopped.has(address)) this.sessions.delete(address);
  }

  // Whether the agent recorded a turn in this checkout.
  recorded(address: string) {
    const place = this.place;
    return Boolean(
      place && this.turns?.turns.some((turn) => turnAddress(turn, place.on) === address),
    );
  }

  // Whether this data is that worktree's: read later than it was found (a key, a deferred pass),
  // another worktree may show by then.
  serves(space: SpaceInfo) {
    return Boolean(this.place) && this.space === space.id;
  }

  get changes() {
    return this.place ? this.diff.for(`${this.place.key}|`) : null;
  }

  get turns() {
    return this.place ? this.recent.for(`${this.place.key}|`) : null;
  }

  // Every uncommitted changed file, or the ones the agent's recorded turns changed.
  files(agent: string | null): DiffFile[] {
    const diff = this.changes;
    if (!diff || !this.place) return [];
    const paths = agent ? agentPaths(this.turns, agent, this.place.on) : null;
    return paths ? diff.files.filter((file) => paths.has(file.path)) : diff.files;
  }

  // Their changes.
  hunks(agent: string | null): Hunk[] {
    return this.files(agent).flatMap((file) => file.hunks);
  }

  // The agent's changes not yet kept.
  unkept(agent: string) {
    const place = this.place;
    return place
      ? this.hunks(agent).filter((hunk) => !isKept(keptKey(place, hunk.path, hunk.key)))
      : [];
  }
}

// The worktree files an agent's session edited, by session (each read is a new snapshot).
const sessionEdits = new WeakMap<TranscriptSnapshot, Set<string>>();

// The uncommitted changed files an agent answers for: the ones its recorded turns changed, or, for
// an agent whose harness records no turns here, the ones its own edit tools touched in its session
// (none when the session can't be read as its own). Null while any of that is still being read.
export function reviewFiles(data: WorktreeData, agent: AgentInfo): DiffFile[] | null {
  const diff = data.changes,
    place = data.place;
  if (!diff || !place || !data.turns) return null;
  if (data.recorded(agent.address)) return data.files(agent.address);
  const session = data.sessions.get(agent.address);
  if (!session?.value) return session?.error ? [] : null;
  const snapshot = session.value;
  if (snapshot.error || snapshot.provenance !== "labelled") return [];
  let paths = sessionEdits.get(snapshot);
  if (!paths) {
    paths = editedPaths(chatTurns(snapshot.items), place.root);
    sessionEdits.set(snapshot, paths);
  }
  return diff.files.filter((file) => paths.has(file.path));
}

// What the selected agent waits on, if anything: a question, or its changes not yet kept.
export type Decision =
  | { kind: "question"; agent: AgentInfo }
  | { kind: "review"; agent: AgentInfo; count: number; files: DiffFile[] };

export function decisionFor(wt: Worktree | null, data: WorktreeData): Decision | null {
  const agent = wt?.agent;
  if (!agent) return null;
  if (agent.status === "blocked") return { kind: "question", agent };
  if (agent.status === "working" || !data.serves(wt.space)) return null;
  const place = data.place,
    unkept = (file: DiffFile) =>
      file.hunks.filter((hunk) => !isKept(keptKey(place, hunk.path, hunk.key))).length,
    files = (reviewFiles(data, agent) ?? []).filter((file) => unkept(file) > 0),
    count = files.reduce((sum, file) => sum + unkept(file), 0);
  return count ? { kind: "review", agent, count, files } : null;
}
