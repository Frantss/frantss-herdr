// Chat: the selected agent's recorded conversation, from its own session file. The latest turn
// shows your message, the agent's replies and its tool calls; earlier turns fold behind a row. A
// tool row with a file opens it beside the conversation with its uncommitted changes, and any other
// tool row opens its recorded output; nothing recorded is run again. Below, the dock: what the agent
// is doing, then the composer, with the review decision or the agent's pending question in it.
// The New agent tab is here too: a task, the agent to start, and its worktree.
import type { AsyncContext, Color, Context, Element } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState, TextView } from "gpui-base";
import type { AgentInfo } from "herdr";
import { agents, appHome, exec, hc, notify, openOverlay, panes, spaces, terminals } from "herdr";
import { nextAgentName } from "./agent-names.ts";
import { loadAgentTranscript, type TranscriptSnapshot } from "./agent-transcript.ts";
import { agentArgv } from "./agent-launch.ts";
import { codeRows, Drafts, elapsed, errorText, textLines } from "./code.ts";
import {
  askQuestion,
  chatTurns,
  pendingAsk,
  toolMeta,
  toolObject,
  VERBS,
  worktreePath,
  type ChatPart,
  type ChatTurn,
  type ToolKind,
  type ToolRow,
} from "./conversation.ts";
import { fileMarks, fileModel, turnAddress, type DiffFile, type FileModel } from "./data.ts";
import { cachedAgents, refreshAgents, type KnownAgent } from "./known-agents.ts";
import { threadTitle } from "./pane-names.ts";
import {
  activeWorktree,
  agentName,
  decisionFor,
  noteStatus,
  selectAgent,
  typeHere,
  worktreeOf,
  type Worktree,
  type WorktreeData,
} from "./shell.ts";
import { changeLook, CodeView, codeHead, emptyState, FileColors, withNotes } from "./source.ts";
import {
  focusRequest,
  focusStillLatest,
  lineNotes,
  revision,
  updateWorktree,
  type Place,
} from "./store.ts";
import { stopTerminal } from "./subnav.ts";
import { Loader } from "./track.ts";
import {
  chip,
  colors,
  control,
  glyph,
  GLYPHS,
  icon,
  codeFont,
  NERD,
  panel,
  pillButton,
  stateIcon,
} from "./ui.ts";

// Each tool row's Nerd Font glyph.
const TOOL_GLYPHS: Record<ToolKind, string> = {
  read: GLYPHS.read,
  search: GLYPHS.search,
  edit: GLYPHS.edit,
  run: GLYPHS.run,
  ask: GLYPHS.ask,
  other: GLYPHS.agent,
};

// While an agent works its session grows without a status change, so Chat reads it this often.
const WORKING_POLL_MS = 4000;
const THREAD = 880;
const DOCK = 736;
const SIDE_CHAT = 600;
const SIDE_THREAD = 552;

// Keep and commit (Y) opens the commit popup with the agent's changes; Send back (N) and Reply go
// to the selected agent's composer (shell.ts reply).
export function keepAndCommit(wt: Worktree) {
  if (!wt.agent) return;
  openOverlay({
    mod: "frantss-bench",
    kind: "dialog",
    width: 560,
    height: 460,
    props: { role: "commit", space: wt.space.id, agent: wt.agent.address },
  });
}

export class ChatView {
  transcript = new Loader<TranscriptSnapshot>();
  model = new Loader<FileModel>();
  syntax = new FileColors();
  code = new CodeView();
  // The worktree's changed files as last drawn, for the colors of edited files' names.
  changes: DiffFile[] | null = null;
  composer: TextareaState;
  task: TextareaState;
  // Each agent's unsent draft, kept in this copy's storage across restarts; one is open.
  drafts = new Drafts({
    get: (key) => localStorage.getItem(`draft:${key}`),
    set: (key, text) => localStorage.setItem(`draft:${key}`, text),
    remove: (key) => localStorage.removeItem(`draft:${key}`),
  });
  mode: "reply" | "send-back" = "reply";
  sending = false;
  sendError: string | null = null;
  focusSeen = 0;
  hidden: string | null = null;
  // The question card drawn last (its worktree, agent and question), which its keys act on.
  drawnAsk: { space: string; agent: string; id: string } | null = null;
  // The New agent tab: the program chosen, its list, and a launch waiting for its agent.
  program: string | null = null;
  // Installed agents per machine, and machines being asked.
  programs = new Map<string, KnownAgent[]>();
  asking = new Set<string>();
  // Each worktree's unsent New agent task (by space id), kept across restarts; one is open. The
  // same generations as the composer's drafts: a launch clears only the task it started with.
  tasks = new Drafts({
    get: (key) => localStorage.getItem(`task:${key}`),
    set: (key, text) => localStorage.setItem(`task:${key}`, text),
    remove: (key) => localStorage.removeItem(`task:${key}`),
  });
  choosing = false;
  // Launches by worktree (space id): the task generation started, and the exact terminal Herdr
  // made for it (null while it answers; `shown` once its pane appeared). One per worktree.
  launching = new Map<
    string,
    { version: number; at: number; terminal: string | null; shown: boolean }
  >();

  constructor(cx: AsyncContext) {
    this.composer = TextareaState.new({ rows: 1 });
    this.composer.set_auto_grow(1, 6);
    this.composer.on("change", (_e, cx) => {
      this.drafts.edit(this.composer.value());
      cx.notify();
    });
    // Submit sends to the agent the composer was last drawn for, never one chosen since.
    this.composer.on("submit", (_e, cx) => {
      const target = this.target;
      if (target && target.agent.address === this.drafts.key)
        this.send(target.wt, target.agent, cx);
    });
    this.task = TextareaState.new({ placeholder: "Describe the task", rows: 2 });
    this.task.on("change", (_e, cx) => {
      this.tasks.edit(this.task.value());
      cx.notify();
    });
    cx.timer.every(WORKING_POLL_MS, (cx) => {
      if (this.watching) cx.notify();
    });
  }

  // An agent is working in the shown Chat, so its session is read again on the timer.
  watching = false;
  target: { wt: Worktree; agent: AgentInfo } | null = null;
  // The transcript's latest tool call, the only one an unresolved result can mean "running".
  lastTool: string | null = null;

  release() {
    this.code.release();
    this.composer.release();
    this.task.release();
  }

  snapshot(
    wt: Worktree,
    data: WorktreeData,
    agent: AgentInfo,
    cx: Context,
  ): TranscriptSnapshot | null {
    const on = wt.space.machine ?? null,
      record = terminals().find((terminal) => terminal.address === agent.address),
      tick = agent.status === "working" ? Math.floor(Date.now() / WORKING_POLL_MS) : 0,
      turns = (data.turns?.turns ?? []).filter((turn) => turnAddress(turn, on) === agent.address),
      key = JSON.stringify([
        agent.address,
        agent.status,
        agent.seq,
        tick,
        record?.labels?.["frantss.session"] ?? null,
        record?.labels?.["frantss.session.leaf"] ?? null,
        turns.length,
      ]);
    this.watching = agent.status === "working";
    this.transcript.want(
      key,
      () =>
        loadAgentTranscript(record ?? { address: agent.address, app: agent.app }, {
          on,
          recordedTurns: turns.map(({ agent, session, terminal, startedAt, status }) => ({
            agent,
            session,
            terminal,
            startedAt,
            status,
          })),
        }),
      cx,
    );
    return this.transcript.for(`[${JSON.stringify(agent.address)},`);
  }

  // Opens a tool row's file (or its output) beside the conversation.
  open(wt: Worktree, row: ToolRow, place: Place | null) {
    const path = place ? worktreePath(row.path, place.root) : null;
    updateWorktree(wt.space.id, () => ({
      code: { path: path ?? "", line: path ? (row.line ?? null) : null, item: row.id },
    }));
  }

  // The `open-code` command: a path in the worktree, else the latest in-worktree file a tool of
  // the shown agent touched. Every path is checked against the worktree first.
  openFirst(wt: Worktree, place: Place | null, path: string | null) {
    if (!place || !wt.agent) return;
    if (path) {
      const inside = worktreePath(path, place.root);
      if (inside)
        updateWorktree(wt.space.id, () => ({ code: { path: inside, line: null, item: null } }));
      return;
    }
    const snapshot = this.transcript.for(`[${JSON.stringify(wt.agent.address)},`);
    const rows = chatTurns(snapshot?.items ?? []).flatMap((turn) =>
      turn.parts.flatMap((part) => (part.kind === "tools" ? part.rows : [])),
    );
    const row = [...rows].reverse().find((each) => worktreePath(each.path, place.root));
    if (row) this.open(wt, row, place);
  }

  // The snapshot is the load asked for just now (not an earlier one kept while it runs), read
  // from the terminal's own session label, whole, with no branch or read uncertainty.
  verified(snapshot: TranscriptSnapshot | null) {
    return (
      Boolean(snapshot) &&
      this.transcript.valueKey === this.transcript.key &&
      snapshot.provenance === "labelled" &&
      !snapshot.warning &&
      !snapshot.error &&
      !snapshot.truncated
    );
  }

  send(wt: Worktree, agent: AgentInfo, cx: Context) {
    const text = this.drafts.text.trim(),
      version = this.drafts.version;
    if (!text || this.sending || this.drafts.key !== agent.address) return;
    const name = agentName(wt, agent);
    this.sending = true;
    this.sendError = null;
    cx.spawn(async (cx) => {
      try {
        // A blocked agent's prompt is a question for you: hc refuses to type into it.
        const result = await hc(["send", agent.address, text]);
        if (result.code !== 0)
          throw new Error((result.stderr || result.stdout).trim() || "hc send failed");
        // Only the draft generation that was sent leaves, open or saved; anything typed since stays.
        if (this.drafts.sent(agent.address, version)) {
          this.composer.set_value("");
          this.drafts.settle();
          this.mode = "reply";
        }
      } catch (error) {
        if (this.drafts.key === agent.address)
          this.sendError = `Not sent to ${name}: ${errorText(error)}. Your message is kept.`;
        else notify({ title: `Not sent to ${name}`, body: errorText(error), level: "error" });
      } finally {
        this.sending = false;
        cx.notify();
      }
    });
  }

  // A key for the question card shown (view.ts sends every unmodified key while Chat has the
  // keyboard, and the `question:<key>` command, here first): Esc hides the card, to answer in a
  // normal reply. The recorded choices are read only, so every other key goes on. Returns whether
  // the key was taken.
  questionKey(wt: Worktree, key: string): boolean {
    const drawn = this.drawnAsk;
    if (key !== "escape" || drawn?.space !== wt.space.id || drawn.agent !== wt.agent?.address)
      return false;
    this.hidden = drawn.id;
    return true;
  }

  // Stop (the dock's stop button): the agent's own stop key, while it works.
  stop(wt: Worktree) {
    const agent = wt.agent;
    if (agent?.status === "working") void stopTerminal(agent.address, agentName(wt, agent));
  }

  toolRow(
    wt: Worktree,
    row: ToolRow,
    place: Place | null,
    agent: AgentInfo,
    last: boolean,
  ): Element {
    const t = colors(),
      kind = row.kind,
      // In progress: recorded so, or the latest call, still without a result, while the agent works.
      running =
        row.pending === true ||
        (last && row.result === undefined && agent.status === "working" && kind !== "ask"),
      verb = kind === "other" ? row.name : VERBS[kind][running ? 1 : 0],
      object = toolObject(row),
      meta = toolMeta(row),
      selected = wt.view.code?.item === row.id,
      path = place ? worktreePath(row.path, place.root) : null,
      opens = Boolean(path) || row.result !== undefined,
      // An edited file's name is amber while it is modified, green while it is new.
      tone =
        (kind === "edit" && path
          ? changeLook(this.changes?.find((each) => each.path === path))?.tone
          : null) ?? t.muted;
    const mark = running
      ? glyph(GLYPHS.spinner, 14, t.working)
      : glyph(TOOL_GLYPHS[kind], 14, kind === "ask" ? t.blocked : t.muted);
    const ask =
      kind === "ask" && row.result === undefined && row.at
        ? elapsed(Date.now() - Date.parse(row.at))
        : null;
    return control(
      `bench-tool-${row.id}`,
      h_flex()
        .w_full()
        .gap(9)
        .items_center()
        .font_family(NERD)
        .child(mark)
        .child(div().flex_none().text_size(13).text_color(t.foreground).child(verb))
        .child(
          div().min_w(0).flex_shrink(1).truncate().text_size(13).text_color(tone).child(object),
        )
        .child(div().flex_1().min_w(0))
        .when(Boolean(meta), (el) =>
          el.child(
            div()
              .flex_none()
              .text_size(12)
              .text_color(meta.tone === "blocked" ? t.blocked : t.dim)
              .child(meta.text),
          ),
        )
        .when(Boolean(ask), (el) =>
          el.child(div().flex_none().text_size(12).text_color(t.dim).child(ask)),
        ),
      () => opens && this.open(wt, row, place),
      {
        label: `${verb} ${object}${opens ? `. ${path ? "Open the file" : "Show its output"}` : ""}`,
        tooltip: row.path ?? row.command ?? undefined,
        disabled: !opens,
      },
    )
      .w_full()
      .h(30)
      .px(8)
      .rounded(6)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected && opens, (el) => el.hover((s) => s.bg(t.hover)));
  }

  part(
    wt: Worktree,
    part: ChatPart,
    place: Place | null,
    agent: AgentInfo,
    width: number,
  ): Element {
    const t = colors();
    if (part.kind === "user")
      return h_flex()
        .w_full()
        .justify_end()
        .child(
          div()
            // Text wraps at 560px beside the full thread, 380px beside the code panel.
            .max_w(width === SIDE_THREAD ? 380 + 32 : 560 + 32)
            .px(16)
            .py(10)
            .rounded(18)
            .bg(t.surface)
            .font_family(NERD)
            .text_size(14)
            .line_height("20px")
            .text_color(t.foreground)
            .child(part.item.text),
        );
    // The agent's reply is Markdown (lists, code fences); Herdr's own Markdown view draws it,
    // as Files does for .md files. Your messages stay plain text.
    if (part.kind === "assistant")
      return TextView.markdown(`bench-reply-${part.item.id}`, part.item.text)
        .selectable(true)
        .w_full()
        .font_family(NERD)
        .text_size(14)
        .line_height("21px")
        .text_color(t.foreground);
    return v_flex()
      .w_full()
      .children(
        part.rows.map((row) => this.toolRow(wt, row, place, agent, row.id === this.lastTool)),
      );
  }

  notices(
    snapshot: TranscriptSnapshot | null,
    loader: Loader<TranscriptSnapshot>,
    name: string,
  ): Element[] {
    const t = colors(),
      lines: { text: string; tone: Color }[] = [];
    if (!snapshot)
      lines.push({
        text: loader.error
          ? `Can't read ${name}'s conversation: ${loader.error}`
          : `Reading ${name}'s conversation…`,
        tone: loader.error ? t.blocked : t.dim,
      });
    else {
      if (snapshot.provenance === "last-recorded")
        lines.push({
          text: `From ${name}'s last recorded session; the session it runs now isn't verified.`,
          tone: t.done,
        });
      if (snapshot.warning) lines.push({ text: snapshot.warning, tone: t.done });
      if (snapshot.error)
        lines.push({ text: snapshot.error, tone: snapshot.items.length ? t.dim : t.blocked });
      if (snapshot.truncated)
        lines.push({
          text: "Older history isn't shown: the session is longer than the bench reads.",
          tone: t.dim,
        });
    }
    return lines.map((line) => div().w_full().text_size(12).text_color(line.tone).child(line.text));
  }

  status(
    wt: Worktree,
    agent: AgentInfo,
    turns: ChatTurn[],
    ask: ToolRow | null,
    whole: boolean,
  ): Element {
    const t = colors(),
      tab = wt.space.tabs.find((each) => each.id === agent.tab),
      now = Date.now();
    let mark: Element, time: string, text: string;
    if (agent.status === "working") {
      mark = glyph(GLYPHS.spinner, 14, t.working);
      time = tab?.working_since ? elapsed(now - tab.working_since, true) : "";
      // The agent's own title, without spinner glyphs or program prefixes, as the rail shows it.
      text = threadTitle(agent.title, agent.program) || "Working";
    } else if (agent.status === "blocked") {
      mark = glyph(GLYPHS.ask, 14, t.blocked);
      time = tab?.changed_at ? elapsed(now - tab.changed_at) : "";
      text = ask ? "Waiting for your answer" : `${agentName(wt, agent)} needs you in its terminal`;
    } else {
      mark = glyph(GLYPHS.check, 14, t.muted);
      time = tab?.changed_at ? elapsed(now - tab.changed_at) : "";
      // The ordinal only when the whole session was read; a cut history can't count turns.
      const count = whole ? turns.filter((turn) => turn.parts[0]?.kind === "user").length : 0;
      text = count ? `Finished turn ${count}` : "Finished";
    }
    return h_flex()
      .h(22)
      .px(4)
      .gap(9)
      .items_center()
      .font_family(NERD)
      .child(mark)
      .when(Boolean(time), (el) =>
        el
          .child(div().text_size(12).text_color(t.muted).child(time))
          .child(div().w(1).h(12).bg(t.input)),
      )
      .child(div().min_w(0).truncate().text_size(13).text_color(t.muted).child(text));
  }

  // The agent's pending question, as recorded: the question, its choices when the call lists
  // them, and the way to answer. Answers go through the agent's own terminal, since its prompt
  // takes keys the bench can't map safely.
  question(wt: Worktree, agent: AgentInfo, ask: ToolRow): Element {
    const t = colors(),
      name = agentName(wt, agent),
      own = panes().find((pane) => pane.terminal === agent.address);
    return v_flex()
      .w_full()
      .child(
        v_flex()
          .px(20)
          .pt(16)
          .pb(10)
          .gap(8)
          .child(
            h_flex()
              .h(20)
              .px(7)
              .rounded(4)
              .items_center()
              .bg(t.blocked)
              .text_size(12)
              .text_color(t.chrome)
              .child("Question"),
          )
          .child(div().text_size(16).text_color(t.foreground).child(askQuestion(ask))),
      )
      .when(Boolean(ask.options?.length), (el) =>
        el.child(
          v_flex()
            .px(10)
            .pb(10)
            .gap(2)
            .role("list")
            .accessibility_label("Choices the agent offered")
            .children(
              ask.options.map((option, index) =>
                h_flex()
                  .px(10)
                  .py(9)
                  .gap(11)
                  .items_center()
                  .rounded(10)
                  .child(div().size(16).flex_none().rounded(8).border_1().border_color(t.input))
                  .child(
                    h_flex()
                      .flex_1()
                      .min_w(0)
                      .gap(10)
                      .items_center()
                      .child(
                        div()
                          .flex_none()
                          .text_size(14)
                          .text_color(t.foreground)
                          .child(option.label),
                      )
                      .when(Boolean(option.description), (row) =>
                        row.child(
                          div()
                            .min_w(0)
                            .truncate()
                            .text_size(13)
                            .text_color(t.muted)
                            .child(option.description),
                        ),
                      ),
                  )
                  .child(
                    div()
                      .font_family(codeFont())
                      .text_size(12)
                      .text_color(t.dim)
                      .child(String(index + 1)),
                  ),
              ),
            ),
        ),
      )
      .child(
        h_flex()
          .px(16)
          .pt(10)
          .pb(12)
          .gap(8)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .child(
            control(
              "bench-question-hide",
              div().text_size(13).text_color(t.muted).child("Hide"),
              () => {
                this.hidden = ask.id;
              },
              { label: "Hide the question; reply normally" },
            ),
          )
          .child(div().text_size(12).font_family(codeFont()).text_color(t.dim).child("Esc"))
          .child(div().flex_1().min_w(0))
          .child(
            div()
              .min_w(0)
              .truncate()
              .text_size(12)
              .text_color(t.dim)
              .child(`${name} takes the answer in its terminal`),
          )
          .child(
            pillButton(
              "bench-question-answer",
              "Answer in terminal",
              () => own && typeHere(wt, own),
              {
                primary: true,
                label: `Answer ${name} in its terminal`,
                disabled: !own,
              },
            ),
          ),
      );
  }

  dock(
    wt: Worktree,
    data: WorktreeData,
    agent: AgentInfo,
    snapshot: TranscriptSnapshot | null,
    turns: ChatTurn[],
    width: number,
  ): Element {
    const t = colors(),
      name = agentName(wt, agent),
      decision = decisionFor(wt, data),
      // A question shows as current only from the exact session load asked for just now, read
      // from the terminal's own label, whole and without branch or read uncertainty; otherwise
      // the terminal is the way to it.
      ask = this.verified(snapshot) ? pendingAsk(turns, agent) : null,
      whole = Boolean(snapshot) && !snapshot.truncated,
      compact = width === SIDE_THREAD,
      asking = Boolean(ask) && this.hidden !== ask.id,
      working = agent.status === "working",
      placeholder =
        this.mode === "send-back"
          ? `What should ${name} change?`
          : working
            ? `Queue a message for ${name}`
            : `Reply to ${name}`;
    this.target = { wt, agent };
    this.drawnAsk = asking ? { space: wt.space.id, agent: agent.address, id: ask.id } : null;
    const card = v_flex()
      .w_full()
      .rounded(18)
      .border_1()
      .border_color(asking ? t.blocked : t.input)
      .bg(t.surface)
      .overflow_hidden();
    // As wide as `width`, or the chat column when that is narrower (a zoomed UI), never past it.
    if (asking)
      return v_flex()
        .w_full()
        .max_w(width)
        .pb(20)
        .gap(8)
        .child(this.status(wt, agent, turns, ask, whole))
        .child(card.child(this.question(wt, agent, ask)));
    const review = decision?.kind === "review" ? decision : null;
    return v_flex()
      .w_full()
      .max_w(width)
      .pb(20)
      .gap(8)
      .child(this.status(wt, agent, turns, ask, whole))
      .child(
        card
          // Blocked without a verified recorded question: what it waits on is in its terminal.
          .when(agent.status === "blocked", (el) => {
            const own = panes().find((pane) => pane.terminal === agent.address);
            return el.child(
              h_flex()
                .pl(16)
                .pr(12)
                .py(12)
                .gap(10)
                .items_center()
                .border_b(1)
                .border_color(t.border)
                .child(stateIcon("blocked"))
                .child(
                  div()
                    .min_w(0)
                    .truncate()
                    .font_family(NERD)
                    .text_size(14)
                    .child(`${name} needs you in its terminal`),
                )
                .child(div().flex_1().min_w(0))
                .child(
                  pillButton(
                    "bench-chat-open-terminal",
                    "Open terminal",
                    () => own && typeHere(wt, own),
                    {
                      primary: true,
                      label: `Open ${name}'s terminal to answer it`,
                      disabled: !own,
                    },
                  ),
                ),
            );
          })
          .when(Boolean(review), (el) => {
            const question = h_flex()
                .min_w(0)
                .gap(compact ? 9 : 10)
                .items_center()
                .child(stateIcon(agent.status === "idle" ? "done" : agent.status))
                .child(
                  div()
                    .min_w(0)
                    .truncate()
                    .font_family(NERD)
                    .text_size(14)
                    .child(
                      `Keep ${name}'s ${review.count === 1 ? "change" : `${review.count} changes`}?`,
                    ),
                ),
              sendBack = pillButton(
                "bench-chat-send-back",
                "Send back",
                () => {
                  this.mode = "send-back";
                  this.composer.focus();
                },
                { key: "N", label: `Send the changes back to ${name} with a note` },
              ),
              keep = pillButton("bench-chat-keep", "Keep and commit", () => keepAndCommit(wt), {
                key: "Y",
                primary: true,
                label: "Keep and commit: review the files and message first",
              });
            // Beside the code panel the question sits above its answers, Keep first; full width
            // they share one row, Keep last.
            return el.child(
              compact
                ? v_flex()
                    .px(14)
                    .py(12)
                    .gap(10)
                    .border_b(1)
                    .border_color(t.border)
                    .child(question)
                    .child(h_flex().gap(8).items_center().child(keep).child(sendBack))
                : h_flex()
                    .pl(16)
                    .pr(12)
                    .py(12)
                    .gap(10)
                    .items_center()
                    .border_b(1)
                    .border_color(t.border)
                    .child(question)
                    .child(div().flex_1().min_w(0))
                    .child(sendBack)
                    .child(keep),
            );
          })
          .child(
            div()
              .px(18)
              .pt(14)
              .pb(10)
              .on_key_down((event, cx) => {
                if (event.key === "enter" && !event.modifiers.shift && !event.modifiers.alt) {
                  cx.stop_propagation();
                  this.send(wt, agent, cx);
                }
              })
              .relative()
              // The textarea has no placeholder of its own that can change, so the hint sits under it.
              .when(!this.drafts.text, (el) =>
                el.child(
                  div()
                    .absolute()
                    .top(14)
                    .left(18)
                    .font_family(NERD)
                    .text_size(14)
                    .text_color(t.dim)
                    .child(placeholder),
                ),
              )
              .child(
                Textarea.new(this.composer)
                  .w_full()
                  .font_family(NERD)
                  .text_size(14)
                  .text_color(t.foreground)
                  .accessibility_label(placeholder),
              ),
          )
          .when(Boolean(this.sendError), (el) =>
            el.child(div().px(18).pb(6).text_size(12).text_color(t.blocked).child(this.sendError)),
          )
          .child(
            h_flex()
              .px(10)
              .pb(10)
              .gap(6)
              .items_center()
              .when(Boolean(snapshot?.model), (el) => el.child(chip(snapshot.model)))
              .when(Boolean(snapshot?.effort), (el) => el.child(chip(snapshot.effort)))
              .child(div().flex_1().min_w(0))
              .child(
                this.drafts.text.trim() || !working
                  ? control(
                      "bench-chat-send",
                      icon("arrow-up", 15, this.drafts.text.trim() ? t.foreground : t.dim),
                      (cx) => this.send(wt, agent, cx),
                      {
                        label: `Send to ${name}`,
                        disabled: !this.drafts.text.trim() || this.sending,
                      },
                    )
                      .size(30)
                      .justify_center()
                      .rounded(15)
                      .bg(t.hover)
                  : control(
                      "bench-chat-stop",
                      icon("square", 14, t.foreground),
                      () => void stopTerminal(agent.address, name),
                      { label: `Stop ${name}: press its stop key`, tooltip: "Stop" },
                    )
                      .size(30)
                      .justify_center()
                      .rounded(15)
                      .bg(t.hover),
              ),
          ),
      );
  }

  side(wt: Worktree, data: WorktreeData, place: Place, turns: ChatTurn[], cx: Context): Element {
    const t = colors(),
      code = wt.view.code,
      close = control(
        "bench-code-close",
        h_flex()
          .gap(8)
          .items_center()
          .child(div().font_family(codeFont()).text_size(12).text_color(t.muted).child("Esc"))
          .child(icon("x", 15, t.muted)),
        () => updateWorktree(wt.space.id, () => ({ code: null })),
        { label: "Close the side panel", tooltip: "Close" },
      );
    if (!code.path) {
      const row = turns
        .flatMap((turn) => turn.parts.flatMap((part) => (part.kind === "tools" ? part.rows : [])))
        .find((each) => each.id === code.item);
      const text = row?.result ?? row?.text ?? "";
      const lines = textLines(text);
      return panel(true)
        .flex_1()
        .min_w(0)
        .h_full()
        .child(
          codeHead(row ? `${VERBS[row.kind][0] || row.name} ${toolObject(row)}` : "Output", [
            close,
          ]),
        )
        .child(
          !row
            ? emptyState("This output is no longer in the conversation")
            : !lines.length
              ? emptyState("No output was recorded")
              : this.code.render({
                  id: "bench-output",
                  rows: codeRows(lines, null),
                  diff: false,
                  selected: null,
                  target: code.item,
                  targetLine: null,
                }),
        );
    }
    // The saved path is checked again where it is read: only a path inside this worktree opens.
    const inside = worktreePath(code.path, place.root);
    if (inside !== code.path)
      return panel(true)
        .flex_1()
        .min_w(0)
        .h_full()
        .child(codeHead(code.path, [close]))
        .child(emptyState("This path isn't in this worktree, so it isn't opened here."));
    const rev = revision(place);
    this.model.want(
      JSON.stringify([place.key, code.path, rev]),
      () => fileModel(place, code.path, rev),
      cx,
    );
    const model = this.model.for(JSON.stringify([place.key, code.path]).slice(0, -1)),
      file = data.changes?.files.find((each) => each.path === code.path),
      marks = fileMarks(file, model?.text != null ? model.lines : null),
      first = marks ? Math.min(...marks.added, ...marks.removed.keys()) : null,
      tone = changeLook(file)?.tone ?? null,
      syntax = this.syntax.for(place, code.path, rev, file, marks, cx);
    return panel(true)
      .flex_1()
      .min_w(0)
      .h_full()
      .child(codeHead(code.path, [close], tone))
      .child(
        !model
          ? emptyState(
              this.model.error
                ? `Can't open ${code.path}: ${this.model.error}`
                : `Opening ${code.path}…`,
            )
          : model.error && file?.status !== "deleted"
            ? emptyState(`Can't show ${code.path}: ${model.error}`)
            : this.code.render({
                id: "bench-side",
                rows: withNotes(
                  codeRows(file?.status === "deleted" ? [] : model.lines, marks),
                  lineNotes().filter((note) => note.place === place.key && note.path === code.path),
                ),
                diff: true,
                selected: code.line,
                target: JSON.stringify([place.key, code.path, code.line, code.item]),
                targetLine: code.line ?? (Number.isFinite(first) ? first : null),
                ...syntax,
                noteStatus,
              }),
      );
  }

  // The New agent tab: what to do, which agent, started in this worktree as its own tab.
  newAgent(wt: Worktree, place: Place | null): Element {
    const t = colors(),
      machine = wt.space.machine ?? "",
      // Only agents installed on this worktree's machine.
      programs =
        this.programs.get(machine) ?? cachedAgents(machine).filter((agent) => agent.installed),
      program = programs.find((each) => each.key === this.program) ?? programs[0] ?? null,
      starting = this.launching.has(wt.space.id),
      ready = Boolean(this.tasks.text.trim() && program && place && !starting);
    // Starts in the worktree this view was drawn for, with the task its box holds then. A second
    // press before the next render finds the launch already recorded. `run` answers nothing, so the
    // tab is made through Herdr's own command line, for this window (its app home), which answers
    // with the new terminal's address: the launch is that exact terminal, never a look-alike.
    const start = (cx: Context) => {
      const space = wt.space.id;
      if (!ready || this.launching.has(space) || this.tasks.key !== space) return;
      const task = this.tasks.text.trim(),
        // The new agent's name from the chosen name list (agent-names.ts); none leaves it unnamed.
        name = nextAgentName(),
        launch = { version: this.tasks.version, at: Date.now(), terminal: null, shown: false };
      this.launching.set(space, launch);
      cx.spawn(async (cx) => {
        try {
          const argv = agentArgv(program.run),
            args = { space, folder: place.root, argv, task, ...(name ? { name } : {}) },
            result = await exec("env", [
              `HERDR_APP_HOME=${appHome()}`,
              "herdr-app",
              "do",
              "tab.new",
              JSON.stringify(args),
            ]),
            reply = JSON.parse(result.stdout.trim() || "{}");
          if (result.code !== 0 || typeof reply.terminal !== "string")
            throw new Error(reply.error || result.stderr.trim() || "Herdr made no terminal");
          if (this.launching.get(space) === launch) launch.terminal = reply.terminal;
        } catch (error) {
          // The task stays in the box.
          if (this.launching.get(space) === launch) this.launching.delete(space);
          notify({
            title: `Couldn't start ${program.name}`,
            body: errorText(error),
            level: "error",
          });
        }
        cx.notify();
      });
    };
    return v_flex()
      .size_full()
      .px(16)
      .pb(40)
      .items_center()
      .justify_center()
      .child(
        // As wide as the dock, or the body when that is narrower (a zoomed UI), never past it.
        v_flex()
          .w_full()
          .max_w(DOCK)
          .gap(20)
          .items_center()
          .child(
            v_flex()
              .gap(6)
              .items_center()
              .child(div().text_size(30).text_color(t.foreground).child("What should change?"))
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(icon("git-branch", 13, t.muted))
                  .child(
                    div()
                      .font_family(codeFont())
                      .text_size(13)
                      .text_color(t.muted)
                      .child(wt.space.branch || wt.space.name),
                  ),
              ),
          )
          .child(
            v_flex()
              .w_full()
              .rounded(18)
              .border_1()
              .border_color(t.input)
              .bg(t.surface)
              .child(
                div()
                  .h(76)
                  .px(16)
                  .py(14)
                  .on_key_down((event, cx) => {
                    if (event.key === "enter" && event.modifiers.platform) {
                      cx.stop_propagation();
                      start(cx);
                    }
                  })
                  .child(
                    Textarea.new(this.task)
                      .size_full()
                      .font_family(NERD)
                      .text_size(14)
                      .text_color(t.foreground)
                      .accessibility_label("Describe the task"),
                  ),
              )
              .child(
                h_flex()
                  .px(10)
                  .pb(10)
                  .gap(6)
                  .items_center()
                  .children(
                    (this.choosing ? programs : program ? [program] : []).map((each) =>
                      control(
                        `bench-program-${each.key}`,
                        h_flex()
                          .gap(6)
                          .items_center()
                          .child(div().text_size(12).text_color(t.foreground).child(each.key))
                          .when(!this.choosing, (el) => el.child(icon("chevron-down", 12, t.dim))),
                        () => {
                          if (this.choosing) this.program = each.key;
                          this.choosing = !this.choosing;
                        },
                        {
                          label: this.choosing
                            ? `Start ${each.name}`
                            : `Agent: ${each.name}. Choose another`,
                          tooltip: each.name,
                        },
                      )
                        .h(28)
                        .px(10)
                        .rounded(14)
                        .border_color(each === program && this.choosing ? t.accent : t.border),
                    ),
                  )
                  .when(!programs.length, (el) =>
                    el.child(
                      div().text_size(12).text_color(t.dim).child("Looking for installed agents…"),
                    ),
                  )
                  .child(div().flex_1().min_w(0))
                  .child(
                    control(
                      "bench-new-start",
                      icon("arrow-up", 15, ready ? t.accent_foreground : t.dim),
                      (cx) => start(cx),
                      {
                        label: program ? `Start ${program.name} with this task` : "Start the agent",
                        disabled: !ready,
                      },
                    )
                      .size(30)
                      .justify_center()
                      .rounded(15)
                      .bg(ready ? t.accent : t.hover),
                  ),
              ),
          ),
      );
  }

  // A launch settles only on its own terminal, the one Herdr answered with, once it reports as an
  // agent. Then the task leaves that worktree's box and storage only if it is still the generation
  // started (a newer task, even in the same words, stays), and the agent takes the tab only while
  // that worktree still shows New agent. If that terminal closes before it reports (the program
  // failed or quit), or nothing reports within a minute, the launch ends and the task stays. Checked
  // for every worktree on each Chat render, so a launch finishing while you look elsewhere never
  // settles later into a surprise.
  settleLaunches(cx: Context) {
    for (const [space, launch] of this.launching) {
      if (!launch.terminal) continue;
      const agent = agents().find((each) => each.address === launch.terminal);
      if (!agent) {
        const open = panes().some((pane) => pane.terminal === launch.terminal);
        if (open) launch.shown = true;
        if ((launch.shown && !open) || Date.now() - launch.at > 60_000)
          this.launching.delete(space);
        continue;
      }
      this.launching.delete(space);
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        if (this.tasks.sent(space, launch.version)) {
          this.task.set_value("");
          this.tasks.settle();
        }
        const info = spaces().find((each) => each.id === space),
          now = info ? worktreeOf(info) : null;
        if (now?.tab?.kind === "new" && now.agents.some((each) => each.address === agent.address))
          selectAgent(now, agent.address);
        cx.notify();
      });
    }
  }

  render(wt: Worktree, data: WorktreeData, cx: Context): Element {
    const t = colors(),
      place = data.place;
    this.settleLaunches(cx);
    this.drawnAsk = null;
    if (wt.tab?.kind === "new") {
      const machine = wt.space.machine ?? "";
      if (!this.programs.has(machine) && !this.asking.has(machine)) {
        this.asking.add(machine);
        cx.spawn(async (cx) => {
          await cx.sleep(0);
          try {
            this.programs.set(
              machine,
              (await refreshAgents(machine)).filter((agent) => agent.installed),
            );
          } catch (error) {
            notify({ title: "Couldn't list agents", body: errorText(error), level: "error" });
          }
          this.asking.delete(machine);
          cx.notify();
        });
      }
      if (this.tasks.key !== wt.space.id) {
        // Each worktree keeps its own unsent task. It shows in the box after this render, only if
        // the same task is still open and nothing was typed since.
        const space = wt.space.id,
          saved = this.tasks.open(space),
          version = this.tasks.version;
        cx.spawn(async (cx) => {
          await cx.sleep(0);
          if (this.tasks.key !== space || this.tasks.version !== version) return;
          this.task.set_value(saved);
          this.tasks.settle();
          cx.notify();
        });
      }
      // The keyboard goes to this worktree's task box when a request names it (New agent, Start
      // an agent), after this render and only while that worktree's New agent still shows.
      const to = { space: wt.space.id, address: null },
        request = focusRequest("composer", this.focusSeen, to);
      if (request) {
        this.focusSeen = request.at;
        cx.spawn(async (cx) => {
          await cx.sleep(0);
          const now = activeWorktree();
          if (
            focusStillLatest("composer", request.at, to) &&
            now?.space.id === to.space &&
            !now.full &&
            now.sub === "chat" &&
            now.tab?.kind === "new"
          )
            this.task.focus();
        });
      }
      this.watching = false;
      return this.newAgent(wt, place);
    }
    const agent = wt.agent;
    if (!agent) return emptyState("Choose an agent");
    if (this.drafts.key !== agent.address) {
      // A draft belongs to its agent: another agent's Chat shows its own, and this one comes back.
      const saved = this.drafts.open(agent.address),
        version = this.drafts.version;
      this.sendError = null;
      this.mode = "reply";
      // `cx.spawn` runs its body at once; the input changes only after this render, and only if
      // the same draft is still open and nothing was typed since.
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        if (this.drafts.key !== agent.address || this.drafts.version !== version) return;
        this.composer.set_value(saved);
        this.drafts.settle();
        cx.notify();
      });
    }
    // Only a request naming this agent (Reply, Send back) takes its mode and the keyboard.
    const to = { space: wt.space.id, address: agent.address },
      request = focusRequest("composer", this.focusSeen, to);
    if (request) {
      this.focusSeen = request.at;
      this.mode = request.mode === "send-back" ? "send-back" : "reply";
      // Focus moves only for the newest request while this agent's Chat still shows.
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        const now = activeWorktree();
        if (
          focusStillLatest("composer", request.at, to) &&
          now?.space.id === to.space &&
          !now.full &&
          now.sub === "chat" &&
          now.agent?.address === agent.address
        )
          this.composer.focus();
      });
    }
    this.changes = data.changes?.files ?? null;
    const snapshot = this.snapshot(wt, data, agent, cx),
      turns = chatTurns(snapshot?.items ?? []),
      latestTools = turns.at(-1)?.parts.at(-1),
      name = agentName(wt, agent),
      side = Boolean(wt.view.code) && Boolean(place),
      thread = side ? SIDE_THREAD : THREAD,
      dockWidth = side ? SIDE_THREAD : DOCK,
      earlier = turns.slice(0, -1),
      latest = turns.at(-1) ?? null;
    this.lastTool = latestTools?.kind === "tools" ? (latestTools.rows.at(-1)?.id ?? null) : null;
    const parts = [...(wt.view.earlier ? earlier : []), ...(latest ? [latest] : [])].flatMap(
      (turn) => turn.parts,
    );
    const conversation = v_flex()
      .id("bench-thread")
      .w_full()
      .flex_1()
      .min_h(0)
      .overflow_y_scroll()
      .px(16)
      .items_center()
      .child(
        // The thread's width, or the column's when that is narrower (a zoomed UI).
        v_flex()
          .w_full()
          .max_w(thread)
          .pt(26)
          .pb(12)
          .gap(14)
          .children(this.notices(snapshot, this.transcript, name))
          .when(earlier.length > 0, (el) =>
            el.child(
              control(
                "bench-earlier",
                h_flex()
                  .w_full()
                  .gap(8)
                  .items_center()
                  .font_family(NERD)
                  .child(
                    glyph(wt.view.earlier ? GLYPHS.chevronDown : GLYPHS.chevronRight, 14, t.dim),
                  )
                  .child(
                    div()
                      .text_size(13)
                      .text_color(t.muted)
                      .child(`${earlier.length} earlier turn${earlier.length === 1 ? "" : "s"}`),
                  ),
                () => updateWorktree(wt.space.id, (view) => ({ earlier: !view.earlier })),
                {
                  label: `${wt.view.earlier ? "Hide" : "Show"} ${earlier.length} earlier turns`,
                },
              )
                .w_full()
                .h(26),
            ),
          )
          .when(Boolean(snapshot) && !turns.length && !snapshot.error, (el) =>
            el.child(
              div().text_size(13).text_color(t.dim).child(`No messages recorded for ${name} yet`),
            ),
          )
          .children(parts.map((part) => this.part(wt, part, place, agent, thread))),
      );
    const chat = v_flex()
      .h_full()
      .items_center()
      .when(side, (el) => el.w(SIDE_CHAT).flex_none())
      .when(!side, (el) => el.flex_1().min_w(0))
      .child(conversation)
      // 16px off the column's edges once the dock is narrowed to fit it.
      .child(
        h_flex()
          .w_full()
          .px(16)
          .justify_center()
          .child(this.dock(wt, data, agent, snapshot, turns, dockWidth)),
      );
    // Beside the code panel, the chat and the panel float with 6px around them.
    return h_flex()
      .size_full()
      .when(side, (el) => el.p(6).gap(6))
      .child(chat)
      .when(side, (el) => el.child(this.side(wt, data, place, turns, cx)));
  }
}
