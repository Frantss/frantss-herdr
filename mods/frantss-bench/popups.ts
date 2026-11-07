// The bench's Add popup: start a new agent or terminal in the worktree.
import type { Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, spaces } from "herdr";
import { selectNewAgent, worktreeOf, WorktreeData } from "./shell.ts";
import { colors, control, icon } from "./ui.ts";
import { newTerminal } from "./worktrees.ts";

export class AddMenu {
  handle: FocusHandle;
  data = new WorktreeData();

  constructor(cx: Context) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() {
    this.handle.release();
  }

  row(id: string, glyph: string, text: string, action: () => void) {
    const t = colors();
    return control(
      id,
      h_flex()
        .w_full()
        .gap(9)
        .items_center()
        .child(icon(glyph, 14, t.muted))
        .child(div().text_size(13).text_color(t.foreground).child(text)),
      () => {
        action();
        closeOverlay(props().overlay);
      },
      { label: text },
    )
      .w_full()
      .h(34)
      .px(10)
      .rounded(6)
      .hover((s) => s.bg(t.hover));
  }

  render(cx: Context): Element {
    const space = spaces().find((each) => each.id === props()?.space) ?? null,
      place = this.data.locate(space, cx);
    const wt = space ? worktreeOf(space) : null;
    return v_flex()
      .id("bench-add")
      .track_focus(this.handle)
      .size_full()
      .p(6)
      .gap(2)
      .role("menu")
      .accessibility_label("Add to this worktree")
      .when(Boolean(wt), (el) =>
        el
          .child(this.row("bench-add-agent", "bot", "New agent", () => selectNewAgent(wt)))
          .child(
            this.row("bench-add-terminal", "square-terminal", "New terminal", () =>
              newTerminal(wt, place?.root ?? null),
            ),
          ),
      );
  }
}
