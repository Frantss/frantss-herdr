// Settings → Agents (q1rGY name lists, isZyU custom names): which list new agents take their
// names from, a preview of that list with each name's identity color, and the person's own list.
import type { Context, Element } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, Input, InputState, v_flex } from "gpui-base";
import { chosenList, CUSTOM_LIST, NAME_LISTS } from "./agent-names.ts";
import { namePrefs, setNamePrefs } from "./store.ts";
import { colors, control, icon, identityColor, RADIUS } from "./ui.ts";

const LISTS = [
  ...NAME_LISTS.map(({ id, label }) => ({ id, label })),
  { id: CUSTOM_LIST, label: "Custom" },
];

// Why a custom name is not saved, or null when it is.
type NameProblem = "empty" | "duplicate" | null;

interface CustomRow {
  input: InputState;
  focused: boolean;
}

export class AgentsSettings {
  rows: CustomRow[];

  constructor() {
    this.rows = namePrefs().custom.map((name) => this.row(name));
  }

  release() {
    for (const row of this.rows) row.input.release();
  }

  // One editable custom name. Every edit saves the valid names at once.
  row(name: string): CustomRow {
    const row: CustomRow = {
      input: InputState.new({ placeholder: "Name", value: name }),
      focused: false,
    };
    row.input.on("change", () => this.save());
    row.input.on("focus", (_e, cx) => {
      row.focused = true;
      cx.notify();
    });
    row.input.on("blur", (_e, cx) => {
      row.focused = false;
      cx.notify();
    });
    return row;
  }

  // Each row's problem: blank, or the same name (trimmed, any case) as a row above it.
  problems(): NameProblem[] {
    const seen = new Set<string>();
    return this.rows.map(({ input }) => {
      const name = input.value().trim().toLowerCase();
      if (!name) return "empty";
      if (seen.has(name)) return "duplicate";
      seen.add(name);
      return null;
    });
  }

  save() {
    const problems = this.problems();
    setNamePrefs({
      custom: this.rows
        .filter((_row, index) => !problems[index])
        .map(({ input }) => input.value().trim()),
    });
  }

  add(cx: Context) {
    const row = this.row("");
    this.rows.push(row);
    row.input.focus();
    cx.notify();
  }

  remove(row: CustomRow, cx: Context) {
    this.rows = this.rows.filter((each) => each !== row);
    row.input.release();
    this.save();
    cx.notify();
  }

  listRow(id: string, label: string, selected: boolean, index: number): Element {
    const t = colors();
    return control(
      `bench-names-${id}`,
      h_flex()
        .w_full()
        .items_center()
        .child(
          div()
            .flex_1()
            .text_size(13)
            .text_color(selected ? t.foreground : t.muted)
            .child(label),
        )
        .when(selected, (el) => el.child(icon("check", 14, t.foreground))),
      () => setNamePrefs({ list: id }),
      { label: `${label} names` },
    )
      .w_full()
      .h(32)
      .px(11)
      .rounded(RADIUS.row)
      .when(selected, (el) => el.bg(t.selected).border_color(t.accent))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .role("radio_button")
      .selected(selected)
      .set_position(index + 1, LISTS.length);
  }

  swatch(name: string): Element {
    const { bg, fg } = identityColor(name || "?");
    return div()
      .size(22)
      .flex_none()
      .rounded(4)
      .bg(bg)
      .flex()
      .items_center()
      .justify_center()
      .text_size(12)
      .text_color(fg)
      .child((name.trim()[0] ?? "").toUpperCase());
  }

  // The chosen built-in list's names in two columns, filled top to bottom.
  preview(names: readonly string[]): Element {
    const t = colors(),
      rows = Math.ceil(names.length / 2),
      column = (part: readonly string[]) =>
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(16)
          .children(
            part.map((name) =>
              h_flex()
                .h(24)
                .gap(10)
                .items_center()
                .child(this.swatch(name))
                .child(div().text_size(14).text_color(t.foreground).child(name)),
            ),
          );
    return h_flex()
      .gap(20)
      .items_start()
      .child(column(names.slice(0, rows)))
      .child(column(names.slice(rows)));
  }

  customRows(): Element {
    const t = colors(),
      problems = this.problems();
    return v_flex()
      .flex_1()
      .min_h(0)
      .gap(12)
      .child(
        v_flex()
          .id("bench-names-custom")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .gap(10)
          .children(
            this.rows.map((row, index) => {
              const problem = problems[index];
              return v_flex()
                .gap(4)
                .child(
                  h_flex()
                    .gap(10)
                    .items_center()
                    .child(this.swatch(row.input.value()))
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .h(30)
                        .px(11)
                        .flex()
                        .items_center()
                        .rounded(RADIUS.row)
                        .border_1()
                        .border_color(problem ? t.blocked : row.focused ? t.accent : t.input)
                        .bg(t.surface)
                        .cursor_text()
                        .child(
                          Input.new(row.input)
                            .h_full()
                            .w_full()
                            .text_size(13)
                            .text_color(t.foreground)
                            .accessibility_label(`Custom name ${index + 1}`),
                        ),
                    )
                    .child(
                      control(
                        `bench-names-remove-${index}`,
                        icon("x", 14, t.muted),
                        (cx) => this.remove(row, cx),
                        {
                          label: `Remove ${row.input.value().trim() || "this name"}`,
                          tooltip: "Remove",
                        },
                      )
                        .size(26)
                        .flex_none()
                        .justify_center()
                        .rounded(RADIUS.row)
                        .hover((s) => s.bg(t.hover)),
                    ),
                )
                .when(Boolean(problem), (el) =>
                  el.child(
                    div()
                      .pl(36)
                      .text_size(12)
                      .text_color(t.blocked)
                      .child(
                        problem === "empty"
                          ? "A name can't be blank. It isn't saved."
                          : "This name is already in the list. It isn't saved.",
                      ),
                  ),
                );
            }),
          ),
      )
      .child(
        h_flex().child(
          control(
            "bench-names-add",
            h_flex()
              .gap(6)
              .items_center()
              .child(icon("plus", 14, t.foreground))
              .child(div().text_size(13).text_color(t.foreground).child("Add name")),
            (cx) => this.add(cx),
            { label: "Add name" },
          )
            .h(32)
            .px(14)
            .rounded(RADIUS.row)
            .border_color(t.input)
            .hover((s) => s.bg(t.hover)),
        ),
      );
  }

  render(_cx: Context): Element {
    const t = colors(),
      chosen = chosenList(),
      custom = chosen.id === CUSTOM_LIST,
      count = custom ? this.rows.length : chosen.names.length;
    return v_flex()
      .size_full()
      .p(20)
      .gap(16)
      .child(
        v_flex()
          .gap(4)
          .child(div().text_size(14).text_color(t.foreground).child("Agent names"))
          .child(
            div()
              .text_size(12)
              .text_color(t.muted)
              .child(
                "Each new agent gets a random unused name from this list. The color stays with the name. When every name is in use, names repeat with a number.",
              ),
          ),
      )
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .gap(16)
          .items_start()
          .child(
            v_flex()
              .w(190)
              .flex_none()
              .gap(4)
              .role("radio_group")
              .accessibility_label("Name list")
              .children(
                LISTS.map(({ id, label }, index) =>
                  this.listRow(id, label, id === chosen.id, index),
                ),
              ),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .h_full()
              .p(14)
              .gap(16)
              .rounded(RADIUS.card)
              .bg(t.surface)
              .child(
                h_flex()
                  .items_center()
                  .child(div().flex_1().text_size(13).text_color(t.foreground).child(chosen.label))
                  .child(
                    div()
                      .text_size(12)
                      .text_color(t.dim)
                      .child(`${count} ${count === 1 ? "name" : "names"}`),
                  ),
              )
              .child(custom ? this.customRows() : this.preview(chosen.names)),
          ),
      );
  }
}
