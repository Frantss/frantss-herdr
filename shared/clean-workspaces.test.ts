import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import type * as CleanWorkspaces from "./clean-workspaces.ts";
import type * as Workspaces from "./workspaces.ts";

type Workspace = CleanWorkspaces.CleanWorkspace;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const place = (machine: string | null, folder: string) => JSON.stringify([machine, folder]);

// Herdr as these modules see it: shared state persisted as JSON, and the live spaces, panes and
// agents a test sets. Commands are recorded so a test can show that nothing ran.
function world() {
  const store = new Map<string, string>();
  const live = {
    spaces: [] as unknown[],
    panes: [] as unknown[],
    agents: [] as unknown[],
    commands: [] as unknown[],
  };
  const herdr = {
    shared: (key: string) => (store.has(key) ? JSON.parse(store.get(key)) : null),
    setShared: (key: string, value: unknown) => {
      store.set(key, JSON.stringify(value));
      return null;
    },
    spaces: () => live.spaces,
    panes: () => live.panes,
    agents: () => live.agents,
    run: (name: string, args: unknown) => {
      live.commands.push([name, args]);
      return null;
    },
    openOverlay: () => "overlay",
  };
  return { herdr, live };
}

// A fresh copy of the modules over the same Herdr: what a restart or another mod reads.
async function load(herdr: Record<string, unknown>) {
  const context = vm.createContext({});
  const native = new vm.SyntheticModule(
    Object.keys(herdr),
    function () {
      for (const [key, value] of Object.entries(herdr)) this.setExport(key, value);
    },
    { context },
  );
  const modules = new Map<string, vm.SourceTextModule>();
  const source = async (file: string) => {
    if (!modules.has(file))
      modules.set(
        file,
        new vm.SourceTextModule(
          stripTypeScriptTypes(await readFile(new URL(file, import.meta.url), "utf8")),
          { context, identifier: file },
        ),
      );
    return modules.get(file);
  };
  const root = await source("clean-workspaces.ts");
  await root.link((specifier) =>
    specifier === "herdr" ? native : source(specifier.replace(/^\.\//, "")),
  );
  await root.evaluate();
  return {
    ws: root.namespace as typeof CleanWorkspaces,
    legacy: modules.get("workspaces.ts").namespace as typeof Workspaces,
  };
}

const space = (id: string, machine: string | null, folder: string, active = false) => ({
  id,
  index: 1,
  name: folder.split("/").pop(),
  named: false,
  folder,
  machine,
  branch: null,
  active,
  status: null,
  tabs: [{ id: `${id}/tab` }],
});
const pane = (spaceId: string, cwd: string) => ({
  pane: `${spaceId}/pane`,
  terminal: `${spaceId}/terminal`,
  tab: `${spaceId}/tab`,
  cwd,
});
const repository = (
  machine: string | null,
  folder: string,
  spaceIds: string[],
  checkouts: string[] = [folder],
): Workspace => ({
  key: JSON.stringify([machine, `${folder}/.git`]),
  machine,
  folder,
  repo: `${folder}/.git`,
  name: folder.split("/").pop(),
  places: checkouts.map((checkout) => place(machine, checkout)),
  spaceIds,
  saved: false,
});
const folder = (machine: string | null, path: string): Workspace => ({
  key: place(machine, path),
  machine,
  folder: path,
  repo: null,
  name: path.split("/").pop(),
  places: [place(machine, path)],
  spaceIds: [],
  saved: false,
});
const byFolder = (list: Workspace[], machine: string | null, path: string) =>
  list.find((w) => w.machine === machine && w.folder === path);

test("a folder hidden before its repository is known stays hidden once the rail resolves it", async () => {
  const { herdr, live } = world();
  live.spaces = [space("s1", null, "/dev/herdr-fix")];
  live.panes = [pane("s1", "/dev/herdr-fix")];
  const { ws } = await load(herdr);
  const [checkout] = ws.cleanWorkspaces();
  ws.setWorkspaceHidden(checkout, true);

  ws.publishCleanCatalog([
    repository(null, "/dev/herdr", ["s1"], ["/dev/herdr", "/dev/herdr-fix"]),
  ]);
  const resolved = ws.cleanWorkspaces();
  assert.deepEqual(plain(resolved.map((w) => [w.repo, w.spaceIds])), [["/dev/herdr/.git", ["s1"]]]);
  assert.equal(ws.workspaceHidden(resolved[0]), true);

  // Opening the main checkout as well joins the same, still hidden, workspace.
  live.spaces.push(space("s2", null, "/dev/herdr"));
  live.panes.push(pane("s2", "/dev/herdr"));
  const joined = ws.cleanWorkspaces();
  assert.deepEqual(plain(joined.map((w) => w.spaceIds)), [["s1", "s2"]]);
  assert.equal(ws.workspaceHidden(joined[0]), true);
  assert.equal((await load(herdr)).ws.workspaceHidden(joined[0]), true, "Kept after a restart");
});

test("the same repository path on another machine is a separate workspace with its own visibility", async () => {
  const { herdr, live } = world();
  live.spaces = [space("s1", null, "/src/herdr"), space("s2", "build-box", "/src/herdr")];
  live.panes = [pane("s1", "/src/herdr"), pane("s2", "/src/herdr")];
  const { ws } = await load(herdr);
  const unresolved = ws.cleanWorkspaces();
  assert.equal(unresolved.length, 2);
  ws.setWorkspaceHidden(byFolder(unresolved, null, "/src/herdr"), true);
  assert.equal(
    ws.workspaceHidden(byFolder(ws.cleanWorkspaces(), "build-box", "/src/herdr")),
    false,
  );

  ws.publishCleanCatalog([
    repository(null, "/src/herdr", ["s1"]),
    repository("build-box", "/src/herdr", ["s2"]),
  ]);
  const local = () => byFolder(ws.cleanWorkspaces(), null, "/src/herdr");
  const remote = () => byFolder(ws.cleanWorkspaces(), "build-box", "/src/herdr");
  assert.notEqual(local().key, remote().key);
  assert.deepEqual([ws.workspaceHidden(local()), ws.workspaceHidden(remote())], [true, false]);

  ws.setWorkspaceHidden(remote(), true);
  ws.setWorkspaceHidden(local(), false);
  assert.deepEqual([ws.workspaceHidden(local()), ws.workspaceHidden(remote())], [false, true]);
});

test("visiting a hidden workspace changes no saved visibility, and only its blocked and unread agents count", async () => {
  const { herdr, live } = world();
  live.spaces = [space("api", null, "/dev/api"), space("site", null, "/dev/site")];
  live.panes = [pane("api", "/dev/api"), pane("site", "/dev/site")];
  const agent = (address: string, spaceId: string, status: string, pinned = false) => ({
    address,
    space: spaceId,
    status,
    pinned,
  });
  live.agents = [
    agent("api-working", "api", "working", true),
    agent("api-done", "api", "done"),
    agent("api-idle", "api", "idle", true),
    agent("api-blocked", "api", "blocked"),
    agent("site-blocked", "site", "blocked"),
  ];
  const { ws } = await load(herdr);
  ws.setWorkspaceHidden(byFolder(ws.cleanWorkspaces(), null, "/dev/api"), true);

  // The visit: the hidden space is shown, and the rail reads and republishes everything.
  live.spaces[0] = space("api", null, "/dev/api", true);
  const visiting = ws.cleanWorkspaces();
  ws.publishCleanCatalog(visiting);
  assert.equal(ws.workspaceForSpace("api").folder, "/dev/api");
  assert.equal(ws.workspaceHidden(byFolder(visiting, null, "/dev/api")), true);
  assert.deepEqual(plain(ws.hiddenWorkspaceAttention().map((a) => a.address)), [
    "api-blocked",
    "api-done",
  ]);

  live.spaces[0] = space("api", null, "/dev/api");
  const after = (await load(herdr)).ws;
  const list = after.cleanWorkspaces();
  assert.deepEqual(plain(list.map((w) => [w.folder, after.workspaceHidden(w)])), [
    ["/dev/api", true],
    ["/dev/site", false],
  ]);
});

test("looks and order persist, and Forget keeps an open workspace and its visibility but drops its look", async () => {
  const { herdr, live } = world();
  live.spaces = [space("s1", null, "/dev/api")];
  live.panes = [pane("s1", "/dev/api")];
  const first = await load(herdr);
  const legacyBefore = [{ folder: "/dev/site" }];
  herdr.setShared(first.legacy.WORKSPACES, legacyBefore);
  const { ws } = first;
  assert.deepEqual(
    plain(ws.cleanWorkspaces().map((w) => [w.folder, w.saved])),
    [
      ["/dev/site", true],
      ["/dev/api", false],
    ],
    "The local-only bookmark of the old layout is listed as saved",
  );

  const api = () => byFolder(ws.cleanWorkspaces(), null, "/dev/api");
  ws.saveCleanWorkspace(api());
  ws.saveCleanWorkspace(folder("build-box", "/srv/notes"));
  ws.setWorkspaceHidden(api(), true);
  ws.updateWorkspacePresentation(api().key, { name: "API gateway", color: "teal" });
  ws.updateWorkspacePresentation(byFolder(ws.cleanWorkspaces(), null, "/dev/site").key, {
    initials: "SD",
  });
  ws.moveCleanWorkspace(api().key, -1);
  ws.moveCleanWorkspace(byFolder(ws.cleanWorkspaces(), "build-box", "/srv/notes").key, -1);

  const restarted = (await load(herdr)).ws;
  const list = restarted.cleanWorkspaces();
  assert.deepEqual(
    plain(list.map((w) => [w.machine, w.folder])),
    [
      [null, "/dev/api"],
      [null, "/dev/site"],
      ["build-box", "/srv/notes"],
    ],
    "Moving stays within a machine, and the order is kept",
  );
  assert.equal(restarted.workspacePresentation(list[0]).name, "API gateway");
  assert.equal(restarted.workspacePresentation(list[0]).color, "teal");
  assert.equal(restarted.workspacePresentation(list[1]).initials, "SD");

  restarted.forgetCleanWorkspace(list[0].key);
  const forgotten = byFolder(restarted.cleanWorkspaces(), null, "/dev/api");
  assert.deepEqual(plain([forgotten.saved, forgotten.spaceIds]), [false, ["s1"]]);
  assert.equal(restarted.workspaceHidden(forgotten), true);
  assert.deepEqual(
    plain(restarted.workspacePresentation(forgotten)),
    plain(restarted.derivedWorkspacePresentation(forgotten)),
  );
  assert.equal(restarted.workspacePresentation(forgotten).name, "api");

  restarted.forgetCleanWorkspace(list[1].key);
  assert.equal(byFolder(restarted.cleanWorkspaces(), null, "/dev/site"), undefined);
  assert.deepEqual(
    plain(herdr.shared(first.legacy.WORKSPACES)),
    legacyBefore,
    "The old layout's local bookmarks never change, and never receive remote paths",
  );
  assert.deepEqual(live.commands, [], "Nothing here opens, closes or moves a session");
});

test("Locate refuses a known folder, and moves a bookmark with its look, visibility and order", async () => {
  const { herdr, live } = world();
  const { ws } = await load(herdr);
  ws.saveCleanWorkspace(folder(null, "/dev/docs"));
  ws.saveCleanWorkspace(folder(null, "/dev/infra"));
  const infra = () => byFolder(ws.cleanWorkspaces(), null, "/dev/infra");
  ws.moveCleanWorkspace(infra().key, -1);
  ws.setWorkspaceHidden(infra(), true);
  ws.updateWorkspacePresentation(infra().key, { name: "Infra", color: "red" });
  const before = plain(ws.cleanWorkspaces());

  assert.throws(() => ws.relocateCleanWorkspace(infra().key, folder(null, "/dev/docs")));
  assert.throws(() => ws.relocateCleanWorkspace(infra().key, folder("build-box", "/work/infra")));
  assert.deepEqual(plain(ws.cleanWorkspaces()), before, "A refused Locate changes nothing");

  ws.relocateCleanWorkspace(infra().key, folder(null, "/work/infra"));
  const list = ws.cleanWorkspaces();
  assert.deepEqual(plain(list.map((w) => w.folder)), ["/work/infra", "/dev/docs"]);
  assert.equal(ws.workspaceHidden(list[0]), true);
  assert.deepEqual(
    [ws.workspacePresentation(list[0]).name, ws.workspacePresentation(list[0]).color],
    ["Infra", "red"],
  );

  live.spaces = [space("replacement", null, "/dev/infra")];
  live.panes = [pane("replacement", "/dev/infra")];
  const restarted = (await load(herdr)).ws;
  const reused = restarted.workspaceForSpace("replacement");
  assert.equal(
    restarted.workspaceHidden(reused),
    false,
    "A new folder at the old location starts shown",
  );
  assert.equal(restarted.workspacePresentation(reused).name, "infra");
});

test("Locate leaves a session open in the old folder where it is, with that place's look and visibility", async () => {
  const { herdr, live } = world();
  live.spaces = [space("s9", null, "/dev/infra")];
  live.panes = [pane("s9", "/dev/infra")];
  const { ws } = await load(herdr);
  ws.saveCleanWorkspace(byFolder(ws.cleanWorkspaces(), null, "/dev/infra"));
  const infra = byFolder(ws.cleanWorkspaces(), null, "/dev/infra");
  ws.setWorkspaceHidden(infra, true);
  ws.updateWorkspacePresentation(infra.key, { name: "Infra" });

  ws.relocateCleanWorkspace(infra.key, folder(null, "/work/infra"));
  const list = ws.cleanWorkspaces();
  const moved = byFolder(list, null, "/work/infra");
  const open = ws.workspaceForSpace("s9");
  assert.deepEqual(plain([moved.saved, moved.spaceIds]), [true, []]);
  assert.deepEqual(plain([open.folder, open.saved, open.spaceIds]), ["/dev/infra", false, ["s9"]]);
  assert.deepEqual([ws.workspaceHidden(moved), ws.workspaceHidden(open)], [true, true]);
  assert.deepEqual(
    [ws.workspacePresentation(moved).name, ws.workspacePresentation(open).name],
    ["Infra", "Infra"],
  );
  assert.deepEqual(live.commands, [], "No session is retargeted to the new folder");
});
