// How the bench names agents: a tab someone named keeps its name; otherwise the agent's program
// in lower case ("claude", "codex", "omp"), numbered when one worktree runs it more than once.
import type { AgentInfo, Status } from "herdr";
import { spaces } from "herdr";
import type { Turn } from "./turns.ts";

const PROGRAM_NAMES: Record<string, string> = {
  "claude-code": "claude",
  claude: "claude",
  codex: "codex",
  pi: "pi",
  omp: "omp",
};

export const TURN_AGENT_NAMES: Record<Turn["agent"], string> = {
  "claude-code": "claude",
  codex: "codex",
  pi: "pi",
  omp: "omp",
};

// The program behind a live agent: what the agent reports ("claude-code", as turns record it),
// else its program.
export const agentKind = (agent: AgentInfo) => agent.app || agent.program?.key || "agent";

const programName = (agent: AgentInfo) => {
  const kind = agentKind(agent);
  return PROGRAM_NAMES[kind] ?? (agent.program?.name || kind).toLowerCase();
};

// `peers`: the agents shown beside it, which number repeated program names.
export function agentLabel(agent: AgentInfo, peers: AgentInfo[] = [agent]) {
  const tab = spaces()
    .find((space) => space.id === agent.space)
    ?.tabs.find((each) => each.id === agent.tab);
  if (tab?.named) return tab.name;
  const name = programName(agent),
    same = peers.filter((peer) => programName(peer) === name);
  return same.length > 1
    ? `${name} ${same.findIndex((peer) => peer.address === agent.address) + 1}`
    : name;
}

export const STATUS_PHRASES: Record<Status, string> = {
  blocked: "needs you",
  done: "finished",
  working: "is working",
  idle: "is idle",
};
