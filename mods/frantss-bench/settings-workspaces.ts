// Settings → Workspaces (jm1Qp Overview, H9Qy5X Worktrees, wTszY Appearance): every workspace the
// Bench knows, saved or open, grouped by machine, and the selected one's details. A repository's
// worktrees are one workspace, as on the rail. Everything here is a bookmark, rail visibility,
// order or a display look: changes save at once, and nothing stops, closes or deletes a session or
// a folder. Worktree creation and removal go through the existing worktree dialogs.
import type { AsyncContext, Context, Element } from "gpui-kit";
import { div, image, svg } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import type { AgentInfo, Status } from "herdr";
import {
  agents,
  exec,
  home,
  machines,
  openOverlay,
  panes,
  pickFolder,
  run,
  shared,
  spaces,
} from "herdr";
import {
  CheckoutLists,
  openSpaceOf,
  STALE_MS,
  type Checkout,
  type CheckoutList,
} from "./checkouts/checkouts.ts";
import { presetColor, WORKSPACE_PRESETS } from "./clean-colors.ts";
import {
  inspectWorkspacePath,
  OperationError,
  workspaceMachineReady,
  type OperationReason,
} from "./clean-workspace-operations.ts";
import {
  cleanWorkspaces,
  derivedWorkspacePresentation,
  forgetCleanWorkspace,
  moveCleanWorkspace,
  openCleanManager,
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
import { agentName, openProject, selectNewAgent, worktreeOf } from "./shell.ts";
import { settingsView, updateSettings } from "./store.ts";
import { spaceFolder } from "./track.ts";
import {
  accentEdge,
  codeFont,
  colors,
  control,
  glyph,
  GLYPHS,
  icon,
  identityColor,
  mix,
  RADIUS,
  shortPath,
  stateIcon,
} from "./ui.ts";
import { errorText } from "./code.ts";
import { previewWorktreeRemoval, WORKTREE_REMOVALS } from "./workspace-removal.ts";

type Subtab = "overview" | "worktrees" | "appearance";

// What the folder check found on the workspace's machine: its repository's shared Git folder (null
// for a plain folder), or why it could not be read.
type FolderCheck =
  | { state: "checking" }
  | { state: "ok"; repo: string | null }
  | { state: "error"; reason: OperationReason; message: string };

// One row: the clean workspaces of one repository on one machine (as the rail joins them), or one
// folder. `workspace` is the one the rail draws (its first shown member), whose look is edited.
interface Entry {
  key: string;
  workspace: CleanWorkspace;
  members: CleanWorkspace[];
  machine: string | null;
  folder: string;
  repo: string | null;
  spaceIds: string[];
  saved: boolean;
  hidden: boolean;
}

const NOTE = "Changes save at once. Nothing here stops a session.";
const LIST_WIDTH = 300;
const PRESET_COLUMNS = 8;

const machineName = (machine: string | null) => machine ?? "This Mac";
const placeOf = (w: CleanWorkspace) => JSON.stringify([w.machine, w.folder]);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// A path as the design writes it: "~/dev/x" on this Mac; a connected machine's as it is.
const displayPath = (machine: string | null, path: string) =>
  machine === null ? shortPath(path, home()) : path;

// "local", or how the connected machine stands now.
function machineState(machine: string | null) {
  if (machine === null) return "local";
  const layout = machines().find((each) => each.name === machine)?.layout;
  return layout === "ready" ? "connected" : layout === "loading" ? "connecting" : "offline";
}

// The design's bordered action: an icon and a label; accent-filled when primary, red when it forgets.
function button(
  id: string,
  text: string,
  iconName: string | null,
  act: (cx: Context) => void,
  {
    primary = false,
    danger = false,
    disabled = false,
    label = text,
  }: { primary?: boolean; danger?: boolean; disabled?: boolean; label?: string } = {},
) {
  const t = colors(),
    filled = primary && !disabled,
    ink = disabled ? t.dim : filled ? t.accent_foreground : danger ? t.blocked : t.foreground;
  return control(
    id,
    h_flex()
      .gap(8)
      .items_center()
      .when(Boolean(iconName), (el) => el.child(icon(iconName, 14, ink)))
      .child(div().text_size(13).text_color(ink).child(text)),
    act,
    { label, disabled },
  )
    .h(30)
    .flex_none()
    .px(12)
    .rounded(RADIUS.row)
    .when(filled, (el) => el.bg(t.accent))
    .border_color(filled ? accentEdge(t.accent) : danger && !disabled ? t.blocked : t.input)
    .when(!disabled, (el) => el.hover((s) => s.bg(filled ? `${t.accent}d9` : t.hover)))
    .focus((el) => el.border_color(filled ? t.foreground : t.accent));
}

// A small state label: neutral, accent (Shown, Open) or warning (Uncommitted changes).
function badge(text: string, iconName: string | null, tone: "neutral" | "accent" | "warning") {
  const t = colors(),
    ink = tone === "accent" ? t.accent : tone === "warning" ? t.done : t.muted,
    fill = tone === "neutral" ? t.hover : mix(t.popover, ink, 0.12);
  return h_flex()
    .h(22)
    .px(7)
    .gap(5)
    .flex_none()
    .items_center()
    .rounded(4)
    .bg(fill)
    .when(Boolean(iconName), (el) => el.child(icon(iconName, 12, ink)))
    .child(div().text_size(12).text_color(ink).child(text));
}

// A workspace's initials on its preset color.
function tile(initials: string, color: string, size: number, textSize: number) {
  const pair = presetColor(color);
  return div()
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(size > 30 ? 6 : 4)
    .bg(pair.bg)
    .text_size(textSize)
    .text_color(pair.fg)
    .child(initials || "?");
}

// An agent's identity: its harness mark on the color that stays with its name.
function agentTile(agent: AgentInfo, name: string) {
  const pair = identityColor(name),
    program = agent.program;
  return h_flex()
    .size(16)
    .flex_none()
    .rounded(4)
    .items_center()
    .justify_center()
    .bg(pair.bg)
    .child(
      program?.icon
        ? program.tint
          ? svg(program.icon).size(10).text_color(pair.fg)
          : image(program.icon).size(10)
        : glyph(GLYPHS.agent, 10, pair.fg),
    );
}

const sectionLabel = (text: string) => div().text_size(12).text_color(colors().muted).child(text);

function field(name: string, value: string, mono = false) {
  const t = colors();
  return h_flex()
    .h(26)
    .gap(8)
    .items_center()
    .child(div().w(92).flex_none().text_size(13).text_color(t.muted).child(name))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(13)
        .text_color(t.foreground)
        .when(mono, (el) => el.font_family(codeFont()))
        .child(value),
    );
}

function checkedLabel(at: number | null) {
  if (at === null) return "Not checked yet";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds < 60 ? `Checked ${seconds} s ago` : `Checked ${Math.round(seconds / 60)} min ago`;
}

export class WorkspacesSettings {
  closeDialog: () => void;
  search: InputState;
  alias: InputState;
  initials: InputState;
  query = "";
  focusedInput: string | null = null;
  // The workspace key the Appearance fields were loaded for.
  editing: string | null = null;
  detailTab: Subtab = "overview";
  checks = new Map<string, FolderCheck>();
  checking = false;
  checkouts = new CheckoutLists(exec);
  // When each checkout list was last asked for, by JSON [machine, repository].
  requested = new Map<string, number>();
  removalsSeen = new Map<string, number>();
  inspecting: string | null = null;
  selectedCheckout: string | null = null;
  hoveredCheckout: string | null = null;
  opening = false;
  confirmForget: string | null = null;
  status: string | null = null;
  released = false;
  settleScheduled = false;

  constructor(cx: AsyncContext, closeDialog: () => void) {
    this.closeDialog = closeDialog;
    this.search = this.input("search", "Search names and paths");
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value().trim().toLowerCase();
      cx.notify();
    });
    this.alias = this.input("alias", "Display name");
    this.alias.on("submit", () => this.saveAlias());
    this.alias.on("blur", () => this.saveAlias());
    this.initials = this.input("initials", "Initials");
    this.initials.on("change", () => {
      const value = this.initials.value(),
        kept = Array.from(value).slice(0, 2).join("");
      if (kept !== value) this.initials.set_value(kept);
    });
    this.initials.on("submit", () => this.saveInitials());
    this.initials.on("blur", () => this.saveInitials());
    const outcomes = (shared(WORKTREE_REMOVALS) as Record<string, { at?: unknown }> | null) ?? {};
    for (const [key, outcome] of Object.entries(outcomes))
      if (typeof outcome?.at === "number") this.removalsSeen.set(key, outcome.at);
    this.settle(cx);
  }

  release() {
    this.released = true;
    for (const state of [this.search, this.alias, this.initials]) state.release();
  }

  // `settings-subtab:<overview|worktrees|appearance>`: Worktrees only for a repository (the
  // detail falls back to Overview otherwise).
  subtab(name: string, cx: Context) {
    if (name !== "overview" && name !== "worktrees" && name !== "appearance") return;
    this.detailTab = name;
    this.settle(cx);
  }

  input(id: string, placeholder: string) {
    const state = InputState.new({ placeholder });
    state.on("focus", (_e, cx) => {
      this.focusedInput = id;
      cx.notify();
    });
    state.on("blur", (_e, cx) => {
      if (this.focusedInput === id) this.focusedInput = null;
      cx.notify();
    });
    return state;
  }

  // ---- What the page shows ----

  repoOf(w: CleanWorkspace) {
    if (w.repo) return w.repo;
    const check = this.checks.get(placeOf(w));
    return check?.state === "ok" ? check.repo : null;
  }

  entries(all: CleanWorkspace[]): Entry[] {
    const groups: { repo: string | null; members: CleanWorkspace[] }[] = [];
    for (const w of all) {
      const repo = this.repoOf(w),
        same =
          repo &&
          groups.find((group) => group.repo === repo && group.members[0].machine === w.machine);
      if (same) same.members.push(w);
      else groups.push({ repo, members: [w] });
    }
    return groups.map(({ repo, members }) => {
      const workspace = members.find((w) => !workspaceHidden(w)) ?? members[0];
      return {
        key: workspace.key,
        workspace,
        members,
        machine: workspace.machine,
        folder: (members.find((w) => w.saved) ?? workspace).folder,
        repo,
        spaceIds: members.flatMap((w) => w.spaceIds),
        saved: members.some((w) => w.saved),
        hidden: members.every(workspaceHidden),
      };
    });
  }

  selectedEntry(list: Entry[]) {
    const wanted = settingsView().workspace,
      active = spaces().find((space) => space.active)?.id;
    return (
      (wanted &&
        list.find((entry) =>
          entry.members.some((w) => w.key === wanted || w.places.includes(wanted)),
        )) ||
      list.find((entry) => active && entry.spaceIds.includes(active)) ||
      list[0] ||
      null
    );
  }

  matches(entry: Entry) {
    if (!this.query) return true;
    return [
      workspacePresentation(entry.workspace).name,
      ...entry.members.flatMap((w) => [w.name, w.folder, displayPath(w.machine, w.folder)]),
      machineName(entry.machine),
    ]
      .join("\n")
      .toLowerCase()
      .includes(this.query);
  }

  check(entry: Entry) {
    return this.checks.get(placeOf(entry.members.find((w) => w.saved) ?? entry.workspace));
  }

  // A saved folder that is gone from its machine.
  missing(entry: Entry) {
    const check = this.check(entry);
    return (
      entry.saved &&
      check?.state === "error" &&
      (check.reason === "missing" || check.reason === "not-directory")
    );
  }

  waiting(entry: Entry) {
    return agents().filter(
      (agent) =>
        entry.spaceIds.includes(agent.space) &&
        (agent.status === "blocked" || agent.status === "done"),
    );
  }

  // ---- Loads ----
  //
  // Started from init, events and finished loads, never from render: a task spawned while
  // rendering waits for the window's next wake (up to the mod's 10 s timer), so a freshly opened
  // dialog would sit on stale fields and an unchecked worktree list. Render only asks for a settle
  // when something is due (e.g. a workspace appeared elsewhere).

  settle(cx: Context) {
    const all = cleanWorkspaces(),
      entry = this.selectedEntry(this.entries(all));
    this.ensureChecks(all, cx);
    this.observeRemovals(cx);
    if (!entry) return;
    if (this.editing !== entry.key) this.loadFields(entry);
    if (this.checkoutsDue(entry)) this.loadCheckouts(entry.machine, entry.repo, cx);
  }

  // Render's check: whether settle has something to start.
  settleDue(all: CleanWorkspace[], entry: Entry | null) {
    return (
      (!this.checking &&
        all.some((w) => !this.checks.has(placeOf(w)) && workspaceMachineReady(w.machine))) ||
      this.unseenRemovals().length > 0 ||
      (entry !== null && (this.editing !== entry.key || this.checkoutsDue(entry)))
    );
  }

  // Each workspace's folder is read once while the dialog is open: it tells a repository from a
  // folder and finds missing folders. Offline machines are not asked.
  ensureChecks(all: CleanWorkspace[], cx: Context) {
    if (this.checking) return;
    const pending = all.filter(
      (w) => !this.checks.has(placeOf(w)) && workspaceMachineReady(w.machine),
    );
    if (!pending.length) return;
    this.checking = true;
    for (const w of pending) this.checks.set(placeOf(w), { state: "checking" });
    cx.spawn(async (cx) => {
      for (const w of pending) {
        if (this.released) return;
        let result: FolderCheck;
        try {
          result = { state: "ok", repo: (await inspectWorkspacePath(w.machine, w.folder)).repo };
        } catch (error) {
          result = {
            state: "error",
            reason: error instanceof OperationError ? error.reason : "unavailable",
            message: errorText(error),
          };
        }
        if (this.released) return;
        this.checks.set(placeOf(w), result);
        // A resolved repository can join workspaces, which changes the selected one.
        this.settle(cx);
        cx.notify();
      }
      this.checking = false;
      this.settle(cx);
      cx.notify();
    });
  }

  loadCheckouts(machine: string | null, repo: string, cx: Context) {
    this.requested.set(JSON.stringify([machine, repo]), Date.now());
    cx.spawn((cx) =>
      this.checkouts.load(machine, repo, () => {
        if (!this.released) cx.notify();
      }),
    );
  }

  // The selected repository's checkouts are due once on selection (for the tab's count), and
  // again while the Worktrees tab shows a list older than a minute.
  checkoutsDue(entry: Entry) {
    if (!entry.repo || !workspaceMachineReady(entry.machine)) return false;
    const at = this.requested.get(JSON.stringify([entry.machine, entry.repo]));
    return at === undefined || (this.detailTab === "worktrees" && Date.now() - at >= STALE_MS);
  }

  // Finished removals not taken in yet: repository key, when, and the removed paths.
  unseenRemovals() {
    const outcomes =
      (shared(WORKTREE_REMOVALS) as Record<string, { at?: unknown; removed?: unknown }> | null) ??
      {};
    return Object.entries(outcomes).flatMap(([key, outcome]) =>
      typeof outcome?.at === "number" && (this.removalsSeen.get(key) ?? -1) < outcome.at
        ? [
            {
              key,
              at: outcome.at,
              removed: Array.isArray(outcome.removed) ? (outcome.removed as string[]) : [],
            },
          ]
        : [],
    );
  }

  // A finished removal drops the removed checkouts at once and reads the list again.
  observeRemovals(cx: Context) {
    for (const { key, at, removed } of this.unseenRemovals()) {
      this.removalsSeen.set(key, at);
      let repository: unknown;
      try {
        repository = JSON.parse(key);
      } catch {
        continue;
      }
      if (!Array.isArray(repository) || typeof repository[1] !== "string") continue;
      const [machine, repo] = repository as [string | null, string];
      if (removed.includes(this.selectedCheckout)) this.selectedCheckout = null;
      cx.spawn((cx) =>
        this.checkouts.afterRemoval(machine, repo, removed, workspaceMachineReady(machine), () => {
          if (!this.released) cx.notify();
        }),
      );
    }
  }

  loadFields(entry: Entry) {
    const look = workspacePresentation(entry.workspace);
    this.editing = entry.key;
    this.alias.set_value(look.name);
    this.initials.set_value(look.initials);
  }

  // ---- Actions ----

  select(entry: Entry, cx: Context) {
    if (entry.key !== this.editing) {
      this.confirmForget = null;
      this.status = null;
      this.selectedCheckout = null;
      if (this.detailTab === "worktrees" && !entry.repo) this.detailTab = "overview";
    }
    updateSettings({ workspace: entry.key });
    this.loadFields(entry);
    this.settle(cx);
  }

  editingWorkspace() {
    return this.entries(cleanWorkspaces()).find((entry) => entry.key === this.editing)?.workspace;
  }

  // The fields save against the workspace they were loaded for: a blur can come after the
  // selection moved on. A value equal to the derived one clears the override.
  saveAlias() {
    const w = this.editingWorkspace();
    if (!w) return;
    const value = this.alias.value().trim(),
      derived = derivedWorkspacePresentation(w).name;
    updateWorkspacePresentation(w.key, { name: value === derived ? "" : value });
    if (!value) this.alias.set_value(derived);
  }

  saveInitials() {
    const w = this.editingWorkspace();
    if (!w) return;
    const value = Array.from(this.initials.value().trim().toUpperCase()).slice(0, 2).join(""),
      derived = derivedWorkspacePresentation(w).initials;
    updateWorkspacePresentation(w.key, { initials: value === derived ? "" : value });
    this.initials.set_value(value || derived);
  }

  choosePreset(entry: Entry, id: string) {
    const derived = derivedWorkspacePresentation(entry.workspace).color;
    updateWorkspacePresentation(entry.key, { color: id === derived ? "" : id });
  }

  restore(entry: Entry) {
    restoreWorkspacePresentation(entry.key);
    this.loadFields(entry);
  }

  setHidden(entry: Entry, hide: boolean) {
    for (const w of entry.members) setWorkspaceHidden(w, hide);
  }

  showOnly(entry: Entry) {
    showOnlyWorkspace(entry.workspace);
    for (const w of entry.members) if (w !== entry.workspace) setWorkspaceHidden(w, false);
  }

  // Swaps the entry with its neighbor on the same machine. A joined entry moves all its members,
  // one adjacent step at a time (the only move the saved order offers).
  move(list: Entry[], entry: Entry, delta: -1 | 1) {
    const group = list.filter((each) => each.machine === entry.machine),
      at = group.indexOf(entry),
      other = group[at + delta];
    if (!other) return;
    [group[at], group[at + delta]] = [other, entry];
    const wanted = group.flatMap((each) => each.members.map((w) => w.key));
    for (const [index, key] of wanted.entries())
      for (let guard = 0; guard < wanted.length; guard++) {
        const now = cleanWorkspaces()
          .filter((w) => w.machine === entry.machine)
          .map((w) => w.key)
          .indexOf(key);
        if (now <= index) break;
        moveCleanWorkspace(key, -1);
      }
  }

  goTo(entry: Entry) {
    openProject({
      key: entry.key,
      keys: entry.members.map((w) => w.key),
      workspace: entry.workspace,
      machine: entry.machine,
      spaceIds: entry.spaceIds,
    });
    this.closeDialog();
  }

  forget(entry: Entry, cx: Context) {
    const name = workspacePresentation(entry.workspace).name,
      places = entry.members.flatMap((w) => w.places);
    for (const w of entry.members) if (w.saved) forgetCleanWorkspace(w.key);
    this.confirmForget = null;
    const after = this.entries(cleanWorkspaces()).find((each) =>
      each.members.some((w) => w.places.some((place) => places.includes(place))),
    );
    if (after) {
      this.select(after, cx);
      this.status = `Forgot ${name}. It is still open, so it stays listed as not saved.`;
    } else {
      updateSettings({ workspace: null });
      this.status = `Forgot ${name}. Its folder and any sessions are unchanged.`;
    }
  }

  save(entry: Entry) {
    saveCleanWorkspace(entry.workspace);
    this.status = `Saved ${workspacePresentation(entry.workspace).name}. It stays ${entry.hidden ? "hidden" : "shown"} as set.`;
  }

  // Missing saved folder on this Mac: pick where it is now. The bookmark moves; running sessions
  // keep their own folders.
  locate(entry: Entry, cx: Context) {
    const saved = entry.members.find((w) => w.saved);
    if (!saved) return;
    cx.spawn(async (cx) => {
      const picked = await pickFolder({ prompt: "Use folder" });
      if (!picked || this.released) return;
      try {
        const located = await inspectWorkspacePath(saved.machine, picked);
        relocateCleanWorkspace(saved.key, located);
        this.checks.set(placeOf(located), { state: "ok", repo: located.repo });
        updateSettings({ workspace: located.key });
        this.status = `${workspacePresentation(located).name} now points to ${displayPath(located.machine, located.folder)}.`;
      } catch (error) {
        this.status = errorText(error);
      }
      if (!this.released) cx.notify();
    });
  }

  createWorktree(entry: Entry, list: Checkout[]) {
    const open = spaces().find((space) => entry.spaceIds.includes(space.id));
    openOverlay({
      mod: "worktree",
      kind: "dialog",
      width: 460,
      height: 280,
      props: {
        ...(open ? { space: open.id } : {}),
        folder: list.find((checkout) => checkout.main)?.path ?? entry.folder,
        machine: entry.machine,
        action: "new",
      },
    });
  }

  removeEligible(entry: Entry, cx: Context) {
    const key = JSON.stringify([entry.machine, entry.repo]);
    this.inspecting = key;
    cx.spawn(async (cx) => {
      try {
        await previewWorktreeRemoval(key);
      } catch (error) {
        this.status = `Could not check worktrees: ${errorText(error)}`;
      }
      if (this.released) return;
      this.inspecting = null;
      cx.notify();
    });
  }

  openCheckout(entry: Entry, checkout: Checkout, list: Checkout[]) {
    const open = openSpaceOf(checkout.path, entry.machine, list, spaces(), panes());
    if (open) run("space.select", { id: open.id });
    else run("space.new", { folder: checkout.path, machine: entry.machine ?? "" });
    this.closeDialog();
  }

  // Opens the checkout (its space, or a new one there) with the New agent composer.
  newAgentAt(entry: Entry, checkout: Checkout, list: Checkout[], cx: Context) {
    const open = openSpaceOf(checkout.path, entry.machine, list, spaces(), panes());
    if (open) {
      run("space.select", { id: open.id });
      selectNewAgent(worktreeOf(open));
      this.closeDialog();
      return;
    }
    const before = new Set(spaces().map((space) => space.id));
    run("space.new", { folder: checkout.path, machine: entry.machine ?? "" });
    this.opening = true;
    cx.spawn(async (cx) => {
      for (let tries = 0; tries < 50; tries++) {
        await cx.sleep(100);
        const made = spaces().find(
          (space) =>
            !before.has(space.id) &&
            (space.machine ?? null) === entry.machine &&
            spaceFolder(space) === checkout.path,
        );
        if (made) {
          selectNewAgent(worktreeOf(made));
          break;
        }
      }
      this.opening = false;
      if (!this.released) this.closeDialog();
    });
  }

  // ---- Drawing ----

  render(cx: Context): Element {
    const all = cleanWorkspaces(),
      list = this.entries(all),
      entry = this.selectedEntry(list);
    // Something changed elsewhere (a workspace appeared, a removal finished): settle after render.
    if (!this.settleScheduled && this.settleDue(all, entry)) {
      this.settleScheduled = true;
      cx.timer.after(0, (cx) => {
        this.settleScheduled = false;
        if (this.released) return;
        this.settle(cx);
        cx.notify();
      });
    }
    const t = colors();
    return v_flex()
      .size_full()
      .min_h(0)
      .child(this.topBar(list))
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .child(this.list(list, entry))
          .child(
            entry
              ? this.detail(entry, list)
              : v_flex()
                  .flex_1()
                  .p(20)
                  .gap(8)
                  .child(div().text_size(15).text_color(t.foreground).child("No workspaces yet"))
                  .child(
                    div()
                      .text_size(13)
                      .text_color(t.muted)
                      .child("Add a folder or clone a repository to see it here."),
                  ),
          ),
      );
  }

  inputFrame(id: string, state: InputState, accessible: string, leading: Element | null = null) {
    const t = colors();
    return h_flex()
      .h(32)
      .px(10)
      .gap(8)
      .items_center()
      .rounded(RADIUS.row)
      .border_1()
      .border_color(this.focusedInput === id ? t.accent : t.input)
      .bg(t.surface)
      .cursor_text()
      .when(Boolean(leading), (el) => el.child(leading))
      .child(
        Input.new(state)
          .flex_1()
          .h_full()
          .text_size(13)
          .text_color(t.foreground)
          .accessibility_label(accessible),
      );
  }

  topBar(list: Entry[]) {
    const t = colors(),
      shown = list.filter((entry) => !entry.hidden).length;
    return h_flex()
      .h(52)
      .flex_none()
      .pl(16)
      .pr(16)
      .gap(12)
      .items_center()
      .border_b(1)
      .border_color(t.hover)
      .child(
        this.inputFrame("search", this.search, "Search names and paths", icon("search", 14, t.dim))
          .w(LIST_WIDTH)
          .flex_none(),
      )
      .child(div().text_size(13).text_color(t.muted).child(`${list.length} known · ${shown} shown`))
      .child(div().flex_1())
      .child(
        button(
          "bench-workspaces-add",
          "Add…",
          "plus",
          () => {
            openCleanManager({ page: "add" });
            this.closeDialog();
          },
          { label: "Add a folder or clone a repository" },
        ),
      );
  }

  list(list: Entry[], selected: Entry | null) {
    const t = colors(),
      shown = list.filter((entry) => this.matches(entry)),
      machinesShown = [...new Set(list.map((entry) => entry.machine))],
      rows: Element[] = [];
    for (const machine of machinesShown) {
      const group = shown.filter((entry) => entry.machine === machine);
      if (!group.length) continue;
      const state = machineState(machine);
      rows.push(
        h_flex()
          .h(28)
          .px(8)
          .gap(6)
          .items_center()
          .child(icon(machine === null ? "laptop" : "server", 13, t.dim))
          .child(div().text_size(13).text_color(t.muted).child(machineName(machine)))
          .child(
            div()
              .text_size(12)
              .text_color(state === "offline" ? t.done : t.dim)
              .child(state),
          )
          .child(div().flex_1())
          .child(
            div()
              .text_size(12)
              .text_color(t.dim)
              .child(String(list.filter((entry) => entry.machine === machine).length)),
          ),
      );
      for (const entry of group) rows.push(this.row(entry, entry.key === selected?.key));
    }
    const anyHidden = list.some((entry) => entry.hidden);
    return v_flex()
      .w(LIST_WIDTH)
      .h_full()
      .flex_none()
      .border_r(1)
      .border_color(t.hover)
      .child(
        v_flex()
          .id("bench-workspaces-list")
          .flex_1()
          .min_h(0)
          .p(8)
          .gap(4)
          .overflow_y_scroll()
          .role("list")
          .accessibility_label("Workspaces")
          .children(rows)
          .when(!rows.length, (el) =>
            el.child(
              div()
                .px(8)
                .py(10)
                .text_size(13)
                .text_color(t.muted)
                .child(this.query ? "No workspace matches." : "No workspaces yet."),
            ),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .p(8)
          .child(
            button(
              "bench-workspaces-show-all",
              "Show all in rail",
              "eye",
              () => showAllWorkspaces(),
              {
                disabled: !anyHidden,
              },
            ),
          ),
      );
  }

  row(entry: Entry, selected: boolean) {
    const t = colors(),
      look = workspacePresentation(entry.workspace),
      waiting = this.waiting(entry),
      urgent: Status = waiting.some((agent) => agent.status === "blocked") ? "blocked" : "done",
      missing = this.missing(entry),
      suffix = !entry.saved ? "not saved" : entry.spaceIds.length ? null : "closed",
      path = displayPath(entry.machine, entry.folder);
    const where = missing
      ? div().text_size(12).font_family(codeFont()).text_color(t.done).child("folder missing")
      : div()
          .min_w(0)
          .truncate()
          .text_size(12)
          .font_family(codeFont())
          .text_color(t.dim)
          .child(suffix ? `${path} · ${suffix}` : path);
    const details = [
      waiting.length ? `${waiting.length} waiting` : null,
      entry.hidden ? "hidden" : null,
      missing ? "folder missing" : suffix,
    ].filter(Boolean);
    return control(
      `bench-workspace-${entry.key}`,
      h_flex()
        .w_full()
        .gap(10)
        .items_center()
        .child(tile(look.initials, look.color, 24, 13))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().text_size(13).text_color(t.foreground).child(look.name))
            .child(where),
        )
        .when(waiting.length > 0, (el) =>
          el.child(
            h_flex()
              .gap(6)
              .items_center()
              .child(stateIcon(urgent, 14))
              .child(div().text_size(12).text_color(t.muted).child(String(waiting.length))),
          ),
        )
        .when(entry.hidden, (el) => el.child(icon("eye-off", 14, t.dim))),
      (cx) => {
        this.select(entry, cx);
        cx.notify();
      },
      { label: [look.name, ...details].join(", ") },
    )
      .w_full()
      .h(46)
      .px(8)
      .rounded(RADIUS.row)
      .when(selected, (el) => el.bg(t.selected).border_color(t.accent))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .focus((el) => el.border_color(selected ? t.foreground : t.accent))
      .role("list_item")
      .selected(selected);
  }

  detail(entry: Entry, list: Entry[]) {
    const t = colors(),
      look = workspacePresentation(entry.workspace),
      check = this.check(entry),
      ready = workspaceMachineReady(entry.machine),
      checkouts = entry.repo
        ? this.checkouts.get(JSON.stringify([entry.machine, entry.repo]))
        : undefined,
      subtab: Subtab = this.detailTab === "worktrees" && !entry.repo ? "overview" : this.detailTab,
      kind = entry.repo
        ? "Git repository"
        : check?.state === "checking" || (!check && ready)
          ? "Checking folder"
          : "Folder";
    const others = list.filter((each) => each !== entry);
    const header = h_flex()
      .gap(14)
      .items_center()
      .child(tile(look.initials, look.color, 40, 20))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().truncate().text_size(15).text_color(t.foreground).child(look.name))
          .child(
            div()
              .truncate()
              .text_size(12)
              .text_color(t.muted)
              .child(`${kind} on ${machineName(entry.machine)}`),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .child(
            entry.saved
              ? badge("Saved", "bookmark", "neutral")
              : badge("Not saved", null, "neutral"),
          )
          .child(
            entry.hidden ? badge("Hidden", "eye-off", "neutral") : badge("Shown", "eye", "accent"),
          ),
      );
    const goDisabled = !entry.spaceIds.length && (!ready || this.missing(entry));
    const actions = h_flex()
      .gap(8)
      .child(
        button("bench-workspace-go", "Go to workspace", "arrow-up-right", () => this.goTo(entry), {
          primary: true,
          disabled: goDisabled,
        }),
      )
      .child(
        entry.hidden
          ? button("bench-workspace-show", "Show in rail", "eye", () =>
              this.setHidden(entry, false),
            )
          : button("bench-workspace-hide", "Hide in rail", "eye-off", () =>
              this.setHidden(entry, true),
            ),
      )
      .child(
        button("bench-workspace-only", "Show only this", "focus", () => this.showOnly(entry), {
          disabled: !entry.hidden && others.every((each) => each.hidden),
        }),
      );
    const count = checkouts?.checkouts?.length;
    const tabs: [Subtab, string][] = [
      ["overview", "Overview"],
      ...(entry.repo
        ? [
            ["worktrees", count === undefined ? "Worktrees" : `Worktrees · ${count}`] as [
              Subtab,
              string,
            ],
          ]
        : []),
      ["appearance", "Appearance"],
    ];
    const tabBar = h_flex()
      .h(36)
      .flex_none()
      .items_end()
      .border_b(1)
      .border_color(t.hover)
      .role("tab_list")
      .accessibility_label("Workspace details")
      .children(
        tabs.map(([id, text], index) =>
          control(
            `bench-workspace-tab-${id}`,
            v_flex()
              .h_full()
              .child(
                div()
                  .flex_1()
                  .flex()
                  .items_center()
                  .px(11)
                  .text_size(13)
                  .text_color(subtab === id ? t.foreground : t.muted)
                  .child(text),
              )
              .child(
                div()
                  .h(2)
                  .w_full()
                  .when(subtab === id, (el) => el.bg(t.accent)),
              ),
            (cx) => {
              this.detailTab = id;
              this.settle(cx);
              cx.notify();
            },
            { label: text },
          )
            .h_full()
            .rounded(4)
            .role("tab")
            .selected(subtab === id)
            .set_position(index + 1, tabs.length),
        ),
      );
    const body =
      subtab === "worktrees"
        ? this.worktrees(entry, checkouts)
        : subtab === "appearance"
          ? this.appearance(entry)
          : this.overview(entry, list);
    return v_flex()
      .flex_1()
      .min_w(0)
      .h_full()
      .pt(16)
      .px(20)
      .pb(16)
      .gap(14)
      .child(header)
      .child(actions)
      .child(tabBar)
      .child(v_flex().id("bench-workspace-body").flex_1().min_h(0).overflow_y_scroll().child(body))
      .when(subtab === "appearance", (el) => el.child(this.restoreRow(entry)))
      .child(this.footer(entry));
  }

  overview(entry: Entry, list: Entry[]) {
    const t = colors(),
      ready = workspaceMachineReady(entry.machine),
      check = this.check(entry),
      group = list.filter((each) => each.machine === entry.machine),
      index = group.indexOf(entry),
      machine = machineName(entry.machine);
    const notes: Element[] = [];
    if (!ready)
      notes.push(
        div()
          .text_size(12)
          .text_color(t.done)
          .child(
            `${machine} is ${machineState(entry.machine)}. Its saved location and settings are kept; nothing is checked until it is back.`,
          ),
      );
    else if (this.missing(entry))
      notes.push(
        v_flex()
          .gap(8)
          .child(
            div()
              .text_size(12)
              .text_color(t.done)
              .child(`Folder not found on ${machine}. Its name, look and visibility are kept.`),
          )
          .when(entry.machine === null, (el) =>
            el.child(
              h_flex().child(
                button("bench-workspace-locate", "Locate folder…", "folder-search", (cx) =>
                  this.locate(entry, cx),
                ),
              ),
            ),
          ),
      );
    else if (check?.state === "error")
      notes.push(div().text_size(12).text_color(t.muted).child(check.message));
    const settings = v_flex()
      .flex_1()
      .min_w(0)
      .child(sectionLabel(entry.saved ? "Saved location" : "Location"))
      .child(div().h(6))
      .child(field("Machine", `${machine} · ${machineState(entry.machine)}`))
      .child(field("Folder", displayPath(entry.machine, entry.folder), true))
      .when(Boolean(entry.repo), (el) =>
        el.child(field("Git dir", displayPath(entry.machine, entry.repo), true)),
      )
      .when(notes.length > 0, (el) => el.child(v_flex().pt(8).gap(8).children(notes)))
      .child(div().h(18))
      .child(sectionLabel("Rail"))
      .child(div().h(6))
      .child(field("Visibility", entry.hidden ? "Hidden" : "Shown"))
      .child(field("Order", `${index + 1} of ${group.length} on ${machine}`))
      .child(
        h_flex()
          .pt(8)
          .gap(8)
          .child(
            button("bench-workspace-up", "Move up", "arrow-up", () => this.move(list, entry, -1), {
              disabled: index <= 0,
            }),
          )
          .child(
            button(
              "bench-workspace-down",
              "Move down",
              "arrow-down",
              () => this.move(list, entry, 1),
              { disabled: index >= group.length - 1 },
            ),
          ),
      );
    return h_flex().gap(20).items_start().child(settings).child(this.liveNow(entry));
  }

  // The worktrees open now and the agents in each: live state, apart from the settings.
  liveNow(entry: Entry) {
    const t = colors(),
      open = spaces().filter((space) => entry.spaceIds.includes(space.id)),
      rows: Element[] = [];
    let agentCount = 0;
    for (const space of open) {
      const wt = worktreeOf(space),
        branch = space.branch ?? spaceFolder(space).split("/").pop() ?? space.name;
      agentCount += wt.agents.length;
      rows.push(
        h_flex()
          .h(25)
          .gap(6)
          .items_center()
          .child(glyph(GLYPHS.branch, 13, t.muted))
          .child(
            div()
              .truncate()
              .font_family(codeFont())
              .text_size(12)
              .text_color(t.muted)
              .child(branch),
          ),
      );
      for (const agent of wt.agents) {
        const name = agentName(wt, agent);
        rows.push(
          h_flex()
            .h(25)
            .pl(20)
            .gap(8)
            .items_center()
            .child(agentTile(agent, name))
            .child(
              div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(name),
            )
            .child(stateIcon(agent.status, 13) ?? div()),
        );
      }
    }
    return v_flex()
      .w(214)
      .flex_none()
      .p(12)
      .gap(2)
      .rounded(RADIUS.card)
      .bg(mix(t.popover, t.foreground, 0.012))
      .role("group")
      .accessibility_label("Live now")
      .child(div().pb(4).text_size(12).text_color(t.muted).child("Live now"))
      .children(rows)
      .child(
        div()
          .pt(4)
          .text_size(12)
          .text_color(t.muted)
          .child(
            open.length
              ? `${plural(open.length, "worktree")} · ${plural(agentCount, "agent")}`
              : "Nothing open",
          ),
      );
  }

  worktrees(entry: Entry, lists: CheckoutList | undefined) {
    const t = colors(),
      ready = workspaceMachineReady(entry.machine),
      list = lists?.checkouts ?? [],
      key = JSON.stringify([entry.machine, entry.repo]),
      head = h_flex()
        .h(32)
        .gap(8)
        .items_center()
        .child(
          div()
            .text_size(13)
            .text_color(t.muted)
            .child(
              !ready
                ? `${machineName(entry.machine)} is ${machineState(entry.machine)}`
                : lists?.loading && !lists.checkouts
                  ? "Checking…"
                  : checkedLabel(lists?.checkedAt ?? null),
            ),
        )
        .child(
          control(
            "bench-worktrees-refresh",
            icon("refresh-cw", 14, ready ? t.muted : t.dim),
            (cx) => this.loadCheckouts(entry.machine, entry.repo, cx),
            {
              label: "Check worktrees again",
              tooltip: "Check again",
              disabled: !ready || lists?.loading,
            },
          )
            .size(26)
            .justify_center()
            .rounded(RADIUS.row)
            .hover((s) => s.bg(t.hover)),
        )
        .child(div().flex_1())
        .child(
          button(
            "bench-worktrees-create",
            "Create worktree…",
            "git-branch-plus",
            () => this.createWorktree(entry, list),
            { disabled: !ready || this.missing(entry) },
          ),
        )
        .child(
          button(
            "bench-worktrees-remove",
            this.inspecting === key ? "Checking worktrees…" : "Remove eligible worktrees…",
            "trash-2",
            (cx) => this.removeEligible(entry, cx),
            { disabled: !ready || this.inspecting !== null },
          ),
        );
    const rows = list.map((checkout) => this.checkoutRow(entry, checkout, list));
    return v_flex()
      .gap(8)
      .child(head)
      .when(Boolean(lists?.error), (el) =>
        el.child(div().text_size(12).text_color(t.blocked).child(lists.error)),
      )
      .when(ready && !rows.length && !lists?.loading && !lists?.error, (el) =>
        el.child(div().text_size(13).text_color(t.muted).child("No worktrees found.")),
      )
      .child(v_flex().gap(4).role("list").accessibility_label("Worktrees").children(rows));
  }

  checkoutRow(entry: Entry, checkout: Checkout, list: Checkout[]) {
    const t = colors(),
      open = openSpaceOf(checkout.path, entry.machine, list, spaces(), panes()),
      selected = this.selectedCheckout === checkout.path,
      shown = selected || this.hoveredCheckout === checkout.path,
      usable = checkout.state !== "unavailable" && workspaceMachineReady(entry.machine),
      branch = checkout.branch ?? `detached ${checkout.head.slice(0, 7)}`,
      chips: Element[] = [];
    if (checkout.main) chips.push(badge("Main checkout", "house", "neutral"));
    if (open) chips.push(badge("Open", "app-window", "accent"));
    if (checkout.state === "dirty")
      chips.push(badge("Uncommitted changes", "file-diff", "warning"));
    else if (checkout.state === "locked") chips.push(badge("Locked", "lock", "neutral"));
    else if (checkout.state === "submodules")
      chips.push(badge("Contains submodules", "package", "neutral"));
    else if (checkout.state === "unavailable")
      chips.push(badge(checkout.detail ?? "Unavailable", null, "warning"));
    else if (checkout.state === "clean" && !open) chips.push(badge("Clean", "check", "neutral"));
    const id = `bench-checkout-${checkout.path}`;
    return h_flex()
      .id(`${id}-row`)
      .h(46)
      .pl(4)
      .pr(8)
      .gap(8)
      .items_center()
      .rounded(RADIUS.row)
      .border_1()
      .border_color(selected ? t.accent : "#00000000")
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((hovered, cx) => {
        if (hovered) this.hoveredCheckout = checkout.path;
        else if (this.hoveredCheckout === checkout.path) this.hoveredCheckout = null;
        cx.notify();
      })
      .role("list_item")
      .child(
        control(
          id,
          h_flex()
            .w_full()
            .min_w(0)
            .gap(10)
            .items_center()
            .child(glyph(GLYPHS.branch, 16, t.muted))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .child(
                  div()
                    .truncate()
                    .font_family(codeFont())
                    .text_size(13)
                    .text_color(t.foreground)
                    .child(branch),
                )
                .child(
                  div()
                    .truncate()
                    .font_family(codeFont())
                    .text_size(12)
                    .text_color(t.dim)
                    .child(displayPath(entry.machine, checkout.path)),
                ),
            ),
          (cx) => {
            this.selectedCheckout = selected ? null : checkout.path;
            cx.notify();
          },
          { label: `${branch}, ${checkout.path}`, stop: false },
        )
          .flex_1()
          .min_w(0)
          .h_full()
          .overflow_hidden()
          .px(8)
          .rounded(RADIUS.row)
          .selected(selected),
      )
      .child(h_flex().gap(6).flex_none().children(chips))
      .when(shown && usable, (el) =>
        el
          .child(
            button(`${id}-open`, "Open", "arrow-up-right", () =>
              this.openCheckout(entry, checkout, list),
            ),
          )
          .child(
            button(
              `${id}-agent`,
              "New agent here…",
              "plus",
              (cx) => this.newAgentAt(entry, checkout, list, cx),
              { disabled: this.opening },
            ),
          ),
      );
  }

  appearance(entry: Entry) {
    const t = colors(),
      look = workspacePresentation(entry.workspace),
      derived = derivedWorkspacePresentation(entry.workspace),
      preset = WORKSPACE_PRESETS.find((each) => each.id === look.color),
      swatches = WORKSPACE_PRESETS.map((each, index) => {
        const pair = presetColor(each.id),
          chosen = each.id === look.color;
        return control(
          `bench-workspace-preset-${each.id}`,
          chosen
            ? glyph(GLYPHS.check, 13, pair.fg)
            : div().text_size(11).text_color(pair.fg).child("Aa"),
          () => this.choosePreset(entry, each.id),
          {
            label: chosen && each.id === derived.color ? `${each.name}, derived` : each.name,
            tooltip: each.name,
          },
        )
          .size(32)
          .justify_center()
          .rounded(RADIUS.row)
          .border_2()
          .bg(pair.bg)
          .border_color(chosen ? pair.fg : "#00000000")
          .focus((el) => el.border_color(t.foreground))
          .role("radio_button")
          .selected(chosen)
          .set_position(index + 1, WORKSPACE_PRESETS.length);
      });
    const names = v_flex()
      .w(208)
      .flex_none()
      .gap(6)
      .child(sectionLabel("Display name"))
      .child(this.inputFrame("alias", this.alias, "Display name"))
      .child(
        div().text_size(12).text_color(t.muted).child(`Derived from the folder: ${derived.name}`),
      )
      .child(div().h(10))
      .child(sectionLabel("Initials"))
      .child(this.inputFrame("initials", this.initials, "Initials"))
      .child(div().h(10))
      .child(sectionLabel("Preview in the rail"))
      .child(
        h_flex()
          .size(64)
          .justify_center()
          .items_center()
          .rounded(8)
          .bg(t.chrome)
          .child(tile(look.initials, look.color, 34, 20)),
      );
    const colorsColumn = v_flex()
      .flex_1()
      .min_w(0)
      .gap(6)
      .child(sectionLabel("Color preset"))
      .child(
        v_flex()
          .gap(6)
          .role("radio_group")
          .accessibility_label("Color preset")
          .child(h_flex().gap(4).children(swatches.slice(0, PRESET_COLUMNS)))
          .child(h_flex().gap(4).children(swatches.slice(PRESET_COLUMNS))),
      )
      .child(
        div()
          .role("status")
          .text_size(12)
          .text_color(t.muted)
          .child(
            `${preset?.name ?? look.color} · ${look.color === derived.color ? "derived" : "chosen"}`,
          ),
      );
    return h_flex().gap(24).items_start().child(names).child(colorsColumn);
  }

  restoreRow(entry: Entry) {
    const t = colors(),
      look = workspacePresentation(entry.workspace),
      derived = derivedWorkspacePresentation(entry.workspace),
      customised =
        look.name !== derived.name ||
        look.initials !== derived.initials ||
        look.color !== derived.color;
    return h_flex()
      .flex_none()
      .items_center()
      .child(
        button(
          "bench-workspace-restore",
          "Restore derived name and look",
          "rotate-ccw",
          () => this.restore(entry),
          { disabled: !customised },
        ),
      )
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.muted).child("Saved for this Herdr app only"));
  }

  footer(entry: Entry) {
    const t = colors(),
      name = workspacePresentation(entry.workspace).name,
      confirming = this.confirmForget === entry.key && entry.saved;
    if (confirming)
      return h_flex()
        .flex_none()
        .gap(8)
        .items_center()
        .role("alert")
        .child(
          div()
            .flex_1()
            .min_w(0)
            .text_size(12)
            .text_color(t.muted)
            .child(
              `Forget ${name}? This removes the bookmark and its name and look. Files and running sessions stay.`,
            ),
        )
        .child(
          button("bench-workspace-forget-cancel", "Cancel", null, (cx) => {
            this.confirmForget = null;
            cx.notify();
          }),
        )
        .child(
          button(
            "bench-workspace-forget-confirm",
            "Forget",
            "bookmark-x",
            (cx) => this.forget(entry, cx),
            {
              danger: true,
              label: `Forget saved workspace ${name}`,
            },
          ),
        );
    return h_flex()
      .flex_none()
      .gap(12)
      .items_center()
      .child(
        entry.saved
          ? button(
              "bench-workspace-forget",
              "Forget saved workspace…",
              "bookmark-x",
              (cx) => {
                this.confirmForget = entry.key;
                this.status = null;
                cx.notify();
              },
              { danger: true },
            )
          : button("bench-workspace-save", "Save workspace", "bookmark-plus", () =>
              this.save(entry),
            ),
      )
      .child(div().flex_1())
      .child(
        div()
          .min_w(0)
          .truncate()
          .role("status")
          .text_size(12)
          .text_color(t.muted)
          .child(this.status ?? NOTE),
      );
  }
}
