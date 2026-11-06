// What the shell shows when a remembered choice is gone. Choices are native identities (terminal
// addresses and space ids, machine-qualified for another machine), never names. No Herdr calls, so
// tests run it as is.
import type { Remembered, TabRef } from "./store.ts";

// The tab a worktree shows: the remembered one while its agent or terminal lives. A terminal that
// ended returns to the agent it was opened from (`back`) while that lives; otherwise the worktree's
// first agent; with no agents, none (its Files).
export function shownTab(
  tab: TabRef | null,
  back: string | null,
  agents: string[],
  terminals: string[],
): TabRef | null {
  if (tab?.kind === "new") return tab;
  if (tab?.kind === "agent" && agents.includes(tab.id)) return tab;
  if (tab?.kind === "terminal" && terminals.includes(tab.id)) return tab;
  const from = tab?.kind === "terminal" && back && agents.includes(back) ? back : null,
    agent = from ?? agents[0];
  return agent ? { kind: "agent", id: agent } : null;
}

// The worktree to show when the shown one closed: the next open tab after it in its project, else
// the nearest open one before it. Null when none is open, or it wasn't among them.
export function neighbour(
  worktrees: string[],
  closed: string,
  open: (id: string) => boolean,
): string | null {
  const at = worktrees.indexOf(closed);
  if (at < 0) return null;
  return [...worktrees.slice(at + 1), ...worktrees.slice(0, at).reverse()].find(open) ?? null;
}

// The worktree a project returns to: of the worktrees remembered under its keys that are still
// open, the most recently visited. Null when none is.
export function lastVisited(
  keys: string[],
  remembered: Record<string, Remembered>,
  open: (id: string) => boolean,
): string | null {
  let best: Remembered | null = null;
  for (const key of keys) {
    const entry = remembered[key];
    if (entry && open(entry.space) && (!best || entry.at > best.at)) best = entry;
  }
  return best?.space ?? null;
}

// The remembered worktrees after showing `space` in the project keyed `project` at `now`, or null
// when that is already the newest recorded visit: staying on a worktree changes nothing, and
// returning to one under any key makes it the newest again. An entry from before visit times were
// kept (at 0) is no recorded visit, so seeing it shown records one. A visit is always later than
// every earlier one, even within the same millisecond, so the order of visits is never a tie.
export function visit(
  remembered: Record<string, Remembered>,
  project: string,
  space: string,
  now: number,
): Record<string, Remembered> | null {
  let newest: [string, Remembered] | null = null;
  for (const entry of Object.entries(remembered))
    if (!newest || entry[1].at > newest[1].at) newest = entry;
  if (newest && newest[1].at > 0 && newest[0] === project && newest[1].space === space) return null;
  return { ...remembered, [project]: { space, at: Math.max(now, (newest?.[1].at ?? 0) + 1) } };
}
