import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { URL } from "node:url";
import type Manager from "./main.ts";
import type * as Workspaces from "./clean-workspaces.ts";

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const workspace = (name: string): Workspaces.CleanWorkspace => ({
  key: JSON.stringify([null, `/dev/${name}`]),
  machine: null,
  folder: `/dev/${name}`,
  repo: null,
  name,
  places: [JSON.stringify([null, `/dev/${name}`])],
  spaceIds: [],
  saved: false,
});

async function controller() {
  const store = new Map<string, string>();
  const unexpected = () => {
    throw new Error("Unexpected native operation");
  };
  const herdr = {
    agents: () => [],
    closeOverlay: unexpected,
    exec: unexpected,
    hc: unexpected,
    home: () => "/home/test",
    machines: () => [],
    nextCommand: unexpected,
    openOverlay: unexpected,
    panes: () => [],
    pickFolder: unexpected,
    props: () => ({}),
    run: unexpected,
    settings: () => ({}),
    shared: (key: string) => (store.has(key) ? JSON.parse(store.get(key)) : null),
    setShared: (key: string, value: unknown) => {
      store.set(key, JSON.stringify(value));
    },
    spaces: () => [],
    theme: unexpected,
    window: unexpected,
  };
  const context = vm.createContext({});
  const synthetic = (values: Record<string, unknown>) =>
    new vm.SyntheticModule(
      Object.keys(values),
      function () {
        for (const [key, value] of Object.entries(values)) this.setExport(key, value);
      },
      { context },
    );
  const natives = {
    herdr: synthetic(herdr),
    "gpui-kit": synthetic({ View: class {}, div: unexpected, svg: unexpected }),
    "gpui-base": synthetic({
      Button: unexpected,
      Input: unexpected,
      InputState: unexpected,
      Scrollbar: unexpected,
      VirtualListScrollHandle: unexpected,
      h_flex: unexpected,
      v_flex: unexpected,
      v_virtual_list: unexpected,
    }),
  };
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
  const root = await source("main.ts");
  await root.link((specifier) => natives[specifier] ?? source(specifier.replace(/^\.\//, "")));
  await root.evaluate();
  const { default: ManagerClass } = root.namespace as { default: typeof Manager };
  return {
    manager: new ManagerClass(),
    workspaces: modules.get("clean-workspaces.ts").namespace as typeof Workspaces,
  };
}

test("Forget requires the current workspace's confirmation and consumes it", async () => {
  const { manager, workspaces } = await controller();
  const alpha = workspace("alpha");
  const beta = workspace("beta");
  workspaces.saveCleanWorkspace(alpha);
  workspaces.saveCleanWorkspace(beta);
  workspaces.updateWorkspacePresentation(alpha.key, { name: "Build tools", color: "red" });
  const savedAlpha = workspaces.cleanWorkspaces().find((entry) => entry.key === alpha.key);

  manager.forget(savedAlpha);
  manager.confirmForget = beta.key;
  manager.forget(savedAlpha);
  assert.deepEqual(plain(workspaces.cleanSavedWorkspaces().map((entry) => entry.key)), [
    alpha.key,
    beta.key,
  ]);
  assert.equal(workspaces.workspacePresentation(savedAlpha).name, "Build tools");

  manager.askForget(savedAlpha);
  manager.forget(savedAlpha);
  assert.deepEqual(plain(workspaces.cleanSavedWorkspaces().map((entry) => entry.key)), [beta.key]);

  workspaces.saveCleanWorkspace(alpha);
  manager.forget(workspaces.cleanWorkspaces().find((entry) => entry.key === alpha.key));
  assert.deepEqual(plain(workspaces.cleanSavedWorkspaces().map((entry) => entry.key)), [
    beta.key,
    alpha.key,
  ]);
});

test("explicit Appearance edits target their workspace without depending on the last drawn editor", async () => {
  const { manager, workspaces } = await controller();
  const alpha = workspace("alpha");
  const beta = workspace("beta");
  workspaces.saveCleanWorkspace(alpha);
  workspaces.saveCleanWorkspace(beta);
  manager.editing = alpha.key;
  manager.saveAlias(beta, "Release tools");
  manager.saveInitials(beta, "rtools");
  assert.deepEqual(plain(workspaces.workspacePresentation(beta)), {
    ...plain(workspaces.derivedWorkspacePresentation(beta)),
    name: "Release tools",
    initials: "RT",
  });
  assert.equal(workspaces.workspacePresentation(alpha).name, "alpha");
});
