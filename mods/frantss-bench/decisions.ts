// The decision queue (Flow 7): what waits on you in any project. The stack sits at the top of the
// rail (projects.ts draws a divider under it whenever it draws anything); the "Waiting on you"
// panel is a popup beside it; choosing a decision shows that agent's Chat. The stack and panel
// are not built yet: the stack draws nothing and the panel only its title.
import type { AsyncContext, Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { agents, closeOverlay, openOverlay, props, run, spaces } from "herdr";
import { selectAgent, worktreeOf } from "./shell.ts";
import { updateWorktree } from "./store.ts";
import { colors } from "./ui.ts";

// The rail's decision tiles, or null when it shows nothing (then the rail draws no divider).
export class DecisionStack {
  render(_cx: Context): Element | null {
    return null;
  }
}

// Shows the agent (by its full terminal address) in its own worktree, on its Chat. Nothing moves
// when the agent has ended.
export function openDecision(address: string) {
  const agent = agents().find((each) => each.address === address),
    space = agent && spaces().find((each) => each.id === agent.space);
  if (!space) return;
  selectAgent(worktreeOf(space), address);
  updateWorktree(space.id, () => ({ sub: "chat" }));
  if (!space.active) run("space.select", { id: space.id });
}

// Opens "Waiting on you" at the pointer.
export function openWaiting() {
  openOverlay({
    mod: "frantss-bench",
    kind: "popup",
    width: 360,
    height: 420,
    props: { role: "waiting" },
  });
}

export class WaitingPanel {
  handle: FocusHandle;

  constructor(cx: AsyncContext) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // `waiting-close` closes the panel.
  command(command: string) {
    if (command === "focus") this.handle.focus();
    else if (command === "waiting-close") closeOverlay(props().overlay);
  }

  close() {
    this.handle.release();
  }

  render(): Element {
    const t = colors();
    return v_flex()
      .id("bench-waiting")
      .track_focus(this.handle)
      .size_full()
      .p(16)
      .role("dialog")
      .accessibility_label("Waiting on you")
      .child(div().text_size(15).text_color(t.foreground).child("Waiting on you"));
  }
}
