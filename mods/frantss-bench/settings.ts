// Layout settings (jm1Qp): the Bench's own dialog over the dimmed window, opened from the rail's
// gear. Its title bar has Close (Esc closes it too); on the left are the sections (Workspaces,
// Agents, Appearance), and beside them the selected section's page, which its own module draws.
// The selected section is shared state (store.ts settingsView), so the dialog opens where it was
// left.
import type { AsyncContext, Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props } from "herdr";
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

// Opens the dialog, on `tab` when given, else on the section shown last.
export function openSettings(tab?: SettingsTab) {
  if (tab) updateSettings({ tab });
  openOverlay({
    mod: "frantss-bench",
    kind: "dialog",
    frame: "none",
    width: 1040,
    height: 640,
    props: { role: "settings" },
  });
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

  // `settings-close`, and `settings-tab:<workspaces|agents|appearance>` to show a section.
  command(command: string) {
    if (command === "focus") this.handle.focus();
    else if (command === "settings-close") closeOverlay(props().overlay);
    else if (command.startsWith("settings-tab:")) {
      const tab = command.slice("settings-tab:".length);
      if (isSettingsTab(tab)) updateSettings({ tab });
    }
  }

  close() {
    for (const page of Object.values(this.pages)) page.release?.();
    this.handle.release();
  }

  section(tab: SettingsTab, selected: boolean, index: number): Element {
    const t = colors(),
      { label, icon: name } = SECTIONS[tab];
    return control(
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
      .rounded(RADIUS.row)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .role("tab")
      .selected(selected)
      .set_position(index + 1, SETTINGS_TABS.length);
  }

  render(cx: Context): Element {
    const t = colors(),
      { tab } = settingsView();
    // The design's inner dividers are the hover gray, lighter than the dialog's own edge.
    return v_flex()
      .id("bench-settings")
      .track_focus(this.handle)
      .size_full()
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .rounded(RADIUS.card)
      .overflow_hidden()
      .text_color(t.foreground)
      .role("dialog")
      .accessibility_label("Layout settings")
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
  }
}
