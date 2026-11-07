// Layout settings (jm1Qp): the Bench's own dialog over the dimmed window, opened from the rail's
// gear. Its title bar has Close (Esc, or a click on the dimmed window, closes it too); on the left
// are the sections (Workspaces, Agents, Appearance), and beside them the selected section's page,
// which its own module draws. The selected section is shared state (store.ts settingsView), so
// the dialog opens where it was left.
import type { AsyncContext, Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, setShared, shared } from "herdr";
import { AgentsSettings } from "./settings-agents.ts";
import { AppearanceSettings } from "./settings-appearance.ts";
import { WorkspacesSettings } from "./settings-workspaces.ts";
import {
  isSettingsTab,
  SETTINGS_TABS,
  settingsView,
  updateSettings,
  type SettingsTab,
} from "./store.ts";
import { colors, control, icon, RADIUS } from "./ui.ts";

// A section's page. It makes its focus handles and input states in its constructor (never during
// render), may close the dialog with `closeDialog`, and releases what it holds in `release` when
// the dialog closes.
interface SettingsPage {
  render(cx: Context): Element;
  release?(): void;
}
type SettingsPageClass = new (cx: AsyncContext, closeDialog: () => void) => SettingsPage;

const SECTIONS: Record<SettingsTab, { label: string; icon: string; page: SettingsPageClass }> = {
  workspaces: { label: "Workspaces", icon: "layers", page: WorkspacesSettings },
  agents: { label: "Agents", icon: "bot", page: AgentsSettings },
  appearance: { label: "Appearance", icon: "palette", page: AppearanceSettings },
};

// The overlay covers the whole window and draws its own dimming (Herdr does not dim a frameless
// dialog), with the 1040×640 dialog centered in it: its top at 130 in a 900px window.
const WIDTH = 1040;
const HEIGHT = 640;
const SCRIM = "#000000b3";
// The open dialog's overlay id, so a second `settings` replaces it instead of stacking another.
const OPEN = "frantss-bench.settingsOverlay";

// Opens the dialog, on `tab` when given, else on the section shown last. One already open (its id
// recorded) is closed first, so there is never more than one.
export function openSettings(tab?: SettingsTab) {
  if (tab) updateSettings({ tab });
  const open = shared(OPEN) as string | null;
  if (open) closeOverlay(open);
  const overlay = openOverlay({
    mod: "frantss-bench",
    kind: "dialog",
    frame: "none",
    width: 1,
    height: 1,
    props: { role: "settings" },
  });
  setShared(OPEN, overlay);
}

export class SettingsDialog {
  handle: FocusHandle;
  pages: Record<SettingsTab, SettingsPage>;

  constructor(cx: AsyncContext) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    const closeDialog = () => closeOverlay(props().overlay);
    this.pages = Object.fromEntries(
      SETTINGS_TABS.map((tab) => [tab, new SECTIONS[tab].page(cx, closeDialog)]),
    ) as Record<SettingsTab, SettingsPage>;
  }

  // `settings-close`, `settings-tab:<workspaces|agents|appearance>` to show a section, and
  // `settings-subtab:<overview|worktrees|appearance>` to show a Workspaces detail tab.
  command(command: string, cx: Context) {
    if (command === "focus") this.handle.focus();
    else if (command === "settings-close") closeOverlay(props().overlay);
    else if (command.startsWith("settings-tab:")) {
      const tab = command.slice("settings-tab:".length);
      if (isSettingsTab(tab)) updateSettings({ tab });
    } else if (command.startsWith("settings-subtab:")) {
      if (settingsView().tab !== "workspaces") updateSettings({ tab: "workspaces" });
      (this.pages.workspaces as WorkspacesSettings).subtab(
        command.slice("settings-subtab:".length),
        cx,
      );
    }
  }

  close() {
    for (const page of Object.values(this.pages)) page.release?.();
    this.handle.release();
    if (shared(OPEN) === props()?.overlay) setShared(OPEN, null);
  }

  section(tab: SettingsTab, selected: boolean, index: number): Element {
    const t = colors(),
      { label, icon: name } = SECTIONS[tab];
    return (
      control(
        `bench-settings-${tab}`,
        h_flex()
          .gap(10)
          .items_center()
          .child(icon(name, 15, selected ? t.foreground : t.muted))
          .child(
            div()
              .text_size(13)
              .text_color(selected ? t.foreground : t.muted)
              .child(label),
          ),
        () => updateSettings({ tab }),
        { label },
      )
        .w_full()
        .h(32)
        .px(10)
        // A button centers its content; the sections' icons and labels line up on the left.
        .justify_start()
        .rounded(RADIUS.row)
        .when(selected, (el) => el.bg(t.selected))
        .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
        .role("tab")
        .selected(selected)
        .set_position(index + 1, SETTINGS_TABS.length)
    );
  }

  render(cx: Context): Element {
    const t = colors(),
      { tab } = settingsView();
    // The design's inner dividers are the hover gray, lighter than the dialog's own edge.
    const dialog = v_flex()
      .id("bench-settings")
      .track_focus(this.handle)
      .w(WIDTH)
      .h(HEIGHT)
      .max_w_full()
      .max_h_full()
      .flex_none()
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .rounded(RADIUS.card)
      .overflow_hidden()
      .text_color(t.foreground)
      .role("dialog")
      .accessibility_label("Layout settings")
      // A click inside stays in the dialog; one on the dimmed window around it closes it.
      .on_click((_e, cx) => cx.stop_propagation())
      .child(
        h_flex()
          .h(52)
          .flex_none()
          .pl(20)
          .pr(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.hover)
          .child(div().text_size(15).child("Layout settings"))
          .child(div().text_size(13).text_color(t.dim).child("Bench"))
          .child(div().flex_1())
          .child(
            control(
              "bench-settings-close",
              icon("x", 14, t.muted),
              () => closeOverlay(props().overlay),
              { label: "Close layout settings", tooltip: "Close" },
            )
              .size(28)
              .justify_center()
              .rounded(RADIUS.row)
              .hover((s) => s.bg(t.hover)),
          ),
      )
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .child(
            v_flex()
              .w(180)
              .h_full()
              .flex_none()
              .p(10)
              .gap(2)
              .border_r(1)
              .border_color(t.hover)
              .role("tab_list")
              .accessibility_label("Settings sections")
              .children(
                SETTINGS_TABS.map((each, index) => this.section(each, each === tab, index)),
              ),
          )
          .child(
            div()
              .id("bench-settings-page")
              .flex_1()
              .min_w(0)
              .h_full()
              .role("tab_panel")
              .accessibility_label(SECTIONS[tab].label)
              .child(this.pages[tab].render(cx)),
          ),
      );
    return div()
      .id("bench-settings-scrim")
      .size_full()
      .flex()
      .items_center()
      .justify_center()
      .bg(SCRIM)
      .on_click(() => closeOverlay(props().overlay))
      .child(dialog);
  }
}
