// Chat: the selected agent's recorded conversation, from its own session file. The latest turn
// shows your message, the agent's replies and its tool calls; earlier turns fold behind a row. A
// tool row with a file opens it beside the conversation with its uncommitted changes, and any other
// tool row opens its recorded output; nothing recorded is run again. Below, the dock: what the agent
// is doing, then the composer, with the review decision, or the question or permission the agent
// waits on, answered in its own terminal by the keys its harness takes (answer.ts).
// The New agent tab is here too: a task, the agent with its model and effort, and its worktree.
import type { AsyncContext, Color, Context, Element } from "gpui-kit";
import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState, TextView } from "gpui-base";
import type { AgentInfo } from "herdr";
import { agents, appHome, exec, hc, notify, panes, spaces, terminals } from "herdr";
import { nextAgentName } from "./agent-names.ts";
import { loadAgentTranscript, type TranscriptSnapshot } from "./agent-transcript.ts";
import { agentArgv } from "./agent-launch.ts";
import {
  answerSteps,
  harnessOf,
  permissionSteps,
  stepArgs,
  type Answer,
  type Harness,
  type Step,
} from "./answer.ts";
import { baseName, codeRows, Drafts, elapsed, errorText, textLines } from "./code.ts";
import {
  chatTurns,
  editCounts,
  effortLabel,
  liveQuestion,
  modelLabel,
  reportOf,
  titleActivity,
  toolMeta,
  toolObject,
  VERBS,
  worktreePath,
  type ChatPart,
  type ChatTurn,
  type Question,
  type Report,
  type ToolKind,
  type ToolRow,
} from "./conversation.ts";
import { fileMarks, fileModel, turnAddress, type DiffFile, type FileModel } from "./data.ts";
import { cachedAgents, refreshAgents, type KnownAgent } from "./known-agents.ts";
import {
  CLAUDE_CHOICES,
  codexChoices,
  effortsFor,
  launchArgv,
  ompChoices,
  validPick,
  type LaunchChoices,
  type LaunchPick,
} from "./launch.ts";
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
  PANEL_GAP,
  pillButton,
  RADIUS,
  stateIcon,
  tokens,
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
// Between the keys that open a prompt's answer field and the text typed into it.
const STEP_PAUSE_MS = 300;
// The question card's choice keys; J (Skip) and R (your own answer) are not among them.
const CHOICE_KEYS = "abcdefghi";
// What Keep and commit (Y) asks of the agent.
const COMMIT_MESSAGE =
  "Commit the work from this thread with a descriptive conventional commit message.";
// What "Let <name> decide" answers.
const DECIDE_ANSWER = "Use your own judgment and decide.";

// A message while the agent works: Claude queues it and reads it at its next tool call; Codex
// and OMP take it into the running turn at once.
const workingHint = (harness: Harness | null, name: string) =>
  harness === "claude"
    ? `Queue a message for ${name}`
    : harness
      ? `Steer ${name} while it works`
      : `Message ${name}`;

// Agents a Keep and commit message is on its way to.
const committing = new Set<string>();

// A question card as drawn: its worktree, agent, what the agent reports, the question, and the
// harness whose keys answer it (null: only its terminal can).
interface DrawnAsk {
  space: string;
  agent: AgentInfo;
  name: string;
  report: Report | null;
  question: Question;
  harness: Harness | null;
}

// What an agent waits on, as a key: its report and `seq` (a new prompt is a newer change, even
// with the same report text, as Codex's empty ones are); with a question, what was answered.
function answerKey(report: Report | null, seq: number, question: Question | null = null) {
  const prompt = JSON.stringify([report?.kind ?? null, report?.msg ?? null, seq]);
  return question ? `${prompt}\n${question.id}` : prompt;
}

// Keep and commit (Y): asks the agent itself to commit this thread's work, as a message to it.
// Your draft stays in the composer either way. Send back (N) and Reply go to the selected
// agent's composer (shell.ts reply).
export function keepAndCommit(wt: Worktree) {
  const agent = wt.agent;
  if (!agent || committing.has(agent.address)) return;
  const name = agentName(wt, agent);
  committing.add(agent.address);
  void hc(["send", agent.address, COMMIT_MESSAGE])
    .then((result) => {
      if (result.code !== 0)
        throw new Error((result.stderr || result.stdout).trim() || "hc send failed");
      notify({ title: `Asked ${name} to commit`, body: COMMIT_MESSAGE, level: "success" });
    })
    .catch((error: unknown) =>
      notify({ title: `Couldn't ask ${name} to commit`, body: errorText(error), level: "error" }),
    )
    .finally(() => committing.delete(agent.address));
}

// A file in the home folder of the machine an agent starts on; null when it can't be read.
async function homeFile(path: string, on: string | null) {
  const result = await exec("sh", ["-c", 'cat "$HOME/$1"', "sh", path], { on });
  return result.code === 0 ? result.stdout : null;
}

// A harness's launch choices on a machine: Claude's are its own aliases and levels; Codex's and
// OMP's come from their files in that machine's home folder.
async function loadChoices(harness: Harness, on: string | null): Promise<LaunchChoices> {
  if (harness === "claude") return CLAUDE_CHOICES;
  if (harness === "codex")
    return codexChoices(
      await homeFile(".codex/models_cache.json", on),
      await homeFile(".codex/config.toml", on),
    );
  return ompChoices(await homeFile(".omp/agent/config.yml", on));
}

// A program's own mark, as its tab shows it, small enough for a chip.
function programMark(program: KnownAgent, size: number) {
  const t = colors();
  if (!program.icon) return glyph(GLYPHS.agent, size, t.muted);
  return program.tint
    ? svg(program.icon)
        .size(size)
        .flex_none()
        .text_color((program.color as Color) ?? t.foreground)
    : image(program.icon).size(size).flex_none();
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
  // The question the card was hidden for (Esc, Hide), to answer it another way.
  hidden: string | null = null;
  // The question card drawn last, which its keys act on.
  drawnAsk: DrawnAsk | null = null;
  // The card's selected choice for a question (an option's index, or your own answer).
  pick: { id: string; index: number | "other" } | null = null;
  // Your own answer to the question shown.
  other: TextareaState;
  otherText = "";
  // What each agent was last answered, by its address: the prompt (report and seq) and the
  // question. While the agent still shows that prompt, the answer is on its way or taken, so it
  // isn't asked again; the timer drops it once the prompt is gone.
  answered = new Map<string, { prompt: string; key: string }>();
  // Answers whose keys are still being pressed.
  delivering = 0;
  async: AsyncContext;
  // The New agent tab: the program chosen, its list, and a launch waiting for its agent.
  program: string | null = null;
  // Installed agents per machine, and machines being asked.
  programs = new Map<string, KnownAgent[]>();
  asking = new Set<string>();
  // Each harness's model and effort choices per machine ("machine\nharness"), and those loading.
  choices = new Map<string, LaunchChoices>();
  loadingChoices = new Set<string>();
  // Each worktree's unsent New agent task (by space id), kept across restarts; one is open. The
  // same generations as the composer's drafts: a launch clears only the task it started with.
  tasks = new Drafts({
    get: (key) => localStorage.getItem(`task:${key}`),
    set: (key, text) => localStorage.setItem(`task:${key}`, text),
    remove: (key) => localStorage.removeItem(`task:${key}`),
  });
  // The launch chip whose choices are open.
  choosing: "harness" | "model" | "effort" | null = null;
  // Launches by worktree (space id): the task generation started, and the exact terminal Herdr
  // made for it (null while it answers; `shown` once its pane appeared). One per worktree.
  launching = new Map<
    string,
    { version: number; at: number; terminal: string | null; shown: boolean }
  >();

  constructor(cx: AsyncContext) {
    this.async = cx;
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
    this.other = TextareaState.new({ placeholder: "Type your own answer", rows: 3 });
    this.other.on("change", (_e, cx) => {
      this.otherText = this.other.value();
      cx.notify();
    });
    // Each second: answers whose prompt is gone are dropped (never while keys are still being
    // pressed, as each key may change the prompt), and Chat redraws while it shows a working
    // agent (its timer); the session itself is read again only every WORKING_POLL_MS.
    cx.timer.every(1000, (cx) => {
      let settled = false;
      if (!this.delivering)
        for (const [address, { prompt }] of this.answered) {
          const live = agents().find((each) => each.address === address),
            report = reportOf(terminals().find((each) => each.address === address));
          if (live?.status === "blocked" && answerKey(report, live.seq) === prompt) continue;
          this.answered.delete(address);
          settled = true;
        }
      if (settled || (this.watching && activeWorktree()?.sub === "chat")) cx.notify();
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
    this.other.release();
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
      if (!inside) return;
      // The latest tool row of that file is the one the panel belongs to, when there is one.
      const row = [...this.toolRows(wt.agent)]
        .reverse()
        .find((each) => worktreePath(each.path, place.root) === inside);
      updateWorktree(wt.space.id, () => ({
        code: { path: inside, line: null, item: row?.id ?? null },
      }));
      return;
    }
    const row = [...this.toolRows(wt.agent)]
      .reverse()
      .find((each) => worktreePath(each.path, place.root));
    if (row) this.open(wt, row, place);
  }

  // The shown agent's tool rows, as last loaded.
  toolRows(agent: AgentInfo): ToolRow[] {
    const snapshot = this.transcript.for(`[${JSON.stringify(agent.address)},`);
    return chatTurns(snapshot?.items ?? []).flatMap((turn) =>
      turn.parts.flatMap((part) => (part.kind === "tools" ? part.rows : [])),
    );
  }

  // The snapshot is the load asked for just now (not an earlier one kept while it runs), read
  // from the terminal's own session label, on its labelled branch. A long session read only in
  // its latest part still shows its latest call.
  verified(snapshot: TranscriptSnapshot | null) {
    return (
      Boolean(snapshot) &&
      this.transcript.valueKey === this.transcript.key &&
      snapshot.provenance === "labelled" &&
      !snapshot.warning &&
      !snapshot.error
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
  // keyboard, and the `question:<key>` command, here first): A–I pick a choice, ↑/↓ move, R your
  // own answer, Enter submits, J skips, Esc hides the card. A card the agent's harness can't take
  // answers from takes Esc only. Returns whether the key was taken.
  questionKey(wt: Worktree, key: string): boolean {
    const drawn = this.drawnAsk;
    if (!drawn || drawn.space !== wt.space.id || drawn.agent.address !== wt.agent?.address)
      return false;
    const { question } = drawn,
      count = question.options.length,
      index = this.pickFor(question);
    if (key === "escape") {
      if (index === "other" && count) this.pick = { id: question.id, index: 0 };
      else this.hidden = question.id;
      return true;
    }
    if (!drawn.harness || question.multi || !count) return false;
    const letter = key.length === 1 ? CHOICE_KEYS.indexOf(key) : -1;
    if (letter >= 0 && letter < count) {
      this.pick = { id: question.id, index: letter };
      return true;
    }
    if (key === "up" || key === "down") {
      const last = this.otherAllowed(drawn) ? count : count - 1,
        at = index === "other" ? count : index,
        next = Math.max(0, Math.min(last, at + (key === "up" ? -1 : 1)));
      this.pick = { id: question.id, index: next === count ? "other" : next };
      return true;
    }
    if (key === "r" && this.otherAllowed(drawn)) {
      this.chooseOther(question);
      return true;
    }
    if (key === "enter") {
      this.submit(drawn);
      return true;
    }
    if (key === "j") {
      this.answer(drawn, { kind: "skip" });
      return true;
    }
    return false;
  }

  // The card's selected choice for this question: the first one until you pick.
  pickFor(question: Question): number | "other" {
    return this.pick?.id === question.id ? this.pick.index : 0;
  }

  otherAllowed(drawn: DrawnAsk) {
    return Boolean(
      drawn.harness &&
      answerSteps(drawn.harness, { kind: "other", text: "-" }, drawn.question.options.length),
    );
  }

  // Your own answer: its field takes the keyboard after this render.
  chooseOther(question: Question) {
    this.pick = { id: question.id, index: "other" };
    this.async.spawn(async (cx) => {
      await cx.sleep(0);
      if (this.drawnAsk?.question.id === question.id) this.other.focus();
    });
  }

  // Submit: the selected choice, or your own answer when it has words.
  submit(drawn: DrawnAsk) {
    const index = this.pickFor(drawn.question);
    if (index !== "other") this.answer(drawn, { kind: "option", index });
    else if (this.otherText.trim()) this.answer(drawn, { kind: "other", text: this.otherText });
  }

  answer(drawn: DrawnAsk, answer: Answer) {
    const steps = drawn.harness
      ? answerSteps(drawn.harness, answer, drawn.question.options.length)
      : null;
    if (!steps) return;
    const failure =
      answer.kind === "skip"
        ? `Couldn't skip ${drawn.name}'s question`
        : `Couldn't answer ${drawn.name}`;
    this.deliver(drawn.agent, drawn.name, drawn.report, drawn.question, steps, failure, () => {
      if (answer.kind === "other") {
        this.other.set_value("");
        this.otherText = "";
      }
    });
  }

  // Presses an answer's keys in the agent's own terminal, the first only while it still reports
  // exactly what was answered. Until its report changes the dock shows it answered; a failure
  // brings the question back with a toast.
  deliver(
    agent: AgentInfo,
    name: string,
    report: Report | null,
    question: Question | null,
    steps: Step[],
    failure: string,
    done?: () => void,
  ) {
    const address = agent.address,
      prompt = answerKey(report, agent.seq),
      key = answerKey(report, agent.seq, question);
    if (this.answered.get(address)?.key === key) return;
    this.answered.set(address, { prompt, key });
    this.delivering++;
    this.async.spawn(async (cx) => {
      try {
        for (const [index, step] of steps.entries()) {
          if (index) await cx.sleep(STEP_PAUSE_MS);
          const live = agents().find((each) => each.address === address),
            now = reportOf(terminals().find((each) => each.address === address));
          if (live?.status !== "blocked") throw new Error(`${name} no longer waits on it.`);
          if (!index && answerKey(now, live.seq) !== prompt)
            throw new Error(`${name} now waits on something else.`);
          const result = await hc(stepArgs(address, step));
          if (result.code !== 0)
            throw new Error((result.stderr || result.stdout).trim() || "hc failed");
        }
        done?.();
      } catch (error) {
        if (this.answered.get(address)?.key === key) this.answered.delete(address);
        notify({ title: failure, body: errorText(error), level: "error" });
      } finally {
        this.delivering--;
        cx.notify();
      }
    });
  }

  // Stop (the dock's stop square, the `stop` command): the agent's own stop key, while it works.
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
      tk = tokens(),
      kind = row.kind,
      // Not run yet: the latest call, without a result, while the agent waits on you (its
      // permission prompt).
      waiting = last && row.result === undefined && agent.status === "blocked" && kind !== "ask",
      // In progress: recorded so, or the latest call, still without a result, while the agent works.
      running =
        !waiting &&
        (row.pending === true ||
          (last && row.result === undefined && agent.status === "working" && kind !== "ask")),
      verb = kind === "other" ? row.name : VERBS[kind][running || waiting ? 1 : 0],
      object = toolObject(row),
      meta = toolMeta(row),
      counts = editCounts(row),
      selected = wt.view.code?.item === row.id,
      path = place ? worktreePath(row.path, place.root) : null,
      opens = Boolean(path) || row.result !== undefined,
      // An edited file's name is green while the file is new, else amber.
      tone =
        kind === "edit"
          ? ((path ? changeLook(this.changes?.find((each) => each.path === path))?.tone : null) ??
            tk.modified)
          : t.muted;
    const mark = running
      ? glyph(GLYPHS.spinner, 14, t.working)
      : waiting
        ? glyph(GLYPHS.ask, 14, t.blocked)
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
        .when(Boolean(counts), (el) =>
          el.child(
            h_flex()
              .flex_none()
              .gap(8)
              .text_size(12)
              .child(div().text_color(tk.added).child(`+${counts.added}`))
              .child(
                div()
                  .text_color(counts.removed ? tk.removed : t.dim)
                  .child(`-${counts.removed}`),
              ),
          ),
        )
        .when(Boolean(meta), (el) =>
          el.child(
            div()
              .flex_none()
              .text_size(12)
              .text_color(meta.tone === "blocked" ? t.blocked : tk.added)
              .child(meta.text),
          ),
        )
        .when(Boolean(ask), (el) =>
          el.child(div().flex_none().text_size(12).text_color(t.dim).child(ask)),
        )
        .when(waiting, (el) =>
          el.child(div().flex_none().text_size(12).text_color(t.blocked).child("waiting for you")),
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
      .rounded(RADIUS.row)
      .when(selected, (el) => el.bg(t.hover))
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
    if (part.kind === "interrupted")
      return h_flex()
        .h(22)
        .px(8)
        .gap(9)
        .items_center()
        .font_family(NERD)
        .child(icon("square", 11, t.dim))
        .child(div().text_size(13).text_color(t.dim).child("Interrupted"));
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
    waiting: "question" | "permission" | null,
    answered: boolean,
    whole: boolean,
    // When the session last recorded anything: the end of a finished turn.
    ended: number | null,
  ): Element {
    const t = colors(),
      tab = wt.space.tabs.find((each) => each.id === agent.tab),
      now = Date.now();
    let mark: Element, time: string, text: string;
    if (agent.status === "working") {
      mark = glyph(GLYPHS.spinner, 14, t.working);
      time = tab?.working_since ? elapsed(now - tab.working_since, true) : "";
      // The agent's own title, without spinner glyphs or program prefixes, on one line.
      text = titleActivity(threadTitle(agent.title, agent.program) || agent.title) || "Working";
    } else if (agent.status === "blocked") {
      mark = glyph(GLYPHS.ask, 14, t.blocked);
      time = tab?.changed_at ? elapsed(now - tab.changed_at) : "";
      text = answered
        ? `Answered; waiting for ${agentName(wt, agent)}`
        : waiting === "question"
          ? "Waiting for your answer"
          : waiting === "permission"
            ? "Waiting for your permission"
            : `${agentName(wt, agent)} needs you in its terminal`;
    } else {
      mark = glyph(GLYPHS.check, 14, t.muted);
      // How long ago the turn ended, as its session records it; Herdr's own status change can
      // come much later (a look, an unblock).
      const since = ended ?? tab?.changed_at ?? null;
      time = since ? elapsed(now - since) : "";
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

  // The question card: the question the agent waits on, its choices (A–I) and your own answer
  // (R), given with the keys its harness takes; Skip (J) cancels the question, which ends the
  // agent's turn. A question its harness can't take from here (several at once, several choices
  // to tick, an unmapped agent) shows read only, with its terminal to answer it.
  question(drawn: DrawnAsk, wt: Worktree): Element {
    const t = colors(),
      { question, name, harness } = drawn,
      own = panes().find((pane) => pane.terminal === drawn.agent.address),
      count = question.options.length,
      answerable = Boolean(harness) && !question.multi && count > 0,
      index = this.pickFor(question),
      writing = answerable && index === "other",
      typed = Boolean(this.otherText.trim());
    const radio = (on: boolean) =>
      div()
        .size(18)
        .flex_none()
        .rounded(9)
        .border(on ? 5 : 1)
        .border_color(on ? t.accent : t.input);
    const keyHint = (key: string) =>
      div().flex_none().font_family(codeFont()).text_size(12).text_color(t.dim).child(key);
    const choice = (
      id: string,
      on: boolean,
      body: Element,
      key: string,
      label: string,
      action: () => void,
    ) =>
      control(
        id,
        h_flex()
          .w_full()
          .gap(12)
          .items_center()
          .child(radio(on))
          .child(body)
          .child(div().flex_1().min_w(0))
          .child(keyHint(key)),
        action,
        { label },
      )
        .w_full()
        .min_h(38)
        .px(10)
        .py(8)
        .rounded(8)
        .when(on, (el) => el.bg(t.hover))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)));
    const title = div()
      .px(20)
      .pt(18)
      .pb(10)
      .font_family(NERD)
      .text_size(16)
      .line_height("22px")
      .text_color(t.foreground)
      .child(question.question);
    const footer = h_flex().px(16).py(10).gap(8).items_center().border_t(1).border_color(t.border);
    const hide = control(
      "bench-question-hide",
      div().text_size(13).text_color(t.muted).child("Hide"),
      () => {
        this.hidden = question.id;
      },
      { label: "Hide the question; reply normally" },
    );
    if (!answerable)
      return v_flex()
        .w_full()
        .child(title)
        .when(count > 0, (el) =>
          el.child(
            v_flex()
              .px(10)
              .pb(10)
              .gap(2)
              .role("list")
              .accessibility_label("Choices the agent offered")
              .children(
                question.options.map((option) =>
                  h_flex()
                    .w_full()
                    .min_h(38)
                    .px(10)
                    .py(8)
                    .gap(12)
                    .items_center()
                    .child(radio(false))
                    .child(this.optionText(option)),
                ),
              ),
          ),
        )
        .child(
          footer
            .child(hide)
            .child(div().text_size(12).font_family(codeFont()).text_color(t.dim).child("Esc"))
            .child(div().flex_1().min_w(0))
            .child(
              div()
                .min_w(0)
                .truncate()
                .text_size(12)
                .text_color(t.dim)
                .child(`${name} takes this answer in its terminal`),
            )
            .child(
              pillButton(
                "bench-question-answer",
                "Answer in terminal",
                () => own && typeHere(wt, own),
                { primary: true, label: `Answer ${name} in its terminal`, disabled: !own },
              ),
            ),
        );
    const skip = (key: string | null) =>
      pillButton("bench-question-skip", "Skip", () => this.answer(drawn, { kind: "skip" }), {
        key,
        label: `Skip the question; ${name}'s turn ends`,
      });
    // Your own answer (R): the question over a field for it, sent with ⌘↵; Esc goes back to
    // the choices.
    if (writing)
      return v_flex()
        .w_full()
        .child(title)
        .child(
          div()
            .px(20)
            .pb(12)
            .on_key_down((event, cx) => {
              if (event.key === "enter" && event.modifiers.platform) {
                cx.stop_propagation();
                this.submit(drawn);
                cx.notify();
              } else if (event.key === "escape") {
                cx.stop_propagation();
                this.pick = { id: question.id, index: 0 };
                cx.notify();
              }
            })
            .child(
              Textarea.new(this.other)
                .w_full()
                .h(72)
                .font_family(NERD)
                .text_size(14)
                .text_color(t.foreground)
                .accessibility_label(`Your answer to ${name}`),
            ),
        )
        .child(
          footer
            .child(
              control(
                "bench-question-choices",
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(div().text_size(13).text_color(t.muted).child("Choices"))
                  .child(
                    div().text_size(12).font_family(codeFont()).text_color(t.dim).child("Esc"),
                  ),
                () => {
                  this.pick = { id: question.id, index: 0 };
                },
                { label: "Back to the choices" },
              ),
            )
            .child(div().flex_1().min_w(0))
            .child(
              pillButton(
                "bench-question-decide",
                `Let ${name} decide`,
                () => this.answer(drawn, { kind: "other", text: DECIDE_ANSWER }),
                { label: `Answer: ${DECIDE_ANSWER}` },
              ),
            )
            .child(skip(null))
            .child(
              pillButton("bench-question-submit", "Submit", () => this.submit(drawn), {
                key: "⌘↵",
                primary: true,
                label: `Send your answer to ${name}`,
                disabled: !typed,
              }),
            ),
        );
    return v_flex()
      .w_full()
      .child(title)
      .child(
        v_flex()
          .px(10)
          .pb(10)
          .gap(2)
          .role("list")
          .accessibility_label("Choices")
          .children(
            question.options.map((option, at) =>
              choice(
                `bench-choice-${at}`,
                index === at,
                this.optionText(option),
                CHOICE_KEYS[at]?.toUpperCase() ?? "",
                `Choose ${option.label}`,
                () => {
                  this.pick = { id: question.id, index: at };
                },
              ),
            ),
          )
          .when(this.otherAllowed(drawn), (el) =>
            el.child(
              choice(
                "bench-choice-other",
                false,
                v_flex()
                  .gap(2)
                  .font_family(NERD)
                  .child(div().text_size(14).text_color(t.foreground).child("Other"))
                  .child(div().text_size(13).text_color(t.muted).child("Type your own answer")),
                "R",
                "Type your own answer",
                () => this.chooseOther(question),
              ),
            ),
          ),
      )
      .child(
        footer
          .child(hide)
          .child(div().flex_1().min_w(0))
          .child(skip("J"))
          .child(
            pillButton("bench-question-submit", "Submit", () => this.submit(drawn), {
              key: "Enter",
              primary: true,
              label: `Send the chosen answer to ${name}`,
            }),
          ),
      );
  }

  optionText(option: { label: string; description?: string }) {
    const t = colors();
    return h_flex()
      .min_w(0)
      .flex_shrink(1)
      .gap(10)
      .items_center()
      .font_family(NERD)
      .child(div().flex_none().text_size(14).text_color(t.foreground).child(option.label))
      .when(Boolean(option.description), (row) =>
        row.child(
          div().min_w(0).truncate().text_size(13).text_color(t.muted).child(option.description),
        ),
      );
  }

  // What a blocked agent waits on when no question card shows: a permission to approve or deny
  // with the keys its harness takes, a hidden question to show again, or its terminal.
  waitingRow(
    wt: Worktree,
    agent: AgentInfo,
    report: Report | null,
    question: Question | null,
    answered: boolean,
  ): Element {
    const t = colors(),
      name = agentName(wt, agent),
      harness = harnessOf(agent.app, agent.program?.key),
      own = panes().find((pane) => pane.terminal === agent.address),
      permission = report?.kind === "permission",
      text = answered
        ? `Your answer went to ${name}'s terminal`
        : permission
          ? report.msg || `${name} asks for your permission`
          : (question?.question ?? `${name} needs you in its terminal`),
      actions: Element[] = [];
    if (!answered && permission && harness)
      actions.push(
        pillButton(
          "bench-permission-deny",
          "Deny",
          () =>
            this.deliver(
              agent,
              name,
              report,
              null,
              permissionSteps(harness, false),
              `Couldn't deny ${name}'s request`,
            ),
          { label: `Deny ${name}'s request` },
        ),
        pillButton(
          "bench-permission-approve",
          "Approve",
          () =>
            this.deliver(
              agent,
              name,
              report,
              null,
              permissionSteps(harness, true),
              `Couldn't approve ${name}'s request`,
            ),
          { primary: true, label: `Approve ${name}'s request` },
        ),
      );
    else if (!answered && question)
      actions.push(
        pillButton(
          "bench-question-show",
          "Show question",
          () => {
            this.hidden = null;
          },
          { primary: true, label: `Show ${name}'s question` },
        ),
      );
    actions.push(
      pillButton("bench-chat-open-terminal", "Open terminal", () => own && typeHere(wt, own), {
        primary: !actions.length,
        label: `Open ${name}'s terminal`,
        disabled: !own,
      }),
    );
    return h_flex()
      .pl(16)
      .pr(12)
      .py(12)
      .gap(10)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(stateIcon("blocked"))
      .child(div().flex_1().min_w(0).truncate().font_family(NERD).text_size(14).child(text))
      .children(actions);
  }

  dock(
    wt: Worktree,
    data: WorktreeData,
    agent: AgentInfo,
    snapshot: TranscriptSnapshot | null,
    turns: ChatTurn[],
    width: number,
  ): Element {
    const decision = decisionFor(wt, data);
    // Send back answers a review: once none shows (Keep and commit sent, the next turn running),
    // the composer replies again.
    if (this.mode === "send-back" && decision?.kind !== "review") this.mode = "reply";
    const t = colors(),
      name = agentName(wt, agent),
      harness = harnessOf(agent.app, agent.program?.key),
      // What a blocked agent waits on, as its terminal reports it: a question or a permission.
      report =
        agent.status === "blocked"
          ? reportOf(terminals().find((each) => each.address === agent.address))
          : null,
      waiting =
        report?.kind === "question"
          ? ("question" as const)
          : report?.kind === "permission"
            ? ("permission" as const)
            : null,
      // Its choices come only from the session load asked for just now, on its labelled branch,
      // or Claude's own report.
      question = liveQuestion(this.verified(snapshot) ? turns : [], report, agent.app),
      answered = this.answered.get(agent.address)?.key === answerKey(report, agent.seq, question),
      whole = Boolean(snapshot) && !snapshot.truncated,
      compact = width === SIDE_THREAD,
      asking = Boolean(question) && !answered && this.hidden !== question.id,
      working = agent.status === "working",
      placeholder =
        this.mode === "send-back"
          ? `What should ${name} change?`
          : working
            ? workingHint(harness, name)
            : `Reply to ${name}`;
    this.target = { wt, agent };
    this.drawnAsk = asking ? { space: wt.space.id, agent, name, report, question, harness } : null;
    // The session's last record with a time: when a finished turn ended.
    const ended = [...(snapshot?.items ?? [])]
        .reverse()
        .map((item) => Date.parse(item.at ?? ""))
        .find((at) => Number.isFinite(at)),
      status = this.status(wt, agent, turns, waiting, answered, whole, ended ?? null),
      card = v_flex()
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
        .child(status)
        .child(card.child(this.question(this.drawnAsk, wt)));
    const review = decision?.kind === "review" ? decision : null;
    return v_flex()
      .w_full()
      .max_w(width)
      .pb(20)
      .gap(8)
      .child(status)
      .child(
        card
          .when(agent.status === "blocked", (el) =>
            el.child(this.waitingRow(wt, agent, report, question, answered)),
          )
          .when(Boolean(review), (el) => {
            const keepIt = h_flex()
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
                label: `Keep and commit: ask ${name} to commit this thread's work`,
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
                    .child(keepIt)
                    .child(h_flex().gap(8).items_center().child(keep).child(sendBack))
                : h_flex()
                    .pl(16)
                    .pr(12)
                    .py(12)
                    .gap(10)
                    .items_center()
                    .border_b(1)
                    .border_color(t.border)
                    .child(keepIt)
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
              // The model and effort the session records.
              .when(Boolean(snapshot?.model), (el) => el.child(chip(modelLabel(snapshot.model))))
              .when(Boolean(snapshot?.effort), (el) => el.child(chip(effortLabel(snapshot.effort))))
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
                      () => this.stop(wt),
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

  // The New agent tab: what to do, which agent with which model and effort, started in this
  // worktree as its own tab.
  newAgent(wt: Worktree, place: Place | null, cx: Context): Element {
    const t = colors(),
      machine = wt.space.machine ?? "",
      // Only agents installed on this worktree's machine.
      programs =
        this.programs.get(machine) ?? cachedAgents(machine).filter((agent) => agent.installed),
      program = programs.find((each) => each.key === this.program) ?? programs[0] ?? null,
      harness = program
        ? (harnessOf(program.key) ?? harnessOf(baseName(program.run[0] ?? "")))
        : null,
      choiceKey = `${machine}\n${harness}`,
      choices = harness ? (this.choices.get(choiceKey) ?? null) : null,
      pick = choices ? validPick(choices, this.savedPick(harness)) : { model: null, effort: null },
      starting = this.launching.has(wt.space.id),
      ready = Boolean(this.tasks.text.trim() && program && place && !starting);
    if (harness && !choices && !this.loadingChoices.has(choiceKey)) {
      this.loadingChoices.add(choiceKey);
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        try {
          this.choices.set(choiceKey, await loadChoices(harness, machine || null));
        } catch (error) {
          // Without its lists the harness starts with its own model and effort.
          this.choices.set(choiceKey, {
            models: [],
            efforts: [],
            defaultModel: null,
            defaultEffort: null,
          });
          notify({ title: "Couldn't list models", body: errorText(error), level: "warning" });
        }
        this.loadingChoices.delete(choiceKey);
        cx.notify();
      });
    }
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
      this.choosing = null;
      cx.spawn(async (cx) => {
        try {
          // A known harness gets the task as its prompt argument; others have it typed in.
          const argv = agentArgv(launchArgv(program.run, harness, pick, task)),
            args = {
              space,
              folder: place.root,
              argv,
              ...(harness ? {} : { task }),
              ...(name ? { name } : {}),
            },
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
    const choose = (next: LaunchPick) => {
      localStorage.setItem(`launch:${harness}`, JSON.stringify(validPick(choices, next)));
    };
    const modelName = (value: string) =>
      choices?.models.find((each) => each.value === value)?.label ?? modelLabel(value);
    const efforts = choices ? effortsFor(choices, pick.model) : [];
    // A chip that opens its choices under the composer.
    const dropdown = (field: "harness" | "model" | "effort", content: Element, label: string) =>
      control(
        `bench-launch-${field}`,
        h_flex()
          .gap(6)
          .items_center()
          .child(content)
          .child(glyph(GLYPHS.chevronDown, 10, t.dim)),
        () => {
          this.choosing = this.choosing === field ? null : field;
        },
        { label },
      )
        .h(28)
        .px(10)
        .rounded(14)
        .border_color(this.choosing === field ? t.accent : t.border);
    const items: { key: string; label: string; on: boolean; action: () => void }[] =
      this.choosing === "harness"
        ? programs.map((each) => ({
            key: each.key,
            label: each.name,
            on: each === program,
            action: () => {
              this.program = each.key;
            },
          }))
        : this.choosing === "model" && choices
          ? [
              {
                key: "default",
                label: choices.defaultModel
                  ? `Default · ${modelName(choices.defaultModel)}`
                  : "Default",
                on: !pick.model,
                action: () => choose({ ...pick, model: null }),
              },
              ...choices.models.map((each) => ({
                key: each.value,
                label: each.label,
                on: pick.model === each.value,
                action: () => choose({ ...pick, model: each.value }),
              })),
            ]
          : this.choosing === "effort" && choices
            ? [
                {
                  key: "default",
                  label: choices.defaultEffort
                    ? `Default · ${effortLabel(choices.defaultEffort)}`
                    : "Default",
                  on: !pick.effort,
                  action: () => choose({ ...pick, effort: null }),
                },
                ...efforts.map((each) => ({
                  key: each,
                  label: effortLabel(each),
                  on: pick.effort === each,
                  action: () => choose({ ...pick, effort: each }),
                })),
              ]
            : [];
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
                  .child(glyph(GLYPHS.branch, 13, t.muted))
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
                  .when(Boolean(program), (el) =>
                    el.child(
                      dropdown(
                        "harness",
                        h_flex()
                          .gap(6)
                          .items_center()
                          .child(programMark(program, 13))
                          .child(div().text_size(12).text_color(t.foreground).child(program.key)),
                        `Agent: ${program.name}. Choose another`,
                      ),
                    ),
                  )
                  .when(Boolean(choices?.models.length), (el) => {
                    const text = pick.model
                      ? modelName(pick.model)
                      : choices.defaultModel
                        ? modelName(choices.defaultModel)
                        : "Default model";
                    return el.child(
                      dropdown(
                        "model",
                        div().text_size(12).text_color(t.muted).child(text),
                        `Model: ${text}. Choose another`,
                      ),
                    );
                  })
                  .when(efforts.length > 0, (el) => {
                    const text = pick.effort
                      ? effortLabel(pick.effort)
                      : choices.defaultEffort
                        ? effortLabel(choices.defaultEffort)
                        : "Default effort";
                    return el.child(
                      dropdown(
                        "effort",
                        div().text_size(12).text_color(t.muted).child(text),
                        `Effort: ${text}. Choose another`,
                      ),
                    );
                  })
                  .when(!programs.length, (el) =>
                    el.child(
                      div().text_size(12).text_color(t.dim).child("Looking for installed agents…"),
                    ),
                  )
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
          )
          .when(items.length > 0, (el) =>
            el.child(
              v_flex()
                .id("bench-launch-choices")
                .w_full()
                .max_h(260)
                .overflow_y_scroll()
                .p(4)
                .gap(1)
                .rounded(RADIUS.card)
                .border_1()
                .border_color(t.border)
                .bg(t.popover)
                .role("list")
                .children(
                  items.map((item) =>
                    control(
                      `bench-launch-${this.choosing}-${item.key}`,
                      h_flex()
                        .w_full()
                        .gap(8)
                        .items_center()
                        .child(
                          div()
                            .flex_1()
                            .min_w(0)
                            .truncate()
                            .text_size(13)
                            .text_color(item.on ? t.foreground : t.muted)
                            .child(item.label),
                        )
                        .when(item.on, (row) => row.child(glyph(GLYPHS.check, 12, t.accent))),
                      () => {
                        item.action();
                        this.choosing = null;
                      },
                      { label: item.label },
                    )
                      .w_full()
                      .h(30)
                      .px(10)
                      .rounded(RADIUS.row)
                      .when(item.on, (row) => row.bg(t.selected))
                      .when(!item.on, (row) => row.hover((s) => s.bg(t.hover))),
                  ),
                ),
            ),
          ),
      );
  }

  // The model and effort last chosen for a harness, as stored; launch.ts validPick checks them.
  savedPick(harness: Harness): LaunchPick | null {
    try {
      const saved = JSON.parse(localStorage.getItem(`launch:${harness}`) ?? "null");
      return saved && typeof saved === "object"
        ? {
            model: typeof saved.model === "string" ? saved.model : null,
            effort: typeof saved.effort === "string" ? saved.effort : null,
          }
        : null;
    } catch {
      return null;
    }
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
    // Set again below while a working agent's Chat is drawn.
    this.watching = false;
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
      return this.newAgent(wt, place, cx);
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
    const notes = this.notices(snapshot, this.transcript, name);
    // The thread scrolls within the space above the dock and is clipped to it.
    const conversation = v_flex()
      .id("bench-thread")
      .w_full()
      .flex_1()
      .min_h(0)
      .overflow_y_scroll()
      .px(16)
      .items_center()
      .child(
        // The thread's width, or the column's when that is narrower (a zoomed UI). Never shrunk
        // to the visible height: a longer thread scrolls instead of drawing past it.
        v_flex()
          .flex_none()
          .w_full()
          .max_w(thread)
          .pt(26)
          // Room under the last line, so scrolled to the end it sits clear of the status row.
          .pb(32)
          .gap(14)
          .children(notes)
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
      .overflow_hidden()
      .when(side, (el) => el.w(SIDE_CHAT).flex_none())
      .when(!side, (el) => el.flex_1().min_w(0))
      .child(conversation)
      // 16px off the column's edges once the dock is narrowed to fit it; 8px under the thread's
      // clipped edge.
      .child(
        h_flex()
          .flex_none()
          .w_full()
          .px(16)
          .pt(8)
          .justify_center()
          .child(this.dock(wt, data, agent, snapshot, turns, dockWidth)),
      );
    // Beside the code panel, the chat and the panel float with 6px around them.
    return h_flex()
      .size_full()
      .when(side, (el) => el.p(PANEL_GAP).gap(PANEL_GAP))
      .child(chat)
      .when(side, (el) => el.child(this.side(wt, data, place, turns, cx)));
  }
}
