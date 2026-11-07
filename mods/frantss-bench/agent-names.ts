// Names for new agents (Flow 6.1, 6.2). Until the person chooses a list (store.ts namePrefs), the
// Inventors list names them. A new agent gets a random name from that list that no live agent has; once every name is taken, a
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
// The list used until the person chooses one.
export const DEFAULT_LIST = "inventors";

// The lists Settings → Agents offers besides the person's own ("custom"), in the design's order.
export const NAME_LISTS: readonly NameList[] = [
  {
    id: "call-signs",
    label: "Call signs",
    names: [
      "Alpha",
      "Bravo",
      "Charlie",
      "Delta",
      "Echo",
      "Foxtrot",
      "Hotel",
      "India",
      "Juliet",
      "Kilo",
    ],
  },
  {
    id: "artists",
    label: "Artists",
    names: [
      "Monet",
      "Kahlo",
      "Picasso",
      "Vermeer",
      "Hokusai",
      "Matisse",
      "Rothko",
      "Klimt",
      "Dali",
      "Cezanne",
    ],
  },
  {
    id: "philosophers",
    label: "Philosophers",
    names: [
      "Socrates",
      "Plato",
      "Kant",
      "Hume",
      "Seneca",
      "Spinoza",
      "Hypatia",
      "Locke",
      "Confucius",
      "Arendt",
    ],
  },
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
  {
    id: "wizards",
    label: "Wizards",
    names: [
      "Merlin",
      "Gandalf",
      "Morgana",
      "Prospero",
      "Radagast",
      "Saruman",
      "Elminster",
      "Raistlin",
      "Dumbledore",
      "Ged",
    ],
  },
  {
    id: "scientists",
    label: "Scientists",
    names: [
      "Newton",
      "Darwin",
      "Einstein",
      "Bohr",
      "Faraday",
      "Kepler",
      "Mendel",
      "Franklin",
      "Hubble",
      "Noether",
    ],
  },
];

// The list with this id; "custom" is the person's own names.
export function nameList(id: string | null): NameList | null {
  if (id === CUSTOM_LIST) return { id, label: "Custom", names: namePrefs().custom };
  return NAME_LISTS.find((list) => list.id === id) ?? null;
}

// The chosen list; Inventors until one is chosen (or when the chosen one no longer exists).
export function chosenList(): NameList {
  const { list } = namePrefs();
  return nameList(list) ?? nameList(DEFAULT_LIST) ?? NAME_LISTS[0];
}

// The name to give the next agent started, or null to leave it unnamed. It is read at launch, and
// no allocator spans windows, so two launches at the same moment can get the same name.
export function nextAgentName(): string | null {
  const names = chosenList().names.filter((name) => name.trim()) ?? [];
  if (!names.length) return null;
  const taken = new Set(agents().map((agent) => agentLabel(agent).toLowerCase())),
    free = names.filter((name) => !taken.has(name.toLowerCase()));
  if (free.length) return free[Math.floor(Math.random() * free.length)];
  const name = names[Math.floor(Math.random() * names.length)];
  let number = 2;
  while (taken.has(`${name} ${number}`.toLowerCase())) number++;
  return `${name} ${number}`;
}
