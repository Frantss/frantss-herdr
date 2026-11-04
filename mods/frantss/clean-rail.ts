// What the clean rail shows, apart from how it draws it. Imports only types, so tests load it as is.
import type { AgentInfo } from "herdr";
import type { CleanWorkspace } from "./clean-workspaces.ts";

const unique = (values: string[]) => [...new Set(values)];

// Attention takes pinned agents, then blocked, then done, each once and in list order; Working and
// Idle take the rest. Its count is blocked and done only: a pinned agent at work is not waiting.
export function cleanAgentSections(list: AgentInfo[], shown: (agent: AgentInfo) => boolean) {
  const visible = list.filter(shown);
  const rest = visible.filter((agent) => !agent.pinned);
  const withStatus = (status: string) => rest.filter((agent) => agent.status === status);
  const attention = [
    ...visible.filter((agent) => agent.pinned),
    ...withStatus("blocked"),
    ...withStatus("done"),
  ];
  return {
    attention,
    waiting: attention.filter((agent) => agent.status === "blocked" || agent.status === "done")
      .length,
    working: withStatus("working"),
    idle: withStatus("idle"),
  };
}

// Every open group and every saved workspace, once each. A saved workspace joins the open group on
// its machine that has its key or one of its places; otherwise it is listed with no spaces. A
// saved repository key replaces a group's place key while that group's own lookup is pending.
export function mergeCleanCatalog(open: CleanWorkspace[], saved: CleanWorkspace[]) {
  const entries = open.map((entry) => ({ ...entry, places: [...entry.places] }));
  for (const workspace of saved) {
    const match = entries.find(
      (entry) =>
        entry.machine === workspace.machine &&
        (entry.key === workspace.key ||
          entry.places.some((place) => workspace.places.includes(place))),
    );
    if (!match) {
      entries.push({ ...workspace, places: unique(workspace.places), saved: true });
      continue;
    }
    match.saved = true;
    match.folder = workspace.folder;
    match.places = unique([...match.places, ...workspace.places]);
    if (workspace.repo && !match.repo) {
      match.key = workspace.key;
      match.repo = workspace.repo;
      match.name = workspace.name;
    }
  }
  return entries;
}
