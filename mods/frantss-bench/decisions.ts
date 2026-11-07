// The decision queue (Flow 7): what waits on you in any project, oldest first. A blocked agent
// waits on a question or a permission (its terminal's report says which, read as Chat reads it);
// an agent whose finished turns left changes waits on your review (the same evidence
// as the decision band, shell.ts decisionFor). The stack sits at the top of the rail (projects.ts
// draws a divider under it whenever it draws anything): five tiles, then "+N", or one check when
// nothing waits. Hovering it opens "Waiting on you" beside the rail; choosing a decision shows
// that agent's Chat. Nothing advances on its own once you answer.
import type { AsyncContext, Color, Context, Element, FocusHandle, KeyEvent } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import type { AgentInfo, SpaceInfo, Status } from "herdr";
import { agents, closeOverlay, notify, openOverlay, props, run, spaces, terminals } from "herdr";
import { loadAgentTranscript, type TranscriptSnapshot } from "./agent-transcript.ts";
import { decisionText } from "./bars.ts";
import { cleanWorkspaces, workspacePresentation } from "./clean-workspaces.ts";
import { chatTurns, liveQuestion, reportOf, type ChatTurn } from "./conversation.ts";
import {
  ageLabel,
  clearMessage,
  DECISION_KINDS,
  oldestFirst,
  railTiles,
  reportPermission,
  reviewSummary,
  type DecisionKind,
  type ReviewSummary,
} from "./decision-queue.ts";
import {
  activeWorktree,
  agentName,
  Commons,
  decisionFor,
  projectList,
  reviewFiles,
  selectAgent,
  worktreeOf,
  WorktreeData,
  type Worktree,
} from "./shell.ts";
import {
  bumpRevision,
  decisionsSeen,
  observeDecisions,
  updateWorktree,
  type Place,
} from "./store.ts";
import { Loader } from "./track.ts";
import {
  CLEAR,
  codeFont,
  colors,
  control,
  harnessTile,
  icon,
  identityColor,
  keyButton,
  RADIUS,
  stateIcon,
  tokens,
} from "./ui.ts";

// A blocked agent whose report names neither kind still needs you; it shows as that, untyped.
type Kind = DecisionKind | "needs-you";

const KINDS: Record<Kind, { icon: string; label: string }> = {
  review: { icon: "git-compare", label: "Review" },
  permission: { icon: "shield-alert", label: "Permission" },
  question: { icon: "message-circle-question-mark", label: "Question" },
  "needs-you": { icon: "circle-alert", label: "Needs you" },
};

interface Waiting {
  address: string;
  kind: Kind;
  name: string;
  title: string;
  // "project / worktree".
  location: string;
  // When the Bench first saw it waiting; null until observed.
  since: number | null;
  review?: ReviewSummary;
  // A permission's exact command, else its report as written.
  command?: string;
  note?: string;
}

interface Working {
  agent: AgentInfo;
  name: string;
  location: string;
  // When it started working, as the core recorded it.
  since: number | null;
}

// A raw core terminal record, as `terminals()` lists it.
interface TerminalRecord {
  address: string;
  app?: string | null;
  labels?: Record<string, string>;
  status_ms?: number;
  [key: string]: unknown;
}

// The panel sits beside the rail, the window's full height.
const RAIL_WIDTH = 68;
const PANEL_WIDTH = 420;
// Taller than any window, so the panel takes the popup's whole height; and how far below the
// window's top Herdr keeps a popup, which its height then runs past.
const PANEL_REACH = 10_000;
const POPUP_INSET = 8;
// How long the pointer rests on the stack before the panel opens.
const HOVER_MS = 200;
// The "Still working" section: its divider, 8px above its 20px head, 2px under it, 30px rows and
// 9px below them.
const workingHeight = (rows: number) => 1 + 8 + 20 + 2 + 30 * rows + 9;

// Every agent's decision, from what Herdr and the checkouts say now. Each block that shows the
// queue keeps its own reads: a worktree's changes and turns, and a blocked agent's transcript.
class DecisionQueue {
  data = new Map<string, WorktreeData>();
  transcripts = new Map<string, Loader<TranscriptSnapshot>>();
  commons = new Commons();

  // `unread`: agents that may wait on a review whose worktree's changes are still being read.
  read(cx: Context) {
    const seen = decisionsSeen(),
      records = new Map<string, TerminalRecord>(
        terminals().map((record: TerminalRecord) => [record.address, record]),
      ),
      projects = projectList((space) => this.commons.of(space, cx)),
      workspaces = cleanWorkspaces(),
      bySpace = new Map(spaces().map((space) => [space.id, space])),
      worktrees = new Map<string, Worktree>(),
      waiting: Waiting[] = [],
      working: Working[] = [],
      unread: string[] = [],
      blocked = new Set<string>();
    this.commons.prune();
    // "project / worktree": the project as the rail groups it (a hidden one by its workspace).
    const location = (space: SpaceInfo) => {
      const workspace =
          projects.find((project) => project.spaceIds.includes(space.id))?.workspace ??
          workspaces.find((each) => each.spaceIds.includes(space.id)),
        worktree = space.branch || space.name;
      return workspace ? `${workspacePresentation(workspace).name} / ${worktree}` : worktree;
    };
    // Every worktree with agents is read, so one whose agent ends a turn can be read again.
    for (const agent of agents()) {
      const space = bySpace.get(agent.space);
      if (!space) continue;
      let wt = worktrees.get(space.id);
      if (!wt) {
        wt = worktreeOf(space);
        worktrees.set(space.id, wt);
        this.load(space, cx);
      }
      const name = agentName(wt, agent),
        record = records.get(agent.address) ?? null,
        base = { agent, address: agent.address, name, location: location(space) };
      if (agent.status === "working") {
        working.push({ ...base, since: record?.status_ms ?? null });
      } else if (agent.status === "blocked") {
        blocked.add(agent.address);
        waiting.push({
          ...base,
          since: seen[agent.address] ?? null,
          ...this.blocked(wt, agent, name, record, cx),
        });
      } else {
        const data = this.data.get(space.id);
        if (!data.serves(space) || reviewFiles(data, agent) === null) {
          unread.push(agent.address);
          continue;
        }
        const decision = decisionFor({ ...wt, agent }, data);
        if (decision?.kind === "review")
          waiting.push({
            ...base,
            kind: "review",
            title: decisionText(wt, decision),
            since: seen[agent.address] ?? null,
            review: reviewSummary(decision.files),
          });
      }
    }
    for (const id of this.data.keys()) if (!worktrees.has(id)) this.data.delete(id);
    for (const address of this.transcripts.keys())
      if (!blocked.has(address)) this.transcripts.delete(address);
    return { waiting: oldestFirst(waiting, seen), working, unread };
  }

  load(space: SpaceInfo, cx: Context) {
    let data = this.data.get(space.id);
    if (!data) {
      data = new WorktreeData();
      this.data.set(space.id, data);
    }
    data.load(space, cx);
  }

  // What a blocked agent waits on, as its terminal reports it (read as Chat reads it): a
  // permission, a question, else just that it needs you.
  blocked(
    wt: Worktree,
    agent: AgentInfo,
    name: string,
    record: TerminalRecord | null,
    cx: Context,
  ): Pick<Waiting, "kind" | "title" | "command" | "note"> {
    const report = reportOf(record),
      msg = report?.msg?.trim() || null;
    if (report?.kind === "permission") {
      const ask = reportPermission(msg);
      return {
        kind: "permission",
        title: ask ? `Allow ${ask.tool}?` : `${name} asks for permission`,
        command: ask?.command ?? undefined,
        note: ask ? undefined : (msg ?? undefined),
      };
    }
    if (report?.kind === "question") {
      const question = liveQuestion(this.turns(wt, agent, record, cx), report, agent.app);
      return {
        kind: "question",
        title: question?.question || msg || `${name} asks you a question`,
      };
    }
    return { kind: "needs-you", title: `${name} needs you` };
  }

  // The agent's recorded turns, read whole from its labelled session only (as Chat reads them);
  // none while that read is pending or uncertain.
  turns(wt: Worktree, agent: AgentInfo, record: TerminalRecord | null, cx: Context): ChatTurn[] {
    let loader = this.transcripts.get(agent.address);
    if (!loader) {
      loader = new Loader<TranscriptSnapshot>();
      this.transcripts.set(agent.address, loader);
    }
    const key = JSON.stringify([
      agent.address,
      agent.seq,
      record?.labels?.["frantss.session"] ?? null,
      record?.labels?.["frantss.session.leaf"] ?? null,
    ]);
    loader.want(
      key,
      () =>
        loadAgentTranscript(record ?? { address: agent.address, app: agent.app }, {
          on: wt.space.machine ?? null,
        }),
      cx,
    );
    const snapshot = loader.valueKey === loader.key ? loader.value : null;
    if (
      !snapshot ||
      snapshot.provenance !== "labelled" ||
      snapshot.warning ||
      snapshot.error ||
      snapshot.truncated
    )
      return [];
    return chatTurns(snapshot.items);
  }
}

const ageOf = (since: number | null, now: number) => (since == null ? null : ageLabel(now - since));

// A decision's kind on its agent's colors.
function kindTile(kind: Kind, name: string) {
  const identity = identityColor(name);
  return h_flex()
    .size(32)
    .flex_none()
    .rounded(8)
    .items_center()
    .justify_center()
    .bg(identity.bg)
    .child(icon(KINDS[kind].icon, 18, identity.fg));
}

// The rail's decision tiles, or null while there is nothing to draw yet (then the rail draws no
// divider). It also keeps the queue's record: when each decision was first seen, a worktree read
// again once one of its agents ends a turn, and "You are clear" once the last decision leaves.
export class DecisionStack {
  queue = new DecisionQueue();
  // Each agent's status when last drawn.
  statuses = new Map<string, Status>();
  // What waited when last drawn, and the decisions made since the queue was last empty.
  waiting: string[] = [];
  decided = new Set<string>();
  // The latest observation asked for; an earlier one still waiting to run is dropped.
  observation = 0;
  hovered = false;
  hoverTurn = 0;

  render(cx: Context): Element | null {
    const { waiting, working, unread } = this.queue.read(cx);
    this.record(waiting, working.length, unread, cx);
    if (!waiting.length) return unread.length ? null : this.clear();
    const t = colors(),
      now = Date.now(),
      shown = activeWorktree()?.agent?.address ?? null,
      { tiles, more } = railTiles(waiting.length);
    return v_flex()
      .id("bench-decisions")
      .flex_none()
      .items_center()
      .gap(8)
      .role("list")
      .accessibility_label(`Waiting on you: ${waiting.length}`)
      .on_hover((hovered, cx) => this.hover(hovered, cx))
      .children(
        waiting
          .slice(0, tiles)
          .map((item, index) =>
            this.tile(item, item.address === shown, now, index, waiting.length),
          ),
      )
      .when(more > 0, (el) =>
        el.child(
          control(
            "bench-decisions-more",
            div().text_size(16).text_color(t.foreground).child(`+${more}`),
            () => openWaiting(),
            { label: `${more} more waiting on you`, tooltip: "Waiting on you" },
          )
            .size(44)
            .flex_none()
            .justify_center()
            .rounded(RADIUS.card)
            .bg(t.hover)
            .focus((el) => el.border_color(t.foreground)),
        ),
      );
  }

  // The design's Rail/Decision: the kind on the agent's colors in a 44px tile with 10px corners,
  // the wait under it; the agent shown now is ringed in the accent.
  tile(item: Waiting, selected: boolean, now: number, index: number, count: number) {
    const t = colors(),
      age = ageOf(item.since, now);
    return v_flex()
      .flex_none()
      .items_center()
      .gap(3)
      .child(
        control(
          `bench-decision-${item.address}`,
          kindTile(item.kind, item.name),
          () => openDecision(item.address),
          {
            label: [`${KINDS[item.kind].label}: ${item.title}`, item.name, age && `waiting ${age}`]
              .filter(Boolean)
              .join(", "),
            tooltip: `${item.name} · ${item.title}`,
          },
        )
          .size(44)
          .flex_none()
          .justify_center()
          .rounded(RADIUS.card)
          .border_2()
          .border_color(selected ? t.accent : CLEAR)
          .when(selected, (el) => el.bg(t.selected))
          .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
          .focus((el) => el.border_color(t.foreground))
          .set_position(index + 1, count),
      )
      .child(
        div()
          .h(14)
          .line_height("14px")
          .font_family(codeFont())
          .text_size(12)
          .text_color(t.dim)
          .child(age ?? ""),
      );
  }

  // Nothing waits: one check in the working color; it opens the panel with who still works.
  clear() {
    const t = colors();
    return control(
      "bench-decisions-clear",
      icon("circle-check", 22, t.working),
      () => openWaiting(),
      {
        label: "You are clear: nothing waits on you",
        tooltip: "You are clear",
      },
    )
      .size(44)
      .flex_none()
      .justify_center()
      .rounded(RADIUS.card)
      .hover((s) => s.bg(t.hover))
      .focus((el) => el.border_color(t.foreground));
  }

  hover(hovered: boolean, cx: Context) {
    this.hovered = hovered;
    if (!hovered) return;
    const turn = ++this.hoverTurn;
    cx.spawn(async (cx) => {
      await cx.sleep(HOVER_MS);
      if (this.hovered && this.hoverTurn === turn) openWaiting();
    });
  }

  // What render found, written after it: first-seen times, worktrees whose agent just ended a turn
  // (their changes and turns are read again), and the clear message.
  record(waiting: Waiting[], working: number, unread: string[], cx: Context) {
    const live = agents(),
      alive = new Set(live.map((agent) => agent.address)),
      ended: Place[] = [];
    for (const agent of live)
      if (agent.status !== "working" && this.statuses.get(agent.address) === "working") {
        const place = this.queue.data.get(agent.space)?.place;
        if (place && !ended.includes(place)) ended.push(place);
      }
    this.statuses = new Map(live.map((agent) => [agent.address, agent.status]));

    // A worktree still being read keeps its agents' times, so they don't restart.
    const seen = decisionsSeen(),
      addresses = [
        ...waiting.map((item) => item.address),
        ...unread.filter((address) => seen[address] != null),
      ],
      changed =
        addresses.length !== Object.keys(seen).length ||
        addresses.some((address) => seen[address] == null);

    let cleared: string | null = null;
    if (!unread.length) {
      const current = new Set(waiting.map((item) => item.address));
      for (const address of this.waiting)
        if (!current.has(address) && alive.has(address)) this.decided.add(address);
      if (this.waiting.length && !waiting.length) {
        cleared = clearMessage(this.decided.size, working);
        this.decided.clear();
      }
      this.waiting = [...current];
    }

    if (!ended.length && !changed && !cleared) return;
    const observation = changed ? ++this.observation : 0;
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      for (const place of ended) bumpRevision(place);
      if (changed && observation === this.observation) observeDecisions(addresses);
      if (cleared) notify({ title: "You are clear", body: cleared, level: "success" });
      cx.notify();
    });
  }
}

// Shows the agent (by its full terminal address) in its own worktree, on its Chat. Nothing moves
// when the agent has ended.
export function openDecision(address: string) {
  const agent = agents().find((each) => each.address === address),
    space = agent && spaces().find((each) => each.id === agent.space);
  if (!space) return;
  selectAgent(worktreeOf(space), address);
  updateWorktree(space.id, () => ({ sub: "chat" }));
  if (!space.active) run("space.select", { id: space.id });
}

// The panel this copy opened last: opening it again replaces it, so only one shows.
let waitingOverlay: string | null = null;

// Opens "Waiting on you" beside the rail, the window's full height.
export function openWaiting() {
  if (waitingOverlay) closeOverlay(waitingOverlay);
  waitingOverlay = openOverlay({
    mod: "frantss-bench",
    kind: "popup",
    frame: "none",
    at: { x: RAIL_WIDTH, y: 0 },
    width: PANEL_WIDTH,
    height: 1,
    props: { role: "waiting" },
  });
}

// "Waiting on you": every decision with its evidence, filtered by kind, and the agents still
// working when there is room. 1-9 open a row, J and K move, Enter opens the row moved to.
export class WaitingPanel {
  handle: FocusHandle;
  queue = new DecisionQueue();
  filter: DecisionKind | null = null;
  // The row the pointer or J/K is on, by its place in the rows shown.
  cursor: number | null = null;
  // The rows drawn last, which keys act on.
  rows: Waiting[] = [];
  // The height below the head and above the keys, and the height the rows take.
  room = { body: 0, rows: 0 };

  constructor(cx: AsyncContext) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // `waiting-close` closes the panel.
  command(command: string) {
    if (command === "focus") this.handle.focus();
    else if (command === "waiting-close") closeOverlay(props().overlay);
  }

  close() {
    this.handle.release();
  }

  open(address: string) {
    openDecision(address);
    closeOverlay(props().overlay);
  }

  // Only while the panel itself has the keyboard: a focused control takes its own Enter.
  key(event: KeyEvent, cx: Context) {
    const held = event.modifiers,
      rows = this.rows,
      key = event.key;
    if (!this.handle.is_focused() || held.platform || held.control || held.alt || !rows.length)
      return;
    const at = this.cursor === null ? null : Math.min(this.cursor, rows.length - 1);
    if (/^[1-9]$/.test(key)) {
      const row = rows[Number(key) - 1];
      if (!row) return;
      this.open(row.address);
    } else if (key === "j" || key === "down")
      this.cursor = at === null ? 0 : Math.min(at + 1, rows.length - 1);
    else if (key === "k" || key === "up") this.cursor = at === null ? 0 : Math.max(at - 1, 0);
    else if (key === "enter") this.open(rows[at ?? 0].address);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  measure(part: "body" | "rows", height: number, cx: Context) {
    if (this.room[part] === height) return;
    this.room[part] = height;
    cx.notify();
  }

  segment(kind: DecisionKind | null, count: number) {
    const t = colors(),
      selected = this.filter === kind,
      label = kind ? KINDS[kind].label : "All";
    return control(
      `bench-waiting-filter-${kind ?? "all"}`,
      h_flex()
        .gap(6)
        .items_center()
        .child(
          kind
            ? icon(KINDS[kind].icon, 14, t.muted)
            : div().text_size(13).text_color(t.foreground).child("All"),
        )
        .child(div().text_size(13).text_color(t.muted).child(String(count))),
      (cx) => {
        this.filter = kind;
        this.cursor = null;
        // J, K and the digits act on the panel again.
        this.handle.focus();
        cx.notify();
      },
      { label: `${label}: ${count}` },
    )
      .flex_1()
      .h_full()
      .justify_center()
      .rounded(6)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .role("tab")
      .selected(selected);
  }

  evidence(item: Waiting): Element | null {
    const t = colors(),
      code = (text: string, color: Color) =>
        div().font_family(codeFont()).text_size(12).text_color(color).child(text);
    if (item.review) {
      const { files, add, del } = item.review;
      return h_flex()
        .h(22)
        .mt(2)
        .gap(8)
        .items_center()
        .child(code(files, t.muted))
        .when(add !== null, (el) =>
          el.child(code(`+${add}`, tokens().added)).child(code(`-${del}`, tokens().removed)),
        );
    }
    if (item.command)
      return h_flex()
        .mt(4)
        .child(
          div()
            .h(24)
            .px(7)
            .min_w(0)
            .rounded(4)
            .bg(t.chrome)
            .border_1()
            .border_color(t.border)
            .flex()
            .items_center()
            .overflow_hidden()
            .whitespace_nowrap()
            .text_ellipsis()
            .font_family(codeFont())
            .text_size(12)
            .text_color(t.foreground)
            .child(item.command),
        );
    if (item.note) return div().mt(2).text_size(12).text_color(t.muted).child(item.note);
    return null;
  }

  row(item: Waiting, index: number, selected: boolean, focused: boolean, now: number) {
    const t = colors(),
      age = ageOf(item.since, now),
      evidence = this.evidence(item);
    return h_flex()
      .id(`bench-waiting-${item.address}`)
      .w_full()
      .flex_none()
      .items_start()
      .gap(16)
      .px(10)
      .py(9)
      .rounded(RADIUS.card)
      .border_1()
      .border_color(selected ? t.accent : CLEAR)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected && focused, (el) => el.bg(t.hover))
      .cursor_pointer()
      .role("button")
      .accessibility_label(
        [
          `${KINDS[item.kind].label}: ${item.title}`,
          item.name,
          item.location,
          age && `waiting ${age}`,
        ]
          .filter(Boolean)
          .join(", "),
      )
      .on_hover((hovered, cx) => {
        if (!hovered || this.cursor === index) return;
        this.cursor = index;
        cx.notify();
      })
      .on_click((_event, cx) => {
        cx.stop_propagation();
        this.open(item.address);
      })
      .child(kindTile(item.kind, item.name))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .child(
            div()
              .h(20)
              .overflow_hidden()
              .whitespace_nowrap()
              .text_ellipsis()
              .text_size(14)
              .text_color(t.foreground)
              .child(item.title),
          )
          .child(
            h_flex()
              .h(20)
              .min_w(0)
              .gap(6)
              .items_center()
              .text_size(12)
              .child(div().flex_none().text_color(t.muted).child(item.name))
              .child(
                div()
                  .min_w(0)
                  .overflow_hidden()
                  .whitespace_nowrap()
                  .text_ellipsis()
                  .text_color(t.dim)
                  .child(item.location),
              ),
          )
          .when(Boolean(evidence), (el) => el.child(evidence))
          .when(focused, (el) =>
            el.child(
              h_flex()
                .mt(8)
                .child(
                  keyButton(
                    `bench-waiting-open-${item.address}`,
                    "Open in Chat",
                    () => this.open(item.address),
                    { key: "Enter", label: `Open ${item.name} in Chat`, height: 30 },
                  ),
                ),
            ),
          ),
      )
      .child(
        v_flex()
          .flex_none()
          .items_end()
          .font_family(codeFont())
          .text_size(12)
          .text_color(t.dim)
          .child(
            div()
              .h(20)
              .child(age ?? ""),
          )
          .child(
            div()
              .h(20)
              .child(index < 9 ? String(index + 1) : ""),
          ),
      );
  }

  workingRow(item: Working, now: number) {
    const t = colors(),
      age = ageOf(item.since, now);
    return control(
      `bench-waiting-working-${item.agent.address}`,
      h_flex()
        .w_full()
        .gap(8)
        .items_center()
        .child(harnessTile(item.agent.program, 20, identityColor(item.name)))
        .child(div().flex_none().text_size(13).text_color(t.foreground).child(item.name))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .overflow_hidden()
            .whitespace_nowrap()
            .text_ellipsis()
            .text_size(13)
            .text_color(t.muted)
            .child(item.location),
        )
        .when(Boolean(age), (el) =>
          el.child(div().font_family(codeFont()).text_size(12).text_color(t.dim).child(age)),
        )
        .child(stateIcon("working", 14)),
      () => this.open(item.agent.address),
      { label: [item.name, item.location, "working", age].filter(Boolean).join(", ") },
    )
      .w_full()
      .h(30)
      .px(6)
      .rounded(RADIUS.row)
      .hover((s) => s.bg(t.hover));
  }

  working(working: Working[], now: number) {
    const t = colors();
    return v_flex()
      .flex_none()
      .h(workingHeight(working.length))
      .border_t(1)
      .border_color(t.border)
      .px(10)
      .pt(8)
      .pb(9)
      .child(
        h_flex()
          .h(20)
          .px(6)
          .mb(2)
          .gap(8)
          .items_center()
          .text_size(13)
          .child(div().text_color(t.muted).child("Still working"))
          .child(div().text_color(t.dim).child(String(working.length))),
      )
      .children(working.map((item) => this.workingRow(item, now)));
  }

  hint(keys: string, text: string) {
    const t = colors();
    return h_flex()
      .gap(8)
      .items_center()
      .child(
        div()
          .h(20)
          .px(6)
          .rounded(4)
          .bg(t.hover)
          .flex()
          .items_center()
          .font_family(codeFont())
          .text_size(11)
          .text_color(t.muted)
          .child(keys),
      )
      .child(div().text_size(13).text_color(t.muted).child(text));
  }

  render(cx: Context): Element {
    const t = colors(),
      now = Date.now(),
      { waiting, working, unread } = this.queue.read(cx),
      shown = activeWorktree()?.agent?.address ?? null,
      rows = this.filter ? waiting.filter((item) => item.kind === this.filter) : waiting,
      cursor = this.cursor === null || !rows.length ? null : Math.min(this.cursor, rows.length - 1),
      roomy =
        working.length > 0 && this.room.rows + workingHeight(working.length) <= this.room.body;
    this.rows = rows;
    // Until every worktree with a stopped agent has read its changes, a review may still come.
    const reading = unread.length
        ? `Reading changes for ${unread.length === 1 ? "1 agent" : `${unread.length} agents`}…`
        : null,
      empty = this.filter
        ? `No ${KINDS[this.filter].label.toLowerCase()} decisions wait on you.`
        : "Nothing waits on you.";
    const panel = v_flex()
      .id("bench-waiting")
      .track_focus(this.handle)
      .on_key_down((event, cx) => this.key(event, cx))
      .flex_1()
      .min_h(0)
      .bg(t.popover)
      .border_r(1)
      .border_color(t.input)
      .text_color(t.foreground)
      .role("dialog")
      .accessibility_label("Waiting on you")
      .child(
        v_flex()
          .flex_none()
          .px(12)
          .pt(14)
          .pb(12)
          .gap(11)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .h(24)
              .px(4)
              .gap(8)
              .items_center()
              .child(div().text_size(15).text_color(t.foreground).child("Waiting on you"))
              .child(div().text_size(13).text_color(t.dim).child(String(waiting.length))),
          )
          .child(
            h_flex()
              .h(32)
              .p(3)
              .gap(2)
              .rounded(8)
              .bg(t.surface)
              .role("tab_list")
              .accessibility_label("Kinds")
              .child(this.segment(null, waiting.length))
              .children(
                DECISION_KINDS.map((kind) =>
                  this.segment(kind, waiting.filter((item) => item.kind === kind).length),
                ),
              ),
          ),
      )
      .child(
        v_flex()
          .id("bench-waiting-body")
          .flex_1()
          .min_h(0)
          .on_size_change((size, cx) => this.measure("body", size.height, cx))
          .child(
            v_flex()
              .id("bench-waiting-list")
              .flex_1()
              .min_h(0)
              .overflow_y_scroll()
              .child(
                v_flex()
                  .id("bench-waiting-rows")
                  .flex_none()
                  .p(8)
                  .gap(2)
                  .role("list")
                  .on_size_change((size, cx) => this.measure("rows", size.height, cx))
                  .children(
                    rows.map((item, index) =>
                      this.row(item, index, item.address === shown, index === cursor, now),
                    ),
                  )
                  .when(Boolean(reading) || !rows.length, (el) =>
                    el.child(
                      div()
                        .px(8)
                        .py(12)
                        .text_size(13)
                        .text_color(t.muted)
                        .child(reading ?? empty),
                    ),
                  ),
              ),
          )
          .when(roomy, (el) => el.child(this.working(working, now))),
      )
      .when(rows.length > 0, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(40)
            .px(16)
            .gap(18)
            .items_center()
            .border_t(1)
            .border_color(t.border)
            .child(this.hint(rows.length > 1 ? `1-${Math.min(rows.length, 9)}` : "1", "Jump"))
            .child(this.hint("J K", "Move"))
            .child(this.hint("Enter", "Open")),
        ),
      );
    // A popup sizes to its content up to its height (the window's), and Herdr keeps it 8px inside
    // the window's edge: asked taller than the window, the panel fills it down to the bottom edge.
    return v_flex().w_full().h(PANEL_REACH).max_h_full().pb(POPUP_INSET).child(panel);
  }
}
