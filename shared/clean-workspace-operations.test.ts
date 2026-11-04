import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import type * as Operations from "./clean-workspace-operations.ts";
import type * as CleanWorkspaces from "./clean-workspaces.ts";

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
type Terminal = {
  address: string;
  machine: string | null;
  state: "live" | "finished";
  exit_code: number | null;
  signal: number | null;
  labels: Record<string, string>;
};
type Result = { code: number; stdout: string; stderr: string };
const ok = (stdout = ""): Result => ({ code: 0, stdout, stderr: "" });
const failed = (code: number, stderr = ""): Result => ({ code, stdout: "", stderr });

// A small Herdr: machines that can drop, a folder tree per machine, and a core whose terminals
// carry labels and exit codes. Anything outside this model is recorded as unexpected.
function world() {
  const store = new Map<string, string>();
  const machines = [
    { name: null as string | null, layout: "ready" },
    { name: "build-box", layout: "ready" },
  ];
  const at = (machine: string | null, path: string) => `${machine ?? ""}:${path}`;
  const folders = new Set<string>([at(null, "/dev"), at("build-box", "/src")]);
  const filled = new Set<string>();
  const repositories = new Map<string, { top: string; common: string }>();
  const folderAliases = new Map<string, string>();
  const liveSpaces: unknown[] = [];
  const livePanes: unknown[] = [];
  const killReply = { wait: null as (() => Promise<void>) | null };
  const terminals: Terminal[] = [];
  const commands: unknown[] = [];
  const unexpected: string[] = [];
  const launch = { mode: "ok" as "ok" | "unacknowledged" | "lost" };
  const ready = (machine: string | null) =>
    machines.some((entry) => entry.name === machine && entry.layout === "ready");
  const qualified = (terminal: Terminal) =>
    terminal.machine ? `${terminal.machine}/${terminal.address}` : terminal.address;
  const terminal = (address: string) => terminals.find((each) => qualified(each) === address);

  async function core(args: string[], machine: string | null): Promise<Result> {
    if (args[0] === "run") {
      const on = args.includes("--on") ? args[args.indexOf("--on") + 1] : null;
      if (launch.mode === "lost" || !ready(on)) throw new Error("connection lost");
      if (launch.mode === "unacknowledged") return failed(1, "no answer");
      const labels: Record<string, string> = {};
      args.forEach((arg, index) => {
        if (arg === "--label") {
          const [key, value] = args[index + 1].split("=");
          labels[key] = value;
        }
      });
      const address = `t${terminals.length + 1}`;
      terminals.push({
        address,
        machine: on,
        state: "live",
        exit_code: null,
        signal: null,
        labels,
      });
      return ok(JSON.stringify({ address }));
    }
    if (args[0] === "ls") {
      const [key, value] = args[args.indexOf("--label") + 1].split("=");
      return ok(
        JSON.stringify({
          terminals: terminals.filter(
            (each) => each.machine === machine && each.labels[key] === value,
          ),
        }),
      );
    }
    const found = terminal(args[1]);
    if (!found || !ready(found.machine)) return failed(1, "terminal unreachable");
    if (args[0] === "get") return ok(JSON.stringify(found));
    if (args[0] === "read") return ok(JSON.stringify({ text: "Receiving objects:  40% (4/10)" }));
    if (args[0] === "kill") {
      found.state = "finished";
      found.signal = 15;
      if (killReply.wait) await killReply.wait();
      return ok();
    }
    unexpected.push(`hc ${args.join(" ")}`);
    return failed(2);
  }

  const herdr = {
    shared: (key: string) => (store.has(key) ? JSON.parse(store.get(key)) : null),
    setShared: (key: string, value: unknown) => {
      store.set(key, JSON.stringify(value));
      return null;
    },
    machines: () => machines,
    home: () => "/home/me",
    spaces: () => liveSpaces,
    panes: () => livePanes,
    agents: () => [],
    openOverlay: () => "overlay",
    run: (name: string, args: unknown) => {
      commands.push([name, args]);
      return null;
    },
    hc: (args: string[]) => core(args, null),
    exec: async (
      command: string,
      args: string[],
      options: { cwd?: string; on?: string | null } = {},
    ) => {
      const on = options.on ?? null;
      if (!ready(on)) throw new Error("machine unreachable");
      if (command === "hc") return core(args, on);
      if (command === "sh" && args[2] === "herdr-folder") {
        const canonical = folderAliases.get(at(on, args[3]));
        return canonical
          ? ok(`${canonical}\n`)
          : folders.has(at(on, args[3]))
            ? ok(`${args[3]}\n`)
            : failed(44);
      }
      if (command === "sh" && args[2] === "herdr-clone-check")
        return filled.has(at(on, args[3])) ? failed(46) : ok();
      if (command === "git" || (command === "env" && args.includes("git"))) {
        const repository = repositories.get(at(on, options.cwd));
        if (!repository)
          return failed(
            128,
            "fatal: not a git repository (or any of the parent directories): .git",
          );
        if (args.includes("--git-common-dir")) return ok(`${repository.common}\n`);
        if (args.includes("--show-toplevel")) return ok(`${repository.top}\n`);
      }
      unexpected.push(`${command} ${args.join(" ")}`);
      return failed(2);
    },
  };

  // What Git would have done by the time its terminal ends.
  const finish = (
    job: Pick<Operations.CloneJob, "id" | "machine" | "destination">,
    exit: number | null,
    {
      folder = exit === 0,
      repository = exit === 0,
    }: { folder?: boolean; repository?: boolean } = {},
  ) => {
    const found = terminals.find((each) => each.labels["frantss.clone"] === job.id);
    found.state = "finished";
    found.exit_code = exit;
    if (folder) folders.add(at(job.machine, job.destination));
    if (repository)
      repositories.set(at(job.machine, job.destination), {
        top: job.destination,
        common: `${job.destination}/.git`,
      });
  };
  const setMachine = (name: string, layout: "ready" | "unavailable") => {
    machines.find((entry) => entry.name === name).layout = layout;
  };
  return {
    herdr,
    terminals,
    filled,
    commands,
    unexpected,
    launch,
    finish,
    setMachine,
    at,
    folders,
    repositories,
    folderAliases,
    liveSpaces,
    livePanes,
    killReply,
  };
}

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
  const root = await source("clean-workspace-operations.ts");
  await root.link((specifier) =>
    specifier === "herdr" ? native : source(specifier.replace(/^\.\//, "")),
  );
  await root.evaluate();
  return {
    ops: root.namespace as typeof Operations,
    ws: modules.get("clean-workspaces.ts").namespace as typeof CleanWorkspaces,
  };
}

const web = {
  source: "https://git.example.com/acme/web.git",
  machine: null,
  parent: "/dev",
  name: "web",
};
const reason = (expected: string) => (error: { reason?: string }) => error.reason === expected;
const jobAt = (ops: typeof Operations, machine: string | null, destination: string) =>
  ops
    .workspaceCloneJobs()
    .find((job) => job.machine === machine && job.destination === destination);
const savedAt = (ws: typeof CleanWorkspaces, machine: string | null, folder: string) =>
  ws.cleanSavedWorkspaces().find((entry) => entry.machine === machine && entry.folder === folder);

test("a clone never targets a nonempty folder, nor a destination an unresolved clone owns", async () => {
  const host = world();
  const { ops } = await load(host.herdr);
  host.filled.add(host.at(null, "/dev/site"));

  await assert.rejects(ops.startWorkspaceClone({ ...web, name: "site" }), reason("nonempty"));
  assert.deepEqual(plain(ops.workspaceCloneJobs()), []);
  assert.equal(host.terminals.length, 0);

  const job = await ops.startWorkspaceClone(web);
  assert.equal(job.status, "running");
  await assert.rejects(ops.cloneDestination(web), reason("unresolved-job"));
  await assert.rejects(ops.startWorkspaceClone(web), reason("unresolved-job"));
  assert.equal(ops.workspaceCloneJobs().length, 1);
  assert.equal(host.terminals.length, 1, "No second Git runs into the same folder");
  assert.deepEqual(host.unexpected, []);
});

test("a launch Herdr can't confirm stays unknown, blocks a retry, and resolves only from its own job", async () => {
  const host = world();
  const { ops, ws } = await load(host.herdr);
  host.launch.mode = "unacknowledged";
  const job = await ops.startWorkspaceClone(web);
  assert.equal(job.status, "unknown");

  host.launch.mode = "ok";
  await assert.rejects(ops.startWorkspaceClone(web), reason("unresolved-job"));
  await ops.refreshWorkspaceClones();
  assert.equal(
    jobAt(ops, null, "/dev/web").status,
    "unknown",
    "No terminal found is not a failure",
  );
  await assert.rejects(ops.startWorkspaceClone(web), reason("unresolved-job"));
  await assert.rejects(ops.cancelWorkspaceClone(job.id), reason("unresolved-job"));

  // The core did run it after all: the original job, found by its label, settles the record.
  host.terminals.push({
    address: "late",
    machine: null,
    state: "live",
    exit_code: null,
    signal: null,
    labels: { "frantss.clone": job.id },
  });
  host.finish(job, 0);
  await ops.refreshWorkspaceClones();
  assert.equal(jobAt(ops, null, "/dev/web").status, "succeeded");
  assert.ok(savedAt(ws, null, "/dev/web"));

  host.launch.mode = "lost";
  const lost = await ops.startWorkspaceClone({ ...web, name: "docs" });
  assert.equal(lost.status, "unknown");
  assert.deepEqual(host.unexpected, []);
});

test("a clone on a machine that drops stays unknown, can't be cancelled blindly, and settles from its terminal", async () => {
  const host = world();
  const { ops, ws } = await load(host.herdr);
  const remote = { ...web, machine: "build-box", parent: "/src" };
  const job = await ops.startWorkspaceClone(remote);
  assert.equal(job.status, "running");

  host.setMachine("build-box", "unavailable");
  await ops.refreshWorkspaceClones();
  assert.equal(jobAt(ops, "build-box", "/src/web").status, "unknown");
  await assert.rejects(ops.cancelWorkspaceClone(job.id), reason("unavailable"));
  assert.equal(host.terminals[0].state, "live", "Nothing was stopped");

  host.setMachine("build-box", "ready");
  await assert.rejects(ops.startWorkspaceClone(remote), reason("unresolved-job"));
  host.finish(job, 0);
  await ops.refreshWorkspaceClones();
  assert.equal(jobAt(ops, "build-box", "/src/web").status, "succeeded");
  assert.ok(savedAt(ws, "build-box", "/src/web"));
  assert.equal(savedAt(ws, null, "/src/web"), undefined, "Never saved as a folder on this machine");
  assert.deepEqual(host.unexpected, []);
});

test("only a zero exit into a Git repository saves and shows the workspace, and nothing opens", async () => {
  const host = world();
  const { ops, ws } = await load(host.herdr);
  // A folder at the destination was hidden once; a new clone there is shown.
  const stale = {
    key: JSON.stringify([null, "/dev/web"]),
    machine: null,
    folder: "/dev/web",
    repo: null,
    name: "web",
    places: [JSON.stringify([null, "/dev/web"])],
    spaceIds: [],
    saved: false,
  };
  ws.setWorkspaceHidden(stale, true);

  const broken = await ops.startWorkspaceClone({ ...web, name: "broken" });
  const plainFolder = await ops.startWorkspaceClone({ ...web, name: "plain" });
  const good = await ops.startWorkspaceClone(web);
  host.finish(broken, 128, { folder: false, repository: false });
  host.finish(plainFolder, 0, { repository: false });
  host.finish(good, 0);
  await ops.refreshWorkspaceClones();

  assert.equal(jobAt(ops, null, "/dev/broken").status, "failed");
  assert.equal(jobAt(ops, null, "/dev/plain").status, "failed");
  assert.equal(savedAt(ws, null, "/dev/broken"), undefined);
  assert.equal(savedAt(ws, null, "/dev/plain"), undefined);

  const done = jobAt(ops, null, "/dev/web");
  assert.equal(done.status, "succeeded");
  const workspace = ws.cleanWorkspaces().find((entry) => entry.key === done.workspaceKey);
  assert.deepEqual(plain([workspace.folder, workspace.repo, workspace.saved]), [
    "/dev/web",
    "/dev/web/.git",
    true,
  ]);
  assert.equal(ws.workspaceHidden(workspace), false);
  assert.deepEqual(host.commands, [], "No space, terminal or agent opens on its own");
  assert.deepEqual(host.unexpected, []);
  const retried = await ops.startWorkspaceClone({ ...web, name: "plain" });
  assert.equal(
    retried.status,
    "running",
    "A confirmed validation failure does not trap the destination",
  );
  assert.equal(savedAt(ws, null, "/dev/plain"), undefined);
});

test("cancel stops only the clone's own terminal, after checking its label, and deletes nothing", async () => {
  const host = world();
  const { ops } = await load(host.herdr);
  const job = await ops.startWorkspaceClone(web);
  const other = await ops.startWorkspaceClone({ ...web, name: "docs" });
  host.terminals.push({
    address: "agent",
    machine: null,
    state: "live",
    exit_code: null,
    signal: null,
    labels: {},
  });
  // The address recorded for "docs" now belongs to a terminal that isn't this clone.
  host.terminals.find((each) => each.labels["frantss.clone"] === other.id).labels["frantss.clone"] =
    "another";
  host.folders.add(host.at(null, "/dev/web"));

  await assert.rejects(ops.cancelWorkspaceClone(other.id));
  await ops.cancelWorkspaceClone(job.id);

  const state = (address: string) => host.terminals.find((each) => each.address === address).state;
  assert.deepEqual(
    [state(job.terminal), state(other.terminal), state("agent")],
    ["finished", "live", "live"],
  );
  assert.equal(jobAt(ops, null, "/dev/web").status, "cancelled");
  assert.notEqual(jobAt(ops, null, "/dev/docs").status, "cancelled");
  assert.ok(host.folders.has(host.at(null, "/dev/web")), "The partial folder stays");
  assert.deepEqual(host.commands, []);
  assert.deepEqual(host.unexpected, []);
});

test("folder inspection resolves checkout roots and joins a symlinked live folder to one bookmark", async () => {
  const host = world();
  const { ops, ws } = await load(host.herdr);
  host.folders.add(host.at("build-box", "/src/feature/packages/api"));
  host.repositories.set(host.at("build-box", "/src/feature/packages/api"), {
    top: "/src/feature",
    common: "/src/main/.git",
  });
  const checkout = await ops.inspectWorkspacePath("build-box", "/src/feature/packages/api");
  assert.deepEqual(plain([checkout.machine, checkout.folder, checkout.repo]), [
    "build-box",
    "/src/feature",
    "/src/main/.git",
  ]);

  host.folderAliases.set(host.at(null, "/dev/link"), "/data/plain");
  const folder = await ops.inspectWorkspacePath(null, "/dev/link");
  ws.saveCleanWorkspace(folder);
  host.liveSpaces.push({ id: "s1", machine: null, folder: "/dev/link", tabs: [{ id: "tab1" }] });
  host.livePanes.push({ pane: "p1", tab: "tab1", cwd: "/dev/link" });
  const workspaces = ws.cleanWorkspaces();
  assert.equal(workspaces.length, 1, "The live alias and saved canonical folder are one workspace");
  assert.deepEqual(plain([workspaces[0].folder, workspaces[0].spaceIds]), ["/data/plain", ["s1"]]);
  assert.deepEqual(host.commands, []);
  assert.deepEqual(host.unexpected, []);
});

test("relative folder paths are rejected and a destination-check disconnect cannot create a job", async () => {
  const host = world();
  const execute = host.herdr.exec;
  host.herdr.exec = async (command, args, options) => {
    if (command === "sh" && args[2] === "herdr-clone-check") throw new Error("connection lost");
    return execute(command, args, options);
  };
  const { ops } = await load(host.herdr);
  await assert.rejects(ops.inspectWorkspacePath(null, "projects/api"), reason("invalid-path"));
  await assert.rejects(ops.startWorkspaceClone({ ...web, parent: "." }), reason("invalid-path"));
  await assert.rejects(
    ops.startWorkspaceClone({ ...web, machine: "build-box", parent: "/src" }),
    reason("unavailable"),
  );
  assert.deepEqual(plain(ops.workspaceCloneJobs()), []);
  assert.deepEqual(host.terminals, []);
  assert.deepEqual(host.unexpected, []);
});

test("a concurrent refresh during cancellation does not turn the acknowledged cancel into a failure", async () => {
  const host = world();
  const { ops } = await load(host.herdr);
  const job = await ops.startWorkspaceClone(web);
  const other = await ops.startWorkspaceClone({ ...web, name: "docs" });
  let killed: () => void;
  let acknowledge: () => void;
  const sawKill = new Promise<void>((resolve) => {
    killed = resolve;
  });
  const reply = new Promise<void>((resolve) => {
    acknowledge = resolve;
  });
  host.killReply.wait = () => {
    killed();
    return reply;
  };
  const cancelling = ops.cancelWorkspaceClone(job.id);
  await sawKill;
  await ops.refreshWorkspaceClones();
  acknowledge();
  await cancelling;
  assert.equal(jobAt(ops, null, "/dev/web").status, "cancelled");
  assert.equal(
    host.terminals.find((terminal) => terminal.address === other.terminal).state,
    "live",
  );
  assert.deepEqual(host.unexpected, []);
});
