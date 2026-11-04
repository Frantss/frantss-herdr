// Drawing helpers and the Tab order for the Manage workspaces window.
import type { Color, Context, Element, FocusHandle } from "gpui-kit";
import { div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { home, machines, settings, theme, window } from "herdr";

export type Theme = Record<string, Color>;
export const colors = () => theme() as Theme;

const ICONS = "mods/workspace-chrome";
export const icon = (name: string, color: Color, size = 14) =>
  svg(`${ICONS}/${name}.svg`).size(size).flex_none().text_color(color);

export const localMachineName = () =>
  window()?.platform === "macos" ? "This Mac" : "This computer";
export const machineName = (machine: string | null) => machine ?? localMachineName();

export type MachineState = "local" | "connected" | "connecting" | "offline";
export function machineState(machine: string | null): MachineState {
  if (machine === null) return "local";
  const layout = machines().find((entry) => entry.name === machine)?.layout;
  return layout === "ready" ? "connected" : layout === "loading" ? "connecting" : "offline";
}

// Local paths under the home folder read as ~; a remote path stays as its machine reported it.
export const displayPath = (machine: string | null, path: string) => {
  if (machine !== null || !path) return path;
  const userHome = home();
  return path === userHome
    ? "~"
    : path.startsWith(`${userHome}/`)
      ? `~${path.slice(userHome.length)}`
      : path;
};

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export const ago = (since: number, now = Date.now()) => {
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
};

export const sectionLabel = (t: Theme, text: string) =>
  div().text_size(11).text_color(t.muted).child(text.toUpperCase());

// Paths and Git output in the terminal font, as the design shows them.
export const mono = (text: string) => {
  const family = settings().font_family as string | undefined;
  return div()
    .when(Boolean(family), (el) => el.font_family(family))
    .child(text);
};

// A quiet word with an icon, as the design's Saved / Shown / Detected tags.
export const tag = (t: Theme, text: string, iconName?: string, color: Color = t.muted) =>
  h_flex()
    .flex_none()
    .gap(4)
    .px(6)
    .h(20)
    .items_center()
    .rounded(3)
    .bg(t.surface)
    .text_size(11)
    .text_color(color)
    .when(Boolean(iconName), (el) => el.child(icon(iconName, color, 11)))
    .child(text);

export type NoticeKind = "info" | "ok" | "warning" | "error";
const NOTICE_ICON: Record<NoticeKind, string> = {
  info: "circle-check",
  ok: "circle-check",
  warning: "clock",
  error: "x",
};
const noticeColor = (t: Theme, kind: NoticeKind) =>
  kind === "ok" ? t.working : kind === "warning" ? t.done : kind === "error" ? t.blocked : t.muted;

// A boxed message. Errors announce as alerts, the rest as status.
export function notice(t: Theme, kind: NoticeKind, text: string, ...children: Element[]) {
  return v_flex()
    .role(kind === "error" ? "alert" : "status")
    .accessibility_label(text)
    .flex_none()
    .gap(8)
    .p(10)
    .rounded(4)
    .border_1()
    .border_color(t.border)
    .bg(t.surface)
    .child(
      h_flex()
        .gap(8)
        .items_start()
        .child(icon(NOTICE_ICON[kind], noticeColor(t, kind), 13))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12).child(text)),
    )
    .when(children.length > 0, (el) => el.child(h_flex().gap(8).flex_wrap().children(children)));
}

export function avatar(label: string, bg: Color, fg: Color, size = 20) {
  return div()
    .flex_none()
    .size(size)
    .rounded(size >= 32 ? 6 : 4)
    .bg(bg)
    .text_color(fg)
    .text_size(size >= 32 ? 15 : 11)
    .flex()
    .items_center()
    .justify_center()
    .child(label);
}

// One option of a segmented choice (machines). Selected options carry the accent edge and announce
// themselves as checked radio buttons.
export function segment(
  t: Theme,
  id: string,
  label: string,
  options: {
    selected: boolean;
    disabled?: boolean;
    iconName?: string;
    position: number;
    size: number;
  },
  choose: (cx: Context) => void,
) {
  const { selected, disabled = false, iconName, position, size } = options;
  return Button.new(id)
    .role("radio_button")
    .selected(selected)
    .set_position(position, size)
    .accessibility_label(label)
    .tab_stop(true)
    .h(26)
    .px(10)
    .gap(6)
    .flex()
    .flex_none()
    .items_center()
    .rounded(3)
    .border_1()
    .border_color(selected ? t.accent : "#00000000")
    .bg(selected ? t.selected : "#00000000")
    .text_size(12)
    .text_color(disabled ? t.dim : selected ? t.foreground : t.muted)
    .disabled(disabled)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
    .focus((el) => el.border_color(t.accent))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (disabled) return;
      choose(cx);
      cx.notify();
    })
    .when(Boolean(iconName), (el) => el.child(icon(iconName, disabled ? t.dim : t.muted, 12)))
    .child(label);
}

// A field's label above its control.
export const fieldLabel = (t: Theme, text: string) =>
  div().text_size(12).text_color(t.muted).child(text);

// The frame around an Input, with the accent edge while it has the keyboard.
export const inputFrame = (t: Theme, focused: boolean, invalid = false) =>
  h_flex()
    .h(30)
    .px(8)
    .gap(6)
    .items_center()
    .rounded(3)
    .border_1()
    .border_color(invalid ? t.blocked : focused ? t.accent : t.input)
    .bg(t.background);

// The Tab order inside the window: a window overlay doesn't hold the keyboard for its mod, so Tab
// and Shift+Tab cycle through the stops this render registered, in the order drawn. Handles can only
// be made outside render, so a stop drawn for the first time gets its handle on the next frame.
export class FocusOrder {
  handles = new Map<string, FocusHandle>();
  // Handles the view owns (the list, the preset grid): in the order, never made or released here.
  adopted = new Map<string, { handle: FocusHandle; holds: () => boolean }>();
  inputs = new Map<string, { focus: () => void }>();
  order: string[] = [];
  used = new Set<string>();
  focusedInput: string | null = null;
  // A stop to focus once it is drawn (a menu that just opened).
  pending: string | null = null;
  syncing = false;

  begin() {
    this.order = [];
    this.used.clear();
  }

  // The handle for a control drawn this render (undefined until the next frame).
  stop(id: string): FocusHandle | undefined {
    this.order.push(id);
    this.used.add(id);
    return this.handles.get(id);
  }

  // A handle the view owns. `holds` answers for a group, such as a grid whose arrows move focus.
  adopt(id: string, handle: FocusHandle, holds = () => handle.is_focused()) {
    this.order.push(id);
    this.adopted.set(id, { handle, holds });
  }

  // An InputState in the order: it focuses itself and reports focus through its events.
  input(id: string, state: { focus: () => void }) {
    this.order.push(id);
    this.inputs.set(id, state);
  }

  focused(): string | null {
    for (const id of this.order)
      if (this.adopted.get(id)?.holds() || this.handles.get(id)?.is_focused()) return id;
    return this.focusedInput && this.order.includes(this.focusedInput) ? this.focusedInput : null;
  }

  focus(id: string) {
    const input = this.inputs.get(id);
    if (input) input.focus();
    else (this.adopted.get(id)?.handle ?? this.handles.get(id))?.focus();
  }

  move(backwards: boolean) {
    if (!this.order.length) return;
    const at = this.order.indexOf(this.focused());
    const next =
      at < 0
        ? backwards
          ? this.order.length - 1
          : 0
        : (at + (backwards ? -1 : 1) + this.order.length) % this.order.length;
    this.focus(this.order[next]);
  }

  request(id: string) {
    this.pending = id;
  }

  sync(cx: Context) {
    const missing = [...this.used].some((id) => !this.handles.has(id));
    const unused = [...this.handles.keys()].some((id) => !this.used.has(id));
    if (this.syncing || (!missing && !unused && !this.pending)) return;
    this.syncing = true;
    cx.timer.after(0, (cx) => {
      // A control that went away while focused hands the keyboard to the first stop still drawn.
      let lostFocus = false;
      for (const [id, handle] of this.handles)
        if (!this.used.has(id)) {
          lostFocus ||= handle.is_focused();
          handle.release();
          this.handles.delete(id);
        }
      for (const id of this.used)
        if (!this.handles.has(id)) this.handles.set(id, cx.focus_handle());
      if (lostFocus && !this.pending && this.order.length) this.pending = this.order[0];
      if (this.pending) {
        if (this.order.includes(this.pending)) this.focus(this.pending);
        this.pending = null;
      }
      this.syncing = false;
      cx.notify();
    });
  }

  release() {
    for (const handle of this.handles.values()) handle.release();
    this.handles.clear();
  }
}

// Applies a registered stop's handle when it exists.
export const track = <E extends Element>(el: E, handle: FocusHandle | undefined): E =>
  handle ? el.track_focus(handle) : el;
