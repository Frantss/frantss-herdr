// The shown worktree's agent and terminal tabs: its agents on their program's tile with their
// status, a divider, its other terminals, and + to start an agent or a terminal. An agent tab
// shows its Chat and Files; a terminal tab shows that terminal full size. With no agents, "No
// agents here" offers Start an agent.
import type { Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import type { AgentInfo, PaneInfo } from "herdr";
import { openOverlay } from "herdr";
import { STATUS_PHRASES } from "./agents.ts";
import {
  activeWorktree,
  agentName,
  selectAgent,
  selectNewAgent,
  selectTerminal,
  terminalName,
  type Worktree,
} from "./shell.ts";
import {
  colors,
  control,
  glyph,
  GLYPHS,
  harnessTile,
  icon,
  identityColor,
  keyButton,
  NERD,
  stateIcon,
} from "./ui.ts";

export class Tabs {
  handle: FocusHandle;

  constructor(cx: Context) {
    this.handle = cx.focus_handle();
  }

  close() {
    this.handle.release();
  }

  command(command: string) {
    if (command === "focus") this.handle.focus();
  }

  // The design's tab: 32px, 12px sides, the selected one on the selected wash with an accent edge.
  // Focus turns the edge accent, or text-bright on the selected tab, whose edge is already accent.
  frame(element: Element, selected: boolean, drawer = false) {
    const t = colors();
    return element
      .h(32)
      .px(12)
      .flex_none()
      .rounded(6)
      .role("tab")
      .selected(selected)
      .when(selected, (el) => el.bg(t.selected).border_color(t.accent))
      .when(!selected && drawer, (el) => el.bg(t.hover))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .focus((el) => el.border_color(selected ? t.foreground : t.accent));
  }

  agentTab(wt: Worktree, agent: AgentInfo): Element {
    const t = colors(),
      name = agentName(wt, agent),
      selected = wt.tab?.kind === "agent" && wt.agent?.address === agent.address,
      status = stateIcon(agent.status);
    return this.frame(
      control(
        `bench-tab-${agent.address}`,
        h_flex()
          .gap(8)
          .items_center()
          .child(harnessTile(agent.program, 20, identityColor(name)))
          .child(div().text_size(15).text_color(t.foreground).child(name))
          .when(Boolean(status), (el) => el.child(status)),
        () => selectAgent(wt, agent.address),
        {
          label: `${name}, ${STATUS_PHRASES[agent.status]}${selected ? ", selected" : ""}`,
          tooltip: agent.title || name,
        },
      ),
      selected,
    );
  }

  terminalTab(wt: Worktree, pane: PaneInfo, drawerShown: string | null): Element {
    const t = colors(),
      name = terminalName(pane),
      selected = wt.terminal?.terminal === pane.terminal,
      inDrawer = !wt.full && wt.view.drawer && drawerShown === pane.terminal;
    return this.frame(
      control(
        `bench-tab-${pane.terminal}`,
        h_flex()
          .gap(8)
          .items_center()
          .child(glyph(GLYPHS.run, 14, t.muted))
          .child(
            div()
              .font_family(NERD)
              .text_size(13)
              .text_color(t.foreground)
              .max_w(200)
              .truncate()
              .child(name),
          ),
        () => selectTerminal(wt, pane),
        {
          label: `Terminal ${name}${selected ? ", shown" : ""}. Show it full size`,
          tooltip: pane.cwd ? `${name} · ${pane.cwd}` : name,
        },
      ),
      selected,
      inDrawer,
    );
  }

  render(_cx: Context): Element {
    const t = colors(),
      wt = activeWorktree();
    const row = h_flex()
      .id("bench-tabs")
      .track_focus(this.handle)
      .size_full()
      .px(12)
      .gap(4)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .text_color(t.foreground);
    if (!wt)
      return row.child(div().px(6).text_size(14).text_color(t.muted).child("No worktree open"));
    const drawerShown = wt.view.drawer ? wt.view.drawerTerminal : null,
      creating = wt.tab?.kind === "new";
    const lead: Element[] = [];
    if (creating)
      lead.push(
        this.frame(
          control(
            "bench-tab-new",
            h_flex()
              .gap(8)
              .items_center()
              .child(icon("plus", 14, t.foreground))
              .child(div().text_size(15).child("New agent")),
            () => selectNewAgent(wt),
            { label: "New agent, selected" },
          ),
          true,
        ),
      );
    if (!wt.agents.length && !creating)
      lead.push(
        h_flex()
          .h(36)
          .px(6)
          .gap(10)
          .flex_none()
          .items_center()
          .child(div().text_size(14).text_color(t.muted).child("No agents here"))
          .child(
            keyButton("bench-start-agent", "Start an agent", () => selectNewAgent(wt), {
              key: "A",
              label: "Start an agent in this worktree",
            }),
          ),
      );
    return row
      .child(
        h_flex()
          .id("bench-tab-strip")
          .min_w(0)
          .flex_shrink(1)
          .gap(4)
          .items_center()
          .overflow_x_scroll()
          .role("tab_list")
          .accessibility_label("Agents and terminals")
          .children(lead)
          .children(wt.agents.map((agent) => this.agentTab(wt, agent)))
          // The design's divider closes the agent section in every state (JYdZ7, QZSvB), then its
          // 4px gap frame, then the worktree's terminals; New agent alone keeps 6px more before it.
          .when(creating && !wt.agents.length, (el) => el.child(div().w(6).flex_none()))
          .child(div().w(1).h(20).flex_none().bg(t.input))
          .child(div().w(4).h(1).flex_none())
          .children(wt.terminals.map((pane) => this.terminalTab(wt, pane, drawerShown))),
      )
      .child(div().flex_1().min_w(0))
      .child(
        control(
          "bench-add-to-worktree",
          icon("plus", 16, t.muted),
          () =>
            openOverlay({
              mod: "frantss-bench",
              kind: "popup",
              width: 220,
              height: 96,
              at: "pointer",
              props: { role: "add", space: wt.space.id },
            }),
          { label: "Add an agent or terminal to this worktree", tooltip: "New agent or terminal" },
        )
          .size(30)
          .justify_center()
          .rounded(6)
          .hover((s) => s.bg(t.hover)),
      );
  }
}
