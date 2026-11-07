// The bench's drawing parts: theme colors by name with the design's own tokens, its icons, Nerd
// Font glyphs and status glyphs, and the controls every pressable thing is built from (keyboard
// reachable, with a visible focus ring).
//
// Theme names hold the design's dark tokens (themes/frantss-clean-dark.json): chrome, surface,
// popover, hover, selected, border, input (border-strong), foreground (text), muted, dim, accent
// and accent_foreground. The status colors are working, done (unread), blocked and idle.
import type { Color, Context, Element } from "gpui-kit";
import { div, image, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import type { Program, Status } from "herdr";
import { settings, theme } from "herdr";
import { presetColor, WORKSPACE_PRESETS } from "./clean-colors.ts";
import { appearance } from "./store.ts";

export type Theme = Record<string, Color>;
export const isDark = () => Boolean(settings().dark);

const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

// `amount` (0 to 1) of `to` mixed into `from`; both "#rrggbb".
export function mix(from: string, to: string, amount: number): Color {
  const [a, b] = [channels(from), channels(to)],
    mixed = a.map((value, at) => Math.round(value + (b[at] - value) * amount));
  return `#${mixed.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

// The WCAG contrast ratio of two "#rrggbb" colors, 1 to 21.
export function contrast(first: string, second: string) {
  const luminance = (color: string) => {
    const [r, g, b] = channels(color).map((value) => {
      const unit = value / 255;
      return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const INK = "#0a0a0a";
const PAPER = "#ffffff";

// The design's status colors. They are the bench's own, so the shared theme and other layouts
// keep theirs. The accent is the Bench's one accent setting (store.ts appearance): unset, the
// theme's own; chosen, it also gives the text on it (ink or paper, whichever reads better) and the
// selected wash (6% of it on the surface, as the dark theme's #1a1822 is).
export function colors(): Theme {
  const dark = isDark(),
    base = theme() as Theme,
    accent = appearance().accent as Color | null;
  return {
    ...base,
    working: dark ? "#00ff88" : "#137a39",
    blocked: dark ? "#ff4757" : "#d10009",
    done: dark ? "#ffb347" : "#9a5b07",
    ...(accent
      ? {
          accent,
          accent_foreground: contrast(accent, INK) >= contrast(accent, PAPER) ? INK : PAPER,
          selected: mix(base.surface, accent, 0.06),
        }
      : {}),
  };
}

// The darker edge under an accent-filled button: the accent a quarter of the way to black.
export const accentEdge = (accent: string) => mix(accent, "#000000", 0.25);

// An agent's identity colors by its name: one of the workspace presets (tile and text), the same
// for a name on every screen.
export function identityColor(name: string) {
  let hash = 0;
  for (const character of name.toLowerCase()) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return presetColor(WORKSPACE_PRESETS[hash % WORKSPACE_PRESETS.length].id);
}

// Interface text is the layout's font (look.ts uiFont, Geist); code is the code font setting
// (Geist Mono); chats and terminals are the Nerd Font, whose own glyphs draw their icons.
export const codeFont = () => appearance().codeFont;
export const codeFontSize = () => appearance().codeFontSize;
export const NERD = "JetBrainsMono Nerd Font Mono";
export const CLEAR: Color = "#00000000";

// Corners: list rows, cards and floating panels, and pages; floating panels sit this far apart.
export const RADIUS = { row: 6, card: 10, page: 14 } as const;
export const PANEL_GAP = 6;

export const icon = (name: string, size: number, color?: Color) => {
  const glyph = svg(`mods/frantss-bench/${name}.svg`).size(size).flex_none();
  return color ? glyph.text_color(color) : glyph;
};

// Nerd Font glyphs by what they show.
export const GLYPHS = {
  read: "\uf0f6",
  search: "\uf002",
  edit: "\uf040",
  run: "\uf120",
  ask: "\uf29c",
  spinner: "\uf110",
  check: "\uf00c",
  chevronRight: "\uf054",
  chevronDown: "\uf078",
  folderOpen: "\uf07c",
  branch: "\ue725",
  prompt: "\uf460",
  agent: "\uee0d",
} as const;

// One Nerd Font glyph, centered in a square.
export function glyph(code: string, size: number, color: Color) {
  return div()
    .w(size)
    .h(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .font_family(NERD)
    .text_size(size - 1)
    .line_height(`${size}px`)
    .text_color(color)
    .child(code);
}

// The design's change, diff and terminal colors, which the theme has no names for.
export function tokens() {
  const dark = isDark();
  return {
    added: (dark ? "#00ff88" : "#15803d") as Color,
    modified: (dark ? "#ffb347" : "#9a5b07") as Color,
    removed: (dark ? "#ff4757" : "#d10009") as Color,
    addedChip: (dark ? "#0f2a1e" : "#e9f3ed") as Color,
    addedEdge: (dark ? "#1c5a3c" : "#a7d3b6") as Color,
    modifiedChip: (dark ? "#2a2012" : "#fbf1df") as Color,
    modifiedEdge: (dark ? "#5f4520" : "#e3c388") as Color,
    removedChip: (dark ? "#2c1418" : "#faebeb") as Color,
    removedEdge: (dark ? "#6a2a33" : "#eab3b3") as Color,
    diffAddBg: (dark ? "#142827" : "#e9f3ed") as Color,
    diffDelBg: (dark ? "#251b24" : "#faebeb") as Color,
    diffAdd: (dark ? "#00ff88" : "#15803d") as Color,
    diffDel: (dark ? "#ff4757" : "#c62828") as Color,
    diffAddGutter: (dark ? "#12392f" : "#d6ebdd") as Color,
    diffDelGutter: (dark ? "#331d26" : "#f6dcdc") as Color,
    cardEdge: (dark ? "#1a1a1a" : "#e8e8e8") as Color,
    // bat's terminal colors as the design's syntax colors: magenta keywords, blue and cyan
    // functions and methods, yellow types and numbers, green strings, bright black comments.
    syntax: {
      5: dark ? "#c29bff" : "#80238f",
      4: dark ? "#81d3fd" : "#025a8d",
      6: dark ? "#81d3fd" : "#025a8d",
      3: dark ? "#4fd2ee" : "#7b5601",
      2: dark ? "#6ee7b7" : "#065f46",
      8: dark ? "#8a8a8a" : "#666666",
    } as Record<number, Color>,
  };
}

// A program's mark on its tile, from the app's program table: a one-color glyph in the program's
// color, else the program's own picture. An agent's identity pair, when given, colors the tile.
export function harnessTile(
  program: Program | null | undefined,
  size = 20,
  identity?: { bg: Color; fg: Color },
) {
  const t = colors(),
    mark = size - 8,
    fg = identity?.fg ?? (program?.color as Color) ?? t.muted;
  return h_flex()
    .size(size)
    .flex_none()
    .rounded(5)
    .items_center()
    .justify_center()
    .bg(identity?.bg ?? (program?.tile as Color) ?? t.hover)
    .child(
      program?.icon
        ? program.tint
          ? svg(program.icon).size(mark).text_color(fg)
          : image(program.icon).size(mark)
        : glyph(GLYPHS.agent, mark, identity?.fg ?? t.muted),
    );
}

// A floating panel: the surface on its border with 10px corners, and the accent top edge on the
// code panel.
export function panel(edge = false) {
  const t = colors();
  return v_flex()
    .bg(t.surface)
    .border_1()
    .border_color(t.border)
    .rounded(RADIUS.card)
    .overflow_hidden()
    .relative()
    .when(edge, (el) => el.child(div().absolute().top_0().left_0().right_0().h(1).bg(t.accent)));
}

// An agent's status as the design draws it: needs you (alert), finished unread or idle with
// news (dot), working (play).
const STATE_ICONS: Record<Status, string | null> = {
  blocked: "circle-alert",
  done: "circle-dot",
  working: "circle-play",
  idle: null,
};
export function stateIcon(status: Status | null | undefined, size = 12) {
  const t = colors(),
    name = status ? STATE_ICONS[status] : null;
  return name ? icon(name, size, t[status]) : null;
}

export interface ControlOptions {
  label: string;
  tooltip?: string;
  disabled?: boolean;
  // Keeps the press from reaching a draggable bar or a row behind the control.
  stop?: boolean;
}

// A pressable element: a native button with a transparent border that turns accent on focus.
export function control(
  id: string,
  content: Element | string,
  action: (cx: Context) => void,
  { label, tooltip, disabled = false, stop = true }: ControlOptions,
) {
  const t = colors();
  return Button.new(id)
    .tab_stop(!disabled)
    .flex()
    .items_center()
    .border_1()
    .border_color(CLEAR)
    .disabled(disabled)
    .accessibility_label(label)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(!disabled, (el) => el.cursor_pointer())
    .focus((el) => el.border_color(t.accent))
    .on_mouse_down("left", (_e, cx) => {
      if (stop) cx.stop_propagation();
    })
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (!disabled) action(cx);
    })
    .child(content);
}

// A key hint chip ("Enter", "K") as the design's buttons carry them.
function keyChip(key: string, primary: boolean) {
  const t = colors();
  return h_flex()
    .h(20)
    .min_w(20)
    .px(key.length > 1 ? 6 : 0)
    .flex_none()
    .rounded(4)
    .items_center()
    .justify_center()
    .when(!primary, (el) => el.bg(t.hover))
    .font_family(codeFont())
    .text_size(12)
    .text_color(primary ? t.accent_foreground : t.muted)
    .child(key);
}

export interface KeyButtonOptions extends ControlOptions {
  key?: string | null;
  primary?: boolean;
  height?: number;
}

// The design's square-cornered action with its key: "K Keep change", "Enter Type here".
export function keyButton(
  id: string,
  text: string,
  action: (cx: Context) => void,
  { key = null, primary = false, height = 28, ...options }: KeyButtonOptions,
) {
  const t = colors(),
    disabled = Boolean(options.disabled);
  return control(
    id,
    h_flex()
      .gap(8)
      .items_center()
      .when(Boolean(key), (el) => el.child(keyChip(key, primary && !disabled)))
      .child(
        div()
          .text_size(13)
          .text_color(disabled ? t.dim : primary ? t.accent_foreground : t.foreground)
          .child(text),
      ),
    action,
    options,
  )
    .h(height)
    .flex_none()
    .px(8)
    .rounded(6)
    .bg(primary && !disabled ? t.accent : t.surface)
    .border_color(primary && !disabled ? accentEdge(t.accent) : t.input)
    .when(!disabled, (el) => el.hover((s) => s.bg(primary ? `${t.accent}d9` : t.hover)))
    .focus((el) => el.border_color(primary ? t.foreground : t.accent));
}

// The design's round composer action: "Send back N", "Keep and commit Y".
export function pillButton(
  id: string,
  text: string,
  action: (cx: Context) => void,
  { key = null, primary = false, ...options }: KeyButtonOptions,
) {
  const t = colors(),
    disabled = Boolean(options.disabled),
    filled = primary && !disabled;
  return control(
    id,
    h_flex()
      .gap(7)
      .items_center()
      .child(
        div()
          .text_size(13)
          .text_color(disabled ? t.dim : filled ? t.accent_foreground : t.foreground)
          .child(text),
      )
      .when(Boolean(key), (el) =>
        el.child(
          div()
            .font_family(codeFont())
            .text_size(11)
            .text_color(filled ? t.accent_foreground : t.muted)
            .child(key),
        ),
      ),
    action,
    options,
  )
    .h(32)
    .flex_none()
    .px(12)
    .rounded(16)
    .when(filled, (el) => el.bg(t.accent))
    .border_color(filled ? accentEdge(t.accent) : t.input)
    .when(!disabled, (el) => el.hover((s) => s.bg(filled ? `${t.accent}d9` : t.hover)))
    .focus((el) => el.border_color(filled ? t.foreground : t.accent));
}

// A rounded chip showing a value ("Opus 5.5", "High"), as the composer's footer draws them.
export function chip(text: string, strong = false) {
  const t = colors();
  return h_flex()
    .h(28)
    .px(10)
    .gap(6)
    .flex_none()
    .items_center()
    .rounded(14)
    .border_1()
    .border_color(t.border)
    .child(
      div()
        .text_size(12)
        .text_color(strong ? t.foreground : t.muted)
        .child(text),
    );
}

// "~/dev/x" for a folder in the home folder.
export function shortPath(path: string | null | undefined, home: string) {
  if (!path) return "";
  return home && (path === home || path.startsWith(`${home}/`))
    ? `~${path.slice(home.length)}`
    : path;
}
