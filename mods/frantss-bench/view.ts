// The selected subtab's view in the worktree card: Chat or Files. It holds the keyboard letters
// the design's buttons show (K keep change, Y keep and commit, N send back, R reply, E edit, A
// start an agent) while the view itself has the keyboard, never while you type in a field. In
// Chat, the question card shown gets every key first (ChatView.questionKey); in Files, the tree
// gets the keys the letters leave (FilesView.key).
import type { AsyncContext, Context, Element, FocusHandle, KeyEvent } from "gpui-kit";
import { div } from "gpui-kit";
import { notify } from "herdr";
import { ChatView, keepAndCommit } from "./chat.ts";
import { FilesView } from "./files.ts";
import {
  activeSpace,
  activeWorktree,
  decisionFor,
  reply,
  selectNewAgent,
  WorktreeData,
  type Worktree,
} from "./shell.ts";
import { emptyState } from "./source.ts";
import { focusRequest, focusStillLatest, updateWorktree } from "./store.ts";
import { spaceFolder } from "./track.ts";
import { colors } from "./ui.ts";

// What a command acts on: the worktree on its machine, its tab, subtab, Files filter, and the
// change, file or side-panel path shown.
const commandContext = (wt: Worktree) =>
  JSON.stringify([
    wt.space.machine,
    wt.space.id,
    spaceFolder(wt.space),
    wt.tab && "id" in wt.tab ? wt.tab.id : (wt.tab?.kind ?? null),
    wt.sub,
    wt.view.filter,
    wt.view.hunk,
    wt.view.file,
    wt.view.code?.path ?? null,
  ]);

export class BenchView {
  handle: FocusHandle;
  data = new WorktreeData();
  files = new FilesView();
  chat: ChatView;
  focusSeen = 0;

  constructor(cx: AsyncContext) {
    this.handle = cx.focus_handle();
    this.chat = new ChatView(cx);
    // A click on a list row or code line hands the view the keyboard, for its letter keys.
    const focus = () => this.handle.focus();
    this.files.focusView = focus;
    this.files.focused = () => this.handle.is_focused();
  }

  close() {
    this.files.release();
    this.chat.release();
    this.handle.release();
  }

  // Commands can arrive before this block has drawn, since its data loads as it draws (a key
  // binding, or `herdr-app do` right after a reload). A command acts on the worktree, tab,
  // subtab and change shown when it arrived: its data is loaded first, from the same caches
  // drawing uses, and the command runs only if nothing newer arrived and that context is still
  // the one shown. A load that fails or takes too long says so.
  commandToken = 0;

  // Loads the data a command needs, for the context it arrived in. Every poll first checks that
  // the command is still the newest and that same context (worktree, folder, tab, subtab and
  // selection) still shows; errors count only once the current request has settled.
  async ready(
    context: string,
    token: number,
    cx: Context,
  ): Promise<{ ok: boolean; stale: boolean; reason: string }> {
    const stale = { ok: false, stale: true, reason: "" },
      fail = (reason: string) => ({ ok: false, stale: false, reason });
    for (let tries = 0; tries < 100; tries++) {
      const now = activeWorktree();
      if (token !== this.commandToken || !now || commandContext(now) !== context) return stale;
      this.data.load(now.space, cx);
      const { tracker, diff, recent } = this.data;
      if (tracker.status === "error") return fail(tracker.error ?? "The worktree can't be reached");
      if (tracker.status === "none") return fail("This worktree's folder is not in a Git checkout");
      if (this.data.place && !diff.loading && diff.error) return fail(diff.error);
      if (this.data.place && !recent.loading && recent.error) return fail(recent.error);
      if (this.data.place && this.data.changes && this.data.turns)
        return { ok: true, stale: false, reason: "" };
      await cx.sleep(50);
    }
    return fail("The worktree's changes are still loading. Try again in a moment.");
  }

  command(command: string, cx: Context) {
    if (command === "focus") this.handle.focus();
    const token = ++this.commandToken,
      origin = activeWorktree();
    if (!origin) return;
    const context = commandContext(origin),
      needsData =
        ["keep", "commit", "next-change", "prev-change"].includes(command) ||
        command.startsWith("open-code");
    // Still the newest command, with the context it was given in showing.
    const current = () => {
      const now = activeWorktree();
      return token === this.commandToken && now && commandContext(now) === context ? now : null;
    };
    cx.spawn(async (cx) => {
      if (needsData) {
        const state = await this.ready(context, token, cx);
        if (!state.ok) {
          // A newer command, or a changed context, ends this one quietly; only a failure of
          // this very command is reported.
          if (!state.stale && current())
            notify({
              title: `Couldn't ${command.replace(/[-:].*$/, "")}`,
              body: state.reason,
              level: "error",
            });
          return;
        }
      }
      const wt = current();
      if (!wt) return;
      const reviewing = wt.sub === "files" && wt.view.filter === "changed";
      if (command === "keep" && reviewing) this.files.keep(wt, this.data);
      else if (command === "commit" && decisionFor(wt, this.data)?.kind === "review")
        keepAndCommit(wt);
      else if (command === "send-back" && wt.agent) reply(wt, "send-back");
      else if (command === "edit" && wt.sub === "files") this.files.editShown();
      else if (command === "next-change" && reviewing) this.files.step(wt, this.data, 1);
      else if (command === "prev-change" && reviewing) this.files.step(wt, this.data, -1);
      else if (command.startsWith("open-code"))
        this.chat.openFirst(wt, this.data.place, command.slice(10) || null);
      else if (command === "close-code") updateWorktree(wt.space.id, () => ({ code: null }));
      else if (command === "earlier")
        updateWorktree(wt.space.id, (view) => ({ earlier: !view.earlier }));
      else if (command.startsWith("question:") && wt.sub === "chat")
        this.chat.questionKey(wt, command.slice("question:".length));
      else if (command === "stop" && wt.sub === "chat") this.chat.stop(wt);
      else if (command.startsWith("filter:") && wt.sub === "files") {
        const filter = command.slice("filter:".length);
        if (filter === "all" || filter === "changed")
          updateWorktree(wt.space.id, () => ({ filter }));
      }
      cx.notify();
    });
  }

  key(wt: Worktree, event: KeyEvent, cx: Context) {
    const held = event.modifiers;
    if (!this.handle.is_focused() || held.platform || held.control || held.alt) return;
    const decision = decisionFor(wt, this.data);
    const handled = () => cx.stop_propagation();
    const key = event.key,
      reviewing = wt.sub === "files" && wt.view.filter === "changed";
    if (key === "escape" && wt.sub === "chat" && wt.view.code) {
      updateWorktree(wt.space.id, () => ({ code: null }));
      handled();
    } else if (wt.sub === "chat" && this.chat.questionKey(wt, key)) {
      handled();
    } else if (reviewing && key === "k") {
      this.files.keep(wt, this.data);
      handled();
    } else if (key === "y" && decision?.kind === "review") {
      keepAndCommit(wt);
      handled();
    } else if (key === "n" && decision?.kind === "review") {
      reply(wt, "send-back");
      handled();
    } else if (key === "r" && wt.agent) {
      reply(wt, "reply");
      handled();
    } else if (key === "e" && wt.sub === "files") {
      this.files.editShown();
      handled();
    } else if (wt.sub === "files" && this.files.key(event, this.data, cx)) {
      handled();
    } else if (key === "a" && !wt.agents.length) {
      selectNewAgent(wt);
      handled();
    }
    cx.notify();
  }

  render(cx: Context): Element {
    const t = colors(),
      wt = activeWorktree();
    this.data.load(activeSpace(), cx);
    const to = wt ? { space: wt.space.id, address: null } : null,
      request = to ? focusRequest("view", this.focusSeen, to) : null;
    if (request) {
      this.focusSeen = request.at;
      // `cx.spawn` runs its body at once; focus moves after this render, only for the newest
      // request while the same worktree's same subtab shows (not a full terminal).
      const sub = wt.sub;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        const now = activeWorktree();
        if (
          focusStillLatest("view", request.at, to) &&
          now?.space.id === to.space &&
          !now.full &&
          now.sub === sub
        )
          this.handle.focus();
      });
    }
    let body: Element;
    if (!wt) body = emptyState("Open a project to start");
    else if (wt.sub === "files")
      body = this.files.render(wt, this.data, Boolean(wt.view.drawer), cx);
    else body = this.chat.render(wt, this.data, cx);
    return (
      div()
        .id("bench-view")
        .track_focus(this.handle)
        .tab_index(0)
        .role("region")
        .accessibility_label(wt ? `${wt.sub[0].toUpperCase()}${wt.sub.slice(1)}` : "Worktree")
        .on_key_down((event, cx) => wt && this.key(wt, event, cx))
        .size_full()
        .flex()
        .overflow_hidden()
        .relative()
        .text_color(t.foreground)
        .child(body)
        // While the region itself has the keyboard (not a field inside it), a 1px inset ring drawn
        // over its edge: out of the flow, so nothing in the body moves.
        .when(this.handle.is_focused(), (el) =>
          el.child(div().absolute().inset_0().border_1().border_color(t.accent)),
        )
    );
  }
}
