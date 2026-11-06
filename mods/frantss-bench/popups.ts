// The bench's popups. Add: start a new agent or terminal in the worktree. Commit: Keep and
// commit, which lists the files the agent's changes are in, lets you leave any out, and commits
// exactly those paths with your message. Other staged files stay staged and out of the commit.
import type { Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import type { ExecResult } from "herdr";
import { closeOverlay, exec, notify, props, spaces } from "herdr";
import { errorText } from "./code.ts";
import { agentPaths, type DiffFile } from "./data.ts";
import { agentName, selectNewAgent, worktreeOf, WorktreeData } from "./shell.ts";
import { bumpRevision, type Place } from "./store.ts";
import { codeFont, colors, control, icon, keyButton } from "./ui.ts";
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

// Paths go after "--" with literal pathspecs, so a name is never read as an option or a pattern.
async function commitPaths(place: Place, files: DiffFile[], message: string) {
  const git = (args: string[]) =>
    exec("git", ["--literal-pathspecs", ...args], { cwd: place.root, on: place.on });
  const untracked = files.filter((file) => file.status === "untracked").map((file) => file.path);
  // A new file must be known to Git before a commit can name it: intent-to-add records its path.
  if (untracked.length) {
    const added = await git(["add", "--intent-to-add", "--", ...untracked]);
    if (added.code !== 0)
      throw new Error(`Not committed: ${added.stderr.trim() || "Git could not add the new files"}`);
  }
  let result: ExecResult | null = null,
    failure: unknown = null;
  try {
    result = await git([
      "commit",
      "--only",
      "-m",
      message,
      "--",
      ...files.map((file) => file.path),
    ]);
  } catch (error) {
    failure = error;
  }
  if (failure || result.code !== 0) {
    // No index rollback: the new files may now be registered, or staged by someone meanwhile.
    // When the command itself got no answer, the commit may or may not have been made.
    const reason = failure
      ? `Could not confirm the commit: ${errorText(failure)}. Check git log.`
      : `Not committed: ${(result.stderr || result.stdout).trim() || "Git could not commit"}`;
    throw new Error(
      untracked.length
        ? `${reason}\nNew files may remain registered or staged. No index rollback was attempted; check git status.`
        : reason,
    );
  }
  // The commit is made; its short name is only for the notice.
  const head = await git(["rev-parse", "--short", "HEAD"]).catch((): null => null);
  return head?.code === 0 ? head.stdout.trim() : "";
}

export class CommitDialog {
  handle: FocusHandle;
  data = new WorktreeData();
  message: TextareaState;
  text = "";
  // Paths you left out.
  skipped = new Set<string>();
  committing = false;
  // The checkout the dialog opened on; if the worktree's checkout changes, nothing is committed.
  pinned: Place | null = null;
  error: string | null = null;

  constructor(cx: Context) {
    this.handle = cx.focus_handle();
    this.message = TextareaState.new({ placeholder: "Commit message", rows: 3 });
    this.message.on("change", (_e, cx) => {
      this.text = this.message.value();
      cx.notify();
    });
    this.message.focus();
  }

  close() {
    this.message.release();
    this.handle.release();
  }

  files(): DiffFile[] {
    const place = this.data.place,
      diff = this.data.changes;
    if (!place || !diff) return [];
    const paths = agentPaths(this.data.turns, props()?.agent, place.on);
    return diff.files.filter((file) => paths.has(file.path));
  }

  commit(cx: Context) {
    const place = this.pinned,
      chosen = this.files().filter((file) => !this.skipped.has(file.path)),
      message = this.text.trim();
    if (
      !place ||
      place.key !== this.data.place?.key ||
      !chosen.length ||
      !message ||
      this.committing
    )
      return;
    this.committing = true;
    this.error = null;
    cx.spawn(async (cx) => {
      let committed = false;
      try {
        const sha = await commitPaths(place, chosen, message);
        committed = true;
        bumpRevision(place);
        notify({
          title: `Committed ${chosen.length} file${chosen.length === 1 ? "" : "s"}`,
          body: sha ? `${sha} ${message.split("\n")[0]}` : message.split("\n")[0],
          level: "success",
        });
      } catch (error) {
        // The message and choices stay, so you can fix the cause and commit again.
        this.error = errorText(error);
        // A failed commit can still have changed the index (hooks, new files); read it again.
        bumpRevision(place);
      } finally {
        this.committing = false;
        cx.notify();
      }
      // Closing is not part of committing: a made commit is never reported as failed.
      const overlay = props()?.overlay;
      if (committed && overlay) closeOverlay(overlay);
    });
  }

  render(cx: Context): Element {
    const t = colors(),
      space = spaces().find((each) => each.id === props()?.space) ?? null;
    const found = this.data.load(space, cx);
    this.pinned ??= found;
    const moved = Boolean(found && this.pinned && found.key !== this.pinned.key);
    if (moved)
      this.error =
        "This worktree's checkout changed since the dialog opened. Close it and start again.";
    const wt = space ? worktreeOf(space) : null,
      agent = wt?.agents.find((each) => each.address === props()?.agent) ?? null,
      name = wt && agent ? agentName(wt, agent) : "the agent",
      files = this.files(),
      chosen = files.filter((file) => !this.skipped.has(file.path)),
      loading = !this.data.changes || !this.data.turns,
      ready = chosen.length > 0 && this.text.trim().length > 0 && !this.committing;
    return v_flex()
      .id("bench-commit")
      .track_focus(this.handle)
      .size_full()
      .p(20)
      .gap(12)
      .text_color(t.foreground)
      .on_key_down((event, cx) => {
        if (event.key === "enter" && event.modifiers.platform) {
          cx.stop_propagation();
          this.commit(cx);
        }
      })
      .child(div().text_size(16).child(`Keep and commit ${name}'s changes`))
      .child(
        div()
          .text_size(13)
          .text_color(t.muted)
          .child(
            `These files changed while ${name} worked. The commit takes each file as it is now, including edits anyone else made to it. Other staged files stay staged and are not committed.`,
          ),
      )
      .child(
        v_flex()
          .id("bench-commit-files")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .p(4)
          .when(loading, (el) =>
            el.child(div().p(8).text_size(13).text_color(t.dim).child("Reading the changes…")),
          )
          .when(!loading && !files.length, (el) =>
            el.child(
              div().p(8).text_size(13).text_color(t.dim).child(`No uncommitted files from ${name}`),
            ),
          )
          .children(
            files.map((file) => {
              const included = !this.skipped.has(file.path);
              return control(
                `bench-commit-${file.path}`,
                h_flex()
                  .w_full()
                  .gap(9)
                  .items_center()
                  .child(icon(included ? "check" : "circle", 14, included ? t.working : t.dim))
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .font_family(codeFont())
                      .text_size(12)
                      .text_color(included ? t.foreground : t.dim)
                      .child(file.path),
                  )
                  .child(
                    div()
                      .flex_none()
                      .font_family(codeFont())
                      .text_size(11)
                      .text_color(t.muted)
                      .child(
                        file.binary
                          ? "binary"
                          : !file.counted
                            ? "new, lines not read"
                            : `${file.status === "untracked" ? "new " : ""}+${file.add} −${file.del}`,
                      ),
                  ),
                () => {
                  if (included) this.skipped.add(file.path);
                  else this.skipped.delete(file.path);
                  cx.notify();
                },
                { label: `${file.path}, ${included ? "in the commit" : "left out"}` },
              )
                .role("check_box")
                .selected(included)
                .w_full()
                .h(30)
                .px(8)
                .rounded(6)
                .hover((s) => s.bg(t.hover));
            }),
          ),
      )
      .child(
        Textarea.new(this.message)
          .w_full()
          .h(76)
          .text_size(13)
          .rounded(8)
          .border_1()
          .border_color(t.input)
          .bg(t.surface),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().text_size(12).text_color(t.blocked).child(this.error)),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_1())
          .child(
            keyButton("bench-commit-cancel", "Cancel", () => closeOverlay(props().overlay), {
              key: "Esc",
              label: "Cancel",
            }),
          )
          .child(
            keyButton(
              "bench-commit-go",
              this.committing
                ? "Committing…"
                : `Commit ${chosen.length} file${chosen.length === 1 ? "" : "s"}`,
              (cx) => this.commit(cx),
              {
                key: "⌘↵",
                primary: true,
                disabled: !ready,
                label: `Commit ${chosen.length} files`,
              },
            ),
          ),
      );
  }
}
