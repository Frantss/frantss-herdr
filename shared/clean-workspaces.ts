import type { AgentInfo } from "herdr";
import { agents, openOverlay, panes, run, shared, setShared, spaces } from "herdr";
import { savedWorkspaces } from "./workspaces.ts";

export type CleanWorkspace = {
  key: string;
  machine: string | null;
  folder: string;
  repo: string | null;
  name: string;
  places: string[];
  spaceIds: string[];
  saved: boolean;
};
export type SavedCleanWorkspace = Omit<CleanWorkspace, "spaceIds" | "saved">;
export type WorkspacePresentation = { name: string; initials: string; color: string };
type HiddenWorkspace = { key: string; places: string[] };
type WorkspaceMetadata = Partial<WorkspacePresentation>;

const BOOKMARKS = "frantss.clean.workspaces";
const CATALOG = "frantss.clean.workspaceCatalog";
const METADATA = "frantss.clean.workspaceMeta";
const ORDER = "frantss.clean.workspaceOrder";
const HIDDEN = "frantss.clean.hiddenWorkspaces";
const DERIVED_COLORS = "frantss.clean.workspaceDerivedColors";
const placeKey = (machine: string | null, folder: string) => JSON.stringify([machine, folder]);
const baseName = (folder: string) =>
  folder
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || folder;
const unique = (values: string[]) => [...new Set(values)];
const aliases = (workspace: Pick<CleanWorkspace, "key" | "places" | "machine" | "folder">) =>
  unique([workspace.key, placeKey(workspace.machine, workspace.folder), ...workspace.places]);
const stored = <T>(key: string, fallback: T): T => (shared(key) as T | null) ?? fallback;
const metadata = () => ({ ...stored<Record<string, WorkspaceMetadata>>(METADATA, {}) });
const hidden = () => stored<HiddenWorkspace[]>(HIDDEN, []);

function writeChanged(key: string, value: unknown) {
  if (JSON.stringify(shared(key)) !== JSON.stringify(value)) setShared(key, value);
}

export function cleanSavedWorkspaces(): SavedCleanWorkspace[] {
  const saved = shared(BOOKMARKS) as SavedCleanWorkspace[] | null;
  if (saved) return saved;
  return savedWorkspaces().map(({ folder }) => ({
    key: placeKey(null, folder),
    machine: null,
    folder,
    repo: null,
    name: baseName(folder),
    places: [placeKey(null, folder)],
  }));
}

function samePlace(
  a: Pick<CleanWorkspace, "key" | "places" | "machine" | "folder">,
  b: Pick<CleanWorkspace, "key" | "places" | "machine" | "folder">,
) {
  if (a.machine !== b.machine) return false;
  if (a.key === b.key) return true;
  const keys = aliases(b);
  return aliases(a).some((key) => keys.includes(key));
}

export function publishCleanCatalog(entries: CleanWorkspace[]): void {
  writeChanged(CATALOG, entries);
  const colors = { ...stored<Record<string, string>>(DERIVED_COLORS, {}) };
  for (const workspace of entries) colors[workspace.key] ??= derivedColor(workspace);
  writeChanged(DERIVED_COLORS, colors);
  const next = hidden().map((entry) => {
    const found = entries.find(
      (workspace) => workspace.key === entry.key || workspace.places.includes(entry.key),
    );
    return found ? { key: found.key, places: unique([...entry.places, ...found.places]) } : entry;
  });
  if (next.length) writeChanged(HIDDEN, next);
}

export function cleanWorkspaces(): CleanWorkspace[] {
  const catalog = stored<CleanWorkspace[]>(CATALOG, []);
  const groups = new Map<string, CleanWorkspace>();
  const known = (workspace: SavedCleanWorkspace) =>
    catalog.find((entry) => samePlace(workspace, entry));
  for (const saved of cleanSavedWorkspaces()) {
    const resolved = known(saved);
    const entry = resolved ? { ...saved, ...resolved } : saved;
    const previous = groups.get(entry.key);
    groups.set(entry.key, {
      ...entry,
      folder: saved.folder,
      saved: true,
      spaceIds: [],
      places: unique([...(previous?.places ?? []), ...aliases(saved), ...aliases(entry)]),
    });
  }
  const allSpaces = spaces();
  const allPanes = panes();
  for (const space of allSpaces) {
    const tabs = new Set(space.tabs.map((tab) => tab.id));
    const folder = allPanes.find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
    const machine = space.machine ?? null;
    const place = placeKey(machine, folder);
    const resolved = catalog.find(
      (entry) =>
        entry.machine === machine &&
        (entry.spaceIds.includes(space.id) || entry.places.includes(place) || entry.key === place),
    );
    const key = resolved?.key ?? place;
    let group = groups.get(key);
    if (!group)
      for (const candidate of groups.values())
        if (candidate.machine === machine && candidate.places.includes(place)) {
          group = candidate;
          break;
        }
    if (!group) {
      group = {
        key,
        machine,
        folder: resolved?.folder ?? folder,
        repo: resolved?.repo ?? null,
        name: resolved?.name ?? baseName(folder),
        places: resolved?.places ?? [place],
        saved: false,
        spaceIds: [],
      };
      groups.set(key, group);
    }
    group.spaceIds.push(space.id);
    group.places = unique([...group.places, place]);
  }
  const order = stored<string[]>(ORDER, []);
  const ranks = new Map<string, number>();
  for (const workspace of groups.values()) {
    const keys = aliases(workspace);
    const index = order.findIndex((key) => keys.includes(key));
    ranks.set(workspace.key, index < 0 ? Number.MAX_SAFE_INTEGER : index);
  }
  return [...groups.values()].sort((a, b) => {
    const machine =
      a.machine === b.machine
        ? 0
        : a.machine === null
          ? -1
          : b.machine === null
            ? 1
            : a.machine.localeCompare(b.machine);
    return machine || ranks.get(a.key)! - ranks.get(b.key)!;
  });
}

export function workspaceForSpace(id: string): CleanWorkspace | undefined {
  return cleanWorkspaces().find((workspace) => workspace.spaceIds.includes(id));
}

function entryForKey(key: string) {
  return cleanWorkspaces().find((workspace) => aliases(workspace).includes(key));
}

function presentationOverride(workspace: CleanWorkspace) {
  const all = stored<Record<string, WorkspaceMetadata>>(METADATA, {});
  for (const key of aliases(workspace)) if (all[key]) return all[key];
  return {};
}

function derivedColor(
  workspace: Pick<CleanWorkspace, "key" | "places" | "machine" | "folder">,
): string {
  const assigned = stored<Record<string, string>>(DERIVED_COLORS, {});
  for (const key of aliases(workspace)) if (assigned[key]) return assigned[key];
  const legacy = stored<Record<string, string>>("frantss.workspaceColors", {});
  const mapping: Record<string, string> = {
    accent: "violet",
    ansi4: "blue",
    ansi6: "teal",
    ansi13: "pink",
  };
  for (const key of aliases(workspace)) if (mapping[legacy[key]]) return mapping[legacy[key]];
  let hash = 0;
  for (const character of workspace.key)
    hash = (Math.imul(hash, 31) + character.codePointAt(0)) >>> 0;
  return ["violet", "blue", "teal", "pink"][hash % 4];
}

const derivedInitials = (name: string) => name.match(/[\p{L}\p{N}]/u)?.[0].toUpperCase() || "?";

export function derivedWorkspacePresentation(workspace: CleanWorkspace): WorkspacePresentation {
  const effectiveName = presentationOverride(workspace).name || workspace.name;
  const initials = derivedInitials(effectiveName);
  return { name: workspace.name, initials, color: derivedColor(workspace) };
}

export function workspacePresentation(workspace: CleanWorkspace): WorkspacePresentation {
  const override = presentationOverride(workspace);
  const name = override.name || workspace.name;
  return {
    name,
    initials: override.initials || derivedInitials(name),
    color: override.color || derivedColor(workspace),
  };
}

export function saveCleanWorkspace(workspace: CleanWorkspace | SavedCleanWorkspace): void {
  const saved = cleanSavedWorkspaces();
  if (saved.some((entry) => samePlace(entry, workspace))) return;
  const { key, machine, folder, repo, name, places } = workspace;
  const colors = { ...stored<Record<string, string>>(DERIVED_COLORS, {}) };
  colors[key] ??= derivedColor(workspace);
  writeChanged(DERIVED_COLORS, colors);
  setShared(BOOKMARKS, [...saved, { key, machine, folder, repo, name, places: unique(places) }]);
}

export function forgetCleanWorkspace(key: string): void {
  const workspace = entryForKey(key);
  if (!workspace?.saved) return;
  const keys = aliases(workspace);
  setShared(
    BOOKMARKS,
    cleanSavedWorkspaces().filter((entry) => !samePlace(entry, workspace)),
  );
  const next = metadata();
  for (const alias of keys) delete next[alias];
  writeChanged(METADATA, next);
  writeChanged(
    ORDER,
    stored<string[]>(ORDER, []).filter((entry) => !keys.includes(entry)),
  );
}

export function updateWorkspacePresentation(
  key: string,
  changes: Partial<WorkspacePresentation>,
): void {
  const workspace = entryForKey(key);
  if (!workspace) return;
  const all = metadata();
  const next = { ...presentationOverride(workspace), ...changes };
  for (const field of ["name", "initials", "color"] as const) {
    if (next[field] !== undefined) next[field] = next[field].trim();
    if (!next[field]) delete next[field];
  }
  for (const alias of aliases(workspace)) delete all[alias];
  if (Object.keys(next).length) all[workspace.key] = next;
  writeChanged(METADATA, all);
}

export function restoreWorkspacePresentation(key: string): void {
  const workspace = entryForKey(key);
  if (!workspace) return;
  const all = metadata();
  for (const alias of aliases(workspace)) delete all[alias];
  writeChanged(METADATA, all);
}

export function moveCleanWorkspace(key: string, delta: -1 | 1): void {
  const list = cleanWorkspaces();
  const index = list.findIndex((entry) => aliases(entry).includes(key));
  if (index < 0 || !list[index + delta] || list[index].machine !== list[index + delta].machine)
    return;
  [list[index], list[index + delta]] = [list[index + delta], list[index]];
  setShared(
    ORDER,
    list.map((entry) => entry.key),
  );
}

export function workspaceHidden(workspace: CleanWorkspace): boolean {
  return hidden().some(
    (entry) =>
      entry.key === workspace.key ||
      ((!workspace.repo || workspace.places.includes(entry.key)) &&
        entry.places.some((place) => workspace.places.includes(place))),
  );
}

export function setWorkspaceHidden(workspace: CleanWorkspace, hide: boolean): void {
  const keys = aliases(workspace);
  const remaining = hidden().filter(
    (entry) =>
      !keys.includes(entry.key) && !entry.places.some((place) => workspace.places.includes(place)),
  );
  if (hide) remaining.push({ key: workspace.key, places: unique(workspace.places) });
  writeChanged(HIDDEN, remaining);
}

export function showOnlyWorkspace(workspace: CleanWorkspace): void {
  const stale = hidden().filter(
    (entry) => !cleanWorkspaces().some((known) => aliases(known).includes(entry.key)),
  );
  setShared(HIDDEN, [
    ...stale,
    ...cleanWorkspaces()
      .filter((entry) => entry.key !== workspace.key)
      .map((entry) => ({ key: entry.key, places: unique(entry.places) })),
  ]);
}

export function showAllWorkspaces(): void {
  writeChanged(HIDDEN, []);
}

export function hiddenWorkspaceAttention(): AgentInfo[] {
  const hiddenSpaces = new Set(
    cleanWorkspaces()
      .filter(workspaceHidden)
      .flatMap((workspace) => workspace.spaceIds),
  );
  return agents()
    .filter(
      (agent) =>
        (agent.status === "blocked" || agent.status === "done") && hiddenSpaces.has(agent.space),
    )
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "blocked" ? -1 : 1));
}

export function openCleanWorkspace(workspace: CleanWorkspace): void {
  const existing = spaces().filter((space) => workspace.spaceIds.includes(space.id));
  const space = existing.find((entry) => entry.active) ?? existing[0];
  if (space) run("space.select", { id: space.id });
  else run("space.new", { folder: workspace.folder, machine: workspace.machine ?? "" });
}

export function openCleanManager(
  options: { key?: string; page?: "overview" | "appearance" | "add" | "clone" } = {},
): void {
  openOverlay({
    mod: "frantss-manager",
    kind: "window",
    key: "frantss.clean.manager",
    frame: "none",
    width: 0.94,
    height: 0.88,
    props: options,
  });
}

export function openCleanPicker(): void {
  openOverlay({
    mod: "frantss-menu",
    kind: "popup",
    width: 380,
    height: 440,
    props: { variant: "clean", tab: "workspaces" },
  });
}

export function relocateCleanWorkspace(key: string, located: CleanWorkspace): void {
  const original = entryForKey(key);
  if (!original?.saved) throw new Error("This workspace is no longer saved.");
  if (original.machine !== located.machine) throw new Error("Choose a folder on the same machine.");
  if (cleanWorkspaces().some((entry) => entry.key !== original.key && samePlace(entry, located)))
    throw new Error("That folder is already known. Open its workspace or choose another folder.");
  const appearance = { ...presentationOverride(original) };
  const { machine, folder, repo, name } = located;
  const places = unique(
    located.key === original.key ? [...original.places, ...located.places] : located.places,
  );
  const replacement = { key: located.key, machine, folder, repo, name, places };
  let replaced = false;
  const next = cleanSavedWorkspaces().flatMap((entry) => {
    if (!samePlace(entry, original)) return [entry];
    if (replaced) return [];
    replaced = true;
    return [replacement];
  });
  const allMeta = metadata();
  if (!original.spaceIds.length) for (const alias of aliases(original)) delete allMeta[alias];
  if (Object.keys(appearance).length) allMeta[located.key] = appearance;
  const colors = { ...stored<Record<string, string>>(DERIVED_COLORS, {}) };
  colors[located.key] = derivedColor(original);
  writeChanged(DERIVED_COLORS, colors);
  const oldOrder = stored<string[]>(ORDER, []);
  const oldKeys = aliases(original);
  const order = oldOrder.flatMap((entry) =>
    oldKeys.includes(entry)
      ? original.spaceIds.length
        ? [entry, located.key]
        : [located.key]
      : [entry],
  );
  const wasHidden = workspaceHidden(original);
  if (!original.spaceIds.length && original.key !== located.key)
    setWorkspaceHidden(original, false);
  setShared(BOOKMARKS, next);
  writeChanged(METADATA, allMeta);
  writeChanged(ORDER, unique(order));
  if (wasHidden) setWorkspaceHidden({ ...located, places, saved: true }, true);
}
