// Removing a repository's eligible worktrees from Settings → Workspaces, through the existing
// guarded flow: the eligibility checks (checkouts/worktree-removal.ts) make the preview, the
// frantss-worktree-removal dialog shows it and asks, and its Remove sends
// `frantss-bench.remove-worktrees:<payload>` with exactly the previewed paths. The rail runs
// `removeConfirmedWorktrees`, which checks every path again before Git removes it, reports what was
// removed and what was kept, and records the outcome where workspace settings read it.
import { exec, notify, openOverlay, panes, setShared, shared, spaces } from "herdr";
import { errorText } from "./code.ts";
import {
  planWorktreeRemoval,
  removeWorktrees,
  type RemovalTarget,
} from "./checkouts/worktree-removal.ts";

// Each repository's last removal, by repository key: { at, removed, skipped } (the clean layout's
// own record, which its workspace manager reads too).
export const WORKTREE_REMOVALS = "frantss.clean.worktreeRemovals";
export const REMOVE_COMMAND = "remove-worktrees:";
// Confirmed removals already taken by a rail copy, by the dialog's id: when each was claimed.
// Claims older than a day are dropped as new ones are written.
const REMOVAL_CLAIMS = "frantss-bench.worktreeRemovalClaims";
const CLAIM_MS = 24 * 60 * 60 * 1000;

const trimmed = (path: string) => path.replace(/\/+$/, "") || path;

// Why a checkout can't go now: a space shows it, or a terminal of one is inside it.
function openInHerdr(target: RemovalTarget): string | null {
  const [machine] = JSON.parse(target.key) as [string | null, string];
  const path = trimmed(target.path);
  const inside = (folder: string | null | undefined) => {
    if (!folder) return false;
    const at = trimmed(folder);
    return at === path || at.startsWith(`${path}/`);
  };
  const allPanes = panes();
  const open = spaces().some((space) => {
    if ((space.machine ?? null) !== machine) return false;
    const tabs = new Set(space.tabs.map((tab) => tab.id));
    return inside(space.folder) || allPanes.some((pane) => tabs.has(pane.tab) && inside(pane.cwd));
  });
  return open ? "Checkout is open in Herdr." : null;
}

// Checks the repository's worktrees and opens the removal dialog on what may go and what stays.
// `key` is JSON [machine, the repository's shared Git folder].
export async function previewWorktreeRemoval(key: string): Promise<void> {
  const plan = await planWorktreeRemoval(key, exec, openInHerdr);
  const paths = plan.targets.map((target) => target.path);
  openOverlay({
    mod: "frantss-worktree-removal",
    kind: "dialog",
    width: 640,
    height: 560,
    props: {
      paths,
      skipped: plan.skipped,
      command: {
        name: `frantss-bench.${REMOVE_COMMAND}${encodeURIComponent(JSON.stringify({ id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`, key, paths }))}`,
      },
    },
  });
}

// The dialog's confirmed removal (the text after `remove-worktrees:`). Every shown rail copy gets
// the command, so the first one claims its id and the rest leave it. Every path is checked again.
export async function removeConfirmedWorktrees(payload: string): Promise<void> {
  let id: string, key: string, paths: string[];
  try {
    ({ id, key, paths } = JSON.parse(decodeURIComponent(payload)));
    if (typeof id !== "string" || typeof key !== "string" || !Array.isArray(paths))
      throw new Error();
  } catch {
    return;
  }
  const now = Date.now(),
    claims = (shared(REMOVAL_CLAIMS) as Record<string, number> | null) ?? {};
  if (claims[id] !== undefined) return;
  setShared(REMOVAL_CLAIMS, {
    ...Object.fromEntries(Object.entries(claims).filter(([, at]) => now - at < CLAIM_MS)),
    [id]: now,
  });
  const targets = paths
    .filter((path): path is string => typeof path === "string" && path.length > 0)
    .map((path) => ({ key, path }));
  try {
    const result = await removeWorktrees({ targets, skipped: [] }, exec, openInHerdr);
    setShared(WORKTREE_REMOVALS, {
      ...(shared(WORKTREE_REMOVALS) as Record<string, unknown> | null),
      [key]: { at: Date.now(), removed: result.removed, skipped: result.skipped },
    });
    notify({
      title: `Removed ${result.removed.length} worktree${result.removed.length === 1 ? "" : "s"}; kept ${result.skipped.length}`,
      body: [
        ...result.removed.map((path) => `Removed: ${path}`),
        ...result.skipped.map(
          (item) => `Kept: ${item.path}: ${item.reason.replace(/^Error:\s*/, "")}`,
        ),
      ].join("\n"),
      level: result.skipped.length ? "warning" : "success",
    });
  } catch (error) {
    notify({ title: "Could not remove worktrees", body: errorText(error), level: "error" });
  }
}
