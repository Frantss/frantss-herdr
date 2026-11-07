// The bench's code surface, shared by Files and Chat's side panel: numbered 22px lines in Geist
// Mono, syntax colored where bat colored the file (removed lines as the last commit has them),
// either as a diff (removed and added lines on their washes, the number and sign on a stronger
// gutter) or as the file with the latest recorded turn's lines marked at the left and attributed
// at the right. Notes you sent about a line before (they are no longer written) sit as read-only
// cards under it while it still reads as quoted.
import type { Color, Context, Element } from "gpui-kit";
import { div, list } from "gpui-kit";
import { h_flex, v_flex, v_virtual_list, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import type { VirtualListScrollHandle as ScrollHandle } from "gpui-base";
import type { CodeRow, DiffMarks } from "./code.ts";
import { fileColors, type DiffFile } from "./data.ts";
import type { Span } from "./highlight.ts";
import type { LineNote, Place } from "./store.ts";
import { Loader } from "./track.ts";
import { codeFont, codeFontSize, colors, NERD, tokens } from "./ui.ts";

// A changed file's name color and chip: amber modified, green new, red deleted.
export function changeLook(file: DiffFile | null | undefined) {
  const d = tokens();
  if (!file) return null;
  if (file.status === "added" || file.status === "untracked")
    return { tone: d.added, chip: "A", bg: d.addedChip, edge: d.addedEdge };
  if (file.status === "deleted")
    return { tone: d.removed, chip: "D", bg: d.removedChip, edge: d.removedEdge };
  return { tone: d.modified, chip: "M", bg: d.modifiedChip, edge: d.modifiedEdge };
}

// The syntax colors a file's diff needs: the file now (none once deleted) and, when the diff
// removes lines, the last commit's version.
export class FileColors {
  now = new Loader<Span[][] | null>();
  committed = new Loader<Span[][] | null>();

  for(
    place: Place,
    path: string,
    rev: number,
    file: DiffFile | null | undefined,
    marks: DiffMarks | null,
    cx: Context,
  ) {
    const key = JSON.stringify([place.key, path, rev]),
      prefix = JSON.stringify([place.key, path]).slice(0, -1);
    const deleted = file?.status === "deleted",
      removed = Boolean(marks?.removed.size);
    if (!deleted) this.now.want(key, () => fileColors(place, path, rev), cx);
    if (removed) this.committed.want(key, () => fileColors(place, path, rev, true), cx);
    return {
      colors: deleted ? null : this.now.for(prefix),
      committedColors: removed ? this.committed.for(prefix) : null,
    };
  }
}

// Rows are 22px at the default 13px code font and grow with a larger one; a monospace advance is
// about 0.6 of the size, for the width long lines scroll to.
const rowHeight = () => Math.max(22, Math.round(codeFontSize() * 1.7));
const characterWidth = () => codeFontSize() * 0.6;
// A line longer than this is cut for display only.
const SHOWN_LENGTH = 2000;

// Code fonts such as Geist Mono join symbol runs ("===", "=>", "!=") into ligatures, which the
// renderer draws over the neighbouring cells, and text runs can't turn font features off. Each
// symbol of a run of two or more is laid out on its own, so no ligature forms and every character
// keeps its cell.
function unligated(text: string): string[] {
  return text
    .split(/([^\w\s]{2,})/)
    .flatMap((piece, index) => (index % 2 ? Array.from(piece) : piece ? [piece] : []));
}

// Rows draw inside a lazy list, which allows no handlers: note cards are read-only there, and line
// clicks arrive through the list's on_item_click. An unplaced card holds notes whose line no
// longer reads as they quoted it. Note cards take the height their wrapped text needs, measured
// by the list as it draws them.
export type SourceRow =
  | CodeRow
  | { kind: "notes"; key: string; notes: LineNote[]; unplaced: boolean };

// Places the notes you sent under the line they were about, while that line (by its number) still
// reads exactly as quoted. The others gather at the top as history, with the line they quoted;
// a note has no saved snapshot to follow its line elsewhere.
export function withNotes(rows: CodeRow[], notes: LineNote[]): SourceRow[] {
  if (!notes.length) return rows;
  const placed = new Set<LineNote>(),
    out: SourceRow[] = [];
  for (const row of rows) {
    out.push(row);
    if (row.kind !== "line") continue;
    const here = notes.filter((note) => note.line === row.number && note.quote === row.text);
    for (const note of here) placed.add(note);
    if (here.length)
      out.push({ kind: "notes", key: `n${row.number}`, notes: here, unplaced: false });
  }
  const unplaced = notes.filter((note) => !placed.has(note));
  return unplaced.length
    ? [{ kind: "notes", key: "unplaced", notes: unplaced, unplaced: true }, ...out]
    : out;
}

function sentAt(ms: number) {
  const date = new Date(ms);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

// "claude, turn 3" on the first line of a run the latest turn changed, in the agent's color.
export interface Author {
  label: string;
  color: Color | null;
}

export interface SourceOptions {
  id: string;
  rows: SourceRow[];
  diff: boolean;
  selected: number | null;
  // Files: lines the latest turn changed, and their author on the first line of each run.
  marked?: Set<number>;
  authors?: Map<number, Author>;
  // A line comes on screen when this changes.
  target: string | null;
  targetLine: number | null;
  onLine?: (line: number, cx: Context) => void;
  // Syntax colors by line, of the file now and as the last commit has it (for removed lines); a
  // line whose colored text differs shows plain.
  colors?: Span[][] | null;
  committedColors?: Span[][] | null;
  // A sent note's standing now ("claude is working").
  noteStatus?: (note: LineNote) => string;
}

export class CodeView {
  scroll: ScrollHandle = VirtualListScrollHandle.new();
  scrolledTo: string | null = null;

  release() {
    this.scroll.release();
  }

  // A line's code: its syntax colors when they are for exactly this text, else plain.
  code(text: string, strong: boolean, spans: Span[] | null = null) {
    const t = colors(),
      long = text.length > SHOWN_LENGTH,
      plain = strong ? t.foreground : t.muted,
      line = div()
        .flex()
        .flex_none()
        .whitespace_nowrap()
        .font_family(codeFont())
        .text_size(codeFontSize());
    if (!long && spans?.some((span) => span.color !== undefined)) {
      const syntax = tokens().syntax;
      if (spans.map((span) => span.text).join("") === text)
        return line.children(
          spans.flatMap((span) =>
            unligated(span.text).map((piece) =>
              div()
                .text_color((span.color !== undefined && syntax[span.color]) || plain)
                .child(piece),
            ),
          ),
        );
    }
    return line
      .text_color(plain)
      .children(
        unligated(long ? `${text.slice(0, SHOWN_LENGTH)} …` : text).map((piece) =>
          div().child(piece),
        ),
      );
  }

  number(text: string, color: Color) {
    return div()
      .w(Math.round(characterWidth() * 5))
      .flex_none()
      .text_right()
      .font_family(codeFont())
      .text_size(codeFontSize() - 1)
      .text_color(color)
      .child(text);
  }

  // A line's colors: the current file's, or a removed line's from the last commit.
  spans(row: CodeRow, options: SourceOptions) {
    return row.kind === "line"
      ? (options.colors?.[row.number - 1] ?? null)
      : (options.committedColors?.[row.old - 1] ?? null);
  }

  diffRow(row: CodeRow, options: SourceOptions) {
    const selected = options.selected,
      t = colors(),
      d = tokens(),
      removed = row.kind === "removed",
      added = row.kind === "line" && row.added,
      changed = removed || added,
      isSelected = row.kind === "line" && row.number === selected,
      number = String(row.kind === "line" ? row.number : row.old);
    return h_flex()
      .id(row.key)
      .h(rowHeight())
      .w_full()
      .pr(20)
      .items_center()
      .when(removed, (el) => el.bg(d.diffDelBg))
      .when(added, (el) => el.bg(d.diffAddBg))
      .when(isSelected && !changed, (el) => el.bg(t.hover))
      .when(row.kind === "line", (el) => el.cursor_pointer())
      .child(
        h_flex()
          .h_full()
          .flex_none()
          .pl(20)
          .pr(12)
          .gap(12)
          .items_center()
          .when(removed, (el) => el.bg(d.diffDelGutter))
          .when(added, (el) => el.bg(d.diffAddGutter))
          .child(
            this.number(
              number,
              removed ? d.diffDel : added ? d.diffAdd : isSelected ? t.foreground : t.dim,
            ),
          )
          .child(
            div()
              .w(8)
              .flex_none()
              .font_family(codeFont())
              .text_size(codeFontSize())
              .text_color(removed ? d.diffDel : d.diffAdd)
              .child(removed ? "−" : added ? "+" : ""),
          ),
      )
      .child(this.code(row.text, changed, this.spans(row, options)));
  }

  sourceRow(row: CodeRow & { kind: "line" }, options: SourceOptions) {
    const t = colors(),
      d = tokens(),
      marked = options.marked?.has(row.number) ?? false,
      selected = row.number === options.selected,
      author = options.authors?.get(row.number);
    return h_flex()
      .id(row.key)
      .h(rowHeight())
      .w_full()
      .pr(20)
      .gap(10)
      .items_center()
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.hover))
      .child(
        div()
          .w(3)
          .h_full()
          .flex_none()
          .when(marked, (el) => el.bg(d.diffAdd)),
      )
      .child(this.number(String(row.number), selected ? t.foreground : t.dim))
      .child(div().w(6).flex_none())
      .child(this.code(row.text, marked, this.spans(row, options)))
      .child(div().flex_1().min_w(0))
      .when(Boolean(author), (el) =>
        el.child(
          div()
            .flex_none()
            .font_family(codeFont())
            .text_size(codeFontSize() - 1)
            .text_color(author.color ?? t.muted)
            .child(author.label),
        ),
      );
  }

  // Your sent notes under their line: the design's thread card, read only, as tall as its wrapped
  // text (the list measures it).
  notesCard(row: SourceRow & { kind: "notes" }, options: SourceOptions) {
    const t = colors(),
      d = tokens();
    return h_flex()
      .id(row.key)
      .w_full()
      .pt(10)
      .pb(10)
      .pl(84)
      .pr(20)
      .child(
        v_flex()
          .w(640)
          .max_w_full()
          .p(16)
          .gap(12)
          .rounded(10)
          .border_1()
          .border_color(d.cardEdge)
          .bg(t.chrome)
          .font_family(NERD)
          .children(
            row.notes.map((note) =>
              v_flex()
                .gap(4)
                .child(
                  h_flex()
                    .gap(8)
                    .items_center()
                    .child(div().text_size(13).text_color(t.foreground).child("You"))
                    .child(
                      div()
                        .text_size(12)
                        .text_color(t.dim)
                        .child(`to ${note.agentName} · ${sentAt(note.sentAt)}`),
                    ),
                )
                .when(row.unplaced, (el) =>
                  el.child(
                    div()
                      .text_size(12)
                      .line_height("18px")
                      .text_color(t.dim)
                      .child(`About line ${note.line}, which reads differently now: ${note.quote}`),
                  ),
                )
                // Its own line breaks stay; each line wraps at the card's width.
                .child(
                  v_flex().children(
                    note.text.split("\n").map((line) =>
                      div()
                        .text_size(14)
                        .line_height("20px")
                        .text_color(t.muted)
                        .child(line || " "),
                    ),
                  ),
                )
                .when(Boolean(options.noteStatus), (el) =>
                  el.child(
                    div()
                      .text_size(12)
                      .line_height("18px")
                      .text_color(t.dim)
                      .child(options.noteStatus(note)),
                  ),
                ),
            ),
          ),
      );
  }

  row(row: SourceRow, options: SourceOptions) {
    return row.kind === "notes"
      ? this.notesCard(row, options)
      : options.diff || row.kind === "removed"
        ? this.diffRow(row, options)
        : this.sourceRow(row, options);
  }

  // Code alone is a virtual list of 22px rows, scrolled to the chosen line. With note cards, whose
  // heights only their drawn text knows, it is GPUI's measuring list; that list keeps its own
  // scroll position, so the chosen line isn't scrolled to there.
  render(options: SourceOptions): Element {
    const { rows } = options,
      longest = rows.reduce((most, row) => Math.max(most, "text" in row ? row.text.length : 0), 0),
      width = 140 + characterWidth() * Math.min(SHOWN_LENGTH + 2, longest),
      measured = rows.some((row) => row.kind === "notes"),
      id = `${options.id}-rows`,
      click = (key: string, cx: Context) => {
        const row = rows.find((each) => each.key === key);
        if (row?.kind === "line") options.onLine?.(row.number, cx);
      };
    // A newly chosen line comes on screen once; scrolling yourself afterwards stays.
    if (!measured && options.target && options.target !== this.scrolledTo) {
      const index = options.targetLine
        ? rows.findIndex((row) => row.kind === "line" && row.number >= options.targetLine)
        : 0;
      this.scrolledTo = options.target;
      if (index >= 0) this.scroll.scroll_to_item(Math.max(0, index - 6), "top");
    }
    const body = measured
      ? list(
          id,
          rows.length,
          (index) => rows[index].key,
          (index) => this.row(rows[index], options),
        )
          .size_full()
          .on_item_click(click)
      : v_virtual_list(
          id,
          rows.length,
          rowHeight(),
          (index) => rows[index].key,
          (range) => rows.slice(range.start, range.end).map((row) => this.row(row, options)),
        )
          .size_full()
          .track_scroll(this.scroll)
          .on_item_click(click);
    return div()
      .id(options.id)
      .flex_1()
      .min_h(0)
      .relative()
      .child(
        div()
          .id(`${options.id}-x`)
          .size_full()
          .overflow_x_scrollbar()
          .child(div().w_full().min_w(width).h_full().py(8).child(body)),
      )
      .child(Scrollbar.vertical(id).absolute().inset_0());
  }
}

// The 40px head over code: the path (amber while modified, green when new), a note beside it, then
// whatever the view puts at the right.
export function codeHead(
  path: string,
  right: Element[],
  tone: Color | null = null,
  note: string | null = null,
): Element {
  const t = colors();
  return h_flex()
    .h(40)
    .flex_none()
    .px(20)
    .gap(12)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(
      div()
        .min_w(0)
        .flex_shrink(1)
        .truncate()
        .font_family(codeFont())
        .text_size(12)
        .text_color(tone ?? t.foreground)
        .child(path),
    )
    .when(Boolean(note), (el) =>
      el.child(div().flex_none().text_size(12).text_color(t.muted).child(note)),
    )
    .child(div().flex_1().min_w(0))
    .children(right);
}

export function emptyState(text: string): Element {
  const t = colors();
  return v_flex()
    .flex_1()
    .p(24)
    .items_center()
    .justify_center()
    .text_size(13)
    .text_color(t.dim)
    .child(text);
}
