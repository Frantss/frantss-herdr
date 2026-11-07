// The decision queue's rules, without Herdr calls so tests run them as is: the files an agent's
// own edits touched, the command a permission report names, the order and wait age of what
// waits, how many tiles the rail shows, and the message when nothing waits any more.
import { worktreePath, type ChatTurn } from "./conversation.ts";

export type DecisionKind = "review" | "permission" | "question";
export const DECISION_KINDS: DecisionKind[] = ["review", "permission", "question"];

// The worktree files an agent's own edit tools touched, from its session's turns, as paths in the
// worktree at `root`. macOS links /tmp to /private/tmp, so a path recorded either way counts.
export function editedPaths(turns: ChatTurn[], root: string): Set<string> {
  const roots = [
      root,
      root.startsWith("/private/") ? root.slice("/private".length) : `/private${root}`,
    ],
    paths = new Set<string>();
  for (const turn of turns)
    for (const path of turn.edited) {
      const inside = roots.map((each) => worktreePath(path, each)).find(Boolean);
      if (inside) paths.add(inside);
    }
  return paths;
}

// The tool and command a permission report names: Claude Code's "approve Bash: <command>", omp's
// "Allow tool: bash Command: <command>" (conversation.ts reportOf reads the report). Another
// wording names neither; Codex sends no text.
export function reportPermission(
  msg: string | null | undefined,
): { tool: string; command: string | null } | null {
  if (!msg) return null;
  const claude = /^approve ([^:\n]+):\s*([\s\S]+)$/.exec(msg);
  if (claude) return { tool: claude[1].trim(), command: claude[2].trim() };
  const omp = /^Allow tool:\s*(\S+)(?:\s+Command:\s*([\s\S]+))?$/.exec(msg);
  if (omp) return { tool: omp[1], command: omp[2]?.trim() || null };
  return null;
}

// Oldest first, by when the Bench first saw each one waiting; ones not seen yet go last, in the
// order given.
export function oldestFirst<T extends { address: string }>(
  items: T[],
  seen: Record<string, number>,
) {
  return items
    .map((item, index) => ({ item, index, at: seen[item.address] ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map(({ item }) => item);
}

// How long something has waited: "now" under a minute, then minutes, hours and days.
export function ageLabel(ms: number) {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

// The rail shows at most `limit` tiles; past that, the last place is a "+N" tile for the rest.
export const RAIL_TILES = 5;
export function railTiles(count: number, limit = RAIL_TILES) {
  return count > limit ? { tiles: limit, more: count - limit } : { tiles: count, more: 0 };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

// The message once nothing waits: how many decisions left the queue while their agents lived,
// and how many agents still work.
export function clearMessage(decided: number, working: number) {
  const parts = [
    decided > 0 && `${decided} decided.`,
    working > 0 && `${plural(working, "agent", "agents")} still working.`,
  ].filter(Boolean);
  return parts.length ? parts.join(" ") : "Nothing waits on you.";
}

// A review's evidence: its files, and the lines added and removed when every file was counted.
export interface ReviewSummary {
  files: string;
  add: number | null;
  del: number | null;
}

export function reviewSummary(
  files: { add: number; del: number; counted: boolean }[],
): ReviewSummary {
  const counted = files.every((file) => file.counted);
  return {
    files: plural(files.length, "file", "files"),
    add: counted ? files.reduce((sum, file) => sum + file.add, 0) : null,
    del: counted ? files.reduce((sum, file) => sum + file.del, 0) : null,
  };
}
