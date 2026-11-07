// Two bars under the view. The terminal drawer's head, the top of its floating panel: the
// worktree's terminals and the selected agent's own terminal, + for a new terminal, and Close (the
// terminal itself is the layout's tab block below it). The decision band: what the selected agent
// waits on, with Keep and commit and Send back for its changes, or Answer in Chat for its question.
import type { Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import type { PaneInfo } from "herdr";
import { panes, terminals } from "herdr";
import { keepAndCommit } from "./chat.ts";
import { liveQuestion, reportOf } from "./conversation.ts";
import {
  activeSpace,
  activeWorktree,
  agentName,
  chooseDrawerTerminal,
  decisionFor,
  drawerPane,
  reply,
  terminalName,
  toggleDrawer,
  WorktreeData,
  type Decision,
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
import { newTerminal } from "./worktrees.ts";

export class Drawer {
  handle: FocusHandle;
  data = new WorktreeData();

  constructor(cx: Context) {
    this.handle = cx.focus_handle();
  }

  close() {
    this.handle.release();
  }

  command(command: string) {
    if (command === "focus") this.handle.focus();
  }

  tab(wt: Worktree, pane: PaneInfo, shown: boolean, agent: boolean): Element {
    const t = colors(),
      name = agent && wt.agent ? agentName(wt, wt.agent) : terminalName(pane);
    return control(
      `bench-drawer-${pane.terminal}`,
      h_flex()
        .gap(7)
        .items_center()
        .child(
          agent && wt.agent
            ? harnessTile(wt.agent.program, 20, identityColor(agentName(wt, wt.agent)))
            : glyph(GLYPHS.run, 14, shown ? t.foreground : t.muted),
        )
        .child(
          div()
            .font_family(NERD)
            .text_size(13)
            .text_color(shown ? t.foreground : t.muted)
            .max_w(180)
            .truncate()
            .child(name),
        ),
      () => chooseDrawerTerminal(wt, pane),
      { label: `${agent ? "Agent terminal" : "Terminal"} ${name}${shown ? ", shown" : ""}` },
    )
      .role("tab")
      .selected(shown)
      .h(30)
      .px(10)
      .flex_none()
      .rounded(6)
      .when(shown, (el) => el.bg(t.hover))
      .when(!shown, (el) => el.hover((s) => s.bg(t.hover)));
  }

  render(cx: Context): Element {
    const t = colors(),
      wt = activeWorktree(),
      place = this.data.locate(activeSpace(), cx);
    const head = h_flex()
      .id("bench-drawer")
      .track_focus(this.handle)
      .size_full()
      .px(10)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .text_color(t.foreground);
    if (!wt) return head;
    const shown = drawerPane(wt),
      agentPane = wt.agent ? panes().find((pane) => pane.terminal === wt.agent.address) : null;
    return head
      .child(
        h_flex()
          .id("bench-drawer-tabs")
          .min_w(0)
          .flex_shrink(1)
          .gap(6)
          .items_center()
          .overflow_x_scroll()
          .role("tab_list")
          .accessibility_label("Terminals in the drawer")
          .children(
            wt.terminals.map((pane) =>
              this.tab(wt, pane, pane.terminal === shown?.terminal, false),
            ),
          )
          .when(Boolean(agentPane), (el) =>
            el.child(this.tab(wt, agentPane, agentPane.terminal === shown?.terminal, true)),
          ),
      )
      .child(
        control(
          "bench-drawer-new",
          icon("plus", 15, t.muted),
          () => newTerminal(wt, place?.root ?? null),
          {
            label: "New terminal in this worktree",
            tooltip: "New terminal",
          },
        )
          .size(30)
          .justify_center()
          .rounded(6)
          .hover((s) => s.bg(t.hover)),
      )
      .child(div().flex_1().min_w(0))
      .child(
        keyButton("bench-drawer-close", "Close", () => toggleDrawer(wt, false), {
          key: "⌘J",
          label: "Close the terminal drawer (Command J)",
        }),
      );
  }
}

// A question reads as the agent reported it (Claude's own text, or any harness's message); a
// review asks to keep the agent's changes.
export function decisionText(wt: Worktree, decision: Decision) {
  const name = agentName(wt, decision.agent);
  if (decision.kind === "review")
    return `Keep ${name}'s ${decision.count === 1 ? "change" : `${decision.count} changes`}?`;
  const report = reportOf(terminals().find((each) => each.address === decision.agent.address));
  return (
    liveQuestion([], report, decision.agent.app)?.question ||
    report?.msg?.trim() ||
    `${name} is waiting for your answer`
  );
}

// The band takes the keyboard by Tab: Enter opens the waiting agent's Chat.
export class DecisionBand {
  handle: FocusHandle;
  data = new WorktreeData();

  constructor(cx: Context) {
    this.handle = cx.focus_handle();
  }

  close() {
    this.handle.release();
  }

  render(cx: Context): Element {
    const t = colors(),
      wt = activeWorktree();
    this.data.load(activeSpace(), cx);
    const decision = decisionFor(wt, this.data);
    const band = h_flex()
      .id("bench-decision")
      .size_full()
      .px(14)
      .gap(10)
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .text_color(t.foreground);
    if (!wt || !decision) return band;
    const review = decision.kind === "review",
      name = agentName(wt, decision.agent);
    return band
      .track_focus(this.handle)
      .accessibility_label(`${decisionText(wt, decision)} Enter opens ${name}'s Chat`)
      .on_key_down((event, cx) => {
        if (event.key !== "enter") return;
        cx.stop_propagation();
        reply(wt, "reply");
      })
      .child(stateIcon(decision.agent.status === "idle" ? "done" : decision.agent.status))
      .child(div().min_w(0).truncate().text_size(14).child(decisionText(wt, decision)))
      .child(div().flex_1().min_w(0))
      .when(review, (el) =>
        el
          .child(
            keyButton("bench-keep-commit", "Keep and commit", () => keepAndCommit(wt), {
              key: "Y",
              primary: true,
              height: 30,
              label: "Keep and commit: review the files and message first",
            }),
          )
          .child(
            keyButton("bench-send-back", "Send back", () => reply(wt, "send-back"), {
              key: "N",
              height: 30,
              label: `Send the changes back to ${name} with a note`,
            }),
          ),
      )
      .when(!review, (el) =>
        el.child(
          keyButton("bench-answer", "Answer in Chat", () => reply(wt, "reply"), {
            key: "Enter",
            primary: true,
            height: 30,
            label: `Answer ${name} in Chat`,
          }),
        ),
      );
  }
}
