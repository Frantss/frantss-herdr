// The rail on the window's left edge: the decision stack (decisions.ts) with a divider under it
// while it shows anything, a tile per project (its initials on its color, the shown one ringed in
// the accent), Add project, which opens the workspace manager's Add page, and at the bottom the
// settings gear. The project list scrolls on its own, so Add stays in reach however many projects
// there are. The rail also takes the commands that open the Bench's dialogs and panel: `settings`
// (or `settings:<tab>`), `waiting`, `decision:<agent terminal address>`, and the worktree-removal
// dialog's confirmed `remove-worktrees:<payload>` (only the rail takes it, so it runs once).
import type { Context, Element } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { window } from "herdr";
import { workspaceColor } from "./clean-colors.ts";
import { openCleanManager, workspacePresentation } from "./clean-workspaces.ts";
import { DecisionStack, openDecision, openWaiting } from "./decisions.ts";
import { openSettings } from "./settings.ts";
import {
  activeSpace,
  Commons,
  machineUnavailable,
  openProject,
  projectList,
  type Project,
} from "./shell.ts";
import { isSettingsTab } from "./store.ts";
import { colors, control, icon } from "./ui.ts";
import { REMOVE_COMMAND, removeConfirmedWorktrees } from "./workspace-removal.ts";

export class Projects {
  commons = new Commons();
  decisions = new DecisionStack();

  command(command: string) {
    if (command === "settings") openSettings();
    else if (command.startsWith("settings:")) {
      const tab = command.slice("settings:".length);
      if (isSettingsTab(tab)) openSettings(tab);
    } else if (command === "waiting") openWaiting();
    else if (command.startsWith("decision:")) openDecision(command.slice("decision:".length));
    else if (command.startsWith(REMOVE_COMMAND))
      void removeConfirmedWorktrees(command.slice(REMOVE_COMMAND.length));
  }

  // The design's Rail/Project: a 44px tile with 10px corners around the 34px initials. Selected is
  // the accent ring; a keyboard focus is a light ring, so it reads apart from selected.
  tile(project: Project, selected: boolean, index: number, count: number): Element {
    const t = colors(),
      look = workspacePresentation(project.workspace),
      tint = workspaceColor(project.workspace),
      state = machineUnavailable(project.machine) ? "unavailable" : null;
    return control(
      `bench-project-${project.key}`,
      h_flex()
        .size(34)
        .rounded(4)
        .items_center()
        .justify_center()
        .bg(tint.bg)
        .text_size(20)
        .text_color(tint.fg)
        .child(look.initials || "?"),
      () => openProject(project),
      {
        label: [look.name, project.machine && `on ${project.machine}`, state, selected && "shown"]
          .filter(Boolean)
          .join(", "),
        tooltip: [look.name, project.machine, state].filter(Boolean).join(" · "),
      },
    )
      .size(44)
      .flex_none()
      .justify_center()
      .rounded(10)
      .border_2()
      .border_color(selected ? t.accent : "#00000000")
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .focus((el) => el.border_color(t.foreground))
      .role("tab")
      .selected(selected)
      .set_position(index + 1, count);
  }

  render(cx: Context): Element {
    const t = colors(),
      active = activeSpace()?.id,
      list = projectList((space) => this.commons.of(space, cx));
    this.commons.prune();
    const mac = window()?.platform === "macos",
      decisions = this.decisions.render(cx);
    return (
      v_flex()
        .id("bench-projects")
        .size_full()
        .py(16)
        .gap(14)
        .items_center()
        .border_r(1)
        .border_color(t.border)
        .text_color(t.foreground)
        // Room for the macOS window buttons (12px), the design's 14px gap and its 8px spacer.
        .when(mac, (el) => el.child(div().h(34).w(1).flex_none()))
        .when(Boolean(decisions), (el) =>
          el.child(decisions).child(div().w(28).h(1).flex_none().bg(t.input)),
        )
        .child(
          v_flex()
            .id("bench-project-list")
            .gap(14)
            .min_h(0)
            .flex_shrink(1)
            .overflow_y_scroll()
            .items_center()
            .role("tab_list")
            .accessibility_label("Projects")
            .children(
              list.map((project, index) =>
                this.tile(project, project.spaceIds.includes(active), index, list.length),
              ),
            ),
        )
        .child(
          control(
            "bench-add-project",
            icon("plus", 16, t.muted),
            () => openCleanManager({ page: "add" }),
            { label: "Add project", tooltip: "Add project" },
          )
            .size(44)
            .flex_none()
            .justify_center()
            .rounded(10)
            .hover((s) => s.bg(t.hover)),
        )
        .child(div().flex_1())
        .child(
          control("bench-settings", icon("settings", 16, t.muted), () => openSettings(), {
            label: "Layout settings",
            tooltip: "Layout settings",
          })
            .size(44)
            .flex_none()
            .justify_center()
            .rounded(10)
            .hover((s) => s.bg(t.hover)),
        )
    );
  }
}
