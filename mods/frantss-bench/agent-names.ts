// Names for new agents (Flow 6.1, 6.2). With no list chosen (store.ts namePrefs), a new agent gets
// no name of its own and the Bench calls it by its program ("claude", "codex 2", agents.ts). With a
// list, it gets a random name from that list that no live agent has; once every name is taken, a
// name repeats with the lowest free number ("Ada 2"). Names are presentation: an agent is always
// known by its terminal address.
import { agents } from "herdr";
import { agentLabel } from "./agents.ts";
import { namePrefs } from "./store.ts";

export interface NameList {
  id: string;
  label: string;
  names: readonly string[];
}

export const CUSTOM_LIST = "custom";

// The lists Settings → Agents offers besides the person's own ("custom").
export const NAME_LISTS: readonly NameList[] = [
  {
    id: "inventors",
    label: "Inventors",
    names: [
      "Galileo",
      "Edison",
      "Ada",
      "Curie",
      "Turing",
      "Nobel",
      "Volta",
      "Morse",
      "Pascal",
      "Watt",
    ],
  },
];

// The list with this id; "custom" is the person's own names.
export function nameList(id: string | null): NameList | null {
  if (id === CUSTOM_LIST) return { id, label: "Custom", names: namePrefs().custom };
  return NAME_LISTS.find((list) => list.id === id) ?? null;
}

// The name to give the next agent started, or null to leave it unnamed. It is read at launch, and
// no allocator spans windows, so two launches at the same moment can get the same name.
export function nextAgentName(): string | null {
  const names = nameList(namePrefs().list)?.names.filter((name) => name.trim()) ?? [];
  if (!names.length) return null;
  const taken = new Set(agents().map((agent) => agentLabel(agent).toLowerCase())),
    free = names.filter((name) => !taken.has(name.toLowerCase()));
  if (free.length) return free[Math.floor(Math.random() * free.length)];
  const name = names[Math.floor(Math.random() * names.length)];
  let number = 2;
  while (taken.has(`${name} ${number}`.toLowerCase())) number++;
  return `${name} ${number}`;
}
