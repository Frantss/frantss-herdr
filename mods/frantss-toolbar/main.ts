import type { Context, AsyncContext, Element, ClickEvent, MouseButtonEvent } from "gpui-kit";
import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { button as sharedButton } from "./button.ts";
import { findNode, followedPlace, PANEL_MODS, type LayoutNode, type PanelId } from "./panel.ts";
import { closeTab } from "./close-tab.ts";
import { tabName } from "./pane-names.ts";
import { rename, spaceName } from "./space-names.ts";
import { openCleanPicker } from "./clean-workspaces.ts";
import {
  spaces,
  panes,
  focused,
  run,
  theme,
  window,
  shared,
  setShared,
  layout,
  nextCommand,
  exec,
  watchFolder,
  openOverlay,
  props,
} from "herdr";

import type { SpaceInfo } from "herdr";

// The clean layout (props `variant: "clean"`) keeps its own panel memory, so it starts closed.
const isClean = () => props()?.variant === "clean";
// The window's width, which the clean header publishes; the toolbar can't measure what is beside it.
const WINDOW_WIDTH = "frantss.clean.windowWidth";
// When someone last showed or hid the clean rail themselves (the key, the header chip, a menu).
const RAIL_USER_CHOICE = "frantss.clean.railUserChoice";
// When the toolbar hid the clean rail for room, or null: only then does it show the rail again.
const RAIL_AUTO_HIDDEN = "frantss.clean.railAutoHidden";
// An 80-column terminal card (Geist Mono 13 with its padding and edge), and the work area's
// padding, gap and divider around it.
const TERMINAL_CARD = 659;
const WORK_SPACE = 36;
const RAIL_WIDTH = 260;
const PANEL_WIDTH = 300;
const SPECIALISTS: Record<string, string> = {
  "agent-graph": "Agents",
  "git-history": "History",
  github: "GitHub",
};
const width = (node: LayoutNode | null, fallback: number) => node?.size?.px || fallback;

// Git's lock files come and go with every git command; counting on them alone never ends.
const meaningful = (paths: string[]) =>
  paths.some((path) => !/\/\.git\/.*\.lock$|\/node_modules\//.test(path));

// The welcome screen picks Files and Changes; custom panels stay available.
const enabledPanels = () => [
  ...((shared("workspace.panels") as string[] | null) ?? ["files", "changes"]),
  "agent-graph",
  "git-history",
  "github",
];

export default class Toolbar extends View {
  declare panels: Record<string, string | null>;
  declare space: string;
  declare pending: { want: string | null; until: number } | null;
  // The Changes button's count: the changed files where the Changes panel looks (null: not a repository).
  declare changeCount: number | null;
  declare countedPlace: string | null;
  declare counting: boolean;
  declare watchedRoot: string | null;
  // Each local place's work tree, asked of git once (null: none). `whole`: its git folder is inside
  // it, so the watcher also sees commits and staging.
  declare trees: Map<string, { root: string; whole: boolean } | null>;
  // Whether rail, inspector and terminal fitted at the last look; a change into not fitting hides
  // the clean rail. `railPending`: until then a hide or show is still landing.
  declare fitted: boolean | undefined;
  declare railPending: number;
  init(_props: unknown, cx: AsyncContext) {
    this.changeCount = null;
    this.trees = new Map();
    // The watcher counts a whole local work tree when it changes; other places are counted on a timer.
    cx.timer.every(10000, (cx) => {
      if (enabledPanels().includes("changes") && !this.watchesFollowedPlace())
        this.countChanges(cx);
    });
    // "rename" (F2 in this layout, keys.json): rename the current tab; "rename-space" (shift-F2): its
    // space. The clean layout adds "toggle-rail" and "workspaces" (its picker).
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "toggle-rail") {
          setShared(RAIL_USER_CHOICE, Date.now());
          run("layout.toggle", { id: "clean-rail" });
        }
        if (command === "workspaces") openCleanPicker();
        const space = spaces().find((s) => s.active),
          tab = space?.tabs.find((c) => c.active);
        if (command === "rename" && tab)
          rename(
            "tab",
            tab.id,
            tabName(
              tab,
              panes().filter((pane) => pane.tab === tab.id),
              space,
            ),
          );
        if (command === "rename-space" && space) rename("space", space.id, spaceName(space));
        if (command === "close-tab" && tab) {
          const focus = focused(),
            tabPanes = panes().filter((pane) => pane.tab === tab.id);
          const pane = focus?.tab === tab.id && tabPanes.find((pane) => pane.pane === focus.pane);
          if (pane && tabPanes.length > 1) run("pane.close", { pane: pane.pane });
          else closeTab(tab.id, tabName(tab, tabPanes, space));
        }
      }
    });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it. The clean layout keeps its
  // own memory ("panels.clean") and applies it from the first space too, so it starts closed.
  syncPanel(space: SpaceInfo, panel: LayoutNode, enabled: string[], clean = false) {
    if (!space || !panel) return;
    const storage = clean ? "panels.clean" : "panels";
    this.panels ??= JSON.parse(localStorage.getItem(storage) ?? "{}");
    const now = panel.hidden ? null : (panel.active ?? null);
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id;
      this.pending = null;
      if (clean || !(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null,
          want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) {
            run("layout.select", { stack: "panel", child: want });
            run("layout.show", { id: "panel" });
          } else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem(storage, JSON.stringify(this.panels));
  }

  // The clean layout hides its rail when rail, open inspector and an 80-column terminal stop
  // fitting, keeping the inspector, and shows it again once they fit, only if it hid it. A choice
  // someone made after that (the key, the header chip, a menu) wins and ends the toolbar's claim.
  fitRail(panel: LayoutNode | null, rail: LayoutNode | null) {
    const windowWidth = Number(shared(WINDOW_WIDTH)) || 0;
    if (!rail || !windowWidth || Date.now() < (this.railPending ?? 0)) return;
    const panelOpen = Boolean(panel && !panel.hidden);
    const fits =
      windowWidth >=
      width(rail, RAIL_WIDTH) +
        (panelOpen ? width(panel, PANEL_WIDTH) : 0) +
        TERMINAL_CARD +
        WORK_SPACE;
    const fitted = this.fitted;
    this.fitted = fits;
    const autoHidden = Number(shared(RAIL_AUTO_HIDDEN)) || 0;
    const choice = Number(shared(RAIL_USER_CHOICE)) || 0;
    const apply = (command: "layout.show" | "layout.hide") => {
      this.railPending = Date.now() + 1000;
      run(command, { id: "clean-rail" });
    };
    if (autoHidden) {
      if (choice > autoHidden || !rail.hidden) setShared(RAIL_AUTO_HIDDEN, null);
      else if (fits) {
        setShared(RAIL_AUTO_HIDDEN, null);
        apply("layout.show");
      }
      return;
    }
    if (!fits && fitted !== false && !rail.hidden) {
      setShared(RAIL_AUTO_HIDDEN, Date.now());
      apply("layout.hide");
    }
  }

  countChanges(cx: Context) {
    if (this.counting) return;
    const place = followedPlace(),
      placeKey = JSON.stringify(place);
    this.countedPlace = placeKey;
    if (!place.cwd) {
      this.changeCount = null;
      return;
    }
    this.counting = true;
    cx.spawn(async (cx) => {
      try {
        const git = (args: string[]) => exec("git", args, { cwd: place.cwd, on: place.on });
        // Only a local place is watched, so only its work tree is asked for.
        const known = place.on || this.trees.has(placeKey);
        const [top, status] = await Promise.all([
          known ? null : git(["rev-parse", "--show-toplevel", "--absolute-git-dir"]),
          git([
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
          ]),
        ]);
        if (top) {
          const [root, gitDir] = top.stdout.trim().split("\n");
          this.trees.set(
            placeKey,
            top.code === 0 ? { root, whole: gitDir.startsWith(`${root}/`) } : null,
          );
        }
        if (JSON.stringify(followedPlace()) !== placeKey) return;
        const count = status.code === 0 ? status.stdout.split("\0").filter(Boolean).length : null;
        if (count !== this.changeCount) {
          this.changeCount = count;
          cx.notify();
        }
        const tree = this.trees.get(placeKey);
        if (tree) this.watch(tree.root, cx);
      } catch {
        // The count stays as it was; the next refresh tries again.
      } finally {
        this.counting = false;
        // The place changed while git ran: count the one now followed.
        if (JSON.stringify(followedPlace()) !== placeKey) this.countChanges(cx);
      }
    });
  }

  watchesFollowedPlace() {
    const tree = this.trees.get(JSON.stringify(followedPlace()));
    return Boolean(tree?.whole) && this.watchedRoot === tree.root;
  }

  watch(root: string, cx: Context) {
    if (this.watchedRoot === root) return;
    this.watchedRoot = root;
    cx.spawn(async (cx) => {
      try {
        while (this.watchedRoot === root) {
          if (!meaningful(await watchFolder(root))) continue;
          // One count for a burst of saves.
          await cx.sleep(300);
          if (this.watchedRoot === root) this.countChanges(cx);
        }
      } catch {
        if (this.watchedRoot === root) this.watchedRoot = null;
      }
    });
  }

  // The clean header's tools: Files and Changes open the inspector directly; Panels (named for the
  // open specialist panel, with GitHub's count) opens the menu of the others and Open beside pane.
  cleanBar(
    t: Record<string, `#${string}`>,
    panel: LayoutNode | null,
    enabled: string[],
    windowButton: (
      id: string,
      label: Element | string,
      tooltip: string,
      action: () => unknown,
    ) => Element,
  ) {
    const open = panel && !panel.hidden ? (panel.active ?? null) : null;
    const github = (shared("github-inbox-count") as number | null) ?? 0;
    const count = (value: number) =>
      div()
        .h(16)
        .min_w(16)
        .px(4)
        .flex()
        .items_center()
        .justify_center()
        .rounded(8)
        .bg(t.hover)
        .text_size(10)
        .text_color(t.muted)
        .child(String(value));
    const tool = (
      id: string,
      label: string,
      icon: string,
      on: boolean,
      action: () => unknown,
      extra: Element[] = [],
      accessible = label,
    ) =>
      sharedButton(
        `panel-${id}`,
        h_flex()
          .gap(6)
          .items_center()
          .child(
            svg(icon)
              .size(14)
              .text_color(on ? t.accent : t.muted),
          )
          .child(label)
          .children(extra),
        action,
        { variant: "quiet", size: "compact" },
      )
        .h(28)
        .text_color(on ? t.foreground : t.muted)
        .when(on, (e) => e.bg(t.selected))
        .accessibility_label(on ? `${accessible}, open` : accessible);
    const toggle = (id: PanelId) => () => {
      if (open === id) run("layout.hide", { id: "panel" });
      else {
        run("layout.select", { stack: "panel", child: id });
        run("layout.show", { id: "panel" });
      }
    };
    const specialist = SPECIALISTS[open] ?? null;
    return h_flex()
      .size_full()
      .min_w(0)
      .pr(10)
      .gap(4)
      .items_center()
      .justify_end()
      .when(enabled.includes("files"), (el) =>
        el.child(tool("files", "Files", "mods/files/file.svg", open === "files", toggle("files"))),
      )
      .when(enabled.includes("changes"), (el) =>
        el.child(
          tool(
            "changes",
            "Changes",
            "mods/changes/changes.svg",
            open === "changes",
            toggle("changes"),
            this.changeCount ? [count(this.changeCount)] : [],
            this.changeCount ? `Changes, ${this.changeCount} changed files` : "Changes",
          ),
        ),
      )
      .child(
        tool(
          "panels",
          specialist ?? "Panels",
          "mods/workspace-chrome/panel-right.svg",
          Boolean(specialist),
          () =>
            openOverlay({
              mod: "frantss-menu",
              kind: "popup",
              width: 260,
              height: 440,
              props: {
                variant: "clean",
                tab: "clean-panels",
                target: {
                  active: open,
                  enabled,
                  counts: { changes: this.changeCount ?? 0, github },
                },
              },
            }),
          [
            ...(github > 0 ? [count(github)] : []),
            svg("mods/frantss-files/chevron-down.svg").size(10).text_color(t.dim),
          ],
          `${specialist ?? "Panels"} menu${github > 0 ? `, ${github} GitHub actions` : ""}`,
        ),
      )
      .when(window()?.buttons, (el) =>
        el
          .child(windowButton("minimize", "−", "Minimize", () => run("window.minimize")).ml(3))
          .child(windowButton("maximize", "□", "Maximize", () => run("window.maximize")))
          .child(
            windowButton("close-window", svg("mods/pane/close.svg").size(13), "Close window", () =>
              run("window.close"),
            ),
          ),
      );
  }

  render(cx: Context) {
    const t = theme() as Record<string, `#${string}`>;
    const space = spaces().find((p) => p.active);
    const stop = (_e: ClickEvent | MouseButtonEvent, cx: Context) => cx.stop_propagation();
    const button = (
      id: string,
      label: Element | string,
      tooltip: string,
      action: (cx: Context) => unknown,
    ) => sharedButton(id, label, action, { variant: "quiet", square: true, tooltip });
    const tree = layout() as LayoutNode;
    const panel = findNode(tree, "panel");
    const enabled = enabledPanels();
    const clean = isClean();
    this.syncPanel(space, panel, enabled, clean);
    // Uncounted while the button is off, so turning it on counts again.
    if (!enabled.includes("changes")) this.countedPlace = null;
    else if (JSON.stringify(followedPlace()) !== this.countedPlace) this.countChanges(cx);
    if (clean) {
      this.fitRail(panel, findNode(tree, "clean-rail"));
      return this.cleanBar(t, panel, enabled, button);
    }
    const panelButton = (id: PanelId, label: string, icon: string, count = 0) => {
      const on = panel && !panel.hidden && panel.active === id;
      return (
        h_flex()
          .id(`panel-${id}`)
          .h_full()
          .px(8)
          .gap(6)
          .flex_none()
          .items_center()
          .text_size(12)
          .cursor_pointer()
          .text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .tooltip(`⌥-click opens ${label} beside the pane`)
          .on_click((event: ClickEvent) => {
            if (event.modifiers.alt)
              run("pane.split", { direction: "right", mod: PANEL_MODS[id], props: { pane: true } });
            else if (on) run("layout.hide", { id: "panel" });
            else {
              run("layout.select", { stack: "panel", child: id });
              run("layout.show", { id: "panel" });
            }
          })
          // Herdr draws its bundled fonts at one weight, so the open panel's icon takes the accent instead.
          .child(
            svg(icon)
              .size(14)
              .when(on, (el) => el.text_color(t.accent)),
          )
          .child(label)
          .when(count > 0, (el) =>
            el.child(
              div()
                .h(14)
                .min_w(14)
                .px(3)
                .flex()
                .items_center()
                .justify_center()
                .rounded(3)
                .text_size(9)
                .bg(t.accent)
                .text_color(t.accent_foreground)
                .child(String(count)),
            ),
          )
      );
    };
    // No fill: the layout's dot texture shows through, as behind the rail. Empty space drags the window.
    return h_flex()
      .size_full()
      .min_w(0)
      .pr(10)
      .items_center()
      .justify_end()
      .when(enabled.includes("files"), (el) =>
        el.child(panelButton("files", "Files", "mods/files/file.svg")),
      )
      .when(enabled.includes("changes"), (el) =>
        el.child(
          panelButton("changes", "Changes", "mods/changes/changes.svg", this.changeCount ?? 0),
        ),
      )
      .child(panelButton("agent-graph", "Agents", "mods/agent-graph/graph.svg"))
      .child(panelButton("git-history", "History", "mods/git-history/history.svg"))
      .child(
        panelButton(
          "github",
          "GitHub",
          "mods/github/github.svg",
          // The GitHub mod publishes it.
          (shared("github-inbox-count") as number | null) ?? 0,
        ),
      )
      .when(window()?.buttons, (el) =>
        el
          .child(button("minimize", "−", "Minimize", () => run("window.minimize")).ml(3))
          .child(button("maximize", "□", "Maximize", () => run("window.maximize")))
          .child(
            button("close-window", svg("mods/pane/close.svg").size(13), "Close window", () =>
              run("window.close"),
            ),
          ),
      );
  }
}
