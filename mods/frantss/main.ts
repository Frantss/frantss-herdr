import type { Context, AsyncContext, Element, KeyEvent, Task, FocusHandle } from "gpui-kit";
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  spaces,
  panes,
  props,
  run,
  theme,
  setAgentOrder,
  openOverlay,
  exec,
  shared,
  setShared,
  pickFolder,
  hc,
  nextCommand,
  notify,
  terminals,
  layout,
} from "herdr";

import type { AgentInfo, SpaceInfo, TabInfo, PaneInfo, Program } from "herdr";
import {
  age,
  closedAgents,
  historyArgv,
  recordAgents,
  resumeArgv,
  settleAgents,
  type AgentRecord,
  type CoreTerminal,
} from "./closed.ts";
import { button } from "./button.ts";
import { paneName, tabName, threadTitle, prunePaneNames } from "./pane-names.ts";
import { hcOrToast } from "./agent-hc.ts";
import { confirmForgetHistory, openAgentTab } from "./closed-agent-actions.ts";
import {
  AGENT_PRS,
  CLOSED_AGENTS,
  PR_STATES,
  SHOW_AGENT_PRS,
  isOpen,
  mostUrgentPr,
  prLinks,
  trackedAgents,
  type AgentPr,
  type PrLink,
} from "./agent-prs.ts";
import { AgentPrTracker } from "./agent-pr-tracker.ts";
import {
  SESSION_LABEL,
  CONTEXT_LABEL,
  usesContextLabel,
  contextUsage,
  tokenCount,
  usageLineArgv,
  usedPercent,
  type ContextUsage,
} from "./context.ts";
import { SUBSCRIPTION_LAUNCH, SUBSCRIPTION_READER } from "./subscription-reader.ts";
import {
  SUBSCRIPTION_REFRESH_MS,
  SUBSCRIPTIONS,
  SubscriptionUsage,
  peakWindow,
  resetIn,
  usageWindow,
} from "./subscriptions.ts";
import { stampStatuses, type StatusStamps } from "./status-since.ts";
import { BRANCH_STATUS_ARGS, parseBranchStatus, type BranchStatus } from "./branch-status.ts";
import { assignColors } from "./workspace-colors.ts";
import { WorktreeDiscovery, type Worktree, type WorktreeTarget } from "./worktrees.ts";
import {
  inspectWorktree,
  removeWorktree,
  planWorktreeRemoval,
  removeWorktrees,
  type RemovalTarget,
  type RemovalPlan,
} from "./worktree-removal.ts";
import { refreshAgents } from "./known-agents.ts";
import { savedWorkspaces, WORKSPACES, type SavedWorkspace } from "./workspaces.ts";
import { spaceName } from "./space-names.ts";
import { findNode, type LayoutNode } from "./panel.ts";
import {
  cleanSavedWorkspaces,
  cleanWorkspaces,
  forgetCleanWorkspace,
  hiddenWorkspaceAttention,
  openCleanManager,
  openCleanPicker,
  openCleanWorkspace,
  publishCleanCatalog,
  showAllWorkspaces,
  workspaceHidden,
  workspacePresentation,
  type CleanWorkspace,
} from "./clean-workspaces.ts";
import { workspaceColor } from "./clean-colors.ts";
import {
  refreshWorkspaceClones,
  workspaceCloneJobs,
  workspaceMachineReady,
} from "./clean-workspace-operations.ts";
import { cleanAgentSections, mergeCleanCatalog } from "./clean-rail.ts";

type Theme = Record<string, `#${string}`>;
type RepositoryLookup = {
  repo: string | null;
  top: string | null;
  checkout: "main" | "linked" | null;
};
type NamedWorkspace = SavedWorkspace & { key: string; repo: boolean; name: string };
type SpaceGroup = {
  key: string;
  repo: boolean;
  name: string;
  folder: string;
  local: boolean;
  spaces: SpaceInfo[];
};
type WorkspaceSnapshot = {
  spaces: SpaceInfo[];
  leadByTab: Map<string, PaneInfo>;
  panesByTab: Map<string, PaneInfo[]>;
  cwdBySpace: Map<string, string>;
  placeBySpace: Map<string, string>;
};
type RailRow = {
  id: string;
  current?: boolean;
  lit?: boolean;
  dim?: boolean;
  strong?: boolean;
  indent?: number;
  lead?: Element | false;
  text: string;
  // Dim context after the text, such as an agent's space.
  tail?: Element;
  value?: string | Element;
  end?: Element;
  activate?: (cx: Context) => unknown;
  focus?: FocusHandle;
  controlFocus?: FocusHandle[];
  onMenu?: () => unknown;
  // Controls shown in place of `value` and `end` while the row is hovered.
  hoverEnd?: Element;
  collapsed?: boolean;
  connector?: string;
  // No first column: the row starts at its edge (a workspace, which no ❯ marks).
  flush?: boolean;
  agent?: boolean;
};
type RailSection = {
  id: string;
  title: string;
  count?: number;
  status?: string;
  action?: Element;
  // Shown at the header's end while the section is closed: its most urgent status.
  urgent?: string;
  rows: RailRow[];
};

const GROUPS = [
  { status: "blocked", label: "Needs you" },
  { status: "done", label: "Unread" },
  { status: "working", label: "Working" },
  { status: "idle", label: "Idle" },
];

// The rail places every item itself, so items, markers and the bar can glide between places.
// `emptyGap`: after a section with no rows, so empty agent groups sit close together.
const RAIL = { pad: 16, header: 24, row: 28, rowGap: 2, sectionGap: 20, emptyGap: 10 };
// Close to the site's dock ease (300ms, no overshoot); gpui-kit has no cubic-bezier easing.
const GLIDE = { response: 300, damping: 1 };
const glide = (e: Element, y: number) => e.absolute().top(y).spring("top", GLIDE);
// A 4px meter's bar, filled to `percent`: red from 90%, muted when stale. Callers set its width.
const meterBar = (t: Theme, percent: number, stale = false) =>
  div()
    .h(4)
    .rounded(2)
    .bg(t.input)
    .child(
      div()
        .h_full()
        .rounded(2)
        .w(`${percent}%`)
        .bg(stale ? t.muted : percent >= 90 ? t.blocked : t.accent),
    );
// How often the focused agent's context is read again, while its session file may change.
const CONTEXT_REFRESH_MS = 5000;

const icon = (t: Theme, program: Program, size = 14) =>
  !program?.icon
    ? null
    : (program.tint ? svg(program.icon).text_color(t.muted) : image(program.icon))
        .size(size)
        .flex_none();
// The workspace tree's icon column: each level has its own icon, so rows read apart at a glance.
const treeIcon = (t: Theme, source: string) => svg(source).size(12).flex_none().text_color(t.dim);
const programIcon = (t: Theme, program: Program) =>
  icon(t, program, 12) ?? treeIcon(t, "mods/workspace-chrome/terminal.svg");
// Only blocked pulses: a loop redraws the whole window every frame, and agents work for long stretches.
const dot = (t: Theme, status: string) =>
  div()
    .size(6)
    .rounded(3)
    .flex_none()
    .bg(t[status] ?? t.dim)
    .when(status === "blocked", (e) => e.loop("opacity", { from: 0.35, to: 1, period: 900 }));

// Opens the right-click menu with the props Herdr gives it: `tab` names which menu, `target` what it acts on.
// A popup is as tall as its items; height is only the most.
const menu = (tab: string, target: Record<string, unknown>) =>
  openOverlay({
    mod: "frantss-menu",
    kind: "popup",
    width: 320,
    height: 440,
    props: { tab, target },
  });
const openThread = (target: Record<string, unknown>) =>
  openOverlay({
    mod: "frantss-thread",
    kind: "popup",
    width: 260,
    height: 420,
    props: target,
  });

// A space's or tab's status dot, only when something in it is going on.
const statusDot = (t: Theme, status: string) =>
  status && status !== "idle" ? dot(t, status) : null;
// The rail's + is this wide, so rows without one can keep their dots in the same column.
const PLUS_WIDTH = 20;
const URGENT = GROUPS.map((g) => g.status).filter((status) => status !== "idle");
const mostUrgent = (statuses: string[]) => URGENT.find((status) => statuses.includes(status));
// Agent ages are in minutes, so the rail renders again this often.
const AGE_REFRESH_MS = 30_000;
// Agents' PR links are compared this often; a lookup runs only when they change or are due.
const PR_LINKS_MS = 2000;
// A place's ahead/behind counts are read again at the first render after this long.
const BRANCH_REFRESH_MS = 60_000;
const DEFAULT_BRANCHES = new Set(["main", "master"]);

const base = (path: string) => path.replace(/\/+$/, "").split("/").pop();
// A repo's own folder from its git folder (`frantssb/.git`); a bare repo is its git folder (`frantssb.git`).
const repoRoot = (gitDir: string) => gitDir.replace(/\/\.git$/, "");
const repoName = (gitDir: string) => base(repoRoot(gitDir)).replace(/\.git$/, "");
const repositoryLookups = new Map<string, Promise<RepositoryLookup>>();

function discoverRepository(key: string): Promise<RepositoryLookup> {
  let lookup = repositoryLookups.get(key);
  if (!lookup) {
    const [on, cwd] = JSON.parse(key);
    lookup = (async () => {
      const git = (args: string[]) => exec("git", args, { cwd, on }).catch((): null => null);
      const [common, top] = await Promise.all([
        git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
        git(["rev-parse", "--show-toplevel"]),
      ]);
      const repo = common?.code === 0 ? common.stdout.trim() : null;
      const checkout =
        repo && top?.code === 0 ? (repo === `${top.stdout.trim()}/.git` ? "main" : "linked") : null;
      return { repo, top: top?.code === 0 ? top.stdout.trim() : null, checkout };
    })();
    repositoryLookups.set(key, lookup);
  }
  return lookup;
}

const folderKey = (folder: string) => JSON.stringify([null, folder]);
// Each space's workspace key, published by the rail for other panels (the agent graph's Workspace filter).
const SPACE_WORKSPACES = "frantss.spaceWorkspaces";
// What you closed in the rail, kept in shared state (persisted): sections by id ("spaces" or an agent
// status), workspaces as "workspace:<key>". Spaces are closed unless active, so for them it keeps what
// you chose either way: "space:<id>:closed" or "space:<id>:open".
const COLLAPSED = "frantss.collapsed";
const collapsedIds = () => (shared(COLLAPSED) as string[] | null) ?? [];
const toggleCollapsed = (id: string) =>
  setShared(
    COLLAPSED,
    collapsedIds().includes(id)
      ? collapsedIds().filter((other) => other !== id)
      : [...collapsedIds(), id],
  );
// The clean layout (props `variant: "clean"`) keeps its own disclosure state, so it starts as designed
// whatever the frantss layout kept. Workspaces, spaces and settled tabs use the ids above; "open:<id>"
// opens a section that starts closed (working, idle, closed); "worktrees-shown:<key>" lists a
// workspace's Other worktrees, which its menu asks for.
const CLEAN_COLLAPSED = "frantss.clean.collapsed";
const cleanIds = () => (shared(CLEAN_COLLAPSED) as string[] | null) ?? [];
const toggleClean = (id: string) =>
  setShared(
    CLEAN_COLLAPSED,
    cleanIds().includes(id) ? cleanIds().filter((other) => other !== id) : [...cleanIds(), id],
  );
const isClean = () => props()?.variant === "clean";
// Drops a workspace's Other worktrees row until its menu asks for it again.
const hideCleanWorktrees = (key: string) =>
  setShared(
    CLEAN_COLLAPSED,
    cleanIds().filter((id) => id !== `worktrees-shown:${key}` && id !== `worktrees:${key}`),
  );
// The clean header owns usage refreshes; the rail and menus read its shared snapshot.
const CLEAN_USAGE = "frantss.clean.usage";
const CLEAN_WINDOW_WIDTH = "frantss.clean.windowWidth";
// Each repository's last batch worktree removal, by workspace key: { at, removed, skipped }.
const WORKTREE_REMOVALS = "frantss.clean.worktreeRemovals";
// Clone jobs that can still change, which the rail checks on its worktree timer.
const UNRESOLVED_CLONES: Record<string, true> = {
  starting: true,
  running: true,
  authentication: true,
  unknown: true,
};
// The clean rail widths below which the hidden-attention badge drops its word.
const NARROW_RAIL = 200;
// A static icon and a word for each status: the clean layout never pulses and never relies on color.
const STATE_WORDS: Record<string, string> = {
  blocked: "Needs you",
  done: "Unread",
  working: "Working",
  idle: "Idle",
};
const stateIcon = (t: Theme, status: string, size = 12) =>
  svg(`mods/frantss/state-${status}.svg`)
    .size(size)
    .flex_none()
    .text_color(t[status] ?? t.dim);
const stateTag = (t: Theme, status: string) =>
  h_flex()
    .flex_none()
    .gap(4)
    .items_center()
    .text_size(11)
    .text_color(t[status] ?? t.dim)
    .child(stateIcon(t, status))
    .child(STATE_WORDS[status] ?? status);
// A quiet outlined word after a name, such as a visited workspace's "Hidden".
const tag = (t: Theme, text: string) =>
  div()
    .flex_none()
    .px(4)
    .rounded(3)
    .border_1()
    .border_color(t.border)
    .text_size(10)
    .text_color(t.muted)
    .child(text);
// A workspace's initials on its preset color, opaque in both themes.
const cleanAvatar = (w: CleanWorkspace, size = 16) => {
  const { initials } = workspacePresentation(w);
  const { bg, fg } = workspaceColor(w);
  return h_flex()
    .size(size)
    .flex_none()
    .rounded(3)
    .bg(bg as `#${string}`)
    .items_center()
    .justify_center()
    .text_size(size >= 16 ? 9 : 8)
    .line_height(`${size}px`)
    .text_center()
    .text_color(fg as `#${string}`)
    .child(initials);
};
const cleanMenu = (tab: string, target: Record<string, unknown>) =>
  openOverlay({
    mod: "frantss-menu",
    kind: "popup",
    width: 320,
    height: 440,
    props: { variant: "clean", tab, target },
  });
// Each workspace's avatar color by workspace key, a theme color name, kept in shared state (persisted).
const WORKSPACE_COLORS = "frantss.workspaceColors";
const workspaceColors = () => (shared(WORKSPACE_COLORS) as Record<string, string> | null) ?? {};
// When each agent's status last changed (status-since.ts), kept in this mod's storage.
const STATUS_STAMPS = "statusStamps";
// The local agents the rail has seen, kept in shared state (persisted) so the rail lists them after
// their tab closes (see closed.ts).
const agentRecords = () => (shared(CLOSED_AGENTS) as AgentRecord[] | null) ?? [];
// Opens the GitHub panel's Agents tab on the agent; `at` makes each click a change.
const showAgentPrs = (address: string) => {
  setShared(SHOW_AGENT_PRS, { address, at: Date.now() });
  run("layout.select", { stack: "panel", child: "github" });
  run("layout.show", { id: "panel" });
};
const saveRecords = (records: AgentRecord[]) => {
  if (JSON.stringify(records) !== JSON.stringify(agentRecords())) setShared(CLOSED_AGENTS, records);
};
const chevron = (t: Theme, collapsed: boolean) =>
  svg(`mods/frantss-files/chevron-${collapsed ? "right" : "down"}.svg`)
    .size(10)
    .flex_none()
    .text_color(t.dim);
function workspaceSnapshot(): WorkspaceSnapshot {
  const all = spaces();
  const spaceByTab = new Map<string, string>();
  for (const space of all) for (const tab of space.tabs) spaceByTab.set(tab.id, space.id);
  const leadByTab = new Map<string, PaneInfo>();
  const panesByTab = new Map<string, PaneInfo[]>();
  const cwdBySpace = new Map<string, string>();
  // Cwd follows the first pane in global order; tab icons prefer the first agent pane.
  for (const pane of panes()) {
    const lead = leadByTab.get(pane.tab);
    if (!lead || (!lead.program?.agent && pane.program?.agent)) leadByTab.set(pane.tab, pane);
    const tabPanes = panesByTab.get(pane.tab);
    if (tabPanes) tabPanes.push(pane);
    else panesByTab.set(pane.tab, [pane]);
    const space = spaceByTab.get(pane.tab);
    if (space !== undefined && pane.cwd && !cwdBySpace.has(space)) cwdBySpace.set(space, pane.cwd);
  }
  const placeBySpace = new Map<string, string>();
  for (const space of all) {
    if (!cwdBySpace.has(space.id)) cwdBySpace.set(space.id, space.folder);
    placeBySpace.set(space.id, JSON.stringify([space.machine ?? null, cwdBySpace.get(space.id)]));
  }
  return { spaces: all, leadByTab, panesByTab, cwdBySpace, placeBySpace };
}

// "Personal herdr layout" -> "personal-herdr-layout", as the site's paths read.
const slugify = (text: string) =>
  (text ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");

export default class Frantss extends View {
  subscriptionUsage = new SubscriptionUsage();
  movingTabs = new Set<string>();
  checkoutRoots: Record<string, string | null> = {};
  openingWorktrees = new Set<string>();
  railFocus = new Map<string, FocusHandle>();
  usedRailFocus = new Set<string>();
  syncingRailFocus = false;
  railOrder: string[] = [];
  previousRailOrder: string[] = [];
  rowControls = new Map<string, FocusHandle[]>();
  railRole = false;
  removingWorktrees = new Set<string>();
  checkingRemoval = new Set<string>();
  pendingRemoval: { token: string; target: RemovalTarget } | null = null;
  pendingBulkRemoval: {
    token: string;
    key: string;
    plan: RemovalPlan | null;
    started: boolean;
  } | null = null;
  busyBulkRemoval = new Set<string>();
  removalSequence = 0;
  worktrees = new WorktreeDiscovery(async ({ cwd, machine }) => {
    const result = await exec("git", ["worktree", "list", "--porcelain", "-z"], {
      cwd,
      on: machine,
    });
    if (result.code !== 0) throw new Error("Could not list worktrees");
    return result.stdout;
  });
  declare repos: Record<string, string | null>;
  declare checkouts: Record<string, "main" | "linked" | null>;
  declare marks: Record<string, number>;
  declare terminalsKey: string;
  // The local agents shown since the rail last recorded them, by address, with their PR links.
  declare seenAgents: Map<string, AgentInfo & { prs: PrLink[] }>;
  declare settling: Task;
  declare hovered: string | null;
  // The focused agent's context, read from its session file: what was read (`key`) and for whom.
  declare context: { address: string; usage: ContextUsage } | null;
  declare contextKey: string;
  // The focused agent the rail last looked up, so a render looks up only a newly focused one.
  declare contextFor: string | null;
  declare contextReading: boolean;
  // Repo lookups still running, by place key: workspace keys can change until they finish.
  declare lookingUp: Set<string>;
  // Each place's commits ahead and behind its upstream (null outside a repo), and when it was read.
  declare branches: Record<string, { checkedAt: number; status: BranchStatus | null }>;
  declare statusStamps: StatusStamps;
  cleanWorktreeKeys = "";
  cleanRemovalSeen = new Map<string, number>();
  declare railWidth: number;
  declare publishedUsage: string;
  declare refreshingClones: boolean;
  init(_p: unknown, cx: AsyncContext) {
    // The rail and the breadcrumb both name workspaces by repo.
    if (props()?.role !== "rail" && props()?.role !== "top") return;
    this.repos = {}; // place key -> its repo's git folder, null outside a repo; a folder's repo doesn't change
    // place key -> "main" (a repo's own checkout), "linked" (a worktree) or null, once looked up: the space
    // menu's worktree items, handed to it so it opens without asking git itself.
    this.checkouts = {};
    // Clean commands must survive a hidden rail. Only the always-present header owns them.
    if (isClean() ? props()?.role === "top" : props()?.role === "rail") {
      for (const machine of new Set(["", ...spaces().map((s) => s.machine ?? "")]))
        refreshAgents(machine).catch(() => {});
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command === "refresh-usage") this.refreshSubscriptions(cx);
          if (command.startsWith("inspect-worktrees:"))
            this.inspectBulkWorktreeRemoval(command.slice("inspect-worktrees:".length), cx);
          if (command.startsWith("cancel-worktrees:"))
            this.cancelBulkWorktreeRemoval(command.slice("cancel-worktrees:".length));
          if (command.startsWith("remove-worktrees:"))
            this.confirmedBulkWorktreeRemoval(command.slice("remove-worktrees:".length), cx);
          if (command.startsWith("remove-worktree:"))
            this.confirmedWorktreeRemoval(command.slice("remove-worktree:".length), cx);
          if (command.startsWith("open-worktree:")) {
            const { tree, key } = JSON.parse(
              decodeURIComponent(command.slice("open-worktree:".length)),
            );
            this.openWorktree(tree, key, cx);
          }
          if (command.startsWith("request-worktree:")) {
            const { tree, key } = JSON.parse(
              decodeURIComponent(command.slice("request-worktree:".length)),
            );
            this.requestWorktreeRemoval(tree, key, cx);
          }
          if (command.startsWith("forget-history:"))
            await this.forgetHistory(decodeURIComponent(command.slice("forget-history:".length)));
          if (command.startsWith("move-pane:")) {
            const id = decodeURIComponent(command.slice("move-pane:".length));
            cx.spawn((cx) => this.movePane(id, cx));
          }
          if (command.startsWith("show-worktrees:"))
            this.showCleanWorktrees(
              decodeURIComponent(command.slice("show-worktrees:".length)),
              cx,
            );
          if (command === "refresh-clones") this.refreshClones(cx, true);
          if (command.startsWith("hide-worktrees:"))
            hideCleanWorktrees(decodeURIComponent(command.slice("hide-worktrees:".length)));
          // The menu asked first (a confirm dialog); this forgets the bookmark and its looks only.
          if (command.startsWith("forget-workspace:"))
            forgetCleanWorkspace(decodeURIComponent(command.slice("forget-workspace:".length)));
          if (command.startsWith("request-worktrees:"))
            this.requestBulkWorktreeRemoval(
              decodeURIComponent(command.slice("request-worktrees:".length)),
              cx,
            );
        }
      });
      this.refreshSubscriptions(cx);
      cx.timer.every(SUBSCRIPTION_REFRESH_MS, (cx) => this.refreshSubscriptions(cx));
      if (isClean()) {
        cx.timer.every(10_000, (cx) => this.refreshClones(cx));
        this.refreshClones(cx);
      }
      const prs = new AgentPrTracker((args) => exec("gh", args), shared, setShared);
      cx.timer.every(PR_LINKS_MS, (cx) => {
        const tracked = trackedAgents(terminals(), agents(), agentRecords());
        if (prs.due(tracked, Date.now()))
          cx.spawn(() => prs.lookUp(tracked, Date.now()).catch(() => {}));
      });
    }
    if (props()?.role === "rail") {
      cx.timer.every(CONTEXT_REFRESH_MS, (cx) => this.refreshContext(cx));
      cx.timer.every(AGE_REFRESH_MS, (cx) => cx.notify());
      cx.timer.every(10_000, (cx) => this.refreshWorktrees(cx));
      this.refreshWorktrees(cx);
    }
  }

  // The rail outlives the pane header removed by parking its terminal.
  async movePane(id: string, cx: AsyncContext) {
    const all = panes();
    const pane = all.find((each) => each.pane === id);
    if (
      !pane?.terminal ||
      this.movingTabs.has(pane.tab) ||
      !all.some((each) => each.pane !== id && each.tab === pane.tab)
    )
      return;
    const terminal = pane.terminal;
    this.movingTabs.add(pane.tab);
    const waitFor = async (ready: () => boolean) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (ready()) return;
        await cx.sleep(100);
      }
      if (!ready()) throw new Error("Herdr did not finish moving the terminal within 10 seconds.");
    };
    try {
      run("terminal.park", { terminal });
      await waitFor(() => !panes().some((each) => each.terminal === terminal));
      if (!spaces().some((space) => space.tabs.some((tab) => tab.id === pane.tab)))
        throw new Error("The original tab was closed during the move.");
      run("tab.select", { id: pane.tab });
      run("terminal.keep", { terminal, place: "tab" });
      await waitFor(() => panes().some((each) => each.terminal === terminal));
    } catch (error) {
      const parked = !panes().some((each) => each.terminal === terminal);
      notify({
        title: "Could not move pane to a new tab",
        body: `${error instanceof Error ? error.message : String(error)}${parked ? " Click this message to restore the terminal as a tab." : ""}`,
        level: "error",
        ...(parked ? { action: { name: "terminal.keep", args: { terminal, place: "tab" } } } : {}),
      });
    } finally {
      this.movingTabs.delete(pane.tab);
    }
  }

  // Reads the focused agent's context again when it or its session changed since the last read.
  // `seq` changes as the agent works, so an idle agent's file isn't read again.
  refreshContext(cx: Context) {
    const agent = agents().find((a) => a.focused);
    const labels = agent
      ? terminals().find((terminal) => terminal.address === agent.address)?.labels
      : undefined;
    if (usesContextLabel(agent?.app ?? null)) {
      this.contextKey = "";
      const usage = contextUsage(agent.app, labels?.[CONTEXT_LABEL] ?? "");
      this.context = usage ? { address: agent.address, usage } : null;
      return;
    }
    const transcript = labels?.[SESSION_LABEL];
    const argv = transcript && usageLineArgv(agent.app, transcript);
    if (!argv) {
      if (this.context) this.context = null;
      this.contextKey = "";
      return;
    }
    const key = JSON.stringify([agent.address, transcript, agent.seq]);
    if (key === this.contextKey || this.contextReading) return;
    this.contextKey = key;
    this.contextReading = true;
    const on = spaces().find((s) => s.id === agent.space)?.machine ?? null;
    cx.spawn(async (cx) => {
      try {
        const result = await exec(argv[0], argv.slice(1), { on }).catch((): null => null);
        const usage = result?.code === 0 ? contextUsage(agent.app, result.stdout.trim()) : null;
        if (this.contextKey === key)
          this.context = usage ? { address: agent.address, usage } : null;
      } finally {
        this.contextReading = false;
        cx.notify();
      }
    });
  }

  // The focused agent's context in its row's value slot: a short bar and its percent, or only its
  // tokens when the session file doesn't give the window.
  contextMeter(t: Theme, usage: ContextUsage) {
    const percent = usedPercent(usage);
    return h_flex()
      .gap(6)
      .items_center()
      .when(percent !== null, (e) => e.child(meterBar(t, percent).w(32)))
      .child(
        div()
          .text_color(percent >= 90 ? t.blocked : t.dim)
          .child(percent === null ? tokenCount(usage.tokens) : `${percent}%`),
      );
  }

  refreshSubscriptions(cx: Context) {
    if (this.subscriptionUsage.refreshing) return;
    cx.spawn(async (cx) => {
      await this.subscriptionUsage.refresh(
        async (provider) => {
          // Match the agent launcher: a desktop process may not have the user's Node on PATH.
          const result = await exec("sh", [
            "-c",
            SUBSCRIPTION_LAUNCH,
            "herdr-usage",
            "--input-type=module",
            "-e",
            SUBSCRIPTION_READER,
            provider,
          ]);
          if (result.code !== 0) throw new Error("Reader failed");
          return result.stdout;
        },
        () => Date.now(),
        () => {
          if (isClean()) this.publishUsage();
          cx.notify();
        },
      );
    });
  }

  // Looks up the places and saved workspaces it hasn't seen. Render runs whenever spaces, panes or
  // shared state change, so no timer is needed.
  track(cx: Context, places: Iterable<string>) {
    if (!this.repos) return;
    const keys = [...places, ...savedWorkspaces().map((w) => folderKey(w.folder))];
    for (const key of keys) if (!(key in this.repos)) this.lookUp(key, cx);
  }

  // The clean layout's lookups: places of open spaces and saved workspaces (on any machine), only on
  // machines that can answer now. A machine that comes back is looked up at the next render.
  cleanTrack(cx: Context, snapshot: WorkspaceSnapshot, spaceIds?: Set<string>) {
    if (!this.repos) return;
    const places = snapshot.spaces
      .filter((s) => (!spaceIds || spaceIds.has(s.id)) && workspaceMachineReady(s.machine ?? null))
      .map((s) => snapshot.placeBySpace.get(s.id));
    if (!spaceIds)
      for (const w of cleanSavedWorkspaces())
        if (workspaceMachineReady(w.machine)) places.push(JSON.stringify([w.machine, w.folder]));
    for (const key of places) if (!(key in this.repos)) this.lookUp(key, cx);
  }

  // Open groups and saved workspaces as clean workspaces, for every client of the catalog.
  // A saved workspace takes its repository's key once its folder is looked up; until then, or when
  // its machine can't answer, it keeps the key it was saved with.
  cleanCatalog(snapshot: WorkspaceSnapshot, groups: SpaceGroup[]): CleanWorkspace[] {
    const open = groups.map((g): CleanWorkspace => {
      const places = [...new Set(g.spaces.map((s) => snapshot.placeBySpace.get(s.id)))];
      const repo = places.map((place) => this.repos?.[place]).find(Boolean) ?? null;
      const main = g.spaces.find(
        (s) => this.checkouts?.[snapshot.placeBySpace.get(s.id)] === "main",
      );
      const folder = repo
        ? ((main && this.checkoutRoots[snapshot.placeBySpace.get(main.id)]) ?? repoRoot(repo))
        : g.folder;
      return {
        key: g.key,
        machine: g.spaces[0].machine ?? null,
        folder,
        repo,
        name: repo ? repoName(repo) : (base(folder) ?? folder),
        places,
        spaceIds: g.spaces.map((s) => s.id),
        saved: false,
      };
    });
    const saved = cleanSavedWorkspaces().map((w): CleanWorkspace => {
      const place = JSON.stringify([w.machine, w.folder]);
      const known = place in (this.repos ?? {}) && !this.lookingUp?.has(place);
      const repo = known ? this.repos[place] : w.repo;
      return {
        ...w,
        key: repo ? JSON.stringify([w.machine, repo]) : known ? place : w.key,
        repo,
        name: repo ? repoName(repo) : known ? (base(w.folder) ?? w.folder) : w.name,
        places: [...new Set([...w.places, place])],
        spaceIds: [],
        saved: true,
      };
    });
    return mergeCleanCatalog(open, saved);
  }

  // Asks the core which terminals finished whenever an agent or a pane goes (a closed tab takes
  // both), and records the local agents with its answer. Titles change often and a shared write
  // re-renders every mod, so until then the latest of each agent stays here.
  trackAgents(cx: Context, list: AgentInfo[], snapshot: WorkspaceSnapshot) {
    const remote = new Set(snapshot.spaces.filter((s) => s.machine).map((s) => s.id));
    const local = list.filter((a) => !remote.has(a.space));
    this.seenAgents ??= new Map();
    // Read while the agent lives: mods see only live terminals' labels.
    const labels = new Map(terminals().map((terminal) => [terminal.address, terminal.labels]));
    for (const a of local)
      this.seenAgents.set(a.address, { ...a, prs: prLinks(labels.get(a.address)) });
    const shown = [
      ...local.map((a) => a.address),
      ...[...snapshot.panesByTab.values()].flat().map((pane) => pane.terminal),
    ];
    const key = JSON.stringify(shown);
    if (key === this.terminalsKey) return;
    this.terminalsKey = key;
    const live = new Set(local.map((a) => a.address)),
      shownSet = new Set(shown);
    // A newer window replaces the last question, so quick changes don't stack loops.
    this.settling?.cancel();
    this.settling = cx.spawn(async (cx) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const result = await hc(["ls", "--all", "--json"]);
          if (result.code !== 0) return;
          const terminals: CoreTerminal[] = JSON.parse(result.stdout).terminals;
          const seen = [...this.seenAgents.values()].map((a) => ({
            address: a.address,
            app: a.app,
            program: a.program,
            title: threadTitle(a.title, a.program),
            prs: a.prs,
          }));
          const records = settleAgents(recordAgents(agentRecords(), seen), terminals, Date.now());
          saveRecords(records);
          // Gone agents are recorded now; keeping them would bring back one that settling dropped.
          for (const address of this.seenAgents.keys())
            if (!live.has(address)) this.seenAgents.delete(address);
          // A closed tab's terminals take a moment to finish, so it asks again while a recorded
          // agent that is gone from the window is still live.
          const recorded = new Set(records.map((record) => record.address));
          const gone = (terminal: CoreTerminal) =>
            terminal.state === "live" &&
            !shownSet.has(terminal.address) &&
            recorded.has(terminal.address);
          if (!terminals.some(gone)) return;
        } catch {
          return;
        }
        await cx.sleep(1000);
      }
    });
  }

  async forgetHistory(address: string) {
    if (!agentRecords().some((record) => record.address === address && record.closed !== undefined))
      return;
    const result = await hc(["rm", address]).catch((): null => null);
    if (result?.code === 0)
      saveRecords(agentRecords().filter((record) => record.address !== address));
    else
      notify({
        title: "Could not forget history",
        body: result?.stderr.trim() || undefined,
        level: "error",
      });
  }

  // A closed agent: clicking shows its history in a new tab; its controls resume its agent's session
  // picker in its folder, or ask to forget its retained terminal history.
  closedRow(t: Theme, record: AgentRecord, now: number): RailRow {
    const text = (record.title ?? record.program?.name ?? "agent").toLowerCase();
    const resume = record.cwd ? resumeArgv(record.app) : null;
    const prChip = this.prChip(t, record.address, `closed-${record.address}`);
    return {
      id: `closed-${record.address}`,
      dim: true,
      lead: icon(t, record.program),
      text,
      value: age(now - record.closed),
      end: h_flex()
        .gap(4)
        .items_center()
        .when(Boolean(prChip), (e) => e.child(prChip))
        .when(Boolean(resume), (e) =>
          e.child(
            this.control(
              t,
              `resume-${record.address}`,
              "Resume…",
              svg("mods/frantss/resume.svg").size(10),
              () => openAgentTab(record.cwd, resume),
            ),
          ),
        )
        .when(!record.cwd && Boolean(resumeArgv(record.app)), (e) =>
          e.child(div().text_size(10).text_color(t.dim).child("No resume folder")),
        )
        .child(
          this.control(
            t,
            `forget-${record.address}`,
            "Forget history…",
            svg("mods/pane/close.svg").size(10),
            () => confirmForgetHistory(record.address, text),
          ),
        ),
      activate: () => openAgentTab(record.cwd, historyArgv(record.address), `${text} history`),
      onMenu: () =>
        menu("closed", {
          terminal: record.address,
          cwd: record.cwd,
          name: text,
          app: record.app,
        }),
    };
  }

  // A space's workspace: its repo on its machine, else its place.
  workspaceKey(s: SpaceInfo, snapshot: WorkspaceSnapshot) {
    const place = snapshot.placeBySpace.get(s.id);
    const repo = this.repos?.[place];
    return repo ? JSON.stringify([s.machine ?? null, repo]) : place;
  }

  publishWorkspaces(snapshot: WorkspaceSnapshot) {
    const published = (shared(SPACE_WORKSPACES) as Record<string, string> | null) ?? {};
    const changed =
      Object.keys(published).length !== snapshot.spaces.length ||
      snapshot.spaces.some((s) => published[s.id] !== this.workspaceKey(s, snapshot));
    if (changed)
      setShared(
        SPACE_WORKSPACES,
        Object.fromEntries(snapshot.spaces.map((s) => [s.id, this.workspaceKey(s, snapshot)])),
      );
  }

  // The git folder a place shares with its worktrees. A machine that can't answer groups by folder.
  lookUp(key: string, cx: Context) {
    this.repos[key] = null;
    this.lookingUp ??= new Set();
    this.lookingUp.add(key);
    cx.spawn(async (cx) => {
      const found = await discoverRepository(key);
      this.repos[key] = found.repo;
      this.checkouts[key] = found.checkout;
      this.checkoutRoots[key] = found.top;
      this.lookingUp.delete(key);
      cx.notify();
    });
  }

  // Checks clone jobs only while one can still change; refreshWorkspaceClones runs one check at a time.
  // `explicit`: a recovery route asked, so it checks even when no job looks unresolved here.
  refreshClones(cx: Context, explicit = false) {
    if (
      this.refreshingClones ||
      (!explicit && !workspaceCloneJobs().some((job) => UNRESOLVED_CLONES[job.status]))
    )
      return;
    this.refreshingClones = true;
    cx.spawn(async (cx) => {
      try {
        await refreshWorkspaceClones();
      } catch {
        // A job's own record says what went wrong; the next tick checks again.
      } finally {
        this.refreshingClones = false;
        cx.notify();
      }
    });
  }

  // The workspace menu's Show other worktrees: lists them open under the workspace and reads them now.
  showCleanWorktrees(key: string, cx: Context) {
    const ids = cleanIds();
    const wanted = [`worktrees-shown:${key}`, `worktrees:${key}`].filter((id) => !ids.includes(id));
    const next = [...ids.filter((id) => id !== `workspace:${key}`), ...wanted];
    if (next.length !== ids.length || wanted.length) setShared(CLEAN_COLLAPSED, next);
    this.refreshWorktrees(cx, key);
  }

  // Visible repository workspaces with Other worktrees open, independent of whether the rail drew.
  cleanWorktreeTargets(forceKey?: string): WorktreeTarget[] {
    const ids = cleanIds();
    const snapshot = workspaceSnapshot();
    const active = snapshot.spaces.find((s) => s.active);
    return cleanWorkspaces()
      .filter((w) => !workspaceHidden(w) || (active && w.spaceIds.includes(active.id)))
      .map((workspace) => ({
        workspace,
        spaces: snapshot.spaces.filter((s) => workspace.spaceIds.includes(s.id)),
      }))
      .filter(
        ({ workspace: w }) =>
          w.repo &&
          w.key === JSON.stringify([w.machine, w.repo]) &&
          workspaceMachineReady(w.machine) &&
          !ids.includes(`workspace:${w.key}`) &&
          ids.includes(`worktrees-shown:${w.key}`) &&
          (ids.includes(`worktrees:${w.key}`) || forceKey === w.key),
      )
      .map(({ workspace: w, spaces }) => ({
        key: w.key,
        cwd: spaces.length ? snapshot.cwdBySpace.get(spaces[0].id) : w.folder,
        machine: w.machine,
      }));
  }

  refreshWorktrees(cx: Context, forceKey?: string) {
    if (isClean()) {
      const targets = this.cleanWorktreeTargets(forceKey);
      if (targets.length)
        cx.spawn((cx) => this.worktrees.refresh(targets, () => cx.notify(), forceKey));
      return;
    }
    const collapsed = collapsedIds();
    if (
      collapsed.includes("spaces") ||
      (!forceKey && !collapsed.some((id) => id.startsWith("worktrees:")))
    )
      return;
    const snapshot = workspaceSnapshot();
    const targets: WorktreeTarget[] = this.spaceGroups(snapshot)
      .filter(
        (g) =>
          g.repo &&
          !collapsed.includes(`workspace:${g.key}`) &&
          (collapsed.includes(`worktrees:${g.key}`) || forceKey === g.key),
      )
      .map((g) => ({
        key: g.key,
        cwd: snapshot.cwdBySpace.get(g.spaces[0].id),
        machine: g.spaces[0].machine ?? null,
      }));
    if (targets.length)
      cx.spawn((cx) => this.worktrees.refresh(targets, () => cx.notify(), forceKey));
  }

  worktreeSpaces(key: string, snapshot: WorkspaceSnapshot, list = snapshot.spaces) {
    const [machine] = JSON.parse(key);
    const normalize = (path: string) => {
      const windows = /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
      return (windows ? path.replace(/\\/g, "/") : path).replace(/(.)\/$/, "$1");
    };
    const roots = (this.worktrees.state(key)?.worktrees ?? [])
      .map((tree) => normalize(tree.path))
      .sort((a, b) => b.length - a.length);
    const open = new Map<string, SpaceInfo>();
    for (const space of list) {
      if ((space.machine ?? null) !== machine) continue;
      const place = snapshot.placeBySpace.get(space.id);
      const top = this.checkoutRoots[place];
      const cwd = normalize(snapshot.cwdBySpace.get(space.id) ?? "");
      const root = top
        ? normalize(top)
        : (roots.find((root) => cwd === root || cwd.startsWith(`${root}/`)) ?? cwd);
      if (!open.has(root)) open.set(root, space);
    }
    return { open, normalize };
  }

  openWorktree(worktree: Worktree, key: string, cx: Context) {
    if (isClean() && props()?.role === "rail") {
      run(`frantss.open-worktree:${encodeURIComponent(JSON.stringify({ tree: worktree, key }))}`);
      return;
    }
    if (this.removingWorktrees.has(JSON.stringify([key, worktree.path]))) {
      notify({ title: "Worktree removal is in progress", level: "error" });
      return;
    }
    const { open, normalize } = this.worktreeSpaces(key, workspaceSnapshot());
    const existing = open.get(normalize(worktree.path));
    if (existing) return run("space.select", { id: existing.id });
    const openingKey = JSON.stringify([key, worktree.path]);
    if (this.openingWorktrees.has(openingKey)) return;
    this.openingWorktrees.add(openingKey);
    const [machine] = JSON.parse(key);
    run("space.new", { folder: worktree.path, machine: machine ?? "" });
    cx.spawn(async (cx) => {
      try {
        for (let attempt = 0; attempt < 100; attempt++) {
          const { open } = this.worktreeSpaces(key, workspaceSnapshot());
          if (open.has(normalize(worktree.path))) return;
          await cx.sleep(100);
        }
        notify({ title: "Could not open worktree", body: worktree.path, level: "error" });
      } finally {
        this.openingWorktrees.delete(openingKey);
      }
    });
  }

  railFocusHandle(id: string) {
    this.usedRailFocus.add(id);
    return this.railFocus.get(id);
  }

  syncRailFocus(cx: Context) {
    if (
      this.syncingRailFocus ||
      (this.railFocus.size === this.usedRailFocus.size &&
        [...this.usedRailFocus].every((id) => this.railFocus.has(id)))
    )
      return;
    this.syncingRailFocus = true;
    cx.timer.after(0, (cx) => {
      let fallback: string | undefined;
      for (const [id, handle] of this.railFocus) {
        if (this.usedRailFocus.has(id)) continue;
        if (handle.is_focused()) {
          const index = this.previousRailOrder.indexOf(id);
          fallback = this.railOrder[Math.max(0, Math.min(index, this.railOrder.length - 1))];
        }
        handle.release();
        this.railFocus.delete(id);
      }
      for (const id of this.usedRailFocus)
        if (!this.railFocus.has(id)) this.railFocus.set(id, cx.focus_handle());
      if (fallback) this.railFocus.get(fallback)?.focus();
      this.syncingRailFocus = false;
      cx.notify();
    });
  }

  keyboard(
    element: Element,
    t: Theme,
    id: string,
    label: string,
    activate: (cx: Context) => unknown,
    onMenu?: () => unknown,
    collapsed?: boolean,
  ) {
    this.railOrder.push(id);
    const handle = this.railFocusHandle(id);
    return element
      .role("button")
      .tab_index(0)
      .accessibility_label(
        collapsed === undefined ? label : `${label}, ${collapsed ? "collapsed" : "expanded"}`,
      )
      .when(Boolean(handle), (e) => e.track_focus(handle))
      .focus((e) => e.bg(t.selected).border_1().border_color(t.accent))
      .on_key_down((event: KeyEvent, cx) => {
        if (!this.railFocus.get(id)?.is_focused()) return;
        const key = event.key;
        const index = this.railOrder.indexOf(id);
        if (key === "up" || key === "down" || key === "home" || key === "end") {
          const next =
            key === "home"
              ? 0
              : key === "end"
                ? this.railOrder.length - 1
                : Math.max(0, Math.min(this.railOrder.length - 1, index + (key === "up" ? -1 : 1)));
          this.railFocus.get(this.railOrder[next])?.focus();
        } else if (onMenu && (key === "menu" || event.keystroke === "shift-f10")) onMenu();
        else if (
          key === "enter" ||
          key === "space" ||
          (collapsed !== undefined &&
            ((key === "left" && !collapsed) || (key === "right" && collapsed)))
        )
          activate(cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      });
  }

  newWorktreeThread(tree: Worktree, key: string) {
    if (this.removingWorktrees.has(JSON.stringify([key, tree.path]))) {
      notify({ title: "Worktree removal is in progress", level: "error" });
      return;
    }
    const [machine] = JSON.parse(key);
    const { open, normalize } = this.worktreeSpaces(key, workspaceSnapshot());
    const existing = open.get(normalize(tree.path));
    openThread({
      folder: tree.path,
      machine,
      space: existing?.id,
      repo: false,
      targetLabel: "This checkout",
      checkout: tree.main ? "main" : "linked",
    });
  }

  requestWorktreeRemoval(tree: Worktree, key: string, cx: Context) {
    if (isClean() && props()?.role === "rail") {
      run(`frantss.request-worktree:${encodeURIComponent(JSON.stringify({ tree, key }))}`);
      return;
    }
    const target = { key, path: tree.path };
    const removalKey = JSON.stringify([key, tree.path]);
    if (tree.main || this.checkingRemoval.has(removalKey) || this.removingWorktrees.has(removalKey))
      return;
    this.checkingRemoval.add(removalKey);
    this.pendingRemoval = null;
    if (this.pendingBulkRemoval) this.cancelBulkWorktreeRemoval(this.pendingBulkRemoval.token);
    cx.spawn(async () => {
      try {
        const { open, normalize } = this.worktreeSpaces(key, workspaceSnapshot());
        if (open.has(normalize(tree.path))) throw new Error("Close its Herdr space first.");
        const inspection = await inspectWorktree(target, exec);
        if (inspection.dirty)
          throw new Error("Commit or move this checkout's local changes before removing it.");
        const latest = this.worktreeSpaces(key, workspaceSnapshot());
        if (latest.open.has(latest.normalize(tree.path)) || this.openingWorktrees.has(removalKey))
          throw new Error("Close its Herdr space first.");
        const token = String(++this.removalSequence);
        if (this.pendingBulkRemoval) this.cancelBulkWorktreeRemoval(this.pendingBulkRemoval.token);
        this.pendingRemoval = { token, target };
        openOverlay({
          mod: "confirm",
          kind: "dialog",
          width: 440,
          height: 210,
          props: {
            title: `Remove ${tree.branch ?? tree.head.slice(0, 8)}?`,
            detail: `Deletes the checkout folder, including ignored files:\n${tree.path}\n\nThe Git branch is kept. Git will refuse removal if the checkout has new local changes, is locked, or contains submodules.`,
            command: { name: `frantss.remove-worktree:${token}` },
          },
        });
      } catch (error) {
        notify({ title: "Could not remove worktree", body: String(error), level: "error" });
      } finally {
        this.checkingRemoval.delete(removalKey);
      }
    });
  }

  confirmedWorktreeRemoval(token: string, cx: Context) {
    if (this.pendingRemoval?.token !== token) return;
    const { target } = this.pendingRemoval;
    this.pendingRemoval = null;
    const removalKey = JSON.stringify([target.key, target.path]);
    this.removingWorktrees.add(removalKey);
    cx.spawn(async (cx) => {
      try {
        const { open, normalize } = this.worktreeSpaces(target.key, workspaceSnapshot());
        if (open.has(normalize(target.path)) || this.openingWorktrees.has(removalKey))
          throw new Error("Close its Herdr space first.");
        await removeWorktree(target, exec, (target) => this.worktreeRemovalBlock(target, false));
        this.refreshWorktrees(cx, target.key);
      } catch (error) {
        notify({ title: "Could not remove worktree", body: String(error), level: "error" });
      } finally {
        this.removingWorktrees.delete(removalKey);
      }
    });
  }

  worktreeRemovalBlock(target: RemovalTarget, includeRemoving = true): string | null {
    const snapshot = workspaceSnapshot();
    const { open, normalize } = this.worktreeSpaces(target.key, snapshot);
    const [machine] = JSON.parse(target.key);
    const path = normalize(target.path);
    const contains = (folder: string) => {
      const normalized = normalize(folder);
      return normalized === path || normalized.startsWith(`${path}/`);
    };
    const hasSpace = snapshot.spaces.some(
      (space) =>
        (space.machine ?? null) === machine &&
        (contains(space.folder) || contains(snapshot.cwdBySpace.get(space.id) ?? "")),
    );
    const id = JSON.stringify([target.key, target.path]);
    if (open.has(path) || hasSpace || this.openingWorktrees.has(id))
      return "Checkout is open or opening in Herdr.";
    if (this.checkingRemoval.has(id) || (includeRemoving && this.removingWorktrees.has(id)))
      return "Another removal is in progress.";
    return null;
  }

  requestBulkWorktreeRemoval(key: string, _cx: Context) {
    if (isClean() && props()?.role === "rail") {
      run(`frantss.request-worktrees:${encodeURIComponent(key)}`);
      return;
    }
    if (this.busyBulkRemoval.has(key)) return;
    if (this.pendingBulkRemoval) this.cancelBulkWorktreeRemoval(this.pendingBulkRemoval.token);
    this.busyBulkRemoval.add(key);
    this.pendingRemoval = null;
    const token = String(++this.removalSequence);
    this.pendingBulkRemoval = { token, key, plan: null, started: false };
    openOverlay({
      mod: "frantss-worktree-removal",
      kind: "dialog",
      width: 640,
      height: 560,
      props: {
        token,
        command: { name: `frantss.remove-worktrees:${token}` },
        ...(isClean() ? { stay: true } : {}),
      },
    });
  }

  cancelBulkWorktreeRemoval(token: string) {
    if (this.pendingBulkRemoval?.token !== token) return;
    this.busyBulkRemoval.delete(this.pendingBulkRemoval.key);
    this.pendingBulkRemoval = null;
  }

  inspectBulkWorktreeRemoval(token: string, cx: Context) {
    const pending = this.pendingBulkRemoval;
    if (pending?.token !== token || pending.started) return;
    pending.started = true;
    cx.spawn(async () => {
      try {
        const plan = await planWorktreeRemoval(pending.key, exec, (target) =>
          this.pendingBulkRemoval === pending
            ? this.worktreeRemovalBlock(target)
            : "Inspection cancelled.",
        );
        if (this.pendingBulkRemoval !== pending) return;
        pending.plan = plan;
        run(
          `frantss-worktree-removal.result:${encodeURIComponent(JSON.stringify({ token, paths: plan.targets.map((target) => target.path), skipped: plan.skipped }))}`,
        );
      } catch (error) {
        if (this.pendingBulkRemoval !== pending) return;
        run(
          `frantss-worktree-removal.result:${encodeURIComponent(JSON.stringify({ token, error: String(error) }))}`,
        );
      } finally {
        if (this.pendingBulkRemoval === pending) this.busyBulkRemoval.delete(pending.key);
      }
    });
  }

  confirmedBulkWorktreeRemoval(token: string, cx: Context) {
    if (this.pendingBulkRemoval?.token !== token || !this.pendingBulkRemoval.plan) return;
    const { key, plan } = this.pendingBulkRemoval;
    this.pendingBulkRemoval = null;
    if (this.busyBulkRemoval.has(key)) return;
    this.busyBulkRemoval.add(key);
    for (const target of plan.targets)
      this.removingWorktrees.add(JSON.stringify([key, target.path]));
    // The clean layout's dialog stays for the outcome, and the outcome is kept for Manage workspaces.
    const clean = isClean();
    const report = (outcome: Record<string, unknown>) =>
      run(
        `frantss-worktree-removal.result:${encodeURIComponent(JSON.stringify({ token, done: true, ...outcome }))}`,
      );
    cx.spawn(async (cx) => {
      try {
        const result = await removeWorktrees(plan, exec, (target) =>
          this.worktreeRemovalBlock(target, false),
        );
        if (clean) {
          report({ removed: result.removed, skipped: result.skipped });
          setShared(WORKTREE_REMOVALS, {
            ...(shared(WORKTREE_REMOVALS) as Record<string, unknown> | null),
            [key]: { at: Date.now(), removed: result.removed, skipped: result.skipped },
          });
        }
        notify({
          title: `Removed ${result.removed.length} worktree${result.removed.length === 1 ? "" : "s"}; skipped ${result.skipped.length}`,
          body: [
            ...result.removed.map((path) => `Removed: ${path}`),
            ...result.skipped.map((item) => `Skipped: ${item.path}: ${item.reason}`),
          ].join("\n"),
        });
        this.refreshWorktrees(cx, key);
      } catch (error) {
        if (clean) report({ error: String(error) });
        notify({ title: "Could not remove worktrees", body: String(error), level: "error" });
      } finally {
        for (const target of plan.targets)
          this.removingWorktrees.delete(JSON.stringify([key, target.path]));
        this.busyBulkRemoval.delete(key);
      }
    });
  }

  // Reads ahead/behind for the repo places it hasn't read lately.
  trackBranches(cx: Context, places: Iterable<string>) {
    this.branches ??= {};
    const now = Date.now();
    for (const key of new Set(places)) {
      if (!this.repos?.[key] || now - (this.branches[key]?.checkedAt ?? 0) < BRANCH_REFRESH_MS)
        continue;
      this.branches[key] = { checkedAt: now, status: this.branches[key]?.status ?? null };
      const [on, cwd] = JSON.parse(key);
      cx.spawn(async (cx) => {
        const result = await exec("git", BRANCH_STATUS_ARGS, { cwd, on }).catch((): null => null);
        const status = result?.code === 0 ? parseBranchStatus(result.stdout) : null;
        if (JSON.stringify(status) === JSON.stringify(this.branches[key].status)) return;
        this.branches[key].status = status;
        cx.notify();
      });
    }
  }

  // Stamps agents whose status changed, so their rows can say for how long.
  trackStatusTimes(list: AgentInfo[]) {
    if (!this.statusStamps) {
      try {
        this.statusStamps = JSON.parse(localStorage.getItem(STATUS_STAMPS) ?? "{}");
      } catch {
        this.statusStamps = {};
      }
    }
    const next = stampStatuses(this.statusStamps, list, Date.now());
    if (!next) return;
    this.statusStamps = next;
    localStorage.setItem(STATUS_STAMPS, JSON.stringify(next));
  }

  // Each workspace's color, giving new workspaces one once no repo lookup can still change their keys.
  colorWorkspaces(keys: string[]) {
    const colors = workspaceColors();
    if (this.lookingUp?.size) return colors;
    const next = assignColors(colors, keys);
    if (next) setShared(WORKSPACE_COLORS, next);
    return next ?? colors;
  }

  // Spaces in order, those of one repo (or, outside a repo, one folder) together where the first of them is.
  spaceGroups(snapshot: WorkspaceSnapshot, list = snapshot.spaces) {
    const groups = new Map<string, SpaceGroup>();
    for (const s of list) {
      const repo = this.repos?.[snapshot.placeBySpace.get(s.id)];
      const key = this.workspaceKey(s, snapshot);
      if (!groups.has(key))
        groups.set(key, {
          key,
          repo: Boolean(repo),
          name: repo ? repoName(repo) : s.name,
          folder: repo ? repoRoot(repo) : snapshot.cwdBySpace.get(s.id),
          local: !s.machine,
          spaces: [],
        });
      groups.get(key).spaces.push(s);
    }
    return [...groups.values()];
  }

  // A saved workspace keyed as its spaces' group is (its repo, else its folder), so they find each other.
  workspace(w: SavedWorkspace) {
    const repo = this.repos?.[folderKey(w.folder)];
    return {
      ...w,
      key: repo ? JSON.stringify([null, repo]) : folderKey(w.folder),
      repo: Boolean(repo),
      name: repo ? repoName(repo) : base(w.folder),
    };
  }

  top(t: Theme, snapshot: WorkspaceSnapshot, space: SpaceInfo | undefined) {
    const tab = space?.tabs.find((t) => t.active);
    // Like the site's path line, faint crumbs joined by "/" with the current one accented, naming where
    // you stand in the rail: workspace / branch / tab. Each crumb opens what it names.
    // Only the current space's place is looked up, which is all its group's name and folder need.
    const key = space && this.workspaceKey(space, snapshot);
    const [group] = space
      ? this.spaceGroups(
          snapshot,
          snapshot.spaces.filter((s) => this.workspaceKey(s, snapshot) === key),
        )
      : [];
    const saved =
      group &&
      savedWorkspaces()
        .map((w) => this.workspace(w))
        .find((w) => w.key === group.key);
    const workspaceName = slugify(saved?.name ?? group?.name);
    const branchName = slugify(space && spaceName(space));
    const crumbs = [
      // A menu of apps to open its folder in (frantss-open), when it is on this machine.
      group && {
        id: "workspace",
        text: workspaceName && `~/${workspaceName}`,
        onClick: group.local
          ? () =>
              openOverlay({
                mod: "frantss-open",
                kind: "popup",
                width: 200,
                height: 160,
                props: { folder: saved?.folder ?? group.folder },
              })
          : null,
      },
      // A space outside a repo is named like its workspace; one crumb says it.
      space &&
        branchName !== workspaceName && {
          id: "space",
          text: branchName,
          onClick: () =>
            menu("space", {
              id: space.id,
              name: spaceName(space),
              checkout: this.checkouts?.[snapshot.placeBySpace.get(space.id)],
            }),
        },
      tab && {
        id: "tab",
        text: slugify(tabName(tab, snapshot.panesByTab.get(tab.id) ?? [], space)),
        onClick: () =>
          menu("tab", {
            id: tab.id,
            space: space.id,
            name: tabName(tab, snapshot.panesByTab.get(tab.id) ?? [], space),
          }),
      },
    ].filter((crumb) => crumb?.text);
    // The bar drags the window, so a crumb with an action keeps its press to itself.
    const crumbLink = (
      crumb: { id: string; text: string; onClick?: () => unknown },
      current: boolean,
    ) =>
      div()
        .id(`crumb-${crumb.id}`)
        .when(current, (e) => e.min_w(0).truncate().text_color(t.accent))
        .when(!current, (e) => e.flex_none())
        .when(Boolean(crumb.onClick), (e) =>
          e
            .cursor_pointer()
            .when(!current, (e) => e.hover((s) => s.text_color(t.foreground)))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(crumb.onClick),
        )
        .child(crumb.text);
    const path = h_flex()
      .flex_1()
      .min_w(0)
      .items_center()
      .text_color(t.dim)
      .children(
        crumbs.flatMap((crumb, i) =>
          i === crumbs.length - 1
            ? [crumbLink(crumb, true)]
            : [crumbLink(crumb, false), div().flex_none().child("/")],
        ),
      );
    return h_flex().size_full().pl(RAIL.pad).pr(16).items_center().text_size(12).child(path);
  }

  // One rail row: "❯ label · tail ······ value" with a `value`, else "❯ label" with an optional `end`
  // beside it. The ❯ is a separate marker that glides between rows; the current row is also filled.
  // `lead`: the icon column, false for none. `lit`: bright without being current (a workspace, the
  // active space); `dim`: faint (a workspace with nothing open, a closed agent). `strong`: medium weight
  // (a workspace). `collapsed`: a chevron in the first column, pointing the way what is under the row
  // is (true closed, false open); none when undefined. `connector`: a tree glyph in that column instead
  // (a tab's panes). `flush`: no first column at all.
  row(
    t: Theme,
    {
      id,
      current,
      lit,
      dim,
      strong,
      indent,
      lead,
      text,
      tail,
      value,
      end,
      activate,
      focus,
      controlFocus,
      onMenu,
      hoverEnd,
      collapsed,
      connector,
      flush,
    }: RailRow,
  ) {
    focus ??= activate ? this.railFocusHandle(id) : undefined;
    const hovered =
      Boolean(hoverEnd) &&
      (this.hovered === id ||
        focus?.is_focused() ||
        controlFocus?.some((h) => h?.is_focused()) ||
        this.rowControls.get(id)?.some((handle) => handle.is_focused()));
    return (
      h_flex()
        .id(id)
        // Inset 4px with rounded corners, like frantss-menu's rows; content keeps its 12px from the edge.
        // Margins, not offsets: footer and closed rows are in flow, where `left` would shift them.
        .left(0)
        .right(0)
        .mx(4)
        .h(RAIL.row)
        .px(8)
        .rounded(3)
        .gap(8)
        .items_center()
        .text_size(12)
        .when(Boolean(strong), (e) => e.font_medium())
        .text_color(current || lit ? t.foreground : dim ? t.dim : t.muted)
        .when(Boolean(current), (e) => e.bg(t.selected))
        .when(!current, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .when(Boolean(activate), (e) =>
          this.keyboard(
            e.on_click((_event, cx) => activate(cx)),
            t,
            id,
            text,
            activate,
            onMenu,
            collapsed,
          ),
        )
        .when(Boolean(onMenu), (e) => e.on_mouse_down("right", () => onMenu()))
        .when(Boolean(hoverEnd), (e) =>
          e.on_hover((over, cx) => {
            if (over) this.hovered = id;
            else if (this.hovered === id) this.hovered = null;
            cx.notify();
          }),
        )
        // The chevron sits at the row's indent, in the column a ❯ marks on other rows.
        .when(!flush, (e) =>
          e.child(
            h_flex()
              .w(10 + (indent ?? 0))
              .flex_none()
              .justify_end()
              .when(collapsed !== undefined, (e) => e.child(chevron(t, collapsed)))
              .when(connector !== undefined, (e) => e.text_color(t.dim).child(connector)),
          ),
        )
        .when(lead !== false, (e) => e.child(lead ?? div().w(14).flex_none()))
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(5)
            .items_center()
            .child(
              div()
                .min_w(0)
                .when(Boolean(tail), (e) => e.max_w(120))
                .truncate()
                .child(text),
            )
            .when(Boolean(tail), (e) => e.child(tail)),
        )
        .when(hovered, (e) => e.child(hoverEnd))
        .when(!hovered && value !== undefined, (e) =>
          e.child(
            div().flex_none().max_w(80).truncate().text_size(11).text_color(t.dim).child(value),
          ),
        )
        .when(!hovered && Boolean(end), (e) => e.child(end))
    );
  }

  // A section's header; clicking it opens or closes the section. `action`: a control at the header's
  // end (the workspaces' +). The title takes its status's color, else the foreground. Closed, it shows
  // its `urgent` status's dot.
  header(
    t: Theme,
    {
      id,
      title,
      count,
      status,
      action,
      urgent,
      collapsed,
      toggle,
    }: Omit<RailSection, "rows"> & { collapsed: boolean; toggle?: () => unknown },
  ) {
    const activate = (cx: Context) => {
      if (toggle) return toggle();
      toggleCollapsed(id);
      if (id === "spaces") this.refreshWorktrees(cx);
    };
    return h_flex()
      .id(`header-${id}`)
      .left(0)
      .right(0)
      .h(RAIL.header)
      .px(12)
      .gap(8)
      .items_center()
      .cursor_pointer()
      .when(true, (e) => this.keyboard(e, t, `header-${id}`, title, activate, undefined, collapsed))
      .on_click((_event, cx) => activate(cx))
      .child(chevron(t, collapsed))
      .child(
        div()
          .flex_none()
          .text_size(11)
          .font_medium()
          .text_color(t[status] ?? t.foreground)
          .child(title),
      )
      .child(div().text_size(11).text_color(t.muted).child(String(count)))
      .child(div().flex_1())
      .when(collapsed && Boolean(urgent), (e) => e.child(statusDot(t, urgent)))
      .when(Boolean(action), (e) => e.child(action));
  }

  // A repository's Other worktrees row and, while `open`, the checkouts it has no space for: each
  // opens, starts a thread or (a linked one) asks to be removed. `hide`: a control that drops the row.
  worktreeRows(
    t: Theme,
    key: string,
    groupSpaces: SpaceInfo[],
    snapshot: WorkspaceSnapshot,
    open: boolean,
    toggle: (cx: Context) => unknown,
    hide?: Element,
  ): RailRow[] {
    const state = this.worktrees.state(key);
    let unopened = state?.worktrees;
    if (unopened?.length) {
      const { open: opened, normalize } = this.worktreeSpaces(key, snapshot, groupSpaces);
      unopened = unopened.filter((tree) => !opened.has(normalize(tree.path)));
    }
    const refresh = (cx: Context) => this.refreshWorktrees(cx, key);
    const refreshId = `worktrees-refresh-${key}`;
    const refreshFocus = this.railFocusHandle(refreshId);
    const removeId = `worktrees-remove-all-${key}`;
    const removeFocus = this.railFocusHandle(removeId);
    const refreshControl = () =>
      this.control(
        t,
        refreshId,
        state?.error ? "Retry worktree refresh" : "Refresh worktrees",
        svg("mods/github/refresh.svg").size(10),
        refresh,
      ).when(Boolean(refreshFocus), (e) => e.track_focus(refreshFocus));
    const rows: RailRow[] = [
      {
        id: `worktrees-${key}`,
        lead: treeIcon(t, "mods/workspace-chrome/branch.svg"),
        focus: this.railFocusHandle(`worktrees-${key}`),
        controlFocus: [refreshFocus, removeFocus],
        end: refreshControl(),
        hoverEnd: h_flex()
          .gap(4)
          .items_center()
          .child(
            this.control(
              t,
              removeId,
              "Remove all eligible worktrees…",
              svg("mods/frantss-files/trash.svg").size(10),
              (cx) => this.requestBulkWorktreeRemoval(key, cx),
            ).when(Boolean(removeFocus), (e) => e.track_focus(removeFocus)),
          )
          .child(refreshControl())
          .when(Boolean(hide), (e) => e.child(hide)),
        text: "Other worktrees",
        collapsed: !open,
        value: state?.error
          ? state.worktrees
            ? "Stale"
            : "Unavailable"
          : unopened && String(unopened.length),
        activate: toggle,
      },
    ];
    if (!open) return rows;
    if (!state || state.loading)
      rows.push({
        id: `worktrees-loading-${key}`,
        indent: 14,
        text: "Checking worktrees…",
      });
    if (unopened?.length === 0 && !state?.error)
      rows.push({
        id: `worktrees-empty-${key}`,
        indent: 14,
        text: "No other worktrees",
      });
    for (const tree of unopened ?? []) {
      const id = `worktree-${JSON.stringify([key, tree.path])}`;
      const actions = ["open", "thread", ...(!tree.main ? ["remove"] : [])];
      const handles = actions.map((action) => this.railFocusHandle(`${id}-${action}`));
      const open = this.control(
        t,
        `${id}-open`,
        "Open worktree",
        svg("mods/github/external-link.svg").size(10),
        (cx) => this.openWorktree(tree, key, cx),
      ).when(Boolean(handles[0]), (e) => e.track_focus(handles[0]));
      const thread = this.control(t, `${id}-thread`, "New thread", "+", () =>
        this.newWorktreeThread(tree, key),
      ).when(Boolean(handles[1]), (e) => e.track_focus(handles[1]));
      rows.push({
        id,
        focus: this.railFocusHandle(id),
        controlFocus: handles,
        indent: 14,
        lead: treeIcon(t, "mods/workspace-chrome/branch.svg"),
        text: tree.branch ?? tree.head.slice(0, 8),
        hoverEnd: h_flex()
          .gap(4)
          .items_center()
          .child(open)
          .child(thread)
          .when(!tree.main, (e) =>
            e.child(
              this.control(
                t,
                `${id}-remove`,
                "Remove worktree…",
                svg("mods/frantss-files/trash.svg").size(10),
                (cx) => this.requestWorktreeRemoval(tree, key, cx),
              ).when(Boolean(handles[2]), (e) => e.track_focus(handles[2])),
            ),
          ),
        activate: (cx) => this.openWorktree(tree, key, cx),
      });
    }
    return rows;
  }

  // A small "+" in the rail; it doesn't select the row it sits on.
  plus(t: Theme, id: string, tooltip: string, onClick: (cx: Context) => unknown, owner?: string) {
    return this.control(t, id, tooltip, "+", onClick, owner);
  }

  controlHandle(id: string, owner?: string) {
    const focus = this.railRole ? this.railFocusHandle(id) : undefined;
    if (owner && focus) {
      const controls = this.rowControls.get(owner);
      if (controls) controls.push(focus);
      else this.rowControls.set(owner, [focus]);
    }
    return focus;
  }

  // A small control at a rail row's end, in the +'s column; it doesn't select the row it sits on.
  control(
    t: Theme,
    id: string,
    tooltip: string,
    label: Element | string,
    onClick: (cx: Context) => unknown,
    owner?: string,
  ) {
    const focus = this.controlHandle(id, owner);
    return button(id, label, onClick, {
      variant: "quiet",
      size: "dense",
      square: true,
      tooltip,
    })
      .text_color(t.dim)
      .when(Boolean(focus), (e) => e.track_focus(focus));
  }

  // An agent's open pull requests as one chip in their most urgent state's color, from what the
  // GitHub mod shares. Clicking it shows them in the GitHub panel.
  prChip(t: Theme, address: string, owner = `agent-${address}`) {
    const all = (shared(AGENT_PRS) as Record<string, AgentPr[]> | null)?.[address] ?? [];
    const prs = all.filter(isOpen),
      state = mostUrgentPr(prs);
    if (!state) return null;
    const { label, color } = PR_STATES[state];
    const focus = this.controlHandle(`prs-${address}`, owner);
    return button(
      `prs-${address}`,
      h_flex()
        .gap(4)
        .items_center()
        .child(
          div()
            .size(6)
            .rounded(3)
            .flex_none()
            .bg(t[color] ?? t.dim),
        )
        .child(`${prs.length} PR${prs.length > 1 ? "s" : ""}`),
      () => showAgentPrs(address),
      {
        variant: "quiet",
        size: "dense",
        tooltip: `${prs.length} open pull requests, ${label}. Show in GitHub`,
      },
    )
      .h(16)
      .px(5)
      .gap(4)
      .items_center()
      .flex_none()
      .rounded(8)
      .border_1()
      .border_color(t.input)
      .text_size(10)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${label}. Show in GitHub`)
      .accessibility_label(`${prs.length} open pull requests, ${label}`)
      .when(Boolean(focus), (e) => e.track_focus(focus));
  }

  // An agent row's hover controls: peek, and interrupt while it works, then its PR chip, which
  // stays where the row shows it.
  agentControls(t: Theme, a: AgentInfo) {
    const chip = this.prChip(t, a.address);
    return h_flex()
      .gap(4)
      .items_center()
      .child(
        this.control(
          t,
          `peek-${a.address}`,
          "Peek",
          svg("mods/github/eye.svg").size(10),
          () => run("terminal.peek", { terminal: a.address }),
          `agent-${a.address}`,
        ),
      )
      .when(a.status === "working", (e) =>
        e.child(
          this.control(
            t,
            `interrupt-${a.address}`,
            "Interrupt",
            svg("mods/workspace-chrome/square.svg").size(10),
            (cx) => cx.spawn(() => hcOrToast(["interrupt", a.address], "Could not interrupt")),
            `agent-${a.address}`,
          ),
        ),
      )
      .when(Boolean(chip), (e) => e.child(chip));
  }

  addWorkspace(cx: Context) {
    cx.spawn(async () => {
      const folder = await pickFolder({ prompt: "Add workspace" });
      if (folder && !savedWorkspaces().some((w) => w.folder === folder))
        setShared(WORKSPACES, [...savedWorkspaces(), { folder }]);
    });
  }

  // A marker hides in place when nothing is current, so it glides from where it was when something is again.
  marker(id: string, y: number | null, draw: (element: Element) => Element) {
    if (y !== null) this.marks[id] = y;
    return glide(draw(div().id(id)), this.marks[id] ?? 0)
      .opacity(y === null ? 0 : 1)
      .transition("opacity", 150);
  }

  rail(t: Theme, list: AgentInfo[], snapshot: WorkspaceSnapshot, cx: Context) {
    this.usedRailFocus.clear();
    this.previousRailOrder = this.railOrder;
    this.railOrder = [];
    this.rowControls.clear();
    const all = snapshot.spaces;
    const groups = [
      { status: "pinned", label: "Pinned", agents: list.filter((a) => a.pinned) },
      ...GROUPS.map((g) => ({
        ...g,
        agents: list.filter((a) => !a.pinned && a.status === g.status),
      })),
    ];
    setAgentOrder(groups.flatMap((g) => g.agents.map((a) => a.address)));
    const named = new Set(
      all.flatMap((s) => s.tabs.filter((tab) => tab.named).map((tab) => tab.id)),
    );
    // Each repo (or folder) is a row with its spaces under it, and each space with its tabs under it
    // until you close it; the current space is lit and the current tab marked. Each row has its level's
    // icon (folder; checkout or worktree branch; program), its name, then a status dot. A tab with more
    // than one pane lists its panes under it. A space with one tab of one pane stands for that tab: it
    // shows its name and program, takes the marker and has nothing to close.
    const tabPanes = (tab: TabInfo) => snapshot.panesByTab.get(tab.id) ?? [];
    const folded = (tab: TabInfo) =>
      tab.settled && tab.status !== "blocked" && tab.status !== "done";
    const standsForTab = (s: SpaceInfo) =>
      s.tabs.length === 1 && !folded(s.tabs[0]) && tabPanes(s.tabs[0]).length < 2;
    const collapsed = collapsedIds();
    const spaceClosed = (s: SpaceInfo) =>
      collapsed.includes(`space:${s.id}:closed`) ||
      (!s.active && !collapsed.includes(`space:${s.id}:open`));
    const toggleSpace = (s: SpaceInfo) =>
      setShared(COLLAPSED, [
        ...collapsedIds().filter((id) => !id.startsWith(`space:${s.id}:`)),
        `space:${s.id}:${spaceClosed(s) ? "open" : "closed"}`,
      ]);
    // A dot left of where a workspace row's + sits, under that row's own dot; `plus` fills that column.
    const dotEnd = (status: string, plus?: Element) => {
      const statusIndicator = statusDot(t, status);
      if (!statusIndicator && !plus) return null;
      return h_flex()
        .gap(8)
        .items_center()
        .child(statusIndicator ?? div().w(6))
        .child(plus ?? div().w(PLUS_WIDTH));
    };
    // A worktree space has a branch icon, as Codex marks worktree threads; its own checkout has a commit.
    // A space standing for its tab has the tab's program icon instead, so its branch moves to its end.
    const linked = (s: SpaceInfo) => this.checkouts?.[snapshot.placeBySpace.get(s.id)] === "linked";
    const branchIcon = () => treeIcon(t, "mods/workspace-chrome/branch.svg");
    const spaceIcon = (s: SpaceInfo) =>
      standsForTab(s)
        ? programIcon(t, snapshot.leadByTab.get(s.tabs[0].id)?.program)
        : linked(s)
          ? branchIcon()
          : treeIcon(t, "mods/frantss/checkout.svg");
    // A space's branch unless its row already names it or it is main or master, then its commits
    // ahead and behind. A worktree standing for its tab keeps its branch icon even without a name.
    const branchTail = (s: SpaceInfo, text: string) => {
      const branch =
        s.branch && !DEFAULT_BRANCHES.has(s.branch) && s.branch !== text ? s.branch : null;
      const { ahead = 0, behind = 0 } =
        this.branches?.[snapshot.placeBySpace.get(s.id)]?.status ?? {};
      const icon = Boolean(branch) || (standsForTab(s) && linked(s));
      if (!icon && !ahead && !behind) return null;
      return h_flex()
        .min_w(0)
        .max_w(104)
        .gap(4)
        .items_center()
        .text_size(11)
        .text_color(t.dim)
        .when(icon, (e) => e.child(branchIcon()))
        .when(Boolean(branch), (e) => e.child(div().min_w(0).truncate().child(branch)))
        .when(ahead > 0, (e) =>
          e.child(
            div()
              .flex_none()
              .text_color(t.ansi2 ?? t.working)
              .child(`↑${ahead}`),
          ),
        )
        .when(behind > 0, (e) =>
          e.child(
            div()
              .flex_none()
              .text_color(t.ansi1 ?? t.blocked)
              .child(`↓${behind}`),
          ),
        );
    };
    const spaceText = (s: SpaceInfo) =>
      standsForTab(s) ? tabName(s.tabs[0], tabPanes(s.tabs[0]), s) : spaceName(s);
    const spaceEnd = (s: SpaceInfo, plus?: Element) => {
      const dotted = dotEnd(s.status, plus);
      const tail = branchTail(s, spaceText(s));
      if (!tail) return dotted;
      return h_flex()
        .min_w(0)
        .gap(8)
        .items_center()
        .child(tail)
        .child(dotted ?? div().w(6 + 8 + PLUS_WIDTH));
    };
    const paneMenu = (pane: PaneInfo, space?: SpaceInfo) =>
      menu("pane", {
        pane: pane.pane,
        terminal: pane.terminal,
        ...(space
          ? {
              space: space.id,
              spaceName: spaceName(space),
              checkout: this.checkouts?.[snapshot.placeBySpace.get(space.id)],
            }
          : {}),
      });
    const tabMenu = (s: SpaceInfo, tab: TabInfo, parentSpace = false) => {
      const panes = tabPanes(tab);
      return panes.length === 1
        ? paneMenu(panes[0], parentSpace ? s : undefined)
        : menu("tab", { id: tab.id, space: s.id, name: tabName(tab, panes, s) });
    };
    const spaceRow = (s: SpaceInfo): RailRow => ({
      id: `space-${s.id}`,
      current: s.active && standsForTab(s),
      lit: s.active,
      lead: spaceIcon(s),
      end: spaceEnd(s),
      // Hovered, its + starts a thread as a new tab in this space (no repo: no Worktree choice).
      hoverEnd: spaceEnd(
        s,
        newThread(
          `tab-${s.id}`,
          {
            space: s.id,
            folder: snapshot.cwdBySpace.get(s.id),
            machine: s.machine,
            targetLabel: "This checkout",
            checkout: this.checkouts?.[snapshot.placeBySpace.get(s.id)],
          },
          `space-${s.id}`,
        ),
      ),
      collapsed: standsForTab(s) ? undefined : spaceClosed(s),
      text: spaceText(s),
      activate: () => (standsForTab(s) ? run("space.select", { id: s.id }) : toggleSpace(s)),
      onMenu: () =>
        standsForTab(s)
          ? tabMenu(s, s.tabs[0], true)
          : menu("space", {
              id: s.id,
              name: spaceName(s),
              checkout: this.checkouts?.[snapshot.placeBySpace.get(s.id)],
            }),
    });
    const tabRows = (s: SpaceInfo): RailRow[] => {
      if (standsForTab(s) || spaceClosed(s)) return [];
      const rows = s.tabs
        .filter((tab) => !folded(tab))
        .flatMap((tab) => [tabRow(s, tab), ...paneRows(s, tab)]);
      const settled = s.tabs.filter(folded);
      if (!settled.length) return rows;
      const key = `settled:${s.id}`;
      const open = collapsed.includes(key);
      rows.push({
        id: `settled-${s.id}`,
        text: `${settled.length} settled tab${settled.length === 1 ? "" : "s"}`,
        indent: 14,
        dim: true,
        collapsed: !open,
        activate: () => toggleCollapsed(key),
      });
      if (open)
        for (const tab of settled) {
          rows.push({
            ...tabRow(s, tab),
            id: `settled-tab-${tab.id}`,
            indent: 28,
            dim: true,
            current: false,
            end: this.control(t, `restore-tab-${tab.id}`, "Restore tab", "↩", () =>
              run("tab.unsettle", { id: tab.id }),
            ),
          });
        }
      return rows;
    };
    const split = (tab: TabInfo) => tabPanes(tab).length > 1;
    const tabRow = (s: SpaceInfo, tab: TabInfo): RailRow => ({
      id: `tab-${tab.id}`,
      // A split tab's marker sits on its focused pane.
      current: s.active && tab.active && !split(tab),
      indent: 14,
      lead: programIcon(t, snapshot.leadByTab.get(tab.id)?.program),
      end: dotEnd(tab.status),
      text: tabName(tab, tabPanes(tab), s),
      activate: () => run("tab.select", { id: tab.id }),
      onMenu: () => tabMenu(s, tab),
    });
    const paneRows = (s: SpaceInfo, tab: TabInfo): RailRow[] =>
      (split(tab) ? tabPanes(tab) : []).map((pane, index, all) => ({
        id: `pane-${pane.pane}`,
        current: s.active && tab.active && pane.focused,
        indent: 28,
        connector: index === all.length - 1 ? "└" : "├",
        lead: programIcon(t, pane.program),
        end: dotEnd(pane.status),
        text: paneName(pane),
        activate: () => run("pane.focus", { pane: pane.pane }),
        onMenu: () => paneMenu(pane),
      }));
    const withTabs = (s: SpaceInfo) => [spaceRow(s), ...tabRows(s)];
    // A group row is a workspace: its open spaces (its own checkout and worktrees) are under it, unless
    // you closed it. Clicking opens or closes it; its + (on hover, as on space rows) starts a thread
    // (frantss-thread) in its own checkout (not one of Herdr's worktrees), else its first space; its
    // menu keeps or removes it (frantss-workspace).
    const newThread = (key: string, target: Record<string, unknown>, owner: string) =>
      this.plus(t, `new-${key}`, "New thread", () => openThread(target), owner);
    const workspaceMenu = (folder: string, saved: boolean) =>
      openOverlay({
        mod: "frantss-workspace",
        kind: "popup",
        width: 220,
        height: 120,
        props: { folder, saved },
      });
    const ownCheckout = (g: SpaceGroup) =>
      g.spaces.find((s) => this.checkouts?.[snapshot.placeBySpace.get(s.id)] === "main") ??
      g.spaces[0];
    const workspaceClosed = (g: SpaceGroup) => collapsed.includes(`workspace:${g.key}`);
    // A workspace's letter in its color on a tint of it, like the rail's other marks.
    const workspaceColor = (key: string) => t[colors[key]] ?? t.dim;
    // `size` 12: the small copy on an agent's row.
    const avatar = (key: string, name: string, faded = false, size = 14) =>
      h_flex()
        .size(size)
        .flex_none()
        .rounded(3)
        .bg(`${workspaceColor(key)}26`)
        .items_center()
        .justify_center()
        .text_size(size === 14 ? 9.5 : 8.5)
        .line_height(`${size}px`)
        .text_center()
        .font_medium()
        .text_color(workspaceColor(key))
        .when(faded, (e) => e.opacity(0.55))
        .child(name.slice(0, 1).toUpperCase() || "?");
    const groupRow = (g: SpaceGroup, saved: NamedWorkspace): RailRow => {
      const s = ownCheckout(g);
      const place = snapshot.placeBySpace.get(s.id);
      const checkout = this.checkouts?.[place];
      const status = mostUrgent(g.spaces.map((space) => space.status));
      return {
        id: `group-${g.key}`,
        lit: true,
        strong: true,
        lead: avatar(g.key, saved?.name ?? g.name),
        text: saved?.name ?? g.name,
        flush: true,
        end: dotEnd(status),
        hoverEnd: dotEnd(
          status,
          newThread(
            g.key,
            {
              space: s.id,
              folder: this.checkoutRoots[place] ?? snapshot.cwdBySpace.get(s.id),
              machine: s.machine,
              repo: g.repo,
              checkout,
              targetLabel:
                checkout === "main"
                  ? "Main checkout"
                  : checkout === "linked"
                    ? "First open checkout (no main checkout open)"
                    : "First open checkout (type not verified)",
            },
            `group-${g.key}`,
          ),
        ),
        activate: (cx) => {
          toggleCollapsed(`workspace:${g.key}`);
          this.refreshWorktrees(cx);
        },
        // Only folders on this machine can be kept (the folder picker's, and new spaces', machine).
        onMenu: g.local
          ? () => workspaceMenu(saved?.folder ?? g.folder, Boolean(saved))
          : undefined,
      };
    };
    // A saved workspace with nothing open: clicking opens a space in its folder.
    const closedRow = (w: NamedWorkspace): RailRow => ({
      id: `group-${w.key}`,
      flush: true,
      dim: true,
      strong: true,
      lead: avatar(w.key, w.name, true),
      text: w.name,
      hoverEnd: dotEnd(
        "",
        newThread(
          w.key,
          { folder: w.folder, repo: w.repo, targetLabel: "New space" },
          `group-${w.key}`,
        ),
      ),
      activate: () => run("space.new", { folder: w.folder, machine: "" }),
      onMenu: () => workspaceMenu(w.folder, true),
    });
    const open = this.spaceGroups(snapshot);
    const openByKey = new Map(open.map((group) => [group.key, group]));
    const savedKeys = new Set<string>();
    const saved = savedWorkspaces()
      .map((w) => this.workspace(w))
      .filter((w) => {
        if (savedKeys.has(w.key)) return false;
        savedKeys.add(w.key);
        return true;
      });
    const unsaved = open.filter((group) => !savedKeys.has(group.key));
    const colors = this.colorWorkspaces([...savedKeys, ...unsaved.map((group) => group.key)]);
    const spaceById = new Map(all.map((s) => [s.id, s]));
    const worktreeRows = (g: SpaceGroup): RailRow[] =>
      !g.repo || collapsed.includes("spaces")
        ? []
        : this.worktreeRows(
            t,
            g.key,
            g.spaces,
            snapshot,
            collapsed.includes(`worktrees:${g.key}`),
            (cx) => {
              toggleCollapsed(`worktrees:${g.key}`);
              this.refreshWorktrees(cx);
            },
          );
    const groupRows = (g: SpaceGroup, w: NamedWorkspace) => [
      groupRow(g, w),
      ...(workspaceClosed(g) ? [] : [...g.spaces.flatMap(withTabs), ...worktreeRows(g)]),
    ];
    const workspaceRows = [
      ...saved.flatMap((w) => {
        const g = openByKey.get(w.key);
        return g ? groupRows(g, w) : [closedRow(w)];
      }),
      ...unsaved.flatMap((g) => groupRows(g, null)),
    ];
    const closed = closedAgents(agentRecords()),
      now = Date.now();
    const pinnedStatus = (a: AgentInfo) => {
      const label = GROUPS.find((g) => g.status === a.status)?.label ?? a.status;
      return dot(t, a.status).id(`status-${a.address}`).tooltip(label).accessibility_label(label);
    };
    // An agent's space after its name, with its workspace's avatar.
    const workspaceNames = new Map<string, string>([
      ...open.map((g): [string, string] => [g.key, g.name]),
      ...saved.map((w): [string, string] => [w.key, w.name]),
    ]);
    const agentTail = (a: AgentInfo) => {
      const s = spaceById.get(a.space);
      const key = s && this.workspaceKey(s, snapshot);
      const name = workspaceNames.get(key);
      return h_flex()
        .flex_1()
        .min_w(0)
        .gap(4)
        .items_center()
        .text_color(t.dim)
        .child("·")
        .when(Boolean(name), (e) => e.child(avatar(key, name, false, 12)))
        .child(div().min_w(0).truncate().child(a.space_name));
    };
    const since = (a: AgentInfo) => {
      const stamp = this.statusStamps?.[a.address];
      return stamp ? age(now - stamp.at) : undefined;
    };
    const sections: RailSection[] = [
      {
        id: "spaces",
        title: "Workspaces",
        count: saved.length + unsaved.length,
        urgent: mostUrgent(all.map((s) => s.status)),
        action: this.plus(t, "add-workspace", "Add workspace", (cx) => this.addWorkspace(cx)),
        rows: workspaceRows,
      },
      // An agent group shows only while it has agents.
      ...groups
        .filter((g) => g.agents.length)
        .map((g) => ({
          id: g.status,
          title: g.label,
          status: g.status,
          urgent: mostUrgent(g.agents.map((a) => a.status)),
          rows: g.agents.map((a) => ({
            id: `agent-${a.address}`,
            current: a.focused,
            lead: a.pinned
              ? h_flex()
                  .gap(8)
                  .items_center()
                  .flex_none()
                  .child(icon(t, a.program))
                  .child(pinnedStatus(a))
              : icon(t, a.program),
            agent: true,
            text: named.has(a.tab)
              ? a.tab_name
              : paneName(
                  snapshot.panesByTab.get(a.tab)?.find((p) => p.pane === a.pane) ?? {
                    pane: a.pane,
                    title: a.title,
                    program: a.program,
                  },
                ),
            tail: a.space_name ? agentTail(a) : undefined,
            value:
              a.focused && this.context?.address === a.address
                ? this.contextMeter(t, this.context.usage)
                : since(a),
            end: this.prChip(t, a.address),
            activate: () => run("agent.focus", { terminal: a.address }),
            onMenu: () => menu("pane", { pane: a.pane, terminal: a.address }),
            hoverEnd: this.agentControls(t, a),
          })),
        })),
    ];

    const items = [];
    let y = RAIL.pad,
      gap = 0,
      spaceY = null,
      agentY = null;
    for (const s of sections) {
      const closed = collapsed.includes(s.id);
      items.push(
        glide(this.header(t, { ...s, count: s.count ?? s.rows.length, collapsed: closed }), y),
      );
      y += RAIL.header + RAIL.rowGap;
      for (const r of closed ? [] : s.rows) {
        items.push(glide(this.row(t, r), y));
        if (r.current && r.agent) agentY = y;
        else if (r.current) spaceY = y;
        y += RAIL.row + RAIL.rowGap;
      }
      gap = s.rows.length ? RAIL.sectionGap : RAIL.emptyGap;
      y += gap - RAIL.rowGap;
    }

    this.marks ??= {};
    const chevron = (e: Element) =>
      e.left(12).h(RAIL.row).flex().items_center().text_size(12).text_color(t.accent).child("❯");
    const result = v_flex()
      .size_full()
      .child(
        v_flex()
          .id("frantss-rail")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .child(
            div()
              .relative()
              .w_full()
              .flex_none()
              .h(y - gap + RAIL.pad)
              .children(items)
              .child(this.marker("mark-space", spaceY, chevron))
              .child(this.marker("mark-agent", agentY, chevron))
              // The site's outline bar: one accent bar on the rail's right rule, beside the focused agent.
              .child(
                this.marker("mark-bar", agentY, (e) => e.right(0).w(2).h(RAIL.row).bg(t.accent)),
              ),
          ),
      )
      .when(closed.length > 0, (e) =>
        e.child(
          this.recentlyClosed(
            t,
            closed.map((record) => this.closedRow(t, record, now)),
            collapsed.includes("closed"),
          ),
        ),
      )
      .child(this.subscriptions(t, now))
      .child(this.footer(t));
    this.syncRailFocus(cx);
    return result;
  }

  prepareCleanModel(cx: Context, snapshot: WorkspaceSnapshot) {
    this.cleanTrack(cx, snapshot);
    this.publishWorkspaces(snapshot);
    const list = agents();
    this.trackAgents(cx, list, snapshot);
    const sections = cleanAgentSections(list, () => true);
    setAgentOrder(
      [...sections.attention, ...sections.working, ...sections.idle].map((a) => a.address),
    );
    if (!this.lookingUp?.size)
      publishCleanCatalog(this.cleanCatalog(snapshot, this.spaceGroups(snapshot)));
    this.publishUsage();
  }

  refreshCleanRailWorktrees(cx: Context) {
    const keys = JSON.stringify(this.cleanWorktreeTargets().map((target) => target.key));
    if (keys !== this.cleanWorktreeKeys) {
      this.cleanWorktreeKeys = keys;
      cx.timer.after(0, (cx) => this.refreshWorktrees(cx));
    }
    const outcomes = shared("frantss.clean.worktreeRemovals") as Record<
      string,
      { at: number }
    > | null;
    for (const [key, outcome] of Object.entries(outcomes ?? {})) {
      if (this.cleanRemovalSeen.get(key) === outcome.at) continue;
      this.cleanRemovalSeen.set(key, outcome.at);
      cx.timer.after(0, (cx) => this.refreshWorktrees(cx, key));
    }
  }

  // The clean layout's rail: Attention, then the workspace tree (shown workspaces, and a hidden one
  // while it holds the current space), then Working, Idle and Recently closed, closed until opened.
  // Agent navigation keeps the global order; only what the rail draws is filtered. Rows sit in flow,
  // without glides or markers: the current row is filled.
  cleanRail(t: Theme, list: AgentInfo[], snapshot: WorkspaceSnapshot, cx: Context) {
    this.usedRailFocus.clear();
    this.previousRailOrder = this.railOrder;
    this.railOrder = [];
    this.rowControls.clear();
    const ids = cleanIds();
    const now = Date.now();
    const placeOf = (s: SpaceInfo) => snapshot.placeBySpace.get(s.id);
    const workspaces = cleanWorkspaces().map((workspace) => {
      const inside = new Set(workspace.spaceIds);
      return {
        workspace,
        spaces: snapshot.spaces.filter((s) => inside.has(s.id)),
        hidden: workspaceHidden(workspace),
      };
    });
    const active = snapshot.spaces.find((s) => s.active);
    // A hidden workspace shows only while it holds the current space; that changes no count.
    const rendered = workspaces.filter((e) => !e.hidden || (active && e.spaces.includes(active)));
    this.refreshCleanRailWorktrees(cx);
    const shownCount = workspaces.filter((e) => !e.hidden).length;
    const hiddenSpaces = new Set(
      workspaces.filter((e) => e.hidden).flatMap((e) => e.workspace.spaceIds),
    );
    const sections = cleanAgentSections(list, (a) => !hiddenSpaces.has(a.space));
    const hiddenAttention = hiddenWorkspaceAttention();
    const workspaceOfSpace = new Map(
      workspaces.flatMap((e) =>
        e.workspace.spaceIds.map((id): [string, CleanWorkspace] => [id, e.workspace]),
      ),
    );
    const focusedAgent = list.find((a) => a.focused);
    // The focused agent's context, on the row that shows its terminal.
    const meter = (shown: (string | null)[]) =>
      focusedAgent &&
      this.context?.address === focusedAgent.address &&
      shown.includes(focusedAgent.address)
        ? this.contextMeter(t, this.context.usage)
        : undefined;
    // A row's state at its end: a word on a row that is one terminal, else only its icon; then `plus`.
    const stateEnd = (status: string | null, word: boolean, plus?: Element) => {
      const state =
        status && status !== "idle" ? (word ? stateTag(t, status) : stateIcon(t, status)) : null;
      if (!state && !plus) return undefined;
      return h_flex()
        .flex_none()
        .gap(6)
        .items_center()
        .when(Boolean(state), (e) => e.child(state))
        .when(Boolean(plus), (e) => e.child(plus));
    };
    const newThread = (key: string, target: Record<string, unknown>, owner: string) =>
      this.plus(t, `new-${key}`, "New thread", () => openThread(target), owner);

    const tabPanes = (tab: TabInfo) => snapshot.panesByTab.get(tab.id) ?? [];
    const folded = (tab: TabInfo) =>
      tab.settled && tab.status !== "blocked" && tab.status !== "done";
    const standsForTab = (s: SpaceInfo) =>
      s.tabs.length === 1 && !folded(s.tabs[0]) && tabPanes(s.tabs[0]).length < 2;
    const split = (tab: TabInfo) => tabPanes(tab).length > 1;
    const terminalsOf = (tab: TabInfo) => tabPanes(tab).map((pane) => pane.terminal);
    const spaceClosed = (s: SpaceInfo) =>
      ids.includes(`space:${s.id}:closed`) || (!s.active && !ids.includes(`space:${s.id}:open`));
    const toggleSpace = (s: SpaceInfo) =>
      setShared(CLEAN_COLLAPSED, [
        ...cleanIds().filter((id) => !id.startsWith(`space:${s.id}:`)),
        `space:${s.id}:${spaceClosed(s) ? "open" : "closed"}`,
      ]);
    const checkoutOf = (s: SpaceInfo) => this.checkouts?.[placeOf(s)];
    const paneMenu = (pane: PaneInfo, space?: SpaceInfo) =>
      cleanMenu("pane", {
        pane: pane.pane,
        terminal: pane.terminal,
        ...(space
          ? { space: space.id, spaceName: spaceName(space), checkout: checkoutOf(space) }
          : {}),
      });
    const tabMenu = (s: SpaceInfo, tab: TabInfo, parentSpace = false) => {
      const panes = tabPanes(tab);
      return panes.length === 1
        ? paneMenu(panes[0], parentSpace ? s : undefined)
        : cleanMenu("tab", { id: tab.id, space: s.id, name: tabName(tab, panes, s) });
    };
    const spaceIcon = (s: SpaceInfo) =>
      standsForTab(s)
        ? programIcon(t, snapshot.leadByTab.get(s.tabs[0].id)?.program)
        : checkoutOf(s) === "linked"
          ? treeIcon(t, "mods/workspace-chrome/branch.svg")
          : treeIcon(t, "mods/frantss/checkout.svg");
    const spaceRow = (s: SpaceInfo): RailRow => {
      const single = standsForTab(s);
      return {
        id: `space-${s.id}`,
        current: s.active && single,
        lit: s.active,
        indent: 14,
        lead: spaceIcon(s),
        text: single ? tabName(s.tabs[0], tabPanes(s.tabs[0]), s) : spaceName(s),
        value: single ? meter(terminalsOf(s.tabs[0])) : undefined,
        end: stateEnd(s.status, single),
        hoverEnd: stateEnd(
          s.status,
          single,
          newThread(
            `tab-${s.id}`,
            {
              space: s.id,
              folder: snapshot.cwdBySpace.get(s.id),
              machine: s.machine,
              targetLabel: "This checkout",
              checkout: checkoutOf(s),
            },
            `space-${s.id}`,
          ),
        ),
        collapsed: single ? undefined : spaceClosed(s),
        activate: () => (single ? run("space.select", { id: s.id }) : toggleSpace(s)),
        onMenu: () =>
          single
            ? tabMenu(s, s.tabs[0], true)
            : cleanMenu("space", { id: s.id, name: spaceName(s), checkout: checkoutOf(s) }),
      };
    };
    const tabRow = (s: SpaceInfo, tab: TabInfo): RailRow => ({
      id: `tab-${tab.id}`,
      current: s.active && tab.active && !split(tab),
      indent: 28,
      lead: programIcon(t, snapshot.leadByTab.get(tab.id)?.program),
      text: tabName(tab, tabPanes(tab), s),
      value: split(tab) ? undefined : meter(terminalsOf(tab)),
      end: stateEnd(tab.status, !split(tab)),
      activate: () => run("tab.select", { id: tab.id }),
      onMenu: () => tabMenu(s, tab),
    });
    const paneRows = (s: SpaceInfo, tab: TabInfo): RailRow[] =>
      (split(tab) ? tabPanes(tab) : []).map((pane, index, all) => ({
        id: `pane-${pane.pane}`,
        current: s.active && tab.active && pane.focused,
        indent: 42,
        connector: index === all.length - 1 ? "└" : "├",
        lead: programIcon(t, pane.program),
        text: paneName(pane),
        value: meter([pane.terminal]),
        end: stateEnd(pane.status, true),
        activate: () => run("pane.focus", { pane: pane.pane }),
        onMenu: () => paneMenu(pane),
      }));
    const tabRows = (s: SpaceInfo): RailRow[] => {
      if (standsForTab(s) || spaceClosed(s)) return [];
      const rows = s.tabs
        .filter((tab) => !folded(tab))
        .flatMap((tab) => [tabRow(s, tab), ...paneRows(s, tab)]);
      const settled = s.tabs.filter(folded);
      if (!settled.length) return rows;
      const key = `settled:${s.id}`;
      const open = ids.includes(key);
      rows.push({
        id: `settled-${s.id}`,
        text: `${settled.length} settled tab${settled.length === 1 ? "" : "s"}`,
        indent: 28,
        dim: true,
        collapsed: !open,
        activate: () => toggleClean(key),
      });
      if (open)
        for (const tab of settled)
          rows.push({
            ...tabRow(s, tab),
            id: `settled-tab-${tab.id}`,
            indent: 42,
            dim: true,
            current: false,
            end: this.control(t, `restore-tab-${tab.id}`, "Restore tab", "↩", () =>
              run("tab.unsettle", { id: tab.id }),
            ),
          });
      return rows;
    };
    // A workspace row: its avatar and display name, "Hidden" while visited, its spaces under it
    // unless closed, and Other worktrees once its menu asked for them. With nothing open, choosing
    // it opens its saved folder on its machine.
    const workspaceRows = ({
      workspace: w,
      spaces: open,
      hidden,
    }: (typeof workspaces)[number]): RailRow[] => {
      const { name } = workspacePresentation(w);
      const closedKey = `workspace:${w.key}`;
      const own = open.find((s) => checkoutOf(s) === "main") ?? open[0];
      const checkout = own && checkoutOf(own);
      const thread = own
        ? {
            space: own.id,
            folder: this.checkoutRoots[placeOf(own)] ?? snapshot.cwdBySpace.get(own.id),
            machine: own.machine,
            repo: Boolean(w.repo),
            checkout,
            targetLabel:
              checkout === "main"
                ? "Main checkout"
                : checkout === "linked"
                  ? "First open checkout (no main checkout open)"
                  : "First open checkout (type not verified)",
          }
        : { folder: w.folder, machine: w.machine, repo: Boolean(w.repo), targetLabel: "New space" };
      const worktreesShown =
        Boolean(w.repo) &&
        w.key === JSON.stringify([w.machine, w.repo]) &&
        ids.includes(`worktrees-shown:${w.key}`);
      const expandable = open.length > 0 || worktreesShown;
      const closed = ids.includes(closedKey);
      const status = mostUrgent(open.map((s) => s.status));
      const head: RailRow = {
        id: `group-${w.key}`,
        lit: open.length > 0,
        dim: !open.length,
        lead: cleanAvatar(w),
        text: name,
        tail: hidden ? tag(t, "Hidden") : undefined,
        value: open.length ? undefined : "closed",
        end: stateEnd(status, false),
        hoverEnd: stateEnd(status, false, newThread(w.key, thread, `group-${w.key}`)),
        collapsed: expandable ? closed : undefined,
        activate: expandable
          ? (cx) => {
              toggleClean(closedKey);
              this.refreshWorktrees(cx);
            }
          : () => openCleanWorkspace(w),
        onMenu: () =>
          cleanMenu("clean-workspace", {
            key: w.key,
            name,
            machine: w.machine,
            folder: w.folder,
            repo: w.repo,
            saved: w.saved,
            hidden,
            visiting: hidden,
            open: open.length > 0,
            local: w.machine === null,
            worktreesShown,
            thread,
          }),
      };
      if (!expandable || closed) return [head];
      const worktrees = worktreesShown
        ? this.worktreeRows(
            t,
            w.key,
            open,
            snapshot,
            ids.includes(`worktrees:${w.key}`),
            (cx) => {
              toggleClean(`worktrees:${w.key}`);
              this.refreshWorktrees(cx);
            },
            this.control(
              t,
              `worktrees-hide-${w.key}`,
              "Hide other worktrees",
              svg("mods/frantss/eye-off.svg").size(10),
              () => hideCleanWorktrees(w.key),
              `worktrees-${w.key}`,
            ),
          ).map((row) => ({ ...row, indent: (row.indent ?? 0) + 14 }))
        : [];
      return [head, ...open.flatMap((s) => [spaceRow(s), ...tabRows(s)]), ...worktrees];
    };
    const treeRows = rendered.flatMap(workspaceRows);
    if (!workspaces.length)
      treeRows.push({
        id: "clean-add-folder",
        lead: treeIcon(t, "mods/workspace-chrome/folder-plus.svg"),
        text: "Add a folder…",
        activate: () => openCleanManager({ page: "add" }),
      });
    else if (!shownCount)
      treeRows.push(
        {
          id: "clean-all-hidden",
          dim: true,
          lead: treeIcon(t, "mods/frantss/eye-off.svg"),
          text: "All workspaces are hidden",
        },
        {
          id: "clean-show-all",
          lit: true,
          lead: treeIcon(t, "mods/frantss/eye.svg"),
          text: "Show all",
          activate: () => showAllWorkspaces(),
        },
        {
          id: "clean-choose-workspaces-row",
          lead: treeIcon(t, "mods/frantss/list-checks.svg"),
          text: "Choose workspaces…",
          activate: () => openCleanPicker(),
        },
      );

    const named = new Set(
      snapshot.spaces.flatMap((s) => s.tabs.filter((tab) => tab.named).map((tab) => tab.id)),
    );
    const since = (a: AgentInfo) => {
      const stamp = this.statusStamps?.[a.address];
      return stamp ? age(now - stamp.at) : undefined;
    };
    // An agent outside the tree: where it is, its context or time in its state, then its state.
    const agentRow = (a: AgentInfo): RailRow => {
      const w = workspaceOfSpace.get(a.space);
      const where = [
        ...new Set([w && workspacePresentation(w).name, a.space_name].filter(Boolean)),
      ];
      const chip = this.prChip(t, a.address);
      return {
        id: `agent-${a.address}`,
        current: a.focused,
        agent: true,
        lead: icon(t, a.program),
        text: named.has(a.tab)
          ? a.tab_name
          : paneName(
              snapshot.panesByTab.get(a.tab)?.find((p) => p.pane === a.pane) ?? {
                pane: a.pane,
                title: a.title,
                program: a.program,
              },
            ),
        tail: where.length
          ? div().min_w(0).truncate().text_color(t.dim).child(where.join(" / "))
          : undefined,
        value: meter([a.address]) ?? since(a),
        end: h_flex()
          .flex_none()
          .gap(6)
          .items_center()
          .when(Boolean(chip), (e) => e.child(chip))
          .when(a.pinned, (e) =>
            e.child(
              svg("mods/workspace-chrome/pin.svg")
                .size(11)
                .flex_none()
                .text_color(t.dim)
                .accessibility_label("Pinned"),
            ),
          )
          .child(stateTag(t, a.status)),
        activate: () => run("agent.focus", { terminal: a.address }),
        onMenu: () => cleanMenu("pane", { pane: a.pane, terminal: a.address }),
        hoverEnd: this.agentControls(t, a),
      };
    };

    const total = workspaces.length;
    const narrow = (this.railWidth ?? 240) < NARROW_RAIL;
    const waitingHidden = hiddenAttention.length;
    const workspacesHeader = h_flex()
      .id("header-workspaces")
      .flex_none()
      .h(RAIL.header)
      .pl(12)
      .pr(8)
      .gap(4)
      .items_center()
      .child(div().flex_none().text_size(11).text_color(t.muted).child("Workspaces"))
      .child(
        button(
          "clean-choose-workspaces",
          h_flex()
            .gap(4)
            .items_center()
            .child(shownCount < total ? `${shownCount} of ${total}` : String(total))
            .child(svg("mods/frantss-files/chevron-down.svg").size(10).text_color(t.dim)),
          () => openCleanPicker(),
          { variant: "quiet", size: "dense" },
        )
          .px(6)
          .text_size(11)
          .accessibility_label(
            `Workspaces in rail: ${shownCount} of ${total} shown. Choose workspaces`,
          ),
      )
      .child(div().flex_1())
      .when(waitingHidden > 0, (e) =>
        e.child(
          button(
            "clean-hidden-attention",
            h_flex()
              .gap(4)
              .items_center()
              .child(stateIcon(t, mostUrgent(hiddenAttention.map((a) => a.status)), 11))
              .child(narrow ? String(waitingHidden) : `${waitingHidden} hidden`),
            () => cleanMenu("hidden-attention", {}),
            { variant: "quiet", size: "dense" },
          )
            .px(6)
            .rounded(10)
            .border_color(t.input)
            .text_size(11)
            .accessibility_label(
              `${waitingHidden} agent${waitingHidden === 1 ? "" : "s"} waiting in hidden workspaces`,
            ),
        ),
      )
      .child(this.plus(t, "add-workspace", "Add workspace", () => cleanMenu("clean-add", {})));

    const attentionRows = sections.attention.map(agentRow);
    const lower = [
      { id: "working", title: "Working", agents: sections.working },
      { id: "idle", title: "Idle", agents: sections.idle },
    ]
      .filter((s) => s.agents.length)
      .map((s) => ({
        id: s.id,
        title: s.title,
        count: s.agents.length,
        rows: () => s.agents.map(agentRow),
      }));
    const closed = closedAgents(agentRecords());
    if (closed.length)
      lower.push({
        id: "closed",
        title: "Recently closed",
        count: closed.length,
        rows: () => closed.map((record) => this.closedRow(t, record, now)),
      });

    const result = v_flex()
      .size_full()
      .pt(8)
      .on_size_change((size, cx) => {
        const wasNarrow = (this.railWidth ?? 240) < NARROW_RAIL;
        this.railWidth = size.width;
        if (wasNarrow !== size.width < NARROW_RAIL) cx.notify();
      })
      .when(attentionRows.length > 0, (e) =>
        e.child(
          v_flex()
            .flex_none()
            .pb(12)
            .gap(RAIL.rowGap)
            .child(
              h_flex()
                .id("header-attention")
                .h(RAIL.header)
                .px(12)
                .items_center()
                .text_size(11)
                .text_color(t.muted)
                .accessibility_label(`Attention, ${sections.waiting} waiting`)
                .child(div().flex_1().child("Attention"))
                .child(String(sections.waiting)),
            )
            .child(this.cappedRows(t, "frantss-clean-attention", attentionRows)),
        ),
      )
      .child(workspacesHeader)
      .child(
        v_flex()
          .id("frantss-clean-tree")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .child(
            v_flex()
              .flex_none()
              .pt(RAIL.rowGap)
              .pb(8)
              .gap(RAIL.rowGap)
              .children(treeRows.map((r) => this.row(t, r))),
          ),
      )
      .children(
        lower.map((s) => {
          const open = ids.includes(`open:${s.id}`);
          return v_flex()
            .flex_none()
            .pb(4)
            .gap(RAIL.rowGap)
            .child(
              this.header(t, {
                id: `clean-${s.id}`,
                title: s.title,
                count: s.count,
                collapsed: !open,
                toggle: () => toggleClean(`open:${s.id}`),
              }),
            )
            .when(open, (e) => e.child(this.cappedRows(t, `frantss-clean-${s.id}`, s.rows())));
        }),
      )
      .child(this.cleanFooter(t, now));
    this.syncRailFocus(cx);
    return result;
  }

  // Publish the header's usage to clean views only when it changes.
  publishUsage() {
    const value = {
      data: this.subscriptionUsage.data,
      refreshing: this.subscriptionUsage.refreshing,
    };
    const key = JSON.stringify(value);
    if (key === this.publishedUsage) return;
    this.publishedUsage = key;
    setShared(CLEAN_USAGE, JSON.parse(key));
  }

  // The most used subscription window at 90% or more, with its reset; null below that, and when the
  // value is stale or unavailable (the Usage menu says why).
  quotaWarning(now: number) {
    const data =
      (shared(CLEAN_USAGE) as { data: SubscriptionUsage["data"] } | null)?.data ??
      this.subscriptionUsage.data;
    let warning: { name: string; percent: number; reset: string | null } | null = null;
    for (const provider of SUBSCRIPTIONS) {
      const snapshot = data[provider];
      if (snapshot.error || snapshot.windows.some((w) => usageWindow(w, snapshot, now).stale))
        continue;
      const peak = peakWindow(snapshot, now);
      if (!peak || peak.usedPercent < 90 || (warning && warning.percent >= peak.usedPercent))
        continue;
      warning = {
        name: provider === "claude" ? "Claude" : "Codex",
        percent: peak.usedPercent,
        reset: resetIn(peak.resetsAt, now),
      };
    }
    return (
      warning &&
      `${warning.name} ${Math.round(warning.percent)}%${warning.reset ? ` · resets ${warning.reset}` : ""}`
    );
  }

  // One row: the quota warning when there is one, then More (the global menu) and Settings.
  cleanFooter(t: Theme, now: number) {
    const warning = this.quotaWarning(now);
    return h_flex()
      .flex_none()
      .h(36)
      .px(8)
      .gap(4)
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .when(Boolean(warning), (e) =>
        e.child(
          button(
            "clean-quota",
            h_flex()
              .min_w(0)
              .gap(6)
              .items_center()
              .child(svg("mods/frantss/warning.svg").size(12).flex_none().text_color(t.blocked))
              .child(div().min_w(0).truncate().child(warning)),
            () => cleanMenu("usage", {}),
            { variant: "quiet", size: "dense" },
          )
            .min_w(0)
            .flex_shrink(1)
            .text_size(11)
            .accessibility_label(`${warning}. Show usage`),
        ),
      )
      .child(div().flex_1())
      .child(
        this.control(t, "clean-more", "More", svg("mods/frantss/more.svg").size(14), () =>
          cleanMenu("clean-global", {}),
        ),
      )
      .child(
        this.control(
          t,
          "clean-settings",
          "Settings",
          svg("mods/workspace-chrome/settings.svg").size(14),
          () => run("app.settings"),
        ),
      );
  }

  // The clean layout's header: where you are (workspace, then space with its commits ahead and
  // behind, then tab), and while the rail is hidden a chip with its counts that shows it again.
  cleanTop(t: Theme, snapshot: WorkspaceSnapshot, space: SpaceInfo | undefined, cx: Context) {
    const tab = space?.tabs.find((each) => each.active);
    const all = cleanWorkspaces();
    const w = space && all.find((each) => each.spaceIds.includes(space.id));
    const place = space && snapshot.placeBySpace.get(space.id);
    if (place && workspaceMachineReady(space.machine ?? null)) this.trackBranches(cx, [place]);
    const branch = place ? this.branches?.[place]?.status : null;
    const ahead = branch?.ahead ?? 0,
      behind = branch?.behind ?? 0;
    const name = w && workspacePresentation(w).name;
    const crumb = (
      id: string,
      content: Element[],
      current: boolean,
      onClick: (() => unknown) | null,
    ) =>
      h_flex()
        .id(`crumb-${id}`)
        .gap(6)
        .items_center()
        .when(current, (e) => e.min_w(0).text_color(t.foreground))
        .when(!current, (e) => e.flex_none().text_color(t.muted))
        .when(Boolean(onClick), (e) =>
          e
            .cursor_pointer()
            .hover((s) => s.text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(onClick),
        )
        .children(content);
    const label = (text: string) => div().min_w(0).truncate().child(text);
    const spaceText = space && spaceName(space);
    const tabText = tab && tabName(tab, snapshot.panesByTab.get(tab.id) ?? [], space);
    const crumbs = [
      w &&
        crumb(
          "workspace",
          [cleanAvatar(w), label(name), ...(workspaceHidden(w) ? [tag(t, "Hidden")] : [])],
          false,
          w.machine === null
            ? () =>
                openOverlay({
                  mod: "frantss-open",
                  kind: "popup",
                  width: 200,
                  height: 160,
                  props: { folder: w.folder },
                })
            : null,
        ),
      space &&
        (spaceText !== name || ahead || behind) &&
        crumb(
          "space",
          [
            treeIcon(t, "mods/workspace-chrome/branch.svg"),
            label(spaceText),
            ...(ahead ? [div().flex_none().text_color(t.dim).child(`↑${ahead}`)] : []),
            ...(behind ? [div().flex_none().text_color(t.dim).child(`↓${behind}`)] : []),
          ],
          false,
          () =>
            cleanMenu("space", {
              id: space.id,
              name: spaceText,
              checkout: this.checkouts?.[place],
            }),
        ),
      tab &&
        crumb(
          "tab",
          [programIcon(t, snapshot.leadByTab.get(tab.id)?.program), label(tabText)],
          true,
          () => cleanMenu("tab", { id: tab.id, space: space.id, name: tabText }),
        ),
    ].filter((each): each is Element => Boolean(each));
    const rail = findNode(layout() as LayoutNode, "clean-rail");
    let chip: Element | null = null;
    if (rail?.hidden) {
      const hiddenSpaces = new Set(all.filter(workspaceHidden).flatMap((each) => each.spaceIds));
      const shown = cleanAgentSections(agents(), (a) => !hiddenSpaces.has(a.space));
      const hidden = hiddenWorkspaceAttention();
      const status = mostUrgent([...shown.attention, ...hidden].map((a) => a.status));
      chip = button(
        "clean-attention-chip",
        h_flex()
          .gap(6)
          .items_center()
          .when(Boolean(status), (e) => e.child(stateIcon(t, status)))
          .child(`Attention ${shown.waiting}${hidden.length ? ` · ${hidden.length} hidden` : ""}`),
        () => {
          // A choice of the person's own: the toolbar's narrow-window hiding leaves it alone.
          setShared("frantss.clean.railUserChoice", Date.now());
          run("layout.show", { id: "clean-rail" });
        },
        { variant: "quiet", size: "compact" },
      )
        .border_color(t.input)
        .rounded(12)
        .accessibility_label(
          `Show sidebar. ${shown.waiting} waiting${hidden.length ? `, ${hidden.length} in hidden workspaces` : ""}`,
        );
    }
    return (
      h_flex()
        .size_full()
        // The window's full width, for the clean toolbar's rail hiding: this block plus the toolbar's.
        .on_size_change((size) => {
          const width = size.width + (Number(props()?.toolbarWidth) || 0);
          if (size.width > 0 && shared(CLEAN_WINDOW_WIDTH) !== width)
            setShared(CLEAN_WINDOW_WIDTH, width);
        })
        .pl(rail && !rail.hidden ? (rail.size?.px || 260) + RAIL.pad : 84)
        .pr(16)
        .gap(12)
        .items_center()
        .text_size(12)
        .when(Boolean(chip), (e) => e.child(chip))
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(8)
            .items_center()
            .children(
              crumbs.flatMap((each, i) =>
                i ? [div().flex_none().text_color(t.dim).child("/"), each] : [each],
              ),
            ),
        )
    );
  }

  // A split pane's clean header: its icon, name and state, with a 2px accent edge while focused.
  // Its actions are in its menu (right-click here or in the terminal) and the keys.
  cleanPane(t: Theme) {
    const pane = panes().find((p) => p.pane === props().pane);
    return v_flex()
      .size_full()
      .when(Boolean(pane), (e) =>
        e.on_mouse_down("right", () =>
          cleanMenu("pane", { pane: pane.pane, terminal: pane.terminal }),
        ),
      )
      .child(
        div()
          .flex_none()
          .h(2)
          .w_full()
          .when(Boolean(pane?.focused), (e) => e.bg(t.accent)),
      )
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .px(10)
          .gap(6)
          .items_center()
          .text_size(11)
          .child(icon(t, pane?.program, 13) ?? div())
          .child(
            div()
              .min_w(0)
              .truncate()
              .text_color(pane?.focused ? t.foreground : t.muted)
              .child(paneName(pane)),
          )
          .when(Boolean(pane?.status) && pane.status !== "idle", (e) =>
            e.child(stateTag(t, pane.status)),
          ),
      );
  }

  // Subscription quota, pinned above the footer. Closed, its header shows each subscription's most used
  // window; tooltips don't show in this layout, so details stay in visible text.
  subscriptions(t: Theme, now: number) {
    const usage = this.subscriptionUsage;
    const open = collapsedIds().includes("usage:open");
    const providers = SUBSCRIPTIONS.map((provider) => {
      const snapshot = usage.data[provider];
      const stale = snapshot.windows.some((window) => usageWindow(window, snapshot, now).stale);
      return {
        provider,
        snapshot,
        name: provider === "claude" ? "Claude" : "Codex",
        status: stale ? "Stale" : snapshot.error ? "Unavailable" : "",
      };
    });
    const updatedAt = Math.max(...providers.map((p) => p.snapshot.updatedAt ?? 0));
    const updated = updatedAt ? age(now - updatedAt) : "";
    const meter = (percent: number, stale: boolean) =>
      meterBar(t, percent, stale).flex_1().min_w(0);
    const summary = providers.map(({ provider, snapshot, name, status }) => {
      const peak = peakWindow(snapshot, now);
      const full = !status && peak && peak.usedPercent >= 90;
      const value = [
        peak ? `${Math.round(peak.usedPercent)}%` : "—",
        full ? resetIn(peak.resetsAt, now) : null,
      ]
        .filter(Boolean)
        .join(" ");
      return { provider, name, value, color: status ? t.muted : full ? t.blocked : t.foreground };
    });
    return v_flex()
      .id("subscription-usage")
      .flex_none()
      .py(8)
      .gap(6)
      .border_t(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id("header-usage")
          .h(RAIL.header)
          .px(12)
          .gap(8)
          .items_center()
          .cursor_pointer()
          .when(true, (e) =>
            this.keyboard(
              e,
              t,
              "header-usage",
              "Usage",
              () => toggleCollapsed("usage:open"),
              undefined,
              !open,
            ),
          )
          .on_click(() => toggleCollapsed("usage:open"))
          .accessibility_label(
            `Usage: ${summary.map((s) => `${s.name} ${s.value}`).join(", ")}. ${open ? "Collapse" : "Expand"}`,
          )
          .child(chevron(t, !open))
          .child(
            div().flex_none().text_size(11).font_medium().text_color(t.foreground).child("Usage"),
          )
          .child(
            h_flex()
              .flex_1()
              .min_w(0)
              .gap(8)
              .justify_end()
              .text_size(10)
              .when(usage.refreshing, (e) =>
                e.child(div().text_color(t.muted).child("Refreshing…")),
              )
              .when(!usage.refreshing && open && Boolean(updated), (e) =>
                e.child(
                  div()
                    .text_color(t.muted)
                    .child(updated === "now" ? "now" : `${updated} ago`),
                ),
              )
              .when(!usage.refreshing && !open, (e) =>
                e.children(
                  summary.map((s) =>
                    h_flex()
                      .id(`usage-summary-${s.provider}`)
                      .flex_none()
                      .gap(4)
                      .child(div().text_color(t.muted).child(s.name))
                      .child(div().text_color(s.color).child(s.value)),
                  ),
                ),
              ),
          )
          .child(
            button("refresh-subscriptions", "↻", (cx) => this.refreshSubscriptions(cx), {
              variant: "quiet",
              size: "dense",
              square: true,
              disabled: usage.refreshing,
              tooltip: "Refresh subscription usage",
            }),
          ),
      )
      .when(open, (e) =>
        e.children(
          providers.map(({ provider, snapshot, name, status }) =>
            v_flex()
              .id(`usage-${provider}`)
              .px(16)
              .gap(4)
              .child(
                h_flex()
                  .items_center()
                  .gap(6)
                  .child(div().flex_1().text_size(11).text_color(t.foreground).child(name))
                  .child(div().text_size(10).text_color(t.muted).child(status)),
              )
              .children(
                snapshot.windows.map((window) => {
                  const state = usageWindow(window, snapshot, now);
                  const reset = resetIn(window.resetsAt, now);
                  return h_flex()
                    .id(`usage-${provider}-${window.label}`)
                    .gap(8)
                    .items_center()
                    .accessibility_label(
                      `${name} ${window.label}: ${state.percent} used${state.stale ? " (stale)" : ""}. ${reset ? `Resets in ${reset}` : "Reset passed"}`,
                    )
                    .child(
                      div()
                        .w(24)
                        .flex_none()
                        .truncate()
                        .text_size(10)
                        .text_color(t.muted)
                        .child(window.label),
                    )
                    .child(meter(state.expired ? 0 : window.usedPercent, state.stale))
                    .child(
                      div()
                        .w(32)
                        .flex_none()
                        .text_right()
                        .text_size(10)
                        .text_color(t.foreground)
                        .child(state.percent),
                    )
                    .child(
                      div()
                        .w(40)
                        .flex_none()
                        .text_right()
                        .text_size(10)
                        .text_color(t.muted)
                        .child(reset ?? "—"),
                    );
                }),
              )
              .when(Boolean(snapshot.error) || !snapshot.windows.length, (e) =>
                e.child(
                  div()
                    .text_size(10)
                    .text_color(t.muted)
                    .child(
                      snapshot.error ??
                        (usage.refreshing ? "Reading usage…" : "Waiting for usage…"),
                    ),
                ),
              ),
          ),
        ),
      );
  }

  // Recently closed agents, pinned above the footer; past a few rows it scrolls on its own.
  recentlyClosed(t: Theme, rows: RailRow[], collapsed: boolean) {
    return v_flex()
      .flex_none()
      .py(8)
      .gap(RAIL.rowGap)
      .border_t(1)
      .border_color(t.border)
      .child(
        this.header(t, { id: "closed", title: "Recently closed", count: rows.length, collapsed }),
      )
      .when(!collapsed, (e) => e.child(this.cappedRows(t, "frantss-closed", rows)));
  }

  // At most five rows, then they scroll on their own.
  cappedRows(t: Theme, id: string, rows: RailRow[]) {
    return (
      v_flex()
        .id(id)
        // A scroll container needs a definite height; max_h alone never scrolls.
        .h(Math.min(rows.length, 5) * (RAIL.row + RAIL.rowGap) - RAIL.rowGap)
        .flex_none()
        .overflow_y_scrollbar()
        // flex_none keeps the rows at full height, so they overflow the cap instead of shrinking into it.
        .child(
          v_flex()
            .flex_none()
            .gap(RAIL.rowGap)
            .children(rows.map((r) => this.row(t, r))),
        )
    );
  }

  // Herdr's own sidebar footer, in the rail's row style: it stays below the scrolling sections.
  footer(t: Theme) {
    const action = (id: string, icon: string, text: string, activate: () => unknown): RailRow => ({
      id,
      text,
      lead: svg(`mods/workspace-chrome/${icon}.svg`).size(14).flex_none(),
      activate,
    });
    return v_flex()
      .flex_none()
      .py(8)
      .gap(RAIL.rowGap)
      .border_t(1)
      .border_color(t.border)
      .child(
        this.row(
          t,
          action("settings", "settings", "Settings", () => run("app.settings")),
        ),
      )
      .child(
        this.row(
          t,
          action("add-machine", "plus", "Add machine", () =>
            run("mod.open", { name: "machine-add" }),
          ),
        ),
      );
  }

  // A shared pane can be zoomed or closed here; a terminal can also move to its own tab.
  pane(t: Theme) {
    const all = panes(),
      id = props().pane;
    const pane = all.find((p) => p.pane === id);
    const withOthers = Boolean(pane) && all.some((p) => p !== pane && p.tab === pane.tab);
    const where = [pane?.branch, pane?.cwd?.split("/").pop()].filter(Boolean).join(" · ");
    return h_flex()
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .text_size(11)
      .child(icon(t, pane?.program, 13) ?? div())
      .child(
        div()
          .min_w(0)
          .truncate()
          .text_color(pane?.focused ? t.foreground : t.muted)
          .child(paneName(pane)),
      )
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(where))
      .when(Boolean(pane?.status), (e) => e.child(dot(t, pane.status)))
      .when(Boolean(pane), (e) =>
        e
          .child(
            this.control(
              t,
              "split-right",
              "Split right",
              svg("mods/pane/split-right.svg").size(12),
              () => run("pane.split", { direction: "right", pane: pane.pane }),
            ),
          )
          .child(
            this.control(
              t,
              "split-down",
              "Split down",
              svg("mods/frantss/split-down.svg").size(12),
              () => run("pane.split", { direction: "down", pane: pane.pane }),
            ),
          ),
      )
      .when(withOthers, (e) =>
        e
          .when(Boolean(pane.terminal), (e) =>
            e.child(
              this.control(
                t,
                "move-pane-to-tab",
                "Move to new tab",
                svg("mods/frantss/move-to-tab.svg").size(12),
                () => run(`frantss.move-pane:${encodeURIComponent(pane.pane)}`),
              ),
            ),
          )
          .child(
            this.control(
              t,
              "zoom-pane",
              pane.zoomed ? "Unzoom pane" : "Zoom pane",
              svg(`mods/pane/${pane.zoomed ? "unzoom" : "zoom"}.svg`).size(12),
              () => run("pane.zoom", { pane: pane.pane }),
            ),
          )
          .child(
            this.control(t, "close-pane", "Close pane", svg("mods/pane/close.svg").size(10), () =>
              run("pane.close", { pane: pane.pane }),
            ),
          ),
      );
  }

  render(cx: Context) {
    const t = theme() as Record<string, `#${string}`>;
    const currentProps = props();
    const role = currentProps?.role;
    this.railRole = role === "rail";
    const clean = currentProps?.variant === "clean";
    if (role === "pane") return clean ? this.cleanPane(t) : this.pane(t);
    const snapshot = workspaceSnapshot();
    if (role === "top") {
      const space = snapshot.spaces.find((s) => s.active);
      if (clean) {
        this.prepareCleanModel(cx, snapshot);
        return this.cleanTop(t, snapshot, space, cx);
      }
      this.track(cx, space ? [snapshot.placeBySpace.get(space.id)] : []);
      return this.top(t, snapshot, space);
    }
    prunePaneNames([...snapshot.panesByTab.values()].flat());
    // The clean rail has no branch tails, so it reads no ahead/behind; the header reads the current one.
    if (clean) this.cleanTrack(cx, snapshot);
    else {
      this.track(cx, snapshot.placeBySpace.values());
      this.trackBranches(cx, snapshot.placeBySpace.values());
    }
    if (!clean) this.publishWorkspaces(snapshot);
    const list = agents();
    if (!clean) this.trackAgents(cx, list, snapshot);
    this.trackStatusTimes(list);
    // A newly focused agent's context shows at once; the timer keeps it current after.
    const focused = list.find((a) => a.focused);
    const focusedAddress = focused?.address ?? null;
    if (focusedAddress !== this.contextFor || usesContextLabel(focused?.app ?? null)) {
      this.contextFor = focusedAddress;
      this.refreshContext(cx);
    }
    return clean ? this.cleanRail(t, list, snapshot, cx) : this.rail(t, list, snapshot, cx);
  }
}
