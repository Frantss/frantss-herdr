// Settings → Appearance (C5nd9l): the Bench layout's theme and interface font (kept in its layout
// file, look.ts) and the accent, code font and code font size (store.ts appearance). Every change
// saves at once and every Bench block draws again with it.
import type { Context, Element } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, Input, InputState, Popup, v_flex } from "gpui-base";
import { fonts } from "herdr";
import { setThemeMode, setUiFont, themeMode, uiFont, type ThemeMode } from "./look.ts";
import { appearance, isHexColor, setAppearance } from "./store.ts";
import { codeFont, colors, contrast, control, icon, RADIUS } from "./ui.ts";

const THEMES: { mode: ThemeMode; label: string }[] = [
  { mode: "system", label: "System" },
  { mode: "dark", label: "Dark" },
  { mode: "light", label: "Light" },
];
const ACCENTS = ["#a78bfa", "#60a5fa", "#00b4ff", "#4ade80", "#ffb347", "#fb7185"] as const;
const SIZES = { min: 10, max: 20 };
// Below this contrast against the surface, accent rings and text are hard to see (WCAG non-text).
const MIN_CONTRAST = 3;
const FIELD_WIDTH = 280;
const SUGGESTIONS = 50;

// A typed color as "#rrggbb" ("a78bfa" counts), or null when it is not one.
function hexColor(text: string) {
  const color = text.trim().startsWith("#") ? text.trim() : `#${text.trim()}`;
  return isHexColor(color) ? color.toLowerCase() : null;
}

// The theme and interface font live in the Bench layout file (look.ts), so they save only while
// it is the shown layout.
const LAYOUT_ONLY = "Only applies while the Bench layout is shown.";

// A font field: type a family installed on this machine and pick it from the list under it.
class FontField {
  input: InputState;
  focused = false;
  // The last pick was refused (the interface font outside the Bench layout).
  refused = false;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly current: () => string,
    // Saves the font; false when it could not be saved.
    readonly apply: (font: string) => boolean,
  ) {
    this.input = InputState.new({ placeholder: label, value: current() });
    this.input.on("focus", (_e, cx) => {
      this.focused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.focused = false;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      const [font] = this.matches();
      if (font) this.choose(font, cx);
    });
  }

  // Installed families that match what is typed; the exact name first. Untouched, all of them.
  matches() {
    const query = this.input.value().trim().toLowerCase(),
      all = fonts();
    if (!query || query === this.current().toLowerCase()) return all.slice(0, SUGGESTIONS);
    const exact = all.filter((font) => font.toLowerCase() === query),
      partial = all.filter(
        (font) => font.toLowerCase() !== query && font.toLowerCase().includes(query),
      );
    return [...exact, ...partial].slice(0, SUGGESTIONS);
  }

  choose(font: string, cx: Context) {
    this.refused = !this.apply(font);
    if (!this.refused) this.input.set_value(font);
    this.focused = false;
    cx.notify();
  }

  // Mono like the design's fields, so a family name reads exactly.
  render(): Element {
    const t = colors(),
      typed = this.input.value().trim(),
      installed = fonts().some((font) => font.toLowerCase() === typed.toLowerCase()),
      matches = this.focused ? this.matches() : [],
      field = div()
        .w(FIELD_WIDTH)
        .h(30)
        .px(11)
        .flex()
        .items_center()
        .rounded(RADIUS.row)
        .border_1()
        .border_color(this.focused ? t.accent : t.input)
        .bg(t.surface)
        .cursor_text()
        .child(
          Input.new(this.input)
            .h_full()
            .w_full()
            .text_size(12)
            .text_color(t.foreground)
            .font_family(codeFont())
            .accessibility_label(this.label),
        );
    return v_flex()
      .gap(4)
      .items_end()
      .child(
        Popup.new(`${this.id}-fonts`, field)
          .anchor("bottom_left")
          .when(matches.length > 0, (el) =>
            el.content(
              v_flex()
                .id(`${this.id}-font-list`)
                .role("list_box")
                .accessibility_label(`${this.label} choices`)
                .w(FIELD_WIDTH)
                .max_h(240)
                .overflow_y_scroll()
                .mt(4)
                .p(4)
                .rounded(RADIUS.row)
                .border_1()
                .border_color(t.input)
                .bg(t.popover)
                .children(
                  matches.map((font) =>
                    div()
                      .id(`${this.id}-font-${font}`)
                      .role("list_box_option")
                      .selected(font === this.current())
                      .h(28)
                      .px(8)
                      .flex()
                      .items_center()
                      .rounded(4)
                      .text_size(13)
                      .text_color(t.foreground)
                      .cursor_pointer()
                      .when(font === this.current(), (el) => el.bg(t.selected))
                      .hover((s) => s.bg(t.hover))
                      // Mouse down, before the field's blur closes this list.
                      .on_mouse_down("left", (_e, cx) => {
                        cx.stop_propagation();
                        this.choose(font, cx);
                      })
                      .child(font),
                  ),
                ),
            ),
          ),
      )
      .when(this.refused, (el) =>
        el.child(div().text_size(12).text_color(t.blocked).child(LAYOUT_ONLY)),
      )
      .when(!this.refused && !this.focused && Boolean(typed) && !installed, (el) =>
        el.child(
          div()
            .text_size(12)
            .text_color(t.done)
            .child(`Not installed here. The Bench uses ${this.current()}.`),
        ),
      );
  }
}

export class AppearanceSettings {
  hex: InputState;
  hexFocused = false;
  // The last theme pick was refused (another layout is shown).
  themeRefused = false;
  uiFont: FontField;
  codeFont: FontField;

  constructor() {
    this.hex = InputState.new({ placeholder: "#rrggbb", value: colors().accent });
    this.hex.on("change", () => {
      const typed = this.hex.value().trim();
      if (!typed) setAppearance({ accent: null });
      const color = hexColor(typed);
      if (color && color !== appearance().accent) setAppearance({ accent: color });
    });
    this.hex.on("focus", (_e, cx) => {
      this.hexFocused = true;
      cx.notify();
    });
    this.hex.on("blur", (_e, cx) => {
      this.hexFocused = false;
      cx.notify();
    });
    this.uiFont = new FontField("bench-ui-font", "Interface font", uiFont, (font) =>
      setUiFont(font),
    );
    this.codeFont = new FontField("bench-code-font", "Code font", codeFont, (font) => {
      setAppearance({ codeFont: font });
      return true;
    });
  }

  release() {
    this.hex.release();
    this.uiFont.input.release();
    this.codeFont.input.release();
  }

  row(label: string, content: Element): Element {
    const t = colors();
    return h_flex()
      .min_h(30)
      .gap(16)
      .items_center()
      .child(div().flex_1().text_size(13).text_color(t.foreground).child(label))
      .child(content);
  }

  theme(): Element {
    const t = colors(),
      shown = themeMode();
    return v_flex()
      .gap(4)
      .items_end()
      .child(
        h_flex()
          .w(FIELD_WIDTH)
          .h(30)
          .p(3)
          .gap(2)
          .rounded(RADIUS.row)
          .bg(t.surface)
          .role("radio_group")
          .accessibility_label("Theme")
          .children(
            THEMES.map(({ mode, label }, index) => {
              const selected = mode === shown;
              return control(
                `bench-theme-${mode}`,
                label,
                (cx) => {
                  this.themeRefused = !setThemeMode(mode);
                  cx.notify();
                },
                { label: `${label} theme` },
              )
                .flex_1()
                .h_full()
                .justify_center()
                .rounded(4)
                .text_size(13)
                .text_color(selected ? t.foreground : t.muted)
                .when(selected, (el) => el.bg(t.selected))
                .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
                .role("radio_button")
                .selected(selected)
                .set_position(index + 1, THEMES.length);
            }),
          ),
      )
      .when(this.themeRefused, (el) =>
        el.child(div().text_size(12).text_color(t.blocked).child(LAYOUT_ONLY)),
      );
  }

  chooseAccent(accent: string) {
    setAppearance({ accent });
    this.hex.set_value(accent);
  }

  accent(): Element {
    const t = colors(),
      shown = t.accent.toLowerCase(),
      typed = this.hex.value().trim(),
      invalid = Boolean(typed) && !hexColor(typed),
      ratio = contrast(t.accent, t.surface);
    return v_flex()
      .gap(6)
      .items_end()
      .child(
        h_flex()
          .gap(22)
          .items_center()
          .child(
            h_flex()
              .gap(10)
              .role("radio_group")
              .accessibility_label("Accent presets")
              .children(
                ACCENTS.map((accent, index) => {
                  const selected = accent === shown;
                  return control(
                    `bench-accent-${index}`,
                    div()
                      .size(24)
                      .rounded(RADIUS.row)
                      .bg(accent)
                      .flex()
                      .items_center()
                      .justify_center()
                      .when(selected, (el) => el.child(icon("check", 14, t.accent_foreground))),
                    () => this.chooseAccent(accent),
                    { label: `Accent ${accent}`, tooltip: accent },
                  )
                    .p(2)
                    .rounded(8)
                    .when(selected, (el) => el.border_color(t.foreground))
                    .role("radio_button")
                    .selected(selected)
                    .set_position(index + 1, ACCENTS.length);
                }),
              ),
          )
          .child(
            div()
              .w(FIELD_WIDTH)
              .h(30)
              .px(11)
              .flex()
              .items_center()
              .rounded(RADIUS.row)
              .border_1()
              .border_color(invalid ? t.blocked : this.hexFocused ? t.accent : t.input)
              .bg(t.surface)
              .cursor_text()
              .child(
                Input.new(this.hex)
                  .h_full()
                  .w_full()
                  .text_size(12)
                  .font_family(codeFont())
                  .text_color(t.foreground)
                  .accessibility_label("Accent hex color"),
              ),
          ),
      )
      .when(invalid, (el) =>
        el.child(
          div()
            .text_size(12)
            .text_color(t.blocked)
            .child("Use a hex color like #a78bfa. Leave it empty for the theme's accent."),
        ),
      )
      .when(!invalid && ratio < MIN_CONTRAST, (el) =>
        el.child(
          div()
            .text_size(12)
            .text_color(t.done)
            .child(
              `Low contrast: ${ratio.toFixed(1)}:1 against the background (3:1 or more reads well).`,
            ),
        ),
      );
  }

  size(): Element {
    const t = colors(),
      size = appearance().codeFontSize,
      step = (by: number, glyph: string, label: string) => {
        const next = size + by,
          disabled = next < SIZES.min || next > SIZES.max;
        return control(
          `bench-code-size-${by > 0 ? "up" : "down"}`,
          div()
            .text_size(16)
            .text_color(disabled ? t.dim : t.muted)
            .child(glyph),
          () => setAppearance({ codeFontSize: next }),
          { label, disabled },
        )
          .size(26)
          .justify_center()
          .rounded(4)
          .when(!disabled, (el) => el.hover((s) => s.bg(t.hover)));
      };
    return h_flex()
      .w(FIELD_WIDTH)
      .h(30)
      .px(2)
      .items_center()
      .rounded(RADIUS.row)
      .border_1()
      .border_color(t.input)
      .bg(t.surface)
      .role("spin_button")
      .accessibility_label(`Code font size ${size}`)
      .child(step(-1, "−", "Smaller code font"))
      .child(
        div()
          .flex_1()
          .text_center()
          .text_size(12)
          .font_family(codeFont())
          .text_color(t.foreground)
          .child(String(size)),
      )
      .child(step(1, "+", "Larger code font"));
  }

  render(_cx: Context): Element {
    const t = colors();
    return v_flex()
      .size_full()
      .p(20)
      .gap(22)
      .child(
        v_flex()
          .gap(4)
          .child(div().text_size(14).text_color(t.foreground).child("Appearance"))
          .child(
            div()
              .text_size(12)
              .text_color(t.muted)
              .child("These settings apply to the Bench layout only."),
          ),
      )
      .child(this.row("Theme", this.theme()))
      .child(this.row("Accent color", this.accent()))
      .child(this.row("Interface font", this.uiFont.render()))
      .child(this.row("Code font", this.codeFont.render()))
      .child(this.row("Code font size", this.size()));
  }
}
