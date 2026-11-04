// A repository workspace's checkouts for the Checkouts tab: Git's own worktree list, each checkout's
// state from the existing removal eligibility checks (read only), and the space open in it. Removal
// itself stays with the rail's guarded `request-worktrees` command, which checks everything again.
import type { exec as Exec, PaneInfo, SpaceInfo } from "herdr";
import { parseWorktrees, type Worktree } from "./worktrees.ts";
import { planWorktreeRemoval } from "./worktree-removal.ts";

export type CheckoutState = "main" | "clean" | "dirty" | "locked" | "submodules" | "unavailable";
export type Checkout = Worktree & { state: CheckoutState; detail: string | null };
export type CheckoutList = {
  checkouts: Checkout[] | null;
  checkedAt: number | null;
  loading: boolean;
  error: string | null;
};

// After this long a list reads as stale until it is checked again.
export const STALE_MS = 60_000;

const REASONS: [string, CheckoutState][] = [
  ["Main checkout is protected.", "main"],
  ["Worktree is locked.", "locked"],
  ["Checkout has local changes.", "dirty"],
  ["Checkout contains submodules.", "submodules"],
];

const message = (error: unknown) =>
  (error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : (JSON.stringify(error) ?? "Unknown error")
  ).replace(/^Error:\s*/, "");

function checkoutState(reason: string | undefined): {
  state: CheckoutState;
  detail: string | null;
} {
  if (reason === undefined) return { state: "clean", detail: null };
  const text = message(reason);
  const known = REASONS.find(([phrase]) => text.includes(phrase));
  return known ? { state: known[1], detail: null } : { state: "unavailable", detail: text };
}

export class CheckoutLists {
  private lists = new Map<string, CheckoutList>();
  private exec: typeof Exec;

  constructor(exec: typeof Exec) {
    this.exec = exec;
  }

  // Lists asked for again while a load was running: their load runs once more when it ends.
  private again = new Set<string>();

  get(key: string): CheckoutList | undefined {
    return this.lists.get(key);
  }

  // After a removal finished: the removed checkouts leave the list at once, then Git is asked again.
  // Only a list already loaded is touched; a machine that isn't ready keeps the rest as it was.
  afterRemoval(
    machine: string | null,
    repo: string,
    removed: string[],
    ready: boolean,
    changed: () => void,
  ): Promise<void> {
    const key = JSON.stringify([machine, repo]);
    const list = this.lists.get(key);
    if (!list?.checkouts) return Promise.resolve();
    this.lists.set(key, {
      ...list,
      checkouts: list.checkouts.filter((checkout) => !removed.includes(checkout.path)),
    });
    changed();
    if (!ready) return Promise.resolve();
    if (list.loading) {
      this.again.add(key);
      return Promise.resolve();
    }
    return this.load(machine, repo, changed);
  }

  async load(machine: string | null, repo: string, changed: () => void): Promise<void> {
    const key = JSON.stringify([machine, repo]);
    const previous = this.lists.get(key);
    if (previous?.loading) return;
    this.lists.set(key, {
      checkouts: previous?.checkouts ?? null,
      checkedAt: previous?.checkedAt ?? null,
      loading: true,
      error: null,
    });
    changed();
    try {
      const listed = await this.exec(
        "git",
        ["--git-dir", repo, "worktree", "list", "--porcelain", "-z"],
        { on: machine },
      );
      if (listed.code !== 0)
        throw new Error(listed.stderr.trim() || `git worktree list failed (exit ${listed.code})`);
      const worktrees = parseWorktrees(listed.stdout);
      const plan = await planWorktreeRemoval(key, this.exec, () => null);
      const reasons = new Map(plan.skipped.map((skip) => [skip.path, skip.reason]));
      const checkouts = worktrees
        .map((tree) => ({ ...tree, ...checkoutState(reasons.get(tree.path)) }))
        .sort((a, b) => Number(b.main) - Number(a.main));
      this.lists.set(key, { checkouts, checkedAt: Date.now(), loading: false, error: null });
    } catch (error) {
      this.lists.set(key, { ...this.lists.get(key), loading: false, error: message(error) });
    }
    changed();
    if (this.again.delete(key)) await this.load(machine, repo, changed);
  }
}

// The space showing a checkout: its first terminal is inside it, and no deeper checkout holds it.
export function openSpaceOf(
  path: string,
  machine: string | null,
  checkouts: Pick<Checkout, "path">[],
  all: SpaceInfo[],
  allPanes: PaneInfo[],
): SpaceInfo | undefined {
  const inside = (at: string, dir: string) => at === dir || at.startsWith(`${dir}/`);
  return all.find((space) => {
    if ((space.machine ?? null) !== machine) return false;
    const tabs = new Set(space.tabs.map((tab) => tab.id));
    const at = allPanes.find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
    if (!at || !inside(at, path)) return false;
    return !checkouts.some(
      (other) => other.path !== path && other.path.length > path.length && inside(at, other.path),
    );
  });
}
