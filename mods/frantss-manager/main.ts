// Manage workspaces: the clean layout's window for saved and open workspaces. A list grouped by
// machine beside the selected workspace's details (one column and a details step when narrow), plus
// Add existing folder, Clone repository and the clone jobs. Props: { key?, page? } (clean-workspaces.ts
// openCleanManager). Everything here changes bookmarks and display settings only: nothing stops,
// closes or moves a session, and nothing deletes a folder. Worktree removal goes through the rail's
// guarded `request-worktrees` command.
import type { AsyncContext, Context, Element, FocusHandle, KeyEvent } from "gpui-kit";
import type { VirtualListScrollHandle as ScrollHandle } from "gpui-base";
import type { AgentInfo, PaneInfo, SpaceInfo } from "herdr";
import { View, div } from "gpui-kit";
import {
  Button,
  Input,
  InputState,
  Scrollbar,
  VirtualListScrollHandle,
  h_flex,
  v_flex,
  v_virtual_list,
} from "gpui-base";
import {
  agents,
  closeOverlay,
  exec,
  machines,
  nextCommand,
  openOverlay,
  panes,
  pickFolder,
  props,
  run,
  shared,
  spaces,
} from "herdr";
import { button } from "./button.ts";
import { listCommand } from "./menu-list.ts";
import {
  cleanWorkspaces,
  derivedWorkspacePresentation,
  forgetCleanWorkspace,
  moveCleanWorkspace,
  openCleanWorkspace,
  relocateCleanWorkspace,
  restoreWorkspacePresentation,
  saveCleanWorkspace,
  setWorkspaceHidden,
  showAllWorkspaces,
  showOnlyWorkspace,
  updateWorkspacePresentation,
  workspaceHidden,
  workspacePresentation,
  type CleanWorkspace,
} from "./clean-workspaces.ts";
import { WORKSPACE_PRESETS, presetColor, workspaceColor } from "./clean-colors.ts";
import {
  cancelWorkspaceClone,
  cloneDestination,
  inspectWorkspacePath,
  openWorkspaceCloneTerminal,
  refreshWorkspaceClones,
  startWorkspaceClone,
  workspaceCloneJobs,
  workspaceMachineReady,
  type CloneInput,
  type CloneJob,
} from "./clean-workspace-operations.ts";
import { CheckoutLists, STALE_MS, openSpaceOf, type Checkout } from "./checkouts.ts";
import {
  FocusOrder,
  ago,
  avatar,
  colors,
  displayPath,
  fieldLabel,
  icon,
  inputFrame,
  machineName,
  machineState,
  mono,
  notice,
  plural,
  sectionLabel,
  segment,
  tag,
  track,
  type Theme,
} from "./ui.ts";

type DetailTab = "overview" | "checkouts" | "appearance";
type Page = "library" | "add" | "clone";
type Failure = { reason: string | null; message: string };
type Check<T> =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok"; value: T }
  | { state: "error"; failure: Failure };
type Locate = {
  key: string;
  was: string;
  chosen: string;
  state: "checking" | "done" | "duplicate" | "error";
  now?: string;
  message?: string;
};
type Entry = { key: string; height: number; draw: () => Element; selectable: boolean };

// Below this width the list and the details take turns (M3a / M3b).
const NARROW_WIDTH = 760;
const LIST_WIDTH = 340;
const HEADER_HEIGHT = 30;
const ROW_HEIGHT = 54;
const PRESET_COLUMNS = 8;
const MANAGER_KEY_CONTEXT = "FrantssWorkspaceManager";
const MANAGER_ACTIONS = {
  next: "frantss-manager-focus-next",
  previous: "frantss-manager-focus-previous",
  dismiss: "frantss-manager-dismiss",
} as const;
let managerKeysBound = false;
// The rail's guarded worktree removals, by repository workspace key: when each finished and what
// it removed.
type RemovalOutcome = {
  at: number;
  removed: string[];
  skipped: { path: string; reason: string }[];
};
const removalOutcomes = () =>
  (shared("frantss.clean.worktreeRemovals") as Record<string, RemovalOutcome> | null) ?? {};
const UNRESOLVED: Partial<Record<CloneJob["status"], true>> = {
  starting: true,
  running: true,
  authentication: true,
  unknown: true,
};
const STATUS_WORD: Record<string, string> = {
  blocked: "Needs you",
  done: "Unread",
  working: "Working",
  idle: "Idle",
};

const failureOf = (error: unknown): Failure => {
  const reason =
    error && typeof error === "object" && "reason" in error && typeof error.reason === "string"
      ? error.reason
      : null;
  const message =
    error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message
      : typeof error === "string"
        ? error
        : (JSON.stringify(error) ?? "Unknown error");
  return { reason, message: message.replace(/^Error:\s*/, "") };
};
const baseName = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path;
// The folder Git would make for a source: its last path segment without ".git".
const cloneFolderName = (source: string) =>
  source
    .trim()
    .replace(/[\\/]+$/, "")
    .split(/[\\/:]/)
    .pop()
    ?.replace(/\.git$/, "") ?? "";
const samePlace = (a: CleanWorkspace, b: CleanWorkspace) =>
  a.machine === b.machine &&
  (a.key === b.key || a.places.some((place) => b.places.includes(place) || place === b.key));
const machineOptions = () => [
  null,
  ...[...new Set(machines().map((entry) => entry.name))].filter((name) => name !== null),
];
const encode = (value: string) => encodeURIComponent(value);
// The shared button, redrawing this window after its action: most actions change only view state.
const act = (...[id, label, action, options]: Parameters<typeof button>) =>
  button(
    id,
    label,
    (cx) => {
      action(cx);
      cx.notify();
    },
    options,
  );
const decode = (value: string) => decodeURIComponent(value);

export default class Manager extends View {
  declare root: FocusHandle;
  declare list: FocusHandle;
  declare presetHandles: FocusHandle[];
  declare scroll: ScrollHandle;
  declare search: InputState;
  declare addPath: InputState;
  declare cloneSource: InputState;
  declare cloneParent: InputState;
  declare cloneName: InputState;
  declare alias: InputState;
  declare initials: InputState;

  focus = new FocusOrder();
  checkouts = new CheckoutLists(exec);
  folderChecks = new Map<string, Check<CleanWorkspace>>();
  openingFolder = false;
  page: Page = "library";
  tab: DetailTab = "overview";
  narrow = false;
  showDetails = false;
  addMenu = false;
  selected: string | null = null;
  selectedCheckout: string | null = null;
  // The newest removal outcome handled per repository; outcomes from before this window opened are
  // already reflected in what it loads.
  removalsSeen = new Map<string, number>();
  status: string | null = null;
  confirmForget: string | null = null;
  forgotten: string | null = null;
  locate: Locate | null = null;
  fullLog: string | null = null;
  query = "";
  // The workspace the Appearance fields were loaded for.
  editing: string | null = null;
  addMachine: string | null = null;
  addLocalPath: string | null = null;
  addHidden = false;
  addCheck: Check<CleanWorkspace> = { state: "idle" };
  cloneMachine: string | null = null;
  cloneCheck: Check<string> = { state: "idle" };
  cloneError: Failure | null = null;
  cloneStarting = false;
  cloneSequence = 0;
  autoName = "";
  nameEdited = false;

  init(_props: unknown, cx: AsyncContext) {
    if (!managerKeysBound) {
      cx.bind_keys([
        { keystroke: "tab", action: MANAGER_ACTIONS.next, context: MANAGER_KEY_CONTEXT },
        { keystroke: "shift-tab", action: MANAGER_ACTIONS.previous, context: MANAGER_KEY_CONTEXT },
        { keystroke: "escape", action: MANAGER_ACTIONS.dismiss, context: MANAGER_KEY_CONTEXT },
      ]);
      managerKeysBound = true;
    }
    this.root = cx.focus_handle();
    this.list = cx.focus_handle();
    this.presetHandles = WORKSPACE_PRESETS.map(() => cx.focus_handle());
    this.scroll = VirtualListScrollHandle.new();
    this.search = this.input("search", "Search names and paths", (cx) => {
      this.query = this.search.value().trim().toLowerCase();
      cx.notify();
    });
    this.addPath = this.input("add-path", "Full path on that machine", (cx) => {
      this.addCheck = { state: "idle" };
      cx.notify();
    });
    this.addPath.on("submit", (_e, cx) => this.checkAddPath(cx));
    this.cloneSource = this.input("clone-source", "https://… or git@…", (cx) => {
      if (!this.nameEdited) {
        this.autoName = cloneFolderName(this.cloneSource.value());
        this.cloneName.set_value(this.autoName);
      }
      this.scheduleCloneCheck(cx);
    });
    this.cloneParent = this.input("clone-parent", "Parent folder", (cx) =>
      this.scheduleCloneCheck(cx),
    );
    this.cloneName = this.input("clone-name", "Folder name", (cx) => {
      this.nameEdited = this.cloneName.value() !== this.autoName;
      this.scheduleCloneCheck(cx);
    });
    for (const state of [this.cloneSource, this.cloneParent, this.cloneName])
      state.on("submit", (_e, cx) => this.startClone(cx));
    this.alias = this.input("alias", "Display name", () => {});
    this.alias.on("submit", () => this.saveAlias());
    this.alias.on("blur", () => this.saveAlias());
    this.initials = this.input("initials", "Initials", () => {
      const value = this.initials.value();
      const kept = Array.from(value).slice(0, 2).join("");
      if (kept !== value) this.initials.set_value(kept);
    });
    this.initials.on("submit", () => this.saveInitials());
    this.initials.on("blur", () => this.saveInitials());

    const p = props() ?? {};
    const all = cleanWorkspaces();
    const active = spaces().find((space) => space.active);
    this.select(
      all.find((w) => w.key === p.key || w.places.includes(p.key))?.key ??
        all.find((w) => active && w.spaceIds.includes(active.id))?.key ??
        all[0]?.key ??
        null,
    );
    if (p.page === "appearance") this.tab = "appearance";
    if (p.key) this.showDetails = true;
    if (p.page === "add") this.openAdd();
    else if (p.page === "clone") this.openClone();
    else this.list.focus();

    for (const [key, outcome] of Object.entries(removalOutcomes()))
      this.removalsSeen.set(key, outcome.at);
    this.checkSavedFolders(cx);
    // Clone jobs are watched by the rail; their shared records redraw this window.
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        this.command(command, cx);
        cx.notify();
      }
    });
  }

  async close() {
    this.scroll?.release();
    this.focus.release();
    for (const handle of [this.root, ...(this.presetHandles ?? [])]) handle?.release();
    for (const state of [
      this.search,
      this.addPath,
      this.cloneSource,
      this.cloneParent,
      this.cloneName,
      this.alias,
      this.initials,
    ])
      state?.release();
  }

  input(id: string, placeholder: string, changed: (cx: Context) => void) {
    const state = InputState.new({ placeholder });
    state.on("change", (_e, cx) => changed(cx));
    state.on("focus", (_e, cx) => {
      this.focus.focusedInput = id;
      cx.notify();
    });
    state.on("blur", (_e, cx) => {
      if (this.focus.focusedInput === id) this.focus.focusedInput = null;
      cx.notify();
    });
    return state;
  }

  // ---- State shared by the pages ----

  workspaces() {
    return cleanWorkspaces();
  }

  matches(w: CleanWorkspace) {
    if (!this.query) return true;
    const text = [
      workspacePresentation(w).name,
      w.name,
      w.folder,
      displayPath(w.machine, w.folder),
      machineName(w.machine),
    ]
      .join("\n")
      .toLowerCase();
    return text.includes(this.query);
  }

  counts(all = this.workspaces()) {
    return { known: all.length, shown: all.filter((w) => !workspaceHidden(w)).length };
  }

  selectedWorkspace(all = this.workspaces()) {
    return all.find((w) => w.key === this.selected);
  }

  selectedJob() {
    return this.selected?.startsWith("clone:")
      ? workspaceCloneJobs().find((job) => job.id === this.selected.slice("clone:".length))
      : undefined;
  }

  select(key: string | null) {
    if (key !== this.selected) {
      this.status = null;
      this.confirmForget = null;
      this.selectedCheckout = null;
      this.fullLog = null;
    }
    this.selected = key;
    const w = key ? this.workspaces().find((entry) => entry.key === key) : undefined;
    if (w && !w.repo && this.tab === "checkouts") this.tab = "overview";
  }

  // Loads the Appearance fields for the selected workspace (after a selection or a Locate changed
  // it), outside render.
  syncEditing(w: CleanWorkspace | undefined, cx: Context) {
    if (!w || this.editing === w.key) return;
    cx.timer.after(0, (cx) => {
      const current = this.selectedWorkspace();
      if (!current || this.editing === current.key) return;
      this.editing = current.key;
      const look = workspacePresentation(current);
      this.alias.set_value(look.name);
      this.initials.set_value(look.initials);
      cx.notify();
    });
  }

  setStatus(text: string | null) {
    this.status = text;
  }

  close_window() {
    closeOverlay(props()?.overlay);
  }

  machineConnection() {
    run("mod.open", { name: "machine-add" });
  }

  // ---- Commands: each mirrors a control and uses the same method ----

  command(command: string, cx: Context) {
    const [name, ...rest] = command.split(":");
    const arg = rest.length ? decode(rest.join(":")) : "";
    const w = this.selectedWorkspace();
    const job = this.selectedJob();
    switch (name) {
      case "select":
        this.select(arg);
        this.showDetails = true;
        this.page = "library";
        return;
      case "tab":
        if (arg === "overview" || arg === "appearance" || (arg === "checkouts" && w?.repo))
          this.showTab(arg, cx);
        return;
      case "page":
        if (arg === "add") this.openAdd();
        else if (arg === "clone") this.openClone();
        else this.backToLibrary();
        return;
      case "back":
        this.showDetails = false;
        return;
      case "search":
        this.search.set_value(arg);
        this.query = arg.trim().toLowerCase();
        return;
      case "clear-search":
        return this.clearSearch();
      case "close":
        return this.close_window();
      case "machine-connection":
        return this.machineConnection();
      case "show-all":
        return showAllWorkspaces();
    }
    if (w && !job)
      switch (name) {
        case "open":
          return this.openWorkspace(w, cx);
        case "hide":
          return setWorkspaceHidden(w, true);
        case "show":
          return setWorkspaceHidden(w, false);
        case "show-only":
          return showOnlyWorkspace(w);
        case "move-up":
          return this.move(w, -1);
        case "move-down":
          return this.move(w, 1);
        case "new-thread":
          return this.newThread(w, cx);
        case "preset":
          return this.choosePreset(w, arg);
        case "alias":
          if (this.editing === w.key) this.alias.set_value(arg);
          return this.saveAlias(w, arg);
        case "initials":
          if (this.editing === w.key) this.initials.set_value(arg);
          return this.saveInitials(w, arg);
        case "restore":
          return this.restore(w);
        case "save":
          return this.saveDetected(w);
        case "forget":
          return this.askForget(w);
        case "confirm-forget":
          return this.forget(w);
        case "cancel-forget":
          this.confirmForget = null;
          return;
        case "locate":
          return this.locateFolder(w, cx);
        case "recheck":
          return this.checkFolder(w, cx);
        case "refresh-checkouts":
          return this.loadCheckouts(w, cx);
        case "create-worktree":
          return this.createWorktree(w, cx);
        case "remove-worktrees":
          return this.removeWorktrees(w);
        case "checkout":
          this.selectedCheckout = arg;
          return;
        case "checkout-open":
          return this.openCheckout(w, cx);
        case "checkout-thread":
          return this.checkoutThread(w, cx);
      }
    if (job)
      switch (name) {
        case "job-cancel":
          return this.cancelJob(job, cx);
        case "job-terminal":
          return this.openCloneTerminal(job);
        case "job-open":
          return this.openClonedWorkspace(job, cx);
        case "job-retry":
          return this.retryJob(job, false);
        case "job-destination":
          return this.retryJob(job, true);
        case "job-check":
          return this.checkClones(cx);
        case "job-log":
          this.fullLog = this.fullLog === job.id ? null : job.id;
          return;
      }
    if (this.page === "add")
      switch (name) {
        case "add-machine":
          return this.chooseAddMachine(arg === "" ? null : arg);
        case "add-choose":
          return this.chooseLocalFolder(cx);
        case "add-path":
          if (this.addMachine === null) return;
          this.addPath.set_value(arg);
          return this.checkAddPath(cx);
        case "add-visibility":
          this.addHidden = arg === "hidden";
          return;
        case "add-save":
          return this.saveAdded(false, cx);
        case "add-save-open":
          return this.saveAdded(true, cx);
      }
    if (this.page === "clone")
      switch (name) {
        case "clone-source":
          return this.cloneSource.set_value(arg);
        case "clone-machine":
          return this.chooseCloneMachine(arg === "" ? null : arg, cx);
        case "clone-parent":
          return this.cloneParent.set_value(arg);
        case "clone-name":
          return this.cloneName.set_value(arg);
        case "clone-choose-parent":
          return this.chooseCloneParent(cx);
        case "clone-start":
          return this.startClone(cx);
      }
  }

  // ---- Workspace actions ----

  withCheckedFolder(w: CleanWorkspace, folder: string, cx: Context, action: () => void) {
    if (!workspaceMachineReady(w.machine) || this.openingFolder) return;
    this.openingFolder = true;
    if (folder === w.folder) this.folderChecks.set(w.key, { state: "checking" });
    cx.notify();
    cx.spawn(async (cx) => {
      let checked = false;
      try {
        const found = await inspectWorkspacePath(w.machine, folder);
        if (folder === w.folder) this.folderChecks.set(w.key, { state: "ok", value: found });
        checked = true;
      } catch (error) {
        const failure = failureOf(error);
        if (folder === w.folder) this.folderChecks.set(w.key, { state: "error", failure });
        else this.setStatus(failure.message);
      }
      this.openingFolder = false;
      cx.notify();
      if (checked && workspaceMachineReady(w.machine)) action();
    });
  }

  openWorkspace(w: CleanWorkspace, cx: Context) {
    if (!workspaceMachineReady(w.machine)) return;
    const activate = () => {
      openCleanWorkspace(w);
      this.close_window();
    };
    if (spaces().some((space) => w.spaceIds.includes(space.id))) activate();
    else if (!this.folderMissing(w)) this.withCheckedFolder(w, w.folder, cx, activate);
  }

  newThread(w: CleanWorkspace, cx: Context) {
    if (this.folderMissing(w)) return;
    this.withCheckedFolder(w, w.folder, cx, () => {
      const open = spaces().filter((space) => w.spaceIds.includes(space.id));
      const space = open.find((entry) => entry.active) ?? open[0];
      this.close_window();
      openOverlay({
        mod: "frantss-thread",
        kind: "popup",
        width: 260,
        height: 420,
        props: {
          space: space?.id,
          folder: w.folder,
          machine: w.machine,
          repo: Boolean(w.repo),
          targetLabel: workspacePresentation(w).name,
        },
      });
    });
  }

  move(w: CleanWorkspace, delta: -1 | 1) {
    if (this.query) return;
    moveCleanWorkspace(w.key, delta);
  }

  clearSearch() {
    this.search.set_value("");
    this.query = "";
  }

  // The fields save against the workspace they were loaded for: a blur can come after the
  // selection already moved on.
  editingWorkspace() {
    return this.workspaces().find((w) => w.key === this.editing);
  }

  saveAlias(w = this.editingWorkspace(), proposed?: string) {
    if (!w) return;
    const value = (proposed ?? this.alias.value()).trim();
    const derived = derivedWorkspacePresentation(w).name;
    const name = value === derived ? "" : value;
    if (workspacePresentation(w).name === (name || derived) && value) return;
    updateWorkspacePresentation(w.key, { name });
    if (!value && this.editing === w.key) this.alias.set_value(derived);
  }

  saveInitials(w = this.editingWorkspace(), proposed?: string) {
    if (!w) return;
    const value = Array.from((proposed ?? this.initials.value()).trim().toUpperCase())
      .slice(0, 2)
      .join("");
    const derived = derivedWorkspacePresentation(w).initials;
    const initials = value === derived ? "" : value;
    if (workspacePresentation(w).initials === (initials || derived) && value) return;
    updateWorkspacePresentation(w.key, { initials });
    if (this.editing === w.key) this.initials.set_value(initials || derived);
  }

  choosePreset(w: CleanWorkspace, id: string) {
    if (!WORKSPACE_PRESETS.some((preset) => preset.id === id)) return;
    const derived = derivedWorkspacePresentation(w).color;
    updateWorkspacePresentation(w.key, { color: id === derived ? "" : id });
  }

  restore(w: CleanWorkspace) {
    restoreWorkspacePresentation(w.key);
    const look = derivedWorkspacePresentation(w);
    this.alias.set_value(look.name);
    this.initials.set_value(look.initials);
  }

  saveDetected(w: CleanWorkspace) {
    if (w.saved) return;
    saveCleanWorkspace(w);
    this.forgotten = null;
    this.setStatus(
      `Saved ${workspacePresentation(w).name}. It stays ${workspaceHidden(w) ? "hidden" : "shown"} as set.`,
    );
  }

  askForget(w: CleanWorkspace) {
    if (!w.saved) return;
    this.confirmForget = w.key;
    this.focus.request("forget-cancel");
  }

  forget(w: CleanWorkspace) {
    if (!w.saved || this.confirmForget !== w.key) return;
    const name = workspacePresentation(w).name;
    forgetCleanWorkspace(w.key);
    this.confirmForget = null;
    const after = this.workspaces().find((entry) => samePlace(entry, w));
    if (after) {
      this.forgotten = after.key;
      this.select(after.key);
      this.setStatus(null);
    } else {
      this.forgotten = null;
      this.select(this.workspaces()[0]?.key ?? null);
      this.setStatus(`Forgot ${name}. Its folder and any sessions are unchanged.`);
    }
  }

  checkFolder(w: CleanWorkspace, cx: Context | AsyncContext) {
    if (!workspaceMachineReady(w.machine) || this.folderChecks.get(w.key)?.state === "checking")
      return;
    this.folderChecks.set(w.key, { state: "checking" });
    cx.spawn(async (cx) => {
      try {
        this.folderChecks.set(w.key, {
          state: "ok",
          value: await inspectWorkspacePath(w.machine, w.folder),
        });
      } catch (error) {
        this.folderChecks.set(w.key, { state: "error", failure: failureOf(error) });
      }
      cx.notify();
    });
  }

  // Each saved folder is checked once when the window opens (two at a time), so a missing folder
  // shows in the list. Machines that aren't ready are left alone.
  checkSavedFolders(cx: AsyncContext) {
    const queue = this.workspaces().filter((w) => w.saved && workspaceMachineReady(w.machine));
    const next = async (): Promise<void> => {
      const w = queue.shift();
      if (!w) return;
      this.folderChecks.set(w.key, { state: "checking" });
      try {
        this.folderChecks.set(w.key, {
          state: "ok",
          value: await inspectWorkspacePath(w.machine, w.folder),
        });
      } catch (error) {
        this.folderChecks.set(w.key, { state: "error", failure: failureOf(error) });
      }
      cx.notify();
      return next();
    };
    cx.spawn(async (cx) => {
      await Promise.all([next(), next()]);
      cx.notify();
    });
  }

  folderMissing(w: CleanWorkspace) {
    const check = this.folderChecks.get(w.key);
    return check?.state === "error" &&
      (check.failure.reason === "missing" || check.failure.reason === "not-directory")
      ? check.failure
      : null;
  }

  locateFolder(w: CleanWorkspace, cx: Context) {
    if (w.machine !== null || !w.saved) return;
    cx.spawn(async (cx) => {
      const chosen = await pickFolder({ prompt: "Locate" });
      if (!chosen) return;
      this.locate = { key: w.key, was: w.folder, chosen, state: "checking" };
      cx.notify();
      try {
        const located = await inspectWorkspacePath(null, chosen);
        const known = this.workspaces().find(
          (other) => other.key !== w.key && samePlace(other, located),
        );
        if (known) {
          this.locate = {
            ...this.locate,
            state: "duplicate",
            message: `${displayPath(null, located.folder)} is already ${known.saved ? "saved" : "open"} as ${workspacePresentation(known).name} on ${machineName(null)}. Choose another folder; the two entries are not merged.`,
          };
        } else {
          relocateCleanWorkspace(w.key, located);
          this.folderChecks.set(located.key, { state: "ok", value: located });
          this.locate = { ...this.locate, key: located.key, state: "done", now: located.folder };
          this.select(located.key);
        }
      } catch (error) {
        this.locate = { ...this.locate, state: "error", message: failureOf(error).message };
      }
      cx.notify();
    });
  }

  // ---- Checkouts ----

  showTab(tab: DetailTab, cx: Context) {
    this.tab = tab;
    const w = this.selectedWorkspace();
    if (tab === "checkouts" && w?.repo) {
      const list = this.checkouts.get(JSON.stringify([w.machine, w.repo]));
      if (!list || (!list.loading && Date.now() - (list.checkedAt ?? 0) > STALE_MS))
        this.loadCheckouts(w, cx);
    }
  }

  // A completed removal: the cached checkout list drops what was removed and is read
  // again once, so a removed worktree never stays listed as Clean or openable.
  observeRemovals(cx: Context) {
    for (const [key, outcome] of Object.entries(removalOutcomes())) {
      if (typeof outcome?.at !== "number" || (this.removalsSeen.get(key) ?? -1) >= outcome.at)
        continue;
      this.removalsSeen.set(key, outcome.at);
      let repository: unknown;
      try {
        repository = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(repository) || typeof repository[1] !== "string") continue;
      const [machine, repo] = repository as [string | null, string];
      const removed = Array.isArray(outcome.removed) ? outcome.removed : [];
      if (removed.includes(this.selectedCheckout)) this.selectedCheckout = null;
      cx.timer.after(0, (cx) => {
        cx.spawn((cx) =>
          this.checkouts.afterRemoval(machine, repo, removed, workspaceMachineReady(machine), () =>
            cx.notify(),
          ),
        );
      });
    }
  }

  loadCheckouts(w: CleanWorkspace, cx: Context) {
    if (!w.repo || !workspaceMachineReady(w.machine)) return;
    cx.spawn((cx) => this.checkouts.load(w.machine, w.repo, () => cx.notify()));
  }

  createWorktree(w: CleanWorkspace, cx: Context) {
    if (!w.repo || this.folderMissing(w)) return;
    this.withCheckedFolder(w, w.folder, cx, () =>
      openOverlay({
        mod: "worktree",
        kind: "dialog",
        width: 460,
        height: 280,
        props: { folder: w.folder, machine: w.machine, action: "new" },
      }),
    );
  }

  removeWorktrees(w: CleanWorkspace) {
    if (!w.repo || !workspaceMachineReady(w.machine)) return;
    run(`frantss.request-worktrees:${encode(w.key)}`);
  }

  checkout(w: CleanWorkspace): Checkout | undefined {
    const list = this.checkouts.get(JSON.stringify([w.machine, w.repo]))?.checkouts ?? [];
    return list.find((entry) => entry.path === this.selectedCheckout);
  }

  openCheckout(w: CleanWorkspace, cx: Context) {
    const checkout = this.checkout(w);
    if (!checkout || !workspaceMachineReady(w.machine) || checkout.state === "unavailable") return;
    const list = this.checkouts.get(JSON.stringify([w.machine, w.repo]))?.checkouts ?? [];
    const open = openSpaceOf(checkout.path, w.machine, list, spaces(), panes());
    if (open) {
      run("space.select", { id: open.id });
      this.close_window();
    } else
      this.withCheckedFolder(w, checkout.path, cx, () => {
        run("space.new", { folder: checkout.path, machine: w.machine ?? "" });
        this.close_window();
      });
  }

  checkoutThread(w: CleanWorkspace, cx: Context) {
    const checkout = this.checkout(w);
    if (!checkout || checkout.state === "unavailable") return;
    this.withCheckedFolder(w, checkout.path, cx, () => {
      const list = this.checkouts.get(JSON.stringify([w.machine, w.repo]))?.checkouts ?? [];
      const open = openSpaceOf(checkout.path, w.machine, list, spaces(), panes());
      this.close_window();
      openOverlay({
        mod: "frantss-thread",
        kind: "popup",
        width: 260,
        height: 420,
        props: {
          space: open?.id,
          folder: checkout.path,
          machine: w.machine,
          repo: true,
          targetLabel: `Checkout ${checkout.branch ?? baseName(checkout.path)}`,
        },
      });
    });
  }

  // ---- Add existing folder ----

  openAdd() {
    this.page = "add";
    this.addMenu = false;
    this.addMachine = null;
    this.addLocalPath = null;
    this.addHidden = false;
    this.addCheck = { state: "idle" };
    this.addPath.set_value("");
  }

  chooseAddMachine(machine: string | null) {
    if (machine !== null && !machineOptions().includes(machine)) return;
    this.addMachine = machine;
    this.addLocalPath = null;
    this.addCheck = { state: "idle" };
    if (machine !== null) this.addPath.focus();
  }

  chooseLocalFolder(cx: Context) {
    if (this.addMachine !== null) return;
    cx.spawn(async (cx) => {
      const chosen = await pickFolder({ prompt: "Choose" });
      if (!chosen || this.page !== "add" || this.addMachine !== null) return;
      this.addLocalPath = chosen;
      cx.notify();
      await this.inspectAdd(null, chosen);
      cx.notify();
    });
  }

  addTarget(): string | null {
    return this.addMachine === null ? this.addLocalPath : this.addPath.value().trim() || null;
  }

  checkAddPath(cx: Context) {
    const path = this.addTarget();
    if (!path || this.addMachine === null) return;
    const machine = this.addMachine;
    this.addCheck = { state: "checking" };
    cx.notify();
    cx.spawn(async (cx) => {
      await this.inspectAdd(machine, path);
      cx.notify();
    });
  }

  async inspectAdd(machine: string | null, path: string) {
    if (this.page !== "add" || this.addMachine !== machine || this.addTarget() !== path) return;
    if (!workspaceMachineReady(machine)) {
      this.addCheck = {
        state: "error",
        failure: {
          reason: "unavailable",
          message: `Can't check: ${machineName(machine)} is disconnected. The path is kept as typed.`,
        },
      };
      return;
    }
    this.addCheck = { state: "checking" };
    try {
      const found = await inspectWorkspacePath(machine, path);
      if (this.addMachine === machine && this.addTarget() === path)
        this.addCheck = { state: "ok", value: found };
    } catch (error) {
      if (this.addMachine === machine && this.addTarget() === path)
        this.addCheck = { state: "error", failure: failureOf(error) };
    }
  }

  addDuplicate(all = this.workspaces()) {
    return this.addCheck.state === "ok"
      ? all.find((w) => samePlace(w, (this.addCheck as { value: CleanWorkspace }).value))
      : undefined;
  }

  saveAdded(open: boolean, cx: Context) {
    const path = this.addTarget();
    if (!path) return;
    const machine = this.addMachine;
    cx.spawn(async (cx) => {
      if (this.addCheck.state !== "ok") await this.inspectAdd(machine, path);
      const check = this.addCheck;
      if (check.state !== "ok" || this.addDuplicate()) return cx.notify();
      saveCleanWorkspace(check.value);
      const saved =
        this.workspaces().find((w) => samePlace(w, check.value)) ??
        ({ ...check.value, saved: true } as CleanWorkspace);
      if (this.addHidden) setWorkspaceHidden(saved, true);
      const { known, shown } = this.counts();
      this.backToLibrary();
      this.select(saved.key);
      this.showDetails = true;
      this.setStatus(
        `Saved ${workspacePresentation(saved).name}. Now ${known} known · ${shown} shown.`,
      );
      if (open) this.openWorkspace(saved, cx);
      cx.notify();
    });
  }

  // ---- Clone repository ----

  openClone(from?: CloneJob) {
    this.page = "clone";
    this.addMenu = false;
    this.cloneMachine = from?.machine ?? null;
    this.cloneCheck = { state: "idle" };
    this.cloneError = null;
    this.cloneStarting = false;
    this.cloneSource.set_value(from?.source ?? "");
    this.cloneParent.set_value(from?.parent ?? "");
    this.autoName = cloneFolderName(from?.source ?? "");
    this.cloneName.set_value(from?.name ?? this.autoName);
    this.nameEdited = Boolean(from?.name) && from.name !== this.autoName;
    this.cloneSource.focus();
  }

  cloneInput(): CloneInput | null {
    const source = this.cloneSource.value().trim();
    const parent = this.cloneParent.value().trim();
    const name = this.cloneName.value().trim();
    return source && parent && name ? { source, machine: this.cloneMachine, parent, name } : null;
  }

  chooseCloneMachine(machine: string | null, cx: Context) {
    if (machine !== null && !machineOptions().includes(machine)) return;
    this.cloneMachine = machine;
    this.scheduleCloneCheck(cx);
  }

  chooseCloneParent(cx: Context) {
    if (this.cloneMachine !== null) return;
    cx.spawn(async (cx) => {
      const chosen = await pickFolder({ prompt: "Choose" });
      if (chosen) this.cloneParent.set_value(chosen);
      cx.notify();
    });
  }

  // Checks the destination once typing pauses; a newer edit drops an older answer.
  scheduleCloneCheck(cx: Context) {
    const sequence = ++this.cloneSequence;
    this.cloneError = null;
    const input = this.cloneInput();
    if (!input || !workspaceMachineReady(input.machine)) {
      this.cloneCheck = { state: "idle" };
      return cx.notify();
    }
    this.cloneCheck = { state: "checking" };
    cx.notify();
    cx.spawn(async (cx) => {
      await cx.sleep(400);
      if (sequence !== this.cloneSequence) return;
      try {
        const destination = await cloneDestination(input);
        if (sequence === this.cloneSequence) this.cloneCheck = { state: "ok", value: destination };
      } catch (error) {
        if (sequence === this.cloneSequence)
          this.cloneCheck = { state: "error", failure: failureOf(error) };
      }
      cx.notify();
    });
  }

  startClone(cx: Context) {
    const input = this.cloneInput();
    if (
      !input ||
      this.cloneStarting ||
      !workspaceMachineReady(input.machine) ||
      this.cloneCheck.state === "error"
    )
      return;
    this.cloneStarting = true;
    this.cloneError = null;
    cx.spawn(async (cx) => {
      try {
        const job = await startWorkspaceClone(input);
        this.backToLibrary();
        this.select(`clone:${job.id}`);
        this.showDetails = true;
      } catch (error) {
        this.cloneError = failureOf(error);
      }
      this.cloneStarting = false;
      cx.notify();
    });
  }

  // Explicit Check again / Reconnect only: the always-present clean header monitors clone jobs.
  checkClones(cx: Context) {
    cx.spawn(async (cx) => {
      try {
        await refreshWorkspaceClones();
      } catch (error) {
        this.setStatus(`Could not check the clone: ${failureOf(error).message}`);
      }
      cx.notify();
    });
  }

  cancelJob(job: CloneJob, cx: Context) {
    if (!UNRESOLVED[job.status] || !workspaceMachineReady(job.machine)) return;
    cx.spawn(async (cx) => {
      try {
        await cancelWorkspaceClone(job.id);
        this.setStatus(null);
      } catch (error) {
        this.setStatus(`Could not cancel the clone: ${failureOf(error).message}`);
      }
      cx.notify();
    });
  }

  // A retry is available only after the original job has a confirmed result.
  retryJob(job: CloneJob, otherDestination: boolean) {
    const finished = job.status === "failed" || job.status === "cancelled";
    if (!finished) return;
    this.openClone(job);
    if (otherDestination) this.cloneName.focus();
  }

  openClonedWorkspace(job: CloneJob, cx: Context) {
    const w = this.workspaces().find((entry) => entry.key === job.workspaceKey);
    if (w) this.openWorkspace(w, cx);
  }

  openCloneTerminal(job: CloneJob) {
    if (!job.terminal || !workspaceMachineReady(job.machine)) return;
    this.close_window();
    openWorkspaceCloneTerminal(job);
  }

  backToLibrary() {
    this.page = "library";
    this.addMenu = false;
    this.list.focus();
  }

  // ---- Keyboard ----

  moveFocus(backwards: boolean, cx: Context) {
    this.focus.move(backwards);
    cx.stop_propagation();
    cx.notify();
  }

  dismissLayer(cx: Context) {
    cx.stop_propagation();
    if (this.addMenu) this.addMenu = false;
    else if (this.confirmForget) this.confirmForget = null;
    else return this.close_window();
    cx.notify();
  }

  listKey(event: KeyEvent, keys: string[], entries: Entry[], cx: Context) {
    const command = listCommand(event, keys, this.selected);
    if (!command || "close" in command) return;
    cx.stop_propagation();
    if ("select" in command) {
      this.select(command.select);
      const index = entries.findIndex((entry) => entry.key === command.select);
      if (index >= 0) this.scroll.scroll_to_item(index);
    } else {
      this.select(command.choose);
      if (this.narrow) this.showDetails = true;
      // Into the details: past the list's own footer.
      const at = this.focus.order.indexOf("list");
      const next = this.focus.order
        .slice(at + 1)
        .find((id) => id !== "show-all" && id !== "clear-search-empty");
      if (next) this.focus.focus(next);
    }
    cx.notify();
  }

  presetKey(event: KeyEvent, w: CleanWorkspace, cx: Context) {
    const at = this.presetHandles.findIndex((handle) => handle.is_focused());
    if (at < 0) return;
    const last = WORKSPACE_PRESETS.length - 1;
    const row = Math.floor(at / PRESET_COLUMNS);
    const next =
      event.key === "left"
        ? Math.max(row * PRESET_COLUMNS, at - 1)
        : event.key === "right"
          ? Math.min(row * PRESET_COLUMNS + PRESET_COLUMNS - 1, last, at + 1)
          : event.key === "up"
            ? at - PRESET_COLUMNS >= 0
              ? at - PRESET_COLUMNS
              : at
            : event.key === "down"
              ? at + PRESET_COLUMNS <= last
                ? at + PRESET_COLUMNS
                : at
              : event.key === "home"
                ? 0
                : event.key === "end"
                  ? last
                  : -1;
    if (event.key === "enter" || event.key === "space") {
      this.choosePreset(w, WORKSPACE_PRESETS[at].id);
    } else if (next >= 0) {
      this.presetHandles[next].focus();
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---- Render ----

  render(cx: Context) {
    const t = colors();
    this.focus.begin();
    const all = this.workspaces();
    if (
      this.selected &&
      !this.selected.startsWith("clone:") &&
      !all.some((w) => w.key === this.selected)
    )
      this.select(all[0]?.key ?? null);
    this.syncEditing(this.selectedWorkspace(all), cx);
    this.observeRemovals(cx);
    const header = this.header(t, all);
    const body =
      this.page === "add"
        ? this.addPage(t, all)
        : this.page === "clone"
          ? this.clonePage(t)
          : this.library(t, all, cx);
    const view = v_flex()
      .id("frantss-manager")
      .role("dialog")
      .accessibility_label("Manage workspaces")
      .track_focus(this.root)
      .size_full()
      .min_h(0)
      .min_w(0)
      .relative()
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .rounded(8)
      .text_color(t.foreground)
      .text_size(13)
      .on_size_change((size, cx) => {
        const narrow = size.width < NARROW_WIDTH;
        if (narrow !== this.narrow) {
          this.narrow = narrow;
          cx.notify();
        }
      })
      .key_context(MANAGER_KEY_CONTEXT)
      .on_action(MANAGER_ACTIONS.next, (_event, cx) => this.moveFocus(false, cx))
      .on_action(MANAGER_ACTIONS.previous, (_event, cx) => this.moveFocus(true, cx))
      .on_action(MANAGER_ACTIONS.dismiss, (_event, cx) => this.dismissLayer(cx))
      .child(header)
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .min_w(0)
          // Presses inside the window stay here: only its title bar drags it.
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(body),
      )
      .when(this.addMenu, (el) => el.child(this.addMenuPopup(t)));
    this.focus.sync(cx);
    return view;
  }

  closeControl(t: Theme) {
    return track(
      act(
        "close",
        h_flex()
          .gap(4)
          .items_center()
          .child(icon("x", t.muted, 12))
          .child("Esc"),
        () => this.close_window(),
        { variant: "quiet", tooltip: "Close" },
      ),
      this.focus.stop("close"),
    );
  }

  header(t: Theme, all: CleanWorkspace[]) {
    const { known, shown } = this.counts(all);
    const w = this.selectedWorkspace(all);
    const job = this.selectedJob();
    if (this.page !== "library" || (this.narrow && this.showDetails)) {
      const title =
        this.page === "add"
          ? "Add existing folder"
          : this.page === "clone"
            ? "Clone repository"
            : job
              ? `Clone into ${baseName(job.destination)}`
              : w
                ? workspacePresentation(w).name
                : "Workspace";
      const back = track(
        act(
          "back",
          h_flex()
            .gap(4)
            .items_center()
            .child(icon("chevron-left", t.muted, 12))
            .child("All workspaces"),
          () => (this.page !== "library" ? this.backToLibrary() : (this.showDetails = false)),
          { size: "regular", tooltip: "All workspaces" },
        ),
        this.focus.stop("back"),
      );
      return h_flex()
        .flex_none()
        .h(56)
        .px(16)
        .gap(12)
        .items_center()
        .border_b_1()
        .border_color(t.border)
        .child(back)
        .child(div().text_color(t.dim).child("/"))
        .child(div().flex_1().min_w(0).truncate().text_size(16).role("heading").child(title))
        .child(this.closeControl(t));
    }
    const search = inputFrame(t, this.focus.focusedInput === "search")
      .when(!this.narrow, (el) => el.w(260))
      .when(this.narrow, (el) => el.flex_1())
      .child(icon("search", t.muted, 13))
      .child(
        Input.new(this.search).flex_1().text_size(12).accessibility_label("Search names and paths"),
      );
    if (!this.narrow) this.focus.input("search", this.search);
    const add = track(
      act(
        "add",
        h_flex()
          .gap(4)
          .items_center()
          .child(icon("plus", t.foreground, 12))
          .child("Add…"),
        () => {
          this.addMenu = !this.addMenu;
          if (this.addMenu) this.focus.request("add-folder");
        },
        { size: "regular", tooltip: "Add folder or clone repository" },
      ),
      this.focus.stop("add"),
    );
    const titleRow = h_flex()
      .flex_none()
      .h(56)
      .px(16)
      .gap(12)
      .items_center()
      .child(div().text_size(16).role("heading").child("Manage workspaces"))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(12)
          .text_color(t.muted)
          .child(`${known} known · ${shown} shown`),
      )
      .when(!this.narrow, (el) => el.child(search))
      .child(add)
      .child(this.closeControl(t));
    if (this.narrow) this.focus.input("search", this.search);
    return v_flex()
      .flex_none()
      .border_b_1()
      .border_color(t.border)
      .child(titleRow)
      .when(this.narrow, (el) => el.child(h_flex().px(16).pb(12).child(search)));
  }

  addMenuPopup(t: Theme) {
    const item = (id: string, iconName: string, label: string, action: () => void) =>
      track(
        Button.new(id)
          .role("menu_item")
          .accessibility_label(label)
          .tab_stop(true)
          .h(28)
          .px(8)
          .gap(8)
          .flex()
          .items_center()
          .rounded(3)
          .border_1()
          .border_color("#00000000")
          .text_size(12)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .focus((s) => s.border_color(t.accent))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            action();
            cx.notify();
          })
          .child(icon(iconName, t.muted, 13))
          .child(label),
        this.focus.stop(id),
      );
    return v_flex()
      .id("add-menu")
      .role("menu")
      .accessibility_label("Add")
      .absolute()
      .top(50)
      .right(60)
      .w(200)
      .p(4)
      .rounded(4)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(item("add-folder", "folder-plus", "Add folder…", () => this.openAdd()))
      .child(item("clone-repository", "git-branch", "Clone repository…", () => this.openClone()));
  }

  // ---- Library: list and details ----

  library(t: Theme, all: CleanWorkspace[], cx: Context) {
    const listShown = !this.narrow || !this.showDetails;
    const detailsShown = !this.narrow || this.showDetails;
    return h_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .items_stretch()
      .when(listShown, (el) => el.child(this.listColumn(t, all)))
      .when(detailsShown, (el) => el.child(this.details(t, all, cx)));
  }

  entries(t: Theme, all: CleanWorkspace[]): Entry[] {
    const entries: Entry[] = [];
    const jobs = workspaceCloneJobs();
    if (jobs.length) {
      entries.push({
        key: "heading:clones",
        height: HEADER_HEIGHT,
        selectable: false,
        draw: () => this.groupHeading(t, "Clones", undefined, String(jobs.length)),
      });
      for (const job of jobs)
        entries.push({
          key: `clone:${job.id}`,
          height: ROW_HEIGHT,
          selectable: true,
          draw: () => this.jobRow(t, job),
        });
    }
    const visible = all.filter((w) => this.matches(w));
    const groups = new Map<string | null, CleanWorkspace[]>();
    for (const w of visible) {
      const group = groups.get(w.machine);
      if (group) group.push(w);
      else groups.set(w.machine, [w]);
    }
    for (const [machine, list] of groups) {
      entries.push({
        key: `heading:${machine ?? ""}`,
        height: HEADER_HEIGHT,
        selectable: false,
        draw: () => this.groupHeading(t, machineName(machine), machine, String(list.length)),
      });
      for (const w of list)
        entries.push({
          key: w.key,
          height: ROW_HEIGHT,
          selectable: true,
          draw: () => this.workspaceRow(t, w),
        });
    }
    return entries;
  }

  groupHeading(t: Theme, title: string, machine: string | null | undefined, count: string) {
    const state = machine === undefined ? null : machineState(machine);
    return h_flex()
      .h(HEADER_HEIGHT)
      .px(14)
      .gap(6)
      .items_end()
      .pb(6)
      .text_size(11)
      .text_color(t.muted)
      .when(state !== null, (el) =>
        el.child(icon(state === "local" ? "monitor" : "server", t.muted, 12)),
      )
      .child(title.toUpperCase())
      .when(state !== null, (el) =>
        el.child(
          div()
            .text_color(state === "offline" ? t.done : t.muted)
            .child(`· ${state}`),
        ),
      )
      .child(div().flex_1())
      .child(count);
  }

  rowFrame(t: Theme, key: string) {
    const selected = key === this.selected;
    const focused = selected && this.list.is_focused();
    return h_flex()
      .id(`row-${key}`)
      .role("list_box_option")
      .aria_selected(selected)
      .h(ROW_HEIGHT - 4)
      .mx(8)
      .my(2)
      .px(8)
      .gap(10)
      .items_center()
      .rounded(4)
      .border_1()
      .border_color(focused ? t.accent : "#00000000")
      .bg(selected ? t.selected : "#00000000");
  }

  workspaceRow(t: Theme, w: CleanWorkspace) {
    const look = workspacePresentation(w);
    const tile = workspaceColor(w);
    const live = agents().filter((agent) => w.spaceIds.includes(agent.space));
    const blocked = live.filter((agent) => agent.status === "blocked").length;
    const unread = live.filter((agent) => agent.status === "done").length;
    const pinned = live.filter((agent) => agent.pinned).length;
    const hidden = workspaceHidden(w);
    const missing = this.folderMissing(w);
    const offline = !workspaceMachineReady(w.machine);
    const where = offline
      ? `${machineName(w.machine)} offline`
      : w.spaceIds.length
        ? plural(w.spaceIds.length, "space")
        : "closed";
    const label = [
      look.name,
      displayPath(w.machine, w.folder),
      where,
      missing ? "folder missing" : null,
      blocked ? `${blocked} need you` : null,
      unread ? `${unread} unread` : null,
      hidden ? "Hidden" : "Shown",
      w.saved ? "Saved" : "Detected",
    ]
      .filter(Boolean)
      .join(", ");
    return this.rowFrame(t, w.key)
      .accessibility_label(label)
      .child(avatar(look.initials, tile.bg, tile.fg, 20))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().truncate().child(look.name))
          .child(
            h_flex()
              .gap(6)
              .min_w(0)
              .text_size(11)
              .text_color(t.muted)
              .child(mono(displayPath(w.machine, w.folder)).truncate().flex_shrink(1))
              .child(div().flex_none().child(`· ${where}`))
              .when(Boolean(missing), (el) =>
                el.child(div().flex_none().text_color(t.done).child("· folder missing")),
              ),
          ),
      )
      .child(
        v_flex()
          .flex_none()
          .items_end()
          .gap(2)
          .text_size(11)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .when(blocked > 0, (el) =>
                el.child(div().text_color(t.blocked).child(`Needs you ${blocked}`)),
              )
              .when(unread > 0, (el) =>
                el.child(div().text_color(t.done).child(`Unread ${unread}`)),
              )
              .when(pinned > 0, (el) =>
                el.child(
                  h_flex()
                    .gap(2)
                    .items_center()
                    .text_color(t.muted)
                    .child(icon("pin", t.muted, 11))
                    .child(String(pinned)),
                ),
              )
              .child(
                div()
                  .text_color(hidden ? t.muted : t.foreground)
                  .child(hidden ? "Hidden" : "Shown"),
              ),
          )
          .child(
            div()
              .text_color(t.muted)
              .child(w.saved ? "Saved" : "Detected"),
          ),
      );
  }

  jobRow(t: Theme, job: CloneJob) {
    const name = job.name || baseName(job.destination);
    const word = this.jobWord(job);
    return this.rowFrame(t, `clone:${job.id}`)
      .accessibility_label(
        `Clone ${name}, ${word}, ${machineName(job.machine)}, ${job.destination}`,
      )
      .child(
        icon(
          UNRESOLVED[job.status] ? "spinner" : job.status === "succeeded" ? "circle-check" : "x",
          this.jobColor(t, job),
          14,
        ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().truncate().child(name))
          .child(
            mono(`${machineName(job.machine)} · ${displayPath(job.machine, job.destination)}`)
              .text_size(11)
              .text_color(t.muted)
              .truncate(),
          ),
      )
      .child(div().flex_none().text_size(11).text_color(this.jobColor(t, job)).child(word));
  }

  jobWord(job: CloneJob) {
    switch (job.status) {
      case "starting":
        return "Starting";
      case "running":
        return job.phase || "Running";
      case "authentication":
        return "Sign-in needed";
      case "unknown":
        return "Status unknown";
      case "failed":
        return "Failed";
      case "cancelled":
        return "Cancelled";
      case "succeeded":
        return "Cloned";
    }
  }

  jobColor(t: Theme, job: CloneJob) {
    return job.status === "failed"
      ? t.blocked
      : job.status === "authentication" || job.status === "unknown"
        ? t.done
        : job.status === "succeeded"
          ? t.working
          : t.muted;
  }

  listColumn(t: Theme, all: CleanWorkspace[]) {
    const entries = this.entries(t, all);
    const keys = entries.filter((entry) => entry.selectable).map((entry) => entry.key);
    this.focus.adopt("list", this.list);
    const showAll = track(
      act("show-all", "Show all in rail", () => showAllWorkspaces(), {
        variant: "quiet",
        size: "regular",
        disabled: all.every((w) => !workspaceHidden(w)),
      }),
      this.focus.stop("show-all"),
    );
    const list = entries.length
      ? v_flex()
          .relative()
          .flex_1()
          .min_h(0)
          .child(
            v_virtual_list(
              "workspace-list",
              entries.length,
              entries.map((entry) => entry.height),
              (index) => entries[index].key,
              (range) =>
                entries
                  .slice(range.start, range.end)
                  .map((entry) => v_flex().h(entry.height).flex_none().child(entry.draw())),
            )
              .size_full()
              .track_scroll(this.scroll)
              .on_item_click((key, cx) => {
                if (!keys.includes(key)) return;
                this.select(key);
                if (this.narrow) this.showDetails = true;
                this.list.focus();
                cx.notify();
              }),
          )
          .child(Scrollbar.vertical("workspace-list").absolute().inset_0())
      : v_flex()
          .flex_1()
          .p(16)
          .gap(8)
          .role("status")
          .text_color(t.muted)
          .child(
            this.query
              ? `No workspace matches “${this.search.value().trim()}”.`
              : "No workspaces yet. Add a folder or clone a repository.",
          )
          .when(Boolean(this.query), (el) =>
            el.child(
              track(
                act("clear-search-empty", "Clear search", () => this.clearSearch(), {}),
                this.focus.stop("clear-search-empty"),
              ),
            ),
          );
    return v_flex()
      .id("workspace-list-column")
      .role("list_box")
      .accessibility_label("Workspaces")
      .track_focus(this.list)
      .tab_index(0)
      .on_key_down((event, cx) => this.listKey(event, keys, entries, cx))
      .when(!this.narrow, (el) => el.w(LIST_WIDTH).flex_none().border_r_1().border_color(t.border))
      .when(this.narrow, (el) => el.flex_1())
      .min_h(0)
      .pt(4)
      .child(list)
      .child(
        h_flex()
          .flex_none()
          .h(48)
          .mx(12)
          .gap(8)
          .items_center()
          .border_t_1()
          .border_color(t.border)
          .child(showAll)
          .child(div().flex_1())
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(
                this.narrow
                  ? "↑↓ select · Enter opens details"
                  : "↑↓ select · Tab reaches the details",
              ),
          ),
      );
  }

  details(t: Theme, all: CleanWorkspace[], cx: Context) {
    const job = this.selectedJob();
    const w = this.selectedWorkspace(all);
    const content = job
      ? this.jobDetails(t, job, all)
      : w
        ? this.workspaceDetails(t, w, all, cx)
        : v_flex()
            .p(24)
            .text_color(t.muted)
            .child(all.length ? "Choose a workspace from the list." : "No workspaces yet.");
    return v_flex()
      .flex_1()
      .min_w(0)
      .min_h(0)
      .when(Boolean(this.status), (el) =>
        el.child(
          div()
            .flex_none()
            .px(24)
            .pt(12)
            .role("status")
            .text_size(12)
            .text_color(t.muted)
            .child(this.status),
        ),
      )
      .child(content);
  }

  workspaceDetails(t: Theme, w: CleanWorkspace, all: CleanWorkspace[], cx: Context) {
    const look = workspacePresentation(w);
    const tile = workspaceColor(w);
    const hidden = workspaceHidden(w);
    const ready = workspaceMachineReady(w.machine);
    const missing = this.folderMissing(w);
    const tabs: DetailTab[] = w.repo
      ? ["overview", "checkouts", "appearance"]
      : ["overview", "appearance"];
    const checkoutCount = this.checkouts.get(JSON.stringify([w.machine, w.repo]))?.checkouts
      ?.length;
    const tabLabel = (tab: DetailTab) =>
      tab === "overview"
        ? "Overview"
        : tab === "appearance"
          ? "Appearance"
          : checkoutCount === undefined
            ? "Checkouts"
            : `Checkouts · ${checkoutCount}`;
    const openLabel = w.spaceIds.length ? "Go to open space" : "Open workspace";
    const actions = h_flex()
      .flex_none()
      .flex_wrap()
      .gap(8)
      .child(
        track(
          act("open-workspace", openLabel, (cx) => this.openWorkspace(w, cx), {
            variant: "primary",
            size: "regular",
            disabled: !ready || this.openingFolder || (Boolean(missing) && !w.spaceIds.length),
          }),
          this.focus.stop("open-workspace"),
        ),
      )
      .child(
        track(
          act(
            "toggle-hidden",
            hidden ? "Show in rail" : "Hide in rail",
            () => setWorkspaceHidden(w, !hidden),
            { size: "regular" },
          ),
          this.focus.stop("toggle-hidden"),
        ),
      )
      .child(
        track(
          act("show-only", "Show only this", () => showOnlyWorkspace(w), { size: "regular" }),
          this.focus.stop("show-only"),
        ),
      )
      .child(
        track(
          act("new-thread", "New thread…", (cx) => this.newThread(w, cx), {
            size: "regular",
            disabled: !ready || this.openingFolder || Boolean(missing),
          }),
          this.focus.stop("new-thread"),
        ),
      );
    const tabList = h_flex()
      .flex_none()
      .role("tab_list")
      .accessibility_label("Workspace details")
      .gap(20)
      .border_b_1()
      .border_color(t.border)
      .children(
        tabs.map((tab, index) =>
          track(
            Button.new(`tab-${tab}`)
              .role("tab")
              .selected(this.tab === tab)
              .set_position(index + 1, tabs.length)
              .accessibility_label(tabLabel(tab))
              .tab_stop(true)
              .h(34)
              .flex()
              .items_center()
              .border_b(2)
              .border_color(this.tab === tab ? t.accent : "#00000000")
              .text_color(this.tab === tab ? t.foreground : t.muted)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .focus((s) => s.border_color(t.accent).text_color(t.foreground))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.showTab(tab, cx);
                cx.notify();
              })
              .on_key_down((event, cx) => {
                if (event.key !== "left" && event.key !== "right") return;
                const next =
                  tabs[(index + (event.key === "left" ? -1 : 1) + tabs.length) % tabs.length];
                this.showTab(next, cx);
                this.focus.focus(`tab-${next}`);
                cx.stop_propagation();
                cx.notify();
              })
              .child(tabLabel(tab)),
            this.focus.stop(`tab-${tab}`),
          ),
        ),
      );
    const body =
      this.tab === "appearance"
        ? this.appearance(t, w)
        : this.tab === "checkouts" && w.repo
          ? this.checkoutsTab(t, w, cx)
          : this.overview(t, w, all);
    const footer = h_flex()
      .flex_none()
      .mx(24)
      .py(12)
      .gap(12)
      .items_center()
      .flex_wrap()
      .border_t_1()
      .border_color(t.border)
      .child(
        w.saved
          ? track(
              this.danger(t, "forget", "Forget saved workspace…", () => this.askForget(w)),
              this.focus.stop("forget"),
            )
          : track(
              act("save-workspace", "Save workspace", () => this.saveDetected(w), {
                size: "regular",
                variant: "primary",
              }),
              this.focus.stop("save-workspace"),
            ),
      )
      .child(div().flex_1())
      .child(
        div()
          .text_size(12)
          .text_color(t.muted)
          .child("Changes save at once. Nothing here stops a session."),
      );
    return v_flex()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .child(
        v_flex()
          .id("workspace-details")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .px(24)
          .py(20)
          .gap(16)
          .child(
            h_flex()
              .flex_none()
              .gap(14)
              .items_center()
              .child(avatar(look.initials, tile.bg, tile.fg, 40))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(2)
                  .child(div().text_size(18).truncate().role("heading").child(look.name))
                  .child(
                    div()
                      .text_size(12)
                      .text_color(t.muted)
                      .child(
                        `${w.repo ? "Git repository" : "Folder"} on ${machineName(w.machine)}`,
                      ),
                  ),
              )
              .child(tag(t, w.saved ? "Saved" : "Detected"))
              .child(tag(t, hidden ? "Hidden" : "Shown", undefined, hidden ? t.muted : t.accent)),
          )
          .children(this.workspaceNotices(t, w, all))
          .when(this.confirmForget === w.key, (el) => el.child(this.forgetConfirm(t, w)))
          .child(actions)
          .child(tabList)
          .child(body),
      )
      .child(footer);
  }

  danger(t: Theme, id: string, label: string, action: (cx: Context) => void, disabled = false) {
    return act(id, label, action, { size: "regular", disabled }).when(!disabled, (el) =>
      el.text_color(t.blocked).border_color(t.blocked),
    );
  }

  workspaceNotices(t: Theme, w: CleanWorkspace, all: CleanWorkspace[]): Element[] {
    const out: Element[] = [];
    const ready = workspaceMachineReady(w.machine);
    if (!ready) {
      const state = machineState(w.machine);
      out.push(
        notice(
          t,
          "warning",
          `${machineName(w.machine)} is ${state === "connecting" ? "connecting" : "disconnected"}. Location, name and visibility are kept. Herdr runs no checks, clones or worktree changes until it is back.`,
          track(
            act("machine-connection", "Machine connection…", () => this.machineConnection(), {}),
            this.focus.stop("machine-connection"),
          ),
        ),
      );
    }
    const missing = this.folderMissing(w);
    if (missing && ready) {
      const children = [
        track(
          this.danger(t, "forget-missing", "Forget saved workspace…", () => this.askForget(w)),
          this.focus.stop("forget-missing"),
        ),
      ];
      if (w.machine === null)
        children.push(
          track(
            act("locate", "Locate folder…", (cx) => this.locateFolder(w, cx), {
              variant: "primary",
            }),
            this.focus.stop("locate"),
          ),
        );
      children.push(
        track(
          act("recheck", "Check again", (cx) => this.checkFolder(w, cx), {}),
          this.focus.stop("recheck"),
        ),
      );
      out.push(
        notice(
          t,
          "warning",
          `${missing.message}. It may have moved or been renamed. Locate changes only this bookmark. A running session keeps its folder and history.`,
          ...children,
        ),
      );
    }
    const check = this.folderChecks.get(w.key);
    if (ready && check?.state === "error" && !missing)
      out.push(
        notice(
          t,
          "error",
          check.failure.message,
          track(
            act("recheck-error", "Check again", (cx) => this.checkFolder(w, cx), {}),
            this.focus.stop("recheck-error"),
          ),
        ),
      );
    const locate = this.locate;
    if (locate && (locate.key === w.key || locate.state === "duplicate")) {
      if (locate.state === "checking")
        out.push(
          notice(
            t,
            "info",
            `Checking ${displayPath(null, locate.chosen)} on ${machineName(null)}…`,
          ),
        );
      else if (locate.state === "done")
        out.push(
          notice(
            t,
            "ok",
            `Bookmark updated. Now ${displayPath(null, locate.now)}, was ${displayPath(null, locate.was)}. Name, initials, color and visibility stay as they were.`,
            track(
              act("locate-done", "Done", () => (this.locate = null), { variant: "primary" }),
              this.focus.stop("locate-done"),
            ),
          ),
        );
      else
        out.push(
          notice(
            t,
            "error",
            locate.message,
            track(
              act("locate-cancel", "Cancel", () => (this.locate = null), {}),
              this.focus.stop("locate-cancel"),
            ),
            track(
              act(
                "locate-again",
                "Choose another folder…",
                (cx) => {
                  const original = all.find((entry) => entry.key === locate.key);
                  this.locate = null;
                  if (original) this.locateFolder(original, cx);
                },
                { variant: "primary" },
              ),
              this.focus.stop("locate-again"),
            ),
          ),
        );
    }
    if (this.forgotten === w.key && !w.saved)
      out.push(
        notice(
          t,
          "info",
          `${workspacePresentation(w).name} is no longer saved. It stays in this list and in the rail while its space is open.`,
        ),
      );
    return out;
  }

  forgetConfirm(t: Theme, w: CleanWorkspace) {
    const name = workspacePresentation(w).name;
    const open = w.spaceIds.length;
    return v_flex()
      .role("alert_dialog")
      .accessibility_label(`Forget saved workspace “${name}”?`)
      .flex_none()
      .gap(10)
      .p(16)
      .rounded(6)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .child(div().text_size(15).child(`Forget saved workspace “${name}”?`))
      .child(
        div()
          .whitespace_normal()
          .text_color(t.muted)
          .child(
            "Removes the bookmark and its display name, initials and color. Files and running sessions stay.",
          ),
      )
      .when(open > 0, (el) =>
        el.child(
          div()
            .whitespace_normal()
            .text_color(t.muted)
            .child(
              `${name} has ${plural(open, "open space")}, so it stays listed as detected until ${open === 1 ? "that space closes" : "those spaces close"}. Shown or Hidden stays as set.`,
            ),
        ),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .child(
            track(
              act("forget-cancel", "Cancel", () => (this.confirmForget = null), {
                size: "regular",
              }),
              this.focus.stop("forget-cancel"),
            ),
          )
          .child(
            track(
              this.danger(t, "forget-confirm", "Forget", () => this.forget(w)),
              this.focus.stop("forget-confirm"),
            ),
          ),
      );
  }

  overview(t: Theme, w: CleanWorkspace, all: CleanWorkspace[]) {
    const hidden = workspaceHidden(w);
    const group = all.filter((entry) => entry.machine === w.machine);
    const at = group.findIndex((entry) => entry.key === w.key);
    const row = (label: string, value: Element | string) =>
      h_flex()
        .gap(12)
        .min_w(0)
        .items_start()
        .child(div().w(90).flex_none().text_color(t.muted).child(label))
        .child(div().flex_1().min_w(0).whitespace_normal().child(value));
    const settings = v_flex()
      .flex_1()
      .min_w(0)
      .gap(10)
      .child(sectionLabel(t, w.saved ? "Saved location" : "Location"))
      .child(row("Machine", `${machineName(w.machine)} · ${machineState(w.machine)}`))
      .child(row("Folder", mono(displayPath(w.machine, w.folder))))
      .when(Boolean(w.repo), (el) => el.child(row("Git dir", mono(displayPath(w.machine, w.repo)))))
      .child(
        div()
          .whitespace_normal()
          .text_size(12)
          .text_color(t.muted)
          .child(
            w.repo
              ? "Linked worktrees of this repository are part of this workspace. A separate clone is a separate workspace."
              : w.saved
                ? "A plain folder, saved as a bookmark. Saving never starts a session."
                : "Listed because a space is open in this folder. Saving keeps it after the space closes and lets you name and order it.",
          ),
      )
      .child(div().h(4))
      .child(sectionLabel(t, "Rail"))
      .child(row("Visibility", hidden ? "Hidden" : "Shown"))
      .child(row("Order", `${at + 1} of ${group.length} on ${machineName(w.machine)}`))
      .child(
        this.query
          ? notice(
              t,
              "info",
              "Clear search to reorder. Rail visibility and saved order don't change while you search.",
              track(
                act("clear-search", "Clear search", () => this.clearSearch(), {}),
                this.focus.stop("clear-search"),
              ),
            )
          : h_flex()
              .gap(8)
              .pl(102)
              .child(
                track(
                  act("move-up", "Move up", () => this.move(w, -1), {
                    size: "regular",
                    disabled: at <= 0,
                  }),
                  this.focus.stop("move-up"),
                ),
              )
              .child(
                track(
                  act("move-down", "Move down", () => this.move(w, 1), {
                    size: "regular",
                    disabled: at < 0 || at >= group.length - 1,
                  }),
                  this.focus.stop("move-down"),
                ),
              ),
      );
    const live = this.liveNow(t, w);
    return this.narrow
      ? v_flex().gap(16).child(settings).child(live)
      : h_flex().gap(24).items_start().child(settings).child(live.w(300).flex_none());
  }

  liveNow(t: Theme, w: CleanWorkspace) {
    const card = v_flex()
      .gap(8)
      .p(14)
      .rounded(6)
      .border_1()
      .border_color(t.border)
      .child(sectionLabel(t, "Live now"))
      .child(
        div()
          .whitespace_normal()
          .text_size(12)
          .text_color(t.muted)
          .child("Detected from open sessions. Not a saved setting."),
      );
    if (!workspaceMachineReady(w.machine))
      return card
        .child(
          h_flex()
            .gap(12)
            .child(div().w(90).text_color(t.muted).child("Open spaces"))
            .child(div().text_color(t.done).child("Unknown")),
        )
        .child(
          h_flex()
            .gap(12)
            .child(div().w(90).text_color(t.muted).child("Attention"))
            .child(div().text_color(t.done).child("Unknown")),
        );
    const open = spaces().filter((space) => w.spaceIds.includes(space.id));
    if (!open.length) return card.child(div().text_color(t.muted).child("No open spaces."));
    const all = agents();
    const live = all.filter((agent) => w.spaceIds.includes(agent.space));
    const needs = live.filter((agent) => agent.status === "blocked").length;
    return card
      .children(
        open.map((space) =>
          this.liveSpace(
            t,
            space,
            all.filter((agent) => agent.space === space.id),
          ),
        ),
      )
      .child(
        div()
          .text_size(12)
          .text_color(t.muted)
          .child(
            [
              plural(open.length, "space"),
              plural(live.length, "agent"),
              needs ? `${needs} need${needs === 1 ? "s" : ""} you` : null,
            ]
              .filter(Boolean)
              .join(" · "),
          ),
      );
  }

  liveSpace(t: Theme, space: SpaceInfo, list: AgentInfo[]) {
    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(icon("git-branch", t.muted, 12))
          .child(
            div()
              .truncate()
              .child(space.branch ?? space.name),
          ),
      )
      .children(
        list.map((agent) =>
          h_flex()
            .pl(18)
            .gap(6)
            .items_center()
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .child(agent.program?.name ?? agent.title),
            )
            .when(agent.pinned, (el) => el.child(icon("pin", t.muted, 11)))
            .child(
              div()
                .text_size(12)
                .text_color(t[agent.status] ?? t.muted)
                .child(STATUS_WORD[agent.status]),
            ),
        ),
      );
  }

  checkoutsTab(t: Theme, w: CleanWorkspace, cx: Context) {
    const ready = workspaceMachineReady(w.machine);
    const list = this.checkouts.get(JSON.stringify([w.machine, w.repo]));
    // A workspace chosen while this tab is open loads its list once, after this frame.
    if (!list && ready) cx.timer.after(0, (cx) => this.loadCheckouts(w, cx));
    const checkouts = list?.checkouts ?? null;
    const stale = list?.checkedAt && Date.now() - list.checkedAt > STALE_MS;
    const toolbar = h_flex()
      .flex_none()
      .flex_wrap()
      .gap(8)
      .items_center()
      .child(
        div()
          .role("status")
          .text_size(12)
          .text_color(stale ? t.done : t.muted)
          .child(
            list?.loading
              ? "Checking status…"
              : list?.checkedAt
                ? `${stale ? "Stale · checked" : "Checked"} ${ago(list.checkedAt)}`
                : ready
                  ? "Not checked yet"
                  : "Not checked",
          ),
      )
      .child(
        track(
          act("refresh-checkouts", "Refresh", (cx) => this.loadCheckouts(w, cx), {
            variant: "quiet",
            disabled: !ready || Boolean(list?.loading),
          }),
          this.focus.stop("refresh-checkouts"),
        ),
      )
      .child(div().flex_1())
      .child(
        track(
          act("create-worktree", "Create worktree…", (cx) => this.createWorktree(w, cx), {
            disabled: !ready || this.openingFolder || Boolean(this.folderMissing(w)),
          }),
          this.focus.stop("create-worktree"),
        ),
      )
      .child(
        track(
          act("remove-worktrees", "Remove eligible worktrees…", () => this.removeWorktrees(w), {
            disabled: !ready,
          }),
          this.focus.stop("remove-worktrees"),
        ),
      );
    const content = v_flex().gap(10).child(toolbar);
    if (!ready)
      content.child(
        notice(
          t,
          "warning",
          `${machineName(w.machine)} is disconnected. Checkout states are unknown, not empty.${checkouts ? " The last known list stays readable." : ""}`,
          track(
            act("checkouts-machine", "Machine connection…", () => this.machineConnection(), {}),
            this.focus.stop("checkouts-machine"),
          ),
        ),
      );
    if (list?.error)
      content.child(
        notice(
          t,
          "error",
          `Git couldn't list the checkouts: ${list.error}`,
          track(
            act("checkouts-retry", "Retry", (cx) => this.loadCheckouts(w, cx), {
              disabled: !ready,
            }),
            this.focus.stop("checkouts-retry"),
          ),
        ),
      );
    if (!checkouts) {
      if (list?.loading)
        content.child(div().role("status").text_color(t.muted).child("Checking status…"));
      return content;
    }
    const all = spaces();
    const allPanes = panes();
    content.children(
      checkouts.map((checkout, index) =>
        this.checkoutRow(t, w, checkout, checkouts, { all, allPanes }, ready, index),
      ),
    );
    const selected = this.checkout(w);
    if (selected)
      content.child(
        v_flex()
          .gap(2)
          .p(12)
          .rounded(4)
          .border_1()
          .border_color(t.border)
          .child(sectionLabel(t, "New thread target"))
          .child(mono(`${machineName(w.machine)} · ${displayPath(w.machine, selected.path)}`))
          .child(
            div()
              .text_size(12)
              .text_color(t.muted)
              .child(
                `checkout ${selected.branch ?? baseName(selected.path)} · shown before anything launches`,
              ),
          ),
      );
    return content;
  }

  checkoutRow(
    t: Theme,
    w: CleanWorkspace,
    checkout: Checkout,
    list: Checkout[],
    { all, allPanes }: { all: SpaceInfo[]; allPanes: PaneInfo[] },
    ready: boolean,
    index: number,
  ) {
    const selected = this.selectedCheckout === checkout.path;
    const open = openSpaceOf(checkout.path, w.machine, list, all, allPanes);
    const tags: Element[] = [];
    if (!ready) tags.push(tag(t, "State unknown"));
    else {
      if (checkout.state === "main") tags.push(tag(t, "Main checkout"));
      if (open) tags.push(tag(t, "Open", undefined, t.accent));
      if (checkout.state === "dirty") tags.push(tag(t, "Uncommitted changes", undefined, t.done));
      if (checkout.state === "locked") tags.push(tag(t, "Locked"));
      if (checkout.state === "submodules") tags.push(tag(t, "Contains submodules"));
      if (checkout.state === "clean") tags.push(tag(t, "Clean"));
      if (checkout.state === "unavailable") tags.push(tag(t, "Unavailable", undefined, t.blocked));
    }
    const name = checkout.branch ?? baseName(checkout.path);
    const id = `checkout-${index}`;
    const usable = ready && checkout.state !== "unavailable";
    return v_flex()
      .gap(6)
      .p(10)
      .rounded(4)
      .border_1()
      .border_color(selected ? t.accent : t.border)
      .bg(selected ? t.selected : "#00000000")
      .child(
        track(
          Button.new(id)
            .role("list_box_option")
            .selected(selected)
            .set_position(index + 1, list.length)
            .accessibility_label(`${name}, ${displayPath(w.machine, checkout.path)}`)
            .tab_stop(true)
            .flex()
            .gap(8)
            .items_center()
            .cursor_pointer()
            .rounded(3)
            .border_1()
            .border_color("#00000000")
            .focus((s) => s.border_color(t.accent))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.selectedCheckout = selected ? null : checkout.path;
              cx.notify();
            })
            .child(icon("git-branch", t.muted, 13))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(2)
                .child(div().truncate().child(name))
                .child(
                  mono(displayPath(w.machine, checkout.path))
                    .text_size(11)
                    .text_color(t.muted)
                    .truncate(),
                ),
            )
            .child(h_flex().flex_none().gap(6).children(tags)),
          this.focus.stop(id),
        ),
      )
      .when(Boolean(checkout.detail), (el) =>
        el.child(
          div()
            .whitespace_normal()
            .text_size(12)
            .text_color(t.muted)
            .child(
              `Git couldn't read this checkout: ${checkout.detail}. Its path is shown; no action is offered.`,
            ),
        ),
      )
      .when(selected && usable, (el) =>
        el.child(
          h_flex()
            .justify_end()
            .gap(8)
            .child(
              track(
                act(
                  `${id}-open`,
                  open ? "Go to open space" : "Open",
                  (cx) => this.openCheckout(w, cx),
                  { disabled: this.openingFolder },
                ),
                this.focus.stop(`${id}-open`),
              ),
            )
            .child(
              track(
                act(`${id}-thread`, "New thread here…", (cx) => this.checkoutThread(w, cx), {
                  disabled: this.openingFolder,
                }),
                this.focus.stop(`${id}-thread`),
              ),
            ),
        ),
      );
  }

  appearance(t: Theme, w: CleanWorkspace) {
    const look = workspacePresentation(w);
    const derived = derivedWorkspacePresentation(w);
    const tile = workspaceColor(w);
    const presetName = (id: string) =>
      WORKSPACE_PRESETS.find((preset) => preset.id === id)?.name ?? id;
    const focusedPreset = this.presetHandles.findIndex((handle) => handle.is_focused());
    const caption = [
      `${presetName(look.color)} selected${look.color === derived.color ? " (derived)" : ""}`,
      focusedPreset >= 0 ? `focus: ${WORKSPACE_PRESETS[focusedPreset].name}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    this.focus.input("alias", this.alias);
    const nameField = v_flex()
      .gap(6)
      .child(fieldLabel(t, "Display name"))
      .child(
        inputFrame(t, this.focus.focusedInput === "alias").child(
          Input.new(this.alias).flex_1().text_size(13).accessibility_label("Display name"),
        ),
      )
      .child(
        div().text_size(11).text_color(t.muted).child(`Derived from the folder: ${derived.name}`),
      );
    this.focus.input("initials", this.initials);
    const selectedIndex = Math.max(
      0,
      WORKSPACE_PRESETS.findIndex((preset) => preset.id === look.color),
    );
    // Only the selected preset is in the Tab order; arrows move within the grid.
    this.focus.adopt("presets", this.presetHandles[selectedIndex], () =>
      this.presetHandles.some((handle) => handle.is_focused()),
    );
    const tiles = WORKSPACE_PRESETS.map((preset, index) => {
      const colorPair = presetColor(preset.id);
      const chosen = preset.id === look.color;
      const focused = this.presetHandles[index].is_focused();
      return div()
        .p(2)
        .rounded(6)
        .border_2()
        .border_color(focused ? t.accent : "#00000000")
        .child(
          Button.new(`preset-${preset.id}`)
            .role("radio_button")
            .selected(chosen)
            .set_position(index + 1, WORKSPACE_PRESETS.length)
            .accessibility_label(
              chosen && preset.id === derived.color ? `${preset.name}, derived` : preset.name,
            )
            .track_focus(this.presetHandles[index])
            .tab_stop(index === selectedIndex)
            .size(32)
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .bg(colorPair.bg)
            .text_color(colorPair.fg)
            .text_size(11)
            .border_2()
            .border_color(chosen ? t.foreground : "#00000000")
            .cursor_pointer()
            .tooltip(preset.name)
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.choosePreset(w, preset.id);
              this.presetHandles[index].focus();
              cx.notify();
            })
            .child(chosen ? icon("check", colorPair.fg, 14) : "Aa"),
        );
    });
    const rows = [tiles.slice(0, PRESET_COLUMNS), tiles.slice(PRESET_COLUMNS)];
    const grid = v_flex()
      .role("radio_group")
      .accessibility_label("Color preset")
      .gap(2)
      .on_key_down((event, cx) => this.presetKey(event, w, cx))
      .children(rows.map((row) => h_flex().gap(2).flex_wrap().children(row)));
    const lookFields = h_flex()
      .gap(20)
      .flex_wrap()
      .items_start()
      .child(
        v_flex()
          .gap(6)
          .w(120)
          .child(fieldLabel(t, "Initials"))
          .child(
            inputFrame(t, this.focus.focusedInput === "initials").child(
              Input.new(this.initials).flex_1().text_size(13).accessibility_label("Initials"),
            ),
          ),
      )
      .child(
        v_flex()
          .gap(6)
          .child(fieldLabel(t, "Color preset"))
          .child(grid)
          .child(div().role("status").text_size(11).text_color(t.muted).child(caption)),
      );
    const preview = v_flex()
      .gap(6)
      .child(fieldLabel(t, "Preview in the rail"))
      .child(
        h_flex()
          .gap(8)
          .px(10)
          .h(32)
          .items_center()
          .rounded(4)
          .bg(t.chrome ?? t.surface)
          .child(avatar(look.initials, tile.bg, tile.fg, 18))
          .child(div().truncate().child(look.name))
          .child(
            mono(displayPath(w.machine, w.folder)).text_size(11).text_color(t.muted).truncate(),
          ),
      );
    const customised =
      look.name !== derived.name ||
      look.initials !== derived.initials ||
      look.color !== derived.color;
    return v_flex()
      .gap(16)
      .child(nameField)
      .child(lookFields)
      .child(preview)
      .child(
        notice(
          t,
          "info",
          `Display only. ${displayPath(w.machine, w.folder)}${w.repo ? ", its Git repository" : ""} and ${machineName(w.machine)} don't change. Agents, spaces and their order are untouched.`,
        ),
      )
      .child(
        h_flex()
          .gap(12)
          .items_center()
          .child(
            track(
              act("restore", "Restore derived name and look", () => this.restore(w), {
                size: "regular",
                disabled: !customised,
              }),
              this.focus.stop("restore"),
            ),
          )
          .child(div().flex_1())
          .child(div().text_size(11).text_color(t.muted).child("Saved for this Herdr app only")),
      );
  }

  // ---- Clone job details ----

  jobDetails(t: Theme, job: CloneJob, all: CleanWorkspace[]) {
    const name = job.name || baseName(job.destination);
    const ready = workspaceMachineReady(job.machine);
    const { known, shown } = this.counts(all);
    const title =
      job.status === "failed"
        ? "Clone failed"
        : job.status === "cancelled"
          ? "Clone cancelled"
          : job.status === "succeeded"
            ? `${name} cloned`
            : `Cloning ${name}`;
    const phaseNote =
      job.status === "authentication"
        ? "waiting for you"
        : job.status === "unknown"
          ? job.lastSeen
            ? `last seen ${ago(job.lastSeen)}`
            : "not seen yet"
          : job.status === "cancelled"
            ? "stopped"
            : job.status === "succeeded"
              ? "done"
              : "";
    const logLines = (job.log ?? "").trimEnd().split("\n");
    const logShown = this.fullLog === job.id ? logLines : logLines.slice(-8);
    const log = job.log?.trim()
      ? v_flex()
          .id("clone-log")
          .role("log")
          .accessibility_label("Git output")
          .max_h(this.fullLog === job.id ? 320 : 160)
          .overflow_y_scrollbar()
          .p(10)
          .rounded(4)
          .bg(t.background)
          .text_size(11)
          .children(logShown.map((line) => mono(line).whitespace_normal()))
      : null;
    const buttons: Element[] = [];
    const add = (id: string, element: Element) => buttons.push(track(element, this.focus.stop(id)));
    const unresolved = UNRESOLVED[job.status] === true;
    const body = v_flex().gap(12);
    if (unresolved && job.status !== "unknown") {
      if (job.status === "authentication")
        body.child(
          notice(
            t,
            "warning",
            "Git needs you to sign in. Answer it in the clone terminal. Herdr doesn't ask for passwords, tokens or private keys here, and never accepts a host key for you.",
          ),
        );
      else
        body.child(
          div()
            .text_size(12)
            .text_color(t.muted)
            .child(
              "Closing this window doesn't cancel the clone. Counters are Git's own for each phase, not an overall estimate.",
            ),
        );
      if (log) body.child(log);
      add(
        "job-cancel",
        this.danger(t, "job-cancel", "Cancel clone", (cx) => this.cancelJob(job, cx), !ready),
      );
      if (job.terminal)
        add(
          "job-terminal",
          act("job-terminal", "Open clone terminal", () => this.openCloneTerminal(job), {
            variant: job.status === "authentication" ? "primary" : "secondary",
            size: "regular",
            disabled: !ready,
          }),
        );
      if (!ready)
        body.child(
          div()
            .text_size(12)
            .text_color(t.muted)
            .child(
              `Cancel waits for ${machineName(job.machine)}: Herdr can't reach the job while it is disconnected.`,
            ),
        );
    } else if (job.status === "unknown") {
      body.child(
        notice(
          t,
          "warning",
          job.error ??
            `${machineName(job.machine)} ${ready ? "answered, but the job's result isn't known yet" : `disconnected${job.updatedAt ? ` ${ago(job.updatedAt)}` : ""}`}. Git may still be running there, or may have finished.`,
        ),
      );
      body.child(
        div()
          .whitespace_normal()
          .text_size(12)
          .text_color(t.muted)
          .child(
            "Reconnect to check this job. Clone again stays off until Herdr knows its result, so it never starts a second job into the same folder.",
          ),
      );
      if (log) body.child(log);
      add(
        "job-machine",
        act("job-machine", "Machine connection…", () => this.machineConnection(), {
          size: "regular",
        }),
      );
      add(
        "job-check",
        act("job-check", "Check again", (cx) => this.checkClones(cx), {
          size: "regular",
          variant: "primary",
          disabled: !ready,
        }),
      );
    } else if (job.status === "failed") {
      body.child(notice(t, "error", job.error ?? "Git stopped with an error."));
      if (log) body.child(log);
      body.child(
        div()
          .text_size(12)
          .text_color(t.muted)
          .child(`Nothing was added: still ${known} known · ${shown} shown.`),
      );
      if (job.log?.trim())
        add(
          "job-log",
          act(
            "job-log",
            this.fullLog === job.id ? "Show less log" : "View log",
            () => {
              this.fullLog = this.fullLog === job.id ? null : job.id;
            },
            { size: "regular" },
          ),
        );
      add(
        "job-retry",
        act("job-retry", "Edit and retry", () => this.retryJob(job, false), {
          size: "regular",
          variant: "primary",
        }),
      );
      add(
        "job-destination",
        act("job-destination", "Choose another destination…", () => this.retryJob(job, true), {
          size: "regular",
        }),
      );
    } else if (job.status === "cancelled") {
      body.child(
        notice(
          t,
          "info",
          `Git stopped. If it left a partial folder at ${displayPath(job.machine, job.destination)}, Herdr keeps it and doesn't delete anything.`,
        ),
      );
      body.child(
        div()
          .whitespace_normal()
          .text_size(12)
          .text_color(t.muted)
          .child(
            `Nothing was added: still ${known} known · ${shown} shown. To clone again, choose an empty destination or clear that folder yourself.`,
          ),
      );
      add(
        "job-copy",
        act(
          "job-copy",
          "Copy path",
          (cx) => {
            cx.write_to_clipboard(job.destination);
            this.setStatus(`Copied ${job.destination}`);
          },
          { size: "regular" },
        ),
      );
      add(
        "job-destination",
        act("job-destination", "Choose another destination…", () => this.retryJob(job, true), {
          size: "regular",
          variant: "primary",
        }),
      );
    } else {
      const w = all.find((entry) => entry.key === job.workspaceKey);
      if (w) {
        const look = workspacePresentation(w);
        const tile = workspaceColor(w);
        body.child(
          h_flex()
            .gap(10)
            .p(12)
            .items_center()
            .rounded(4)
            .border_1()
            .border_color(t.border)
            .child(avatar(look.initials, tile.bg, tile.fg, 28))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .child(div().truncate().child(look.name))
                .child(
                  div()
                    .text_size(11)
                    .text_color(t.muted)
                    .child(w.repo ? "Git repository" : "Folder"),
                ),
            )
            .child(
              div()
                .text_size(12)
                .text_color(t.muted)
                .child(
                  `${w.saved ? "Saved" : "Detected"} · ${workspaceHidden(w) ? "Hidden" : "Shown"}`,
                ),
            ),
        );
        body.child(
          notice(
            t,
            "ok",
            `Now ${known} known · ${shown} shown. New workspaces are shown by default.`,
          ),
        );
        add(
          "job-show",
          act(
            "job-show",
            "Show workspace",
            () => {
              this.select(w.key);
              this.showDetails = true;
            },
            { size: "regular" },
          ),
        );
        add(
          "job-open",
          act("job-open", "Open workspace", (cx) => this.openClonedWorkspace(job, cx), {
            size: "regular",
            variant: "primary",
            disabled: !ready || this.openingFolder,
          }),
        );
        body.child(
          div().text_size(11).text_color(t.muted).child("Opening doesn't start an agent."),
        );
      } else
        body.child(
          notice(
            t,
            "ok",
            `Git finished cloning into ${displayPath(job.machine, job.destination)}.`,
          ),
        );
    }
    return v_flex()
      .id("job-details")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .px(24)
      .py(20)
      .gap(14)
      .child(div().text_size(18).role("heading").child(title))
      .child(this.destinationBox(t, job.machine, job.destination))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            icon(
              unresolved ? "spinner" : job.status === "succeeded" ? "circle-check" : "x",
              this.jobColor(t, job),
              14,
            ),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .child(
                job.status === "unknown" ? "Clone status unknown" : job.phase || this.jobWord(job),
              ),
          )
          .child(mono(phaseNote).text_size(11).text_color(t.muted)),
      )
      .child(body)
      .child(h_flex().gap(8).flex_wrap().justify_end().children(buttons));
  }

  destinationBox(t: Theme, machine: string | null, path: string) {
    return v_flex()
      .flex_none()
      .gap(2)
      .p(10)
      .rounded(4)
      .border_1()
      .border_color(t.border)
      .child(sectionLabel(t, "Clones into"))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(icon(machine === null ? "monitor" : "server", t.muted, 12))
          .child(
            div()
              .text_color(t.muted)
              .child(`${machineName(machine)} ·`),
          )
          .child(mono(path ? displayPath(machine, path) : "…").truncate()),
      );
  }

  // ---- Add and Clone pages ----

  machineChoice(
    t: Theme,
    prefix: string,
    selected: string | null,
    choose: (machine: string | null, cx: Context) => void,
  ) {
    const options = machineOptions();
    return h_flex()
      .role("radio_group")
      .accessibility_label("Machine")
      .gap(4)
      .p(2)
      .flex_wrap()
      .rounded(4)
      .border_1()
      .border_color(t.border)
      .self_start()
      .children(
        options.map((machine, index) => {
          const state = machineState(machine);
          const offline = !workspaceMachineReady(machine);
          const id = `${prefix}-machine-${index}`;
          return track(
            segment(
              t,
              id,
              offline ? `${machineName(machine)} · ${state}` : machineName(machine),
              {
                selected: machine === selected,
                disabled: offline,
                iconName: machine === null ? "monitor" : "server",
                position: index + 1,
                size: options.length,
              },
              (cx) => choose(machine, cx),
            ),
            this.focus.stop(id),
          );
        }),
      );
  }

  formPage(...children: Element[]) {
    return v_flex()
      .id("form-page")
      .flex_1()
      .min_h(0)
      .overflow_y_scrollbar()
      .items_center()
      .child(v_flex().w_full().max_w(560).px(24).py(20).gap(16).children(children));
  }

  addPage(t: Theme, all: CleanWorkspace[]) {
    const machine = this.addMachine;
    const ready = workspaceMachineReady(machine);
    const path = this.addTarget();
    const check = this.addCheck;
    const duplicate = this.addDuplicate(all);
    const found = check.state === "ok" ? check.value : null;
    const pathField =
      machine === null
        ? v_flex()
            .gap(6)
            .child(fieldLabel(t, "Folder"))
            .child(
              h_flex()
                .gap(8)
                .child(
                  inputFrame(t, false)
                    .flex_1()
                    .min_w(0)
                    .role("label")
                    .accessibility_label(`Folder on ${machineName(null)}: ${path ?? "none chosen"}`)
                    .child(icon("folder", t.muted, 13))
                    .child(
                      path
                        ? mono(path).truncate()
                        : div().text_color(t.muted).child("Choose a folder with the system picker"),
                    ),
                )
                .child(
                  track(
                    act("add-choose", "Choose…", (cx) => this.chooseLocalFolder(cx), {
                      size: "regular",
                    }),
                    this.focus.stop("add-choose"),
                  ),
                ),
            )
        : (this.focus.input("add-path", this.addPath),
          v_flex()
            .gap(6)
            .child(fieldLabel(t, `Path on ${machineName(machine)}`))
            .child(
              h_flex()
                .gap(8)
                .child(
                  inputFrame(t, this.focus.focusedInput === "add-path", check.state === "error")
                    .flex_1()
                    .child(
                      Input.new(this.addPath)
                        .flex_1()
                        .text_size(12)
                        .accessibility_label(`Path on ${machineName(machine)}`),
                    ),
                )
                .child(
                  track(
                    act("add-check", "Check", (cx) => this.checkAddPath(cx), {
                      size: "regular",
                      disabled: !ready || !path || check.state === "checking",
                    }),
                    this.focus.stop("add-check"),
                  ),
                ),
            )
            .child(
              div()
                .text_size(11)
                .text_color(t.muted)
                .child(
                  `Type the full path on ${machineName(machine)}. There is no remote folder browser. Herdr checks and opens it only there.`,
                ),
            ));
    const status =
      check.state === "checking"
        ? notice(
            t,
            "info",
            `Checking ${path ? displayPath(machine, path) : "the folder"} on ${machineName(machine)}…`,
          )
        : check.state === "error"
          ? check.failure.reason === "unavailable"
            ? notice(
                t,
                "warning",
                check.failure.message,
                track(
                  act("add-retry", "Retry", (cx) => this.checkAddPath(cx), {
                    disabled: machine === null,
                  }),
                  this.focus.stop("add-retry"),
                ),
                track(
                  act(
                    "add-machine-connection",
                    "Machine connection…",
                    () => this.machineConnection(),
                    {},
                  ),
                  this.focus.stop("add-machine-connection"),
                ),
              )
            : notice(t, "error", check.failure.message)
          : found && duplicate
            ? notice(
                t,
                "warning",
                `Already known: ${found.folder === duplicate.folder ? "this folder is" : "this folder belongs to"} ${workspacePresentation(duplicate).name} on ${machineName(machine)}. No second entry is saved.`,
                track(
                  act(
                    "add-show-known",
                    `Show ${workspacePresentation(duplicate).name}`,
                    () => {
                      this.backToLibrary();
                      this.select(duplicate.key);
                      this.showDetails = true;
                      if (duplicate.repo) this.tab = "checkouts";
                    },
                    {},
                  ),
                  this.focus.stop("add-show-known"),
                ),
                track(
                  act(
                    "add-open-known",
                    `Open ${workspacePresentation(duplicate).name}`,
                    (cx) => this.openWorkspace(duplicate, cx),
                    {
                      variant: "primary",
                    },
                  ),
                  this.focus.stop("add-open-known"),
                ),
              )
            : found
              ? notice(
                  t,
                  "ok",
                  `Folder found on ${machineName(machine)}: ${found.folder} · ${found.repo ? "Git repository" : "plain folder"}`,
                )
              : null;
    const visibility = v_flex()
      .role("radio_group")
      .accessibility_label("Visibility")
      .gap(4)
      .child(fieldLabel(t, "Visibility"))
      .children(
        [
          { hidden: false, label: "Show in rail (default for new workspaces)" },
          { hidden: true, label: "Keep hidden" },
        ].map((option, index) =>
          track(
            Button.new(`add-visibility-${index}`)
              .role("radio_button")
              .selected(this.addHidden === option.hidden)
              .set_position(index + 1, 2)
              .accessibility_label(option.label)
              .tab_stop(true)
              .h(26)
              .px(4)
              .gap(8)
              .flex()
              .items_center()
              .rounded(3)
              .border_1()
              .border_color("#00000000")
              .cursor_pointer()
              .focus((s) => s.border_color(t.accent))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.addHidden = option.hidden;
                cx.notify();
              })
              .child(
                div()
                  .size(14)
                  .rounded(7)
                  .border_1()
                  .border_color(this.addHidden === option.hidden ? t.accent : t.muted)
                  .flex()
                  .items_center()
                  .justify_center()
                  .child(
                    this.addHidden === option.hidden
                      ? div().size(6).rounded(3).bg(t.accent)
                      : div(),
                  ),
              )
              .child(option.label),
            this.focus.stop(`add-visibility-${index}`),
          ),
        ),
      );
    const blocked = !path || Boolean(duplicate) || check.state === "checking" || !ready;
    return this.formPage(
      div()
        .text_size(12)
        .text_color(t.muted)
        .whitespace_normal()
        .child("Choose the machine first. Saving adds a bookmark only."),
      v_flex()
        .gap(6)
        .child(fieldLabel(t, "Machine"))
        .child(this.machineChoice(t, "add", machine, (m) => this.chooseAddMachine(m))),
      pathField,
      ...(status ? [status] : []),
      ...(found && !duplicate
        ? [
            v_flex()
              .gap(4)
              .child(fieldLabel(t, "Name in rail"))
              .child(
                div()
                  .text_color(t.muted)
                  .child(`${found.name} (from the folder name; change it later under Appearance)`),
              ),
          ]
        : []),
      visibility,
      h_flex()
        .gap(8)
        .justify_end()
        .child(
          track(
            act("add-cancel", "Cancel", () => this.backToLibrary(), { size: "regular" }),
            this.focus.stop("add-cancel"),
          ),
        )
        .child(
          track(
            act("add-save", "Save", (cx) => this.saveAdded(false, cx), {
              size: "regular",
              disabled: blocked,
            }),
            this.focus.stop("add-save"),
          ),
        )
        .child(
          track(
            act("add-save-open", "Save and open", (cx) => this.saveAdded(true, cx), {
              size: "regular",
              variant: "primary",
              disabled: blocked,
            }),
            this.focus.stop("add-save-open"),
          ),
        ),
      div().text_size(11).text_color(t.muted).child("Saving doesn't start an agent or a terminal."),
    );
  }

  clonePage(t: Theme) {
    const machine = this.cloneMachine;
    const ready = workspaceMachineReady(machine);
    const input = this.cloneInput();
    const check = this.cloneCheck;
    const failure = this.cloneError ?? (check.state === "error" ? check.failure : null);
    const field = (
      id: string,
      label: string,
      state: InputState,
      invalid: boolean,
      extra?: Element,
    ) => {
      this.focus.input(id, state);
      return v_flex()
        .gap(6)
        .flex_1()
        .min_w(0)
        .child(fieldLabel(t, label))
        .child(
          h_flex()
            .gap(8)
            .child(
              inputFrame(t, this.focus.focusedInput === id, invalid)
                .flex_1()
                .min_w(0)
                .child(Input.new(state).flex_1().text_size(12).accessibility_label(label)),
            )
            .when(Boolean(extra), (el) => el.child(extra)),
        );
    };
    const reason = failure?.reason;
    const preview =
      check.state === "ok"
        ? check.value
        : input
          ? `${input.parent.replace(/[\\/]+$/, "")}/${input.name}`
          : "";
    const unresolvedJob =
      reason === "unresolved-job"
        ? workspaceCloneJobs().find(
            (job) =>
              job.machine === machine &&
              UNRESOLVED[job.status] &&
              (!input || job.name === input.name || job.destination === preview),
          )
        : undefined;
    const status = failure
      ? notice(
          t,
          "error",
          failure.message,
          ...(unresolvedJob
            ? [
                track(
                  act(
                    "clone-show-job",
                    "Show that clone",
                    () => {
                      this.backToLibrary();
                      this.select(`clone:${unresolvedJob.id}`);
                      this.showDetails = true;
                    },
                    {},
                  ),
                  this.focus.stop("clone-show-job"),
                ),
              ]
            : reason === "unavailable"
              ? [
                  track(
                    act(
                      "clone-machine-connection",
                      "Machine connection…",
                      () => this.machineConnection(),
                      {},
                    ),
                    this.focus.stop("clone-machine-connection"),
                  ),
                ]
              : []),
        )
      : check.state === "checking"
        ? notice(t, "info", `Checking the destination on ${machineName(machine)}…`)
        : check.state === "ok"
          ? notice(
              t,
              "ok",
              `${displayPath(machine, check.value)} doesn't exist yet. Git creates it.`,
            )
          : !ready
            ? notice(
                t,
                "warning",
                `${machineName(machine)} is disconnected. Choose another machine or reconnect first.`,
                track(
                  act(
                    "clone-offline-connection",
                    "Machine connection…",
                    () => this.machineConnection(),
                    {},
                  ),
                  this.focus.stop("clone-offline-connection"),
                ),
              )
            : null;
    return this.formPage(
      div()
        .text_size(12)
        .text_color(t.muted)
        .whitespace_normal()
        .child(
          "A background Git job on the chosen machine. The workspace is saved only after a successful clone, and nothing opens or starts an agent on its own.",
        ),
      field(
        "clone-source",
        "Git URL (HTTPS or SSH)",
        this.cloneSource,
        reason === "invalid-source",
      ),
      v_flex()
        .gap(6)
        .child(fieldLabel(t, "Machine"))
        .child(this.machineChoice(t, "clone", machine, (m, cx) => this.chooseCloneMachine(m, cx))),
      h_flex()
        .gap(12)
        .flex_wrap()
        .items_start()
        .child(
          field(
            "clone-parent",
            "Parent folder",
            this.cloneParent,
            reason === "invalid-path" || reason === "missing" || reason === "denied",
            machine === null
              ? track(
                  act("clone-choose-parent", "Choose…", (cx) => this.chooseCloneParent(cx), {
                    size: "regular",
                  }),
                  this.focus.stop("clone-choose-parent"),
                )
              : undefined,
          ),
        )
        .child(
          v_flex()
            .w(180)
            .child(
              field(
                "clone-name",
                "Folder name",
                this.cloneName,
                reason === "invalid-name" || reason === "nonempty",
              ),
            ),
        ),
      this.destinationBox(t, machine, preview),
      ...(status ? [status] : []),
      div()
        .text_size(11)
        .text_color(t.muted)
        .whitespace_normal()
        .child(
          "If Git asks for a sign-in, it asks in a clone terminal. Herdr never collects passwords, tokens or keys here.",
        ),
      h_flex()
        .gap(8)
        .justify_end()
        .child(
          track(
            act("clone-cancel", "Cancel", () => this.backToLibrary(), { size: "regular" }),
            this.focus.stop("clone-cancel"),
          ),
        )
        .child(
          track(
            act(
              "clone-start",
              this.cloneStarting ? "Starting…" : "Start clone",
              (cx) => this.startClone(cx),
              {
                size: "regular",
                variant: "primary",
                disabled: !input || !ready || this.cloneStarting || check.state === "error",
              },
            ),
            this.focus.stop("clone-start"),
          ),
        ),
    );
  }
}
