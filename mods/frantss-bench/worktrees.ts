// The worktree tabs over the project panel: the project's name (opens the workspace picker), a
// tab per checkout of the project's repository (an open worktree with its branch and most urgent
// agent status; a checkout with no space yet opens one when chosen), and New worktree. This bar
// is always shown, so it also keeps the shown checkout's refresh, routes the bench's commands, and
// shows and hides the layout's blocks for the selected tab and drawer.
import type { Context, Element, FocusHandle } from "gpui-kit";
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import type { SpaceInfo } from "herdr";
import {
  agents,
  exec,
  home,
  layout,
  notify,
  openOverlay,
  panes,
  run,
  setAgentOrder,
  setShared,
  shared,
  spaces,
} from "herdr";
import { openCleanPicker, workspacePresentation } from "./clean-workspaces.ts";
import { placeFor } from "./data.ts";
import { isBenchLayout } from "./look.ts";
import { neighbour } from "./navigation.ts";
import { findNode, type LayoutNode } from "./panel.ts";
import { Refresher } from "./refresh.ts";
import { Loader, spaceFolder } from "./track.ts";
import { parseWorktrees, type Worktree as Checkout } from "./checkouts/worktrees.ts";
import {
  activeSpace,
  activeWorktree,
  Commons,
  decisionFor,
  DECISION,
  DRAWER,
  DRAWER_SLOT,
  DRAWER_SLOT_EMPTY,
  drawerPane,
  leaveTerminal,
  PANEL,
  projectList,
  reply,
  selectAgent,
  selectNewAgent,
  selectSub,
  selectTerminal,
  stepTab,
  SLOT,
  SUBNAV,
  TERMINAL,
  toggleDrawer,
  typeHere,
  VIEW,
  WorktreeData,
  type Project,
  type Worktree,
} from "./shell.ts";
import { focusRequest, rememberSpace, revision, type Place } from "./store.ts";
import {
  codeFont,
  colors,
  control,
  icon,
  shortPath,
  stateIcon,
  type ControlOptions,
} from "./ui.ts";

// A new terminal in the worktree's folder, as its own tab.
export function newTerminal(wt: Worktree, folder: string | null) {
  run("tab.new", { space: wt.space.id, ...(folder ? { folder } : {}) });
}

// The shipped worktree dialog for one worktree, with its location pinned at the press: the space,
// its machine, and its folder (the checkout root once found, else the folder the bench reads the
// checkout from). The dialog takes the space while it lives and `{folder, machine}` once it is
// gone, so it never falls back to this machine's home or to whatever shows by then. With no known
// folder there is nothing true to pin, so it says so instead of opening.
function newWorktree(space: SpaceInfo, place: Place | null) {
  const folder = place?.root ?? spaceFolder(space);
  if (!folder) {
    notify({
      title: "Can't start a new worktree",
      body: "This worktree's folder isn't known yet.",
      level: "error",
    });
    return;
  }
  openOverlay({
    mod: "worktree",
    kind: "dialog",
    width: 460,
    height: 280,
    props: { space: space.id, folder, machine: space.machine ?? null, action: "new" },
  });
}

// A project's open worktrees in Herdr's space order; a space not yet in a project stands alone.
const worktreesOf = (project: Project | null, space: SpaceInfo | null) =>
  project ? spaces().filter((each) => project.spaceIds.includes(each.id)) : space ? [space] : [];

// A checkout as Git lists it, with its root as the bench resolves folders (`placeFor`), so it
// compares with an open worktree's checkout even where the listed path is a symlink's.
type Listed = Checkout & { root: string };

// The repository's checkouts: the main one first, then the linked ones by path.
async function listCheckouts(place: Place): Promise<Listed[]> {
  const result = await exec(
    "git",
    ["--git-dir", place.common, "worktree", "list", "--porcelain", "-z"],
    { on: place.on },
  );
  if (result.code !== 0)
    throw new Error(result.stderr.trim() || `git worktree list failed (exit ${result.code})`);
  const listed = parseWorktrees(result.stdout).sort((a, b) => Number(b.main) - Number(a.main));
  return Promise.all(
    listed.map(async (checkout) => ({
      ...checkout,
      root:
        (await placeFor(checkout.path, place.on).catch((): null => null))?.root ?? checkout.path,
    })),
  );
}

// A chosen checkout's new space is waiting to show this long before another press opens one more.
const OPEN_WAIT_MS = 10_000;

// One tab of the worktree bar: an open worktree or a checkout to open.
interface WorktreeTab {
  id: string;
  label: string;
  shown: boolean;
  mark: Element | null;
  action: () => void;
  options: ControlOptions;
}

// The drawer slot's look and the terminal padding in each mode (drawer: bbk9B, full: N2OrP). The
// terminal padding is Herdr's [horizontal, vertical], unlike a node's CSS-order padding. The
// terminal block shows through to the panel (the layout's terminal opacity is 0).
const LOOKS = {
  drawer: {
    padding: 6,
    panel: { background: "surface", border: { width: 1, color: "border" }, radius: 10, padding: 1 },
    terminal: [20, 10],
  },
  full: {
    padding: 0,
    panel: { background: "chrome", border: { width: 0, color: "border" }, radius: 0, padding: 0 },
    terminal: [24, 16],
  },
};

// Older Bench builds showed one pane of a split tab by zooming it and kept that pane here. Its zoom
// is put back once (only while that pane is still zoomed), then the key is gone.
const LEGACY_ZOOM = "frantss-bench.zoomed";

// The worktree card's column, which holds the drawer slot after the view.
const WORKTREE = "bench-worktree";

// Whether the Bench's own drawer subtree is whole: the slot in the worktree card, the panel in the
// slot, the drawer head and the terminal block in the panel. Herdr drops a terminal block whose
// terminal ended and collapses the containers it leaves behind, which breaks it.
function slotWhole(tree: LayoutNode | null) {
  const worktree = findNode(tree, WORKTREE),
    slot = findNode(tree, SLOT),
    panel = findNode(tree, PANEL),
    inPanel = (id: string) => Boolean(panel?.children?.some((child) => child.id === id));
  return Boolean(
    slot &&
    panel &&
    worktree?.children?.includes(slot) &&
    slot.children?.includes(panel) &&
    inPanel(DRAWER) &&
    inPanel(TERMINAL),
  );
}

// Takes the node with this id out of a tree copy, wherever it is, and returns it.
function detach(node: Record<string, any>, id: string): Record<string, any> | null {
  const children = node.children as Record<string, any>[] | undefined;
  if (!children) return null;
  const at = children.findIndex((child) => child.id === id);
  if (at >= 0) return children.splice(at, 1)[0];
  for (const child of children) {
    const found = detach(child, id);
    if (found) return found;
  }
  return null;
}

// Puts the drawer subtree back together in a tree copy by moving only the Bench's own nodes into
// their parents: the slot after the view in the worktree card, the panel first in the slot, the
// drawer head first in the panel and the terminal block after it. A node already in its parent
// stays where it is; a moved node keeps its own children; a missing one gets the layout file's
// shape (the terminal an empty column until bound). Anything else in these containers stays, in
// its order. The caller's same write sets their look, visibility and sizes.
function rebuildSlot(next: Record<string, any>) {
  const place = (
    parent: Record<string, any>,
    id: string,
    make: () => Record<string, any>,
    at: (siblings: Record<string, any>[]) => number,
  ) => {
    const siblings = (parent.children ??= []) as Record<string, any>[],
      there = siblings.find((child) => child.id === id);
    if (there) return { node: there, moved: false };
    const node = detach(next, id) ?? make();
    siblings.splice(at(siblings), 0, node);
    return { node, moved: true };
  };
  const worktree = findNode(next as LayoutNode, WORKTREE) as Record<string, any>,
    slot = place(
      worktree,
      SLOT,
      () => ({ id: SLOT, type: "column", resizable: false }),
      (siblings) => {
        const view = siblings.findIndex((child) => child.id === VIEW);
        return view >= 0 ? view + 1 : siblings.length;
      },
    ),
    panel = place(
      slot.node,
      PANEL,
      () => ({ id: PANEL, type: "column", resizable: false }),
      () => 0,
    ),
    head = place(
      panel.node,
      DRAWER,
      () => ({
        id: DRAWER,
        type: "block",
        content: { mod: "frantss-bench", props: { role: "drawer" } },
      }),
      () => 0,
    );
  // A node Herdr lifted out took the size of the node it replaced. Moved back, each returns to the
  // layout file's own size: the head its 40px, the panel and the terminal block none (they fill).
  if (head.moved) head.node.size = { px: 40 };
  if (panel.moved) delete panel.node.size;
  const terminal = place(
    panel.node,
    TERMINAL,
    () => ({ id: TERMINAL, type: "column", children: [], min: 80, hidden: true }),
    (siblings) => siblings.findIndex((child) => child.id === DRAWER) + 1,
  );
  if (terminal.moved) delete terminal.node.size;
}

export class Worktrees {
  handle: FocusHandle;
  commons = new Commons();
  data = new WorktreeData();
  // The bar is always shown, so it keeps the checkout's refresh: other blocks may never start.
  refresher: Refresher;
  // Layout changes asked for and not yet seen applied, so a render doesn't ask twice.
  asked = new Map<string, string>();
  // The newest terminal focus request taken (see store.ts focusRequest).
  focusSeen = 0;
  // A layout pass is queued for after the current render.
  syncing = false;
  // The worktree shown at the last pass and its project's worktrees then, so a closed worktree
  // hands over to a neighbour in its own project.
  drawn: { space: string; worktrees: string[] } | null = null;
  // The shown repository's checkouts, keyed `[machine, common Git folder]|revision|open spaces`.
  checkouts = new Loader<Listed[]>();
  // Checkouts asked to open (by `[machine, root]`) and when, so a second press opens no second space.
  opening = new Map<string, number>();

  constructor(cx: Context) {
    this.handle = cx.focus_handle();
    this.refresher = new Refresher(cx);
  }

  close() {
    this.refresher.stop();
    this.handle.release();
  }

  // A command acts on the worktree shown when it arrives; the checkout it uses is that worktree's,
  // never the one the last render found.
  command(command: string, cx: Context) {
    const wt = activeWorktree();
    if (command === "focus") this.handle.focus();
    else if (command === "workspaces") openCleanPicker();
    if (!wt) return;
    if (command === "toggle-terminal") {
      if (wt.full) leaveTerminal(wt);
      else toggleDrawer(wt);
    } else if (command === "type-here") typeHere(wt);
    else if (command === "back" && wt.full) leaveTerminal(wt);
    else if (command === "chat" || command === "files") {
      if (command !== "chat" || wt.agents.length || wt.tab?.kind === "new") selectSub(wt, command);
    } else if (command === "new-agent") selectNewAgent(wt);
    else if (command === "new-terminal")
      newTerminal(wt, this.data.locate(wt.space, cx)?.root ?? null);
    else if (command === "next-tab") stepTab(wt, 1);
    else if (command === "prev-tab") stepTab(wt, -1);
    else if (command === "reply") reply(wt, "reply");
    else if (command.startsWith("select:")) {
      const address = command.slice(7),
        pane = wt.terminals.find((each) => each.terminal === address);
      if (wt.agents.some((agent) => agent.address === address)) selectAgent(wt, address);
      else if (pane) selectTerminal(wt, pane);
    }
  }

  // Herdr shows some other space when the shown one closes, maybe in another project. The bench
  // shows the closed worktree's neighbour in its own project instead, asked once. Returns whether it
  // asked, so this pass changes nothing for the space about to be replaced.
  handOver(shown: SpaceInfo | null) {
    const drawn = this.drawn;
    if (!drawn || shown?.id === drawn.space) return false;
    const open = new Set(spaces().map((space) => space.id));
    if (open.has(drawn.space) || (shown && drawn.worktrees.includes(shown.id))) return false;
    this.drawn = null;
    const next = neighbour(drawn.worktrees, drawn.space, (id) => open.has(id));
    if (!next) return false;
    run("space.select", { id: next });
    return true;
  }

  // The Bench layout's own nodes, written in one go when they differ from what this pass wants:
  // the drawer subtree whole (rebuilt from its own surviving nodes after Herdr pruned it), the
  // drawer's floating panel or the full view's chrome with that mode's terminal padding, the
  // terminal block bound to exactly the terminal shown (a layout `{terminal}` block: that one
  // pane, even in a split tab, with no tab selected or pane zoomed), and with them every block's
  // visibility and the slot and head sizes, so no later command races the write. Compared first;
  // the tree (plain JSON) is copied only when something differs that wasn't already asked for.
  // Returns whether a write is out (sent now, or sent before and not yet seen applied).
  write(
    tree: LayoutNode | null,
    full: boolean,
    terminal: string | null,
    want: Record<string, boolean>,
    sizes: [string, { px?: number; weight?: number }][],
  ) {
    const root = tree as Record<string, any>,
      whole = slotWhole(tree);
    const [slot, panel, block] = [SLOT, PANEL, TERMINAL].map(
      (id) => findNode(tree, id) as Record<string, any> | null,
    );
    // The mode's look holds even with no terminal meant (a drawer opened on a worktree without
    // one), so a rebuilt slot and panel always get the drawer's or the full view's look.
    const look = LOOKS[full ? "full" : "drawer"],
      styled =
        whole &&
        JSON.stringify([
          slot.padding,
          panel.background,
          panel.border,
          panel.radius,
          panel.padding,
          root.terminal_padding,
        ]) ===
          JSON.stringify([
            look.padding,
            look.panel.background,
            look.panel.border,
            look.panel.radius,
            look.panel.padding,
            look.terminal,
          ]),
      bound = !terminal || (whole && block.content?.terminal === terminal);
    if (whole && styled && bound) {
      this.asked.delete("write");
      return false;
    }
    const ask = JSON.stringify([whole, styled ? null : full, bound ? null : terminal, want, sizes]);
    if (this.asked.get("write") === ask) return true;
    this.asked.set("write", ask);
    const next = JSON.parse(JSON.stringify(tree)) as Record<string, any>;
    if (!whole) rebuildSlot(next);
    const [nextSlot, nextPanel, nextBlock] = [SLOT, PANEL, TERMINAL].map(
      (id) => findNode(next as LayoutNode, id) as Record<string, any>,
    );
    nextSlot.padding = look.padding;
    Object.assign(nextPanel, look.panel);
    next.terminal_padding = look.terminal;
    // Bound in the same write: whatever the node held (its initial empty column) becomes a block
    // showing exactly this terminal.
    if (terminal && nextBlock.content?.terminal !== terminal) {
      nextBlock.type = "block";
      delete nextBlock.children;
      nextBlock.content = { terminal };
    }
    for (const [id, shown] of Object.entries(want)) {
      const node = findNode(next as LayoutNode, id) as Record<string, any> | null;
      if (!node) continue;
      if (shown) delete node.hidden;
      else node.hidden = true;
      this.asked.delete(id);
    }
    for (const [id, size] of sizes) {
      const node = findNode(next as LayoutNode, id) as Record<string, any> | null;
      if (node) node.size = size;
      this.asked.delete(`size:${id}`);
    }
    run("layout.set", { layout: next });
    return true;
  }

  // Shows the blocks the selected tab needs: a full terminal in place of the subtabs' view, else
  // the view with the drawer under it when open, and the decision band while the selected agent
  // waits on you in Files. When the Bench's own nodes need writing (the drawer subtree, the look,
  // the binding), visibility and sizes go in that same write; otherwise each block is shown,
  // hidden or resized by its own command. A terminal focus request is taken only once everything
  // this pass wants is on screen, so the keyboard lands in that exact block. Every change here
  // (blocks, sizes, binding, focus, the legacy zoom) is made only on the Bench layout itself.
  sync(wt: Worktree | null) {
    const tree = layout() as LayoutNode | null;
    // Only the Bench layout itself, and only with its worktree card (the drawer's home) present:
    // otherwise nothing here is changed or focused.
    if (!isBenchLayout(tree) || !findNode(tree, WORKTREE)) return;
    const legacy = shared(LEGACY_ZOOM) as string | null;
    if (legacy) {
      if (panes().find((pane) => pane.pane === legacy)?.zoomed) run("pane.zoom", { pane: legacy });
      setShared(LEGACY_ZOOM, null);
    }
    const full = Boolean(wt?.full),
      drawer = !full && Boolean(wt?.view.drawer),
      intended = full ? wt.terminal : drawer ? drawerPane(wt) : null,
      decision = wt ? decisionFor(wt, this.data) : null,
      want: Record<string, boolean> = {
        [VIEW]: !full,
        [SLOT]: full || drawer,
        [DRAWER]: drawer,
        [TERMINAL]: Boolean(intended),
        [DECISION]: !full && Boolean(decision) && wt?.sub !== "chat",
      },
      // A full terminal's slot takes the view's room and its head is 44px; the drawer is fixed.
      sizes: [string, { px?: number; weight?: number }][] = [
        [SLOT, full ? { weight: 1 } : { px: wt?.agents.length ? DRAWER_SLOT : DRAWER_SLOT_EMPTY }],
        [SUBNAV, { px: full ? 44 : 40 }],
      ];
    if (this.write(tree, full, intended?.terminal ?? null, want, sizes)) return;
    for (const [id, shown] of Object.entries(want)) {
      const node = findNode(tree, id);
      if (!node) continue;
      const request = shown ? "show" : "hide";
      if (shown === !node.hidden) {
        this.asked.delete(id);
        continue;
      }
      if (this.asked.get(id) === request) continue;
      this.asked.set(id, request);
      run(`layout.${request}`, { id });
    }
    for (const [id, size] of sizes) {
      const node = findNode(tree, id) as (LayoutNode & { size?: { px?: number } }) | null;
      if (!node) continue;
      const target = size.px ? `px${size.px}` : "weight",
        now = node.size?.px ? `px${node.size.px}` : "weight",
        key = `size:${id}`;
      if (now === target) this.asked.delete(key);
      else if (this.asked.get(key) !== target) {
        this.asked.set(key, target);
        run("layout.resize", { id, ...size });
      }
    }
    // Every node this pass wants (and the panel) present and shown or hidden as wanted.
    const panel = findNode(tree, PANEL),
      shown =
        Boolean(panel) &&
        !panel.hidden &&
        Object.entries(want).every(([id, wanted]) => {
          const node = findNode(tree, id);
          return Boolean(node) && wanted === !node.hidden;
        });
    if (intended && shown) {
      const request = focusRequest("terminal", this.focusSeen, {
        space: wt.space.id,
        address: intended.terminal,
      });
      if (request) {
        this.focusSeen = request.at;
        run("pane.focus", { terminal: intended.terminal });
      }
    }
  }

  // A worktree tab (design C4KGK): the branch icon, its label and one mark; the shown one on the
  // panel's chrome, so it joins the panel under it.
  worktreeTab(tab: WorktreeTab, index: number, count: number): Element {
    const t = colors(),
      tone = tab.shown ? t.foreground : t.muted;
    return control(
      tab.id,
      h_flex()
        .gap(7)
        .items_center()
        .child(icon("git-branch", 14, tone))
        .child(
          div()
            .font_family(codeFont())
            .text_size(13)
            .text_color(tone)
            .max_w(220)
            .truncate()
            .child(tab.label),
        )
        .when(Boolean(tab.mark), (el) => el.child(tab.mark)),
      tab.action,
      tab.options,
    )
      .role("tab")
      .selected(tab.shown)
      .set_position(index + 1, count)
      .h(36)
      .px(14)
      .flex_none()
      .rounded_t(8)
      .when(tab.shown, (el) => el.bg(t.chrome))
      .when(!tab.shown, (el) => el.hover((s) => s.bg(t.hover)));
  }

  // An open worktree: its most urgent agent status, else the terminal mark (it is open, nothing in
  // it waits on you), as the design marks the shown worktree without agents (JYdZ7).
  spaceTab(space: SpaceInfo): WorktreeTab {
    const label = space.branch || space.name,
      status = space.status === "idle" ? null : space.status;
    return {
      id: `bench-worktree-${space.id}`,
      label,
      shown: space.active,
      mark: stateIcon(status, 12) ?? icon("square-terminal", 13, colors().muted),
      action: () => run("space.select", { id: space.id }),
      options: {
        label: `${label}${space.active ? ", shown" : ""}${status ? `, ${status}` : ""}`,
        tooltip: shortPath(spaceFolder(space), home()) || label,
      },
    };
  }

  // A checkout with no open worktree: no mark; choosing it opens it.
  checkoutTab(checkout: Listed, on: string | null): WorktreeTab {
    const label = checkout.branch ?? checkout.path.split("/").pop() ?? checkout.path;
    return {
      id: `bench-checkout-${checkout.root}`,
      label,
      shown: false,
      mark: null,
      action: () => this.openCheckout(checkout, on),
      options: {
        label: `${label}, not open. Open it`,
        tooltip: `Open ${shortPath(checkout.path, home())}`,
      },
    };
  }

  // The repository's checkouts with no worktree of this project open in them, listed only once
  // every open worktree's checkout is known, so none shows twice meanwhile.
  unopened(place: Place, worktrees: SpaceInfo[], cx: Context): Listed[] {
    const repo = JSON.stringify([place.on, place.common]);
    this.checkouts.want(
      `${repo}|${revision(place)}|${worktrees.map((space) => space.id).join(",")}`,
      () => listCheckouts(place),
      cx,
    );
    const roots = new Set<string>();
    for (const space of worktrees) {
      if (space.id === this.data.space) {
        roots.add(place.root);
        continue;
      }
      const tracker = this.commons.trackers.get(space.id);
      if (!tracker || tracker.status === "loading") return [];
      if (tracker.place) roots.add(tracker.place.root);
    }
    return (this.checkouts.for(`${repo}|`) ?? []).filter((checkout) => !roots.has(checkout.root));
  }

  // Opens a checkout's worktree: a space already in it (one whose workspace is hidden, say), else
  // a new space there, which Herdr shows. Asked once until it shows or the wait runs out.
  openCheckout(checkout: Listed, on: string | null) {
    const existing = spaces().find(
      (space) =>
        (space.machine ?? null) === on &&
        [checkout.path, checkout.root].includes(spaceFolder(space)),
    );
    if (existing) {
      run("space.select", { id: existing.id });
      return;
    }
    const now = Date.now(),
      key = JSON.stringify([on, checkout.root]);
    for (const [each, at] of this.opening) if (now - at >= OPEN_WAIT_MS) this.opening.delete(each);
    if (this.opening.has(key)) return;
    this.opening.set(key, now);
    run("space.new", { folder: checkout.path, machine: on ?? "" });
  }

  render(cx: Context): Element {
    const t = colors(),
      space = activeSpace(),
      wt = activeWorktree(),
      // The decision band can offer a review only in Files, for a selected agent that stopped
      // without asking: only then does this bar read the checkout's changes. Navigation itself
      // needs only the checkout, so a slow or failing Git read never holds it up.
      reviewable = Boolean(
        wt &&
        !wt.full &&
        wt.sub === "files" &&
        wt.agent &&
        wt.agent.status !== "working" &&
        wt.agent.status !== "blocked",
      ),
      place = reviewable ? this.data.load(space, cx) : this.data.locate(space, cx),
      projects = projectList((id) => this.commons.of(id, cx)),
      project = space ? (projects.find((each) => each.spaceIds.includes(space.id)) ?? null) : null,
      worktrees = worktreesOf(project, space),
      tabs = [
        ...worktrees.map((each) => this.spaceTab(each)),
        ...(place ? this.unopened(place, worktrees, cx) : []).map((checkout) =>
          this.checkoutTab(checkout, place.on),
        ),
      ];
    this.commons.prune();
    this.refresher.follow(place, cx);
    // Layout commands and shared writes wait until this render is done: `cx.spawn` runs its body
    // at once, so it first yields. One pending pass at a time; it reads the shown project and
    // worktree again when it runs.
    if (!this.syncing) {
      this.syncing = true;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        this.syncing = false;
        const shown = activeSpace(),
          owner = shown
            ? (projectList((id) => this.commons.of(id, cx)).find((each) =>
                each.spaceIds.includes(shown.id),
              ) ?? null)
            : null;
        if (this.handOver(shown)) return;
        if (shown && owner) rememberSpace(owner.key, shown.id);
        this.drawn = shown
          ? { space: shown.id, worktrees: worktreesOf(owner, shown).map((each) => each.id) }
          : null;
        this.sync(activeWorktree());
      });
    }
    // Agent navigation follows this worktree's tabs first.
    if (wt) {
      const order = wt.agents.map((agent) => agent.address);
      setAgentOrder([
        ...order,
        ...agents()
          .map((agent) => agent.address)
          .filter((address) => !order.includes(address)),
      ]);
    }
    const name = project ? workspacePresentation(project.workspace).name : (space?.name ?? ""),
      location = space?.machine ?? "This Mac",
      folder = place?.root ?? space?.folder ?? "";
    return h_flex()
      .id("bench-worktrees")
      .track_focus(this.handle)
      .size_full()
      .px(10)
      .gap(4)
      .items_end()
      .text_color(t.foreground)
      .child(
        control(
          "bench-project-name",
          div()
            .text_size(16)
            .max_w(200)
            .truncate()
            .child(name || "No project"),
          () => openCleanPicker(),
          {
            label: `Project ${name}. Choose a workspace`,
            tooltip: folder ? `${shortPath(folder, home())} · ${location}` : "Choose a workspace",
          },
        )
          .h(36)
          .pl(6)
          .pr(16)
          .flex_none()
          .rounded(8),
      )
      .child(
        h_flex()
          .id("bench-worktree-tabs")
          .min_w(0)
          .flex_shrink(1)
          .gap(4)
          .items_end()
          .overflow_x_scroll()
          .role("tab_list")
          .accessibility_label("Worktrees")
          .children(tabs.map((tab, index) => this.worktreeTab(tab, index, tabs.length))),
      )
      .child(
        control(
          "bench-new-worktree",
          icon("plus", 14, space ? t.muted : t.dim),
          () => space && newWorktree(space, place),
          { label: "New worktree", tooltip: "New worktree", disabled: !space },
        )
          .h(36)
          .px(10)
          .flex_none()
          .rounded(8)
          .hover((s) => s.bg(t.hover)),
      );
  }
}
