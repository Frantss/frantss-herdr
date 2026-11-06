// The rail on the window's left edge: a tile per project (its initials on its color, the shown one
// ringed in the accent), and Add project, which opens the workspace manager's Add page. The list
// scrolls on its own, so Add stays in reach however many projects there are.
import type { Context, Element } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { window } from "herdr";
import { workspaceColor } from "./clean-colors.ts";
import { openCleanManager, workspacePresentation } from "./clean-workspaces.ts";
import {
  activeSpace,
  Commons,
  machineUnavailable,
  openProject,
  projectList,
  type Project,
} from "./shell.ts";
import { colors, control, icon } from "./ui.ts";

export class Projects {
  commons = new Commons();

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
    const mac = window()?.platform === "macos";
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
    );
  }
}
