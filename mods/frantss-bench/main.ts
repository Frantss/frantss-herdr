// The frantss-bench layout's mod. The layout places one copy per part, named by props.role:
// "projects" (the left strip), "worktrees" (the worktree tabs, always shown), "tabs" (the agent and
// terminal row), "subnav" (Chat and Files, or a full terminal's head), "view" (the selected
// subtab), "drawer" (the terminal drawer's head), "decision" (the decision band) and "gutter" (the
// window's bottom edge). Overlays: "add" and "waiting" (popups), "commit" and "settings"
// (dialogs). Key commands reach every shown copy; each part takes its own.
import type { AsyncContext, Context, Element, FocusHandle } from "gpui-kit";
import { View, div } from "gpui-kit";
import { nextCommand, props, run } from "herdr";
import { DecisionBand, Drawer } from "./bars.ts";
import { WaitingPanel } from "./decisions.ts";
import { AddMenu, CommitDialog } from "./popups.ts";
import { Projects } from "./projects.ts";
import { SettingsDialog } from "./settings.ts";
import { Subnav } from "./subnav.ts";
import { Tabs } from "./tabs.ts";
import { BenchView } from "./view.ts";
import { Worktrees } from "./worktrees.ts";

interface Part {
  render(cx: Context): Element;
  command?(command: string, cx: Context): void;
  close?(): void;
}

// The 8px edge under the project panel. pane.go can land on it (every copy of this mod is
// focusable), so it takes the keyboard and hands it on to the block above.
class Gutter implements Part {
  handle: FocusHandle;
  constructor(cx: Context) {
    this.handle = cx.focus_handle();
  }
  command(command: string) {
    if (command !== "focus") return;
    this.handle.focus();
    run("pane.go", { direction: "up" });
  }
  render(): Element {
    return div().id("bench-gutter").size_full().track_focus(this.handle);
  }
  close() {
    this.handle.release();
  }
}

const PARTS: Record<string, (cx: AsyncContext) => Part> = {
  projects: () => new Projects(),
  worktrees: (cx) => new Worktrees(cx),
  tabs: (cx) => new Tabs(cx),
  subnav: (cx) => new Subnav(cx),
  view: (cx) => new BenchView(cx),
  drawer: (cx) => new Drawer(cx),
  decision: () => new DecisionBand(),
  gutter: (cx) => new Gutter(cx),
  add: (cx) => new AddMenu(cx),
  commit: (cx) => new CommitDialog(cx),
  settings: (cx) => new SettingsDialog(cx),
  waiting: (cx) => new WaitingPanel(cx),
};

// A folder that wasn't a checkout, or a machine that didn't answer, is asked again this often.
const RETRY_MS = 10_000;

export default class Bench extends View {
  declare part: Part | null;

  init(_props: unknown, cx: AsyncContext) {
    this.part = PARTS[props()?.role]?.(cx) ?? null;
    if (!this.part) return;
    cx.timer.every(RETRY_MS, (cx) => cx.notify());
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        this.part?.command?.(command, cx);
        cx.notify();
      }
    });
  }

  render(cx: Context) {
    return this.part?.render(cx) ?? div();
  }

  async close() {
    this.part?.close?.();
    this.part = null;
  }
}
