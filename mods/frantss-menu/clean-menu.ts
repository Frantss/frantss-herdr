import type { AsyncContext, Context, Element, FocusHandle } from "gpui-kit";
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, VirtualListScrollHandle } from "gpui-base";
import {
  agents,
  closeOverlay,
  layout,
  nextCommand,
  openOverlay,
  panes,
  props,
  run,
  shared,
  theme,
  themes,
} from "herdr";
import {
  cleanWorkspaces,
  hiddenWorkspaceAttention,
  openCleanManager,
  openCleanPicker,
  saveCleanWorkspace,
  setWorkspaceHidden,
  showAllWorkspaces,
  showOnlyWorkspace,
  workspaceHidden,
  workspacePresentation,
  type CleanWorkspace,
} from "./clean-workspaces.ts";
import { workspaceColor } from "./clean-colors.ts";
import { workspaceCloneJobs, workspaceMachineReady } from "./clean-workspace-operations.ts";
import { findNode, PANEL_MODS, type LayoutNode, type PanelId } from "./panel.ts";
import {
  listCommand,
  menuList,
  menuRow,
  scrollToKey,
  selectedKey,
  separator,
  type ListEntry,
} from "./menu-list.ts";
import { resetIn, usageWindow, type UsageSnapshot } from "./subscriptions.ts";

type Target = {
  key?: string;
  thread?: Record<string, unknown>;
  enabled?: string[];
  active?: PanelId | null;
  counts?: { changes?: number; github?: number };
  worktreesShown?: boolean;
};
type CleanMenuProps = { tab?: string; overlay?: string; target?: Target };
type Entry = {
  key: string;
  label: string;
  hint?: string;
  icon?: () => Element;
  heading?: boolean;
  note?: boolean;
  divider?: boolean;
  disabled?: boolean;
  keep?: boolean;
  close?: boolean;
  action?: (cx: Context) => unknown;
  secondary?: () => unknown;
};
const MODES: Record<string, true> = {
  workspaces: true,
  "hidden-attention": true,
  "clean-global": true,
  "clean-workspace": true,
  "clean-add": true,
  "clean-panels": true,
  "clean-beside": true,
  "clean-themes": true,
  usage: true,
};
export const isCleanMenu = (value: CleanMenuProps) => MODES[value?.tab ?? ""] === true;
const currentProps = (): CleanMenuProps => props() ?? {};
const statusName = (status: string) =>
  status === "blocked"
    ? "Needs you"
    : status === "done"
      ? "Unread"
      : status === "working"
        ? "Working"
        : "Idle";
const icon = (path: string) => () => svg(path).size(14).flex_none();
const glyph = (name: string) => icon(`mods/workspace-chrome/${name}.svg`);
const menu = (tab: string, target: Target = {}) =>
  openOverlay({
    mod: "frantss-menu",
    kind: "popup",
    width: tab === "hidden-attention" ? 440 : 360,
    height: 440,
    props: { variant: "clean", tab, target },
  });
const workspaceByKey = (key: string) =>
  cleanWorkspaces().find((workspace) => workspace.key === key || workspace.places.includes(key));
const cloneActivityHint = () => {
  const jobs = workspaceCloneJobs();
  if (jobs.some((job) => job.status === "authentication")) return "Sign-in needed";
  if (jobs.some((job) => job.status === "unknown")) return "Status unknown";
  const running = jobs.filter(
    (job) => job.status === "starting" || job.status === "running",
  ).length;
  return running ? `${running} clone${running === 1 ? "" : "s"} running` : "";
};

export class CleanMenu {
  handle: FocusHandle;
  scroll: VirtualListScrollHandle;
  selected: string | null = null;
  constructor(cx: AsyncContext) {
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.handle.focus();
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (command.startsWith("choose:"))
          this.choose(decodeURIComponent(command.slice(7)), cx);
        else if (command.startsWith("select:")) {
          this.selected = decodeURIComponent(command.slice(7));
          cx.notify();
        }
      }
    });
  }
  close() {
    this.scroll.release();
  }
  avatar(workspace: CleanWorkspace) {
    const colors = workspaceColor(workspace),
      presentation = workspacePresentation(workspace);
    return div()
      .size(16)
      .rounded(3)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .text_size(9)
      .bg(colors.bg)
      .text_color(colors.fg)
      .child(presentation.initials);
  }
  panelEntries(beside: boolean, target: Target): Entry[] {
    const names: Record<PanelId, string> = {
      files: "Files",
      changes: "Changes",
      "agent-graph": "Agents",
      "git-history": "History",
      github: "GitHub",
    };
    const paths: Record<PanelId, string> = {
      files: "mods/files/file.svg",
      changes: "mods/changes/changes.svg",
      "agent-graph": "mods/agent-graph/graph.svg",
      "git-history": "mods/git-history/history.svg",
      github: "mods/github/github.svg",
    };
    const enabled = target.enabled ?? ["files", "changes", "agent-graph", "git-history", "github"];
    const ids: PanelId[] = beside
      ? ["files", "changes", "agent-graph", "git-history", "github"]
      : ["agent-graph", "git-history", "github"];
    const entries = ids
      .filter((id) => enabled.includes(id))
      .map((id): Entry => ({
        key: `panel:${id}`,
        label: names[id],
        icon: icon(paths[id]),
        hint:
          (target.counts?.[id === "changes" ? "changes" : "github"] ?? 0) > 0 &&
          (id === "changes" || id === "github")
            ? String(target.counts[id === "changes" ? "changes" : "github"])
            : undefined,
        action: () => {
          if (beside)
            run("pane.split", { direction: "right", mod: PANEL_MODS[id], props: { pane: true } });
          else {
            const panel = findNode(layout() as LayoutNode, "panel");
            if (panel?.active === id && !panel.hidden) run("layout.hide", { id: "panel" });
            else {
              run("layout.select", { stack: "panel", child: id });
              run("layout.show", { id: "panel" });
            }
          }
        },
      }));
    if (!beside)
      entries.push({
        key: "beside",
        label: "Open beside pane",
        hint: "›",
        divider: true,
        action: () => menu("clean-beside", target),
      });
    return entries;
  }
  entries(): Entry[] {
    const p = currentProps(),
      target = p.target ?? {},
      all = cleanWorkspaces();
    if (p.tab === "clean-add")
      return [
        {
          key: "add",
          label: "Add folder…",
          icon: glyph("folder"),
          action: () => openCleanManager({ page: "add" }),
        },
        {
          key: "clone",
          label: "Clone repository…",
          icon: glyph("git-branch"),
          action: () => openCleanManager({ page: "clone" }),
        },
      ];
    if (p.tab === "clean-panels" || p.tab === "clean-beside")
      return this.panelEntries(p.tab === "clean-beside", target);
    if (p.tab === "clean-themes")
      return themes().map((entry) => ({
        key: `theme:${entry.name}`,
        label: entry.name,
        action: () => run("app.theme", { name: entry.name }),
      }));
    if (p.tab === "workspaces") {
      const result: Entry[] = [];
      let lastMachine: string | null | undefined;
      for (const workspace of all) {
        if (lastMachine !== workspace.machine) {
          lastMachine = workspace.machine;
          result.push({
            key: `machine:${workspace.machine ?? "local"}`,
            label: workspace.machine ?? "This Mac",
            heading: true,
          });
        }
        const live = agents().filter((agent) => workspace.spaceIds.includes(agent.space));
        const urgent = live.filter(
          (agent) => agent.status === "blocked" || agent.status === "done",
        ).length;
        const pinned = live.filter((agent) => agent.pinned).length;
        const shown = !workspaceHidden(workspace);
        result.push({
          key: `workspace:${workspace.key}`,
          label: `${shown ? "✓ " : ""}${workspacePresentation(workspace).name}`,
          icon: () => this.avatar(workspace),
          hint: [
            workspace.spaceIds.length ? `${workspace.spaceIds.length} spaces` : "closed",
            urgent ? `${urgent} waiting` : "",
            pinned ? `${pinned} pinned` : "",
          ]
            .filter(Boolean)
            .join(" · "),
          keep: true,
          action: () => setWorkspaceHidden(workspace, shown),
        });
      }
      if (!all.length)
        result.push({
          key: "empty",
          label: "No workspaces yet. Add a folder to begin.",
          note: true,
        });
      result.push({
        key: "show-all",
        label: "Show all workspaces",
        divider: true,
        keep: true,
        action: showAllWorkspaces,
      });
      result.push({
        key: "manage",
        label: "Manage workspaces…",
        hint: cloneActivityHint(),
        action: () => openCleanManager(),
      });
      result.push({ key: "done", label: "Done", hint: "Esc", close: true });
      return result;
    }
    if (p.tab === "hidden-attention") {
      const result = hiddenWorkspaceAttention().map((agent): Entry => {
        const workspace = all.find((entry) => entry.spaceIds.includes(agent.space));
        const presentation = workspace && workspacePresentation(workspace);
        const pane = panes().find((entry) => entry.pane === agent.pane);
        const label = pane?.title || agent.title || agent.program.name;
        return {
          key: `agent:${agent.address}`,
          label: `${label} · ${statusName(agent.status)}`,
          hint: [presentation?.name, agent.space_name, workspace?.machine]
            .filter(Boolean)
            .join(" / "),
          icon: () =>
            agent.program.icon
              ? (agent.program.tint ? svg(agent.program.icon) : image(agent.program.icon)).size(14)
              : workspace
                ? this.avatar(workspace)
                : svg("mods/workspace-chrome/terminal.svg").size(14),
          action: () => run("agent.focus", { terminal: agent.address }),
          secondary: () =>
            openOverlay({
              mod: "frantss-menu",
              kind: "popup",
              width: 340,
              height: 440,
              props: {
                variant: "clean",
                tab: "pane",
                target: { pane: agent.pane, terminal: agent.address, workspace: workspace?.key },
              },
            }),
        };
      });
      if (!result.length)
        result.push({ key: "empty", label: "Nothing waiting in hidden workspaces", note: true });
      result.push({
        key: "choose",
        label: "Choose workspaces…",
        divider: true,
        action: openCleanPicker,
      });
      return result;
    }
    if (p.tab === "clean-workspace") {
      const workspace = target.key && workspaceByKey(target.key);
      if (!workspace)
        return [{ key: "gone", label: "This workspace is no longer available.", note: true }];
      const ready = workspaceMachineReady(workspace.machine),
        hidden = workspaceHidden(workspace);
      const thread = target.thread ?? {
        space: workspace.spaceIds[0],
        folder: workspace.folder,
        machine: workspace.machine,
        repo: workspace.repo,
        targetLabel: workspacePresentation(workspace).name,
      };
      const result: Entry[] = [
        {
          key: "thread",
          label: "New thread",
          icon: glyph("plus"),
          disabled: !ready,
          action: () =>
            openOverlay({
              mod: "frantss-thread",
              kind: "popup",
              width: 300,
              height: 440,
              props: thread,
            }),
        },
        {
          key: "terminal",
          label: "New terminal",
          icon: glyph("terminal"),
          disabled: !ready,
          action: () => {
            if (workspace.spaceIds.length)
              run("tab.new", { space: workspace.spaceIds[0], folder: workspace.folder });
            else run("space.new", { folder: workspace.folder, machine: workspace.machine ?? "" });
          },
        },
      ];
      if (!workspace.machine)
        result.push({
          key: "open-in",
          label: "Open in",
          hint: "›",
          action: () =>
            openOverlay({
              mod: "frantss-open",
              kind: "popup",
              width: 220,
              height: 220,
              props: { folder: workspace.folder },
            }),
        });
      if (workspace.repo)
        result.push(
          {
            key: "worktrees",
            label: target.worktreesShown ? "Hide other worktrees" : "Show other worktrees",
            divider: true,
            action: () =>
              run(
                `frantss.${target.worktreesShown ? "hide" : "show"}-worktrees:${encodeURIComponent(workspace.key)}`,
              ),
          },
          {
            key: "remove-worktrees",
            label: "Remove eligible worktrees…",
            disabled: !ready,
            action: () => run(`frantss.request-worktrees:${encodeURIComponent(workspace.key)}`),
          },
        );
      result.push(
        {
          key: "visibility",
          label: hidden ? "Show in rail" : "Hide workspace",
          divider: true,
          action: () => setWorkspaceHidden(workspace, !hidden),
        },
        {
          key: "only",
          label: "Show only this workspace",
          action: () => showOnlyWorkspace(workspace),
        },
        {
          key: "manage",
          label: "Manage workspace…",
          divider: true,
          action: () => openCleanManager({ key: workspace.key }),
        },
      );
      if (workspace.saved)
        result.push({
          key: "forget",
          label: "Forget saved workspace…",
          icon: icon("mods/frantss/bookmark.svg"),
          action: () =>
            openOverlay({
              mod: "confirm",
              kind: "dialog",
              width: 460,
              height: 230,
              props: {
                title: `Forget saved workspace “${workspacePresentation(workspace).name}”?`,
                detail:
                  "Removes the bookmark and display customization. Files and running sessions stay. Shown or Hidden stays as set; an open workspace remains listed as detected.",
                command: { name: `frantss.forget-workspace:${encodeURIComponent(workspace.key)}` },
              },
            }),
        });
      else
        result.push({
          key: "save",
          label: "Save workspace",
          action: () => saveCleanWorkspace(workspace),
        });
      if (!ready)
        result.push({
          key: "offline",
          label: "Machine disconnected. Reconnect before changing folders.",
          note: true,
        });
      return result;
    }
    if (p.tab === "usage") {
      const usage = shared("frantss.clean.usage") as {
        data: Record<string, UsageSnapshot>;
        refreshing: boolean;
      } | null;
      const result: Entry[] = [];
      for (const provider of ["claude", "codex"]) {
        const snapshot = usage?.data[provider];
        result.push({
          key: `provider:${provider}`,
          label: provider === "claude" ? "Claude" : "Codex",
          heading: true,
        });
        if (!snapshot?.windows.length)
          result.push({
            key: `empty:${provider}`,
            label:
              snapshot?.error ||
              (usage?.refreshing ? "Reading usage…" : "Usage unavailable. Refresh to retry."),
            note: true,
          });
        for (const window of snapshot?.windows ?? []) {
          const state = usageWindow(window, snapshot, Date.now());
          result.push({
            key: `usage:${provider}:${window.label}`,
            label: window.label,
            hint: `${state.stale ? "Stale · " : ""}${state.percent}`,
            note: true,
          });
          const reset = resetIn(window.resetsAt, Date.now());
          result.push({
            key: `reset:${provider}:${window.label}`,
            label: reset ? `Resets in ${reset}` : "Reset passed",
            note: true,
          });
        }
        if (snapshot?.error && snapshot.windows.length)
          result.push({ key: `error:${provider}`, label: snapshot.error, note: true });
      }
      result.push({
        key: "refresh",
        label: usage?.refreshing ? "Refreshing…" : "Refresh",
        divider: true,
        disabled: usage?.refreshing,
        keep: true,
        action: () => run("frantss.refresh-usage"),
      });
      return result;
    }
    const rail = findNode(layout() as LayoutNode, "clean-rail");
    const result: Entry[] = [
      {
        key: "choose",
        label: "Choose workspaces…",
        icon: icon("mods/frantss/list-checks.svg"),
        action: openCleanPicker,
      },
      {
        key: "manage",
        label: "Manage workspaces…",
        hint: cloneActivityHint(),
        action: () => openCleanManager(),
      },
    ];
    if (all.some(workspaceHidden))
      result.push({ key: "show-all", label: "Show all workspaces", action: showAllWorkspaces });
    result.push(
      {
        key: "rail",
        label: rail?.hidden ? "Show sidebar" : "Hide sidebar",
        action: () => run("frantss-toolbar.toggle-rail"),
      },
      { key: "usage", label: "Usage…", divider: true, action: () => menu("usage") },
      {
        key: "machine",
        label: "Add machine…",
        action: () => run("mod.open", { name: "machine-add" }),
      },
      { key: "theme", label: "Theme", hint: "›", action: () => menu("clean-themes") },
      { key: "keys", label: "Keybinds", action: () => run("app.help") },
      { key: "settings", label: "Settings…", action: () => run("app.settings") },
    );
    return result;
  }
  choose(key: string, cx: Context) {
    const entry = this.entries().find((item) => item.key === key);
    if (!entry || entry.disabled || entry.heading || entry.note) return;
    this.selected = key;
    if (!entry.keep) closeOverlay(currentProps().overlay);
    if (entry.action) entry.action(cx);
    if (entry.keep) cx.notify();
  }
  render() {
    const t = theme() as Record<string, `#${string}`>,
      entries = this.entries();
    const choices = entries
      .filter((entry) => !entry.heading && !entry.note && !entry.disabled)
      .map((entry) => entry.key);
    const selected = selectedKey(choices, this.selected);
    const rows: ListEntry[] = entries.map((entry) => ({
      key: entry.key,
      height: (entry.heading ? 20 : 28) + (entry.divider ? 9 : 0),
      draw: () =>
        v_flex()
          .when(Boolean(entry.divider), (element) => element.child(separator(t)))
          .child(
            entry.heading
              ? div()
                  .h(20)
                  .px(12)
                  .text_size(10)
                  .text_color(t.dim)
                  .role("heading")
                  .child(entry.label)
              : entry.note || entry.disabled
                ? h_flex()
                    .h(28)
                    .px(12)
                    .gap(8)
                    .items_center()
                    .text_color(t.dim)
                    .accessibility_label(entry.label)
                    .child(div().min_w(0).flex_1().truncate().child(entry.label))
                    .when(Boolean(entry.hint), (element) =>
                      element.child(div().text_size(11).child(entry.hint)),
                    )
                : menuRow(t, {
                    id: `clean-${entry.key}`,
                    label: entry.label,
                    hint: entry.hint,
                    icon: entry.icon?.(),
                    selected: entry.key === selected,
                    position: choices.indexOf(entry.key) + 1,
                    size: choices.length,
                  }).h(28),
          ),
    }));
    return v_flex()
      .id("clean-menu")
      .role("menu")
      .accessibility_label(
        currentProps().tab === "workspaces" ? "Workspaces in rail" : "Workspace and layout actions",
      )
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(4)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(12)
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_event, cx) => cx.stop_propagation())
      .on_key_down((event, cx) => {
        if (event.key === "f10" && event.modifiers.shift) {
          entries.find((entry) => entry.key === selected)?.secondary?.();
          cx.stop_propagation();
          return;
        }
        const command = listCommand(event, choices, selected);
        if (!command) return;
        cx.stop_propagation();
        if ("close" in command) closeOverlay(currentProps().overlay);
        else if ("choose" in command) this.choose(command.choose, cx);
        else {
          this.selected = command.select;
          scrollToKey(this.scroll, rows, command.select);
          cx.notify();
        }
      })
      .child(
        menuList(
          "clean-menu-items",
          rows,
          432,
          this.scroll,
          (key, cx) => this.choose(key, cx),
          (key, _event, cx) => {
            this.selected = key;
            entries.find((entry) => entry.key === key)?.secondary?.();
            cx.stop_propagation();
            cx.notify();
          },
        ),
      );
  }
}
