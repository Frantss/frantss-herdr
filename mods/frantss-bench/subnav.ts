// Under the agent and terminal tabs: Chat (for an agent or a new one) and Files. While a terminal
// tab shows its terminal full size, this row is that terminal's head instead: Stop and Back.
import type { Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { hc, notify } from "herdr";
import { errorText } from "./code.ts";
import {
  activeWorktree,
  agentName,
  backAgent,
  leaveTerminal,
  selectSub,
  terminalName,
  type Worktree,
} from "./shell.ts";
import type { Sub } from "./store.ts";
import { colors, control, keyButton } from "./ui.ts";

const SUBS: { sub: Sub; label: string }[] = [
  { sub: "chat", label: "Chat" },
  { sub: "files", label: "Files" },
];

// Presses the terminal's stop key (Ctrl+C for most programs) through hc.
export async function stopTerminal(address: string, name: string) {
  try {
    const result = await hc(["interrupt", address]);
    if (result.code !== 0)
      throw new Error((result.stderr || result.stdout).trim() || "hc interrupt failed");
  } catch (error) {
    notify({ title: `Couldn't stop ${name}`, body: errorText(error), level: "error" });
  }
}

export class Subnav {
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

  // X and Esc work while this head (or one of its buttons) has the keyboard, never while the
  // terminal does: there they are the program's keys.
  terminalHead(wt: Worktree): Element {
    const t = colors(),
      pane = wt.terminal,
      name = terminalName(pane),
      back = backAgent(wt),
      backName = back ? agentName(wt, back) : null;
    return h_flex()
      .id("bench-terminal-head")
      .track_focus(this.handle)
      .tab_index(0)
      .on_key_down((event, cx) => {
        const held = event.modifiers;
        if (held.platform || held.control || held.alt || held.shift) return;
        if (event.key === "x") void stopTerminal(pane.terminal, name);
        else if (event.key === "escape") leaveTerminal(wt);
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .px(20)
      .gap(12)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_1().min_w(0))
      .child(
        keyButton("bench-stop", "Stop", () => void stopTerminal(pane.terminal, name), {
          key: "X",
          label: `Stop ${name}: press its stop key`,
          tooltip: "Presses the terminal's stop key (Ctrl+C); the terminal stays open",
        }),
      )
      .child(
        keyButton(
          "bench-back",
          backName ? `Back to ${backName}` : "Back",
          () => leaveTerminal(wt),
          {
            key: "Esc",
            label: backName ? `Back to ${backName}` : "Back to the worktree's files",
          },
        ),
      );
  }

  render(): Element {
    const t = colors(),
      wt = activeWorktree();
    if (wt?.full) return this.terminalHead(wt);
    const chat = wt && (wt.tab?.kind === "agent" || wt.tab?.kind === "new"),
      shown = SUBS.filter((entry) => entry.sub !== "chat" || chat);
    return h_flex()
      .id("bench-subnav")
      .track_focus(this.handle)
      .size_full()
      .px(10)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .role("tab_list")
      .accessibility_label("Views")
      .children(
        shown.map(({ sub, label }, index) => {
          const selected = wt?.sub === sub;
          return control(
            `bench-sub-${sub}`,
            div()
              .text_size(15)
              .text_color(selected ? t.foreground : t.muted)
              .child(label),
            () => wt && selectSub(wt, sub),
            { label: `${label}${selected ? ", shown" : ""}`, disabled: !wt },
          )
            .role("tab")
            .selected(selected)
            .set_position(index + 1, shown.length)
            .h_full()
            .px(12)
            .flex_none()
            .relative()
            .hover((s) => s.bg(t.hover))
            .child(
              div()
                .absolute()
                .left_0()
                .right_0()
                .bottom_0()
                .h(2)
                .when(selected, (el) => el.bg(t.accent)),
            );
        }),
      );
  }
}
