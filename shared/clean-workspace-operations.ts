import { exec, hc, machines, run, shared, setShared } from "herdr";
import {
  cleanWorkspaces,
  saveCleanWorkspace,
  setWorkspaceHidden,
  type CleanWorkspace,
} from "./clean-workspaces.ts";

export type OperationReason =
  | "unavailable"
  | "missing"
  | "denied"
  | "not-directory"
  | "invalid-path"
  | "nonempty"
  | "invalid-source"
  | "invalid-name"
  | "unresolved-job";
export class OperationError extends Error {
  reason: OperationReason;
  constructor(reason: OperationReason, message: string) {
    super(message);
    this.name = "OperationError";
    this.reason = reason;
  }
}
export type CloneInput = { source: string; machine: string | null; parent: string; name: string };
export type CloneJob = {
  id: string;
  machine: string | null;
  source: string;
  parent: string;
  name: string;
  destination: string;
  terminal: string | null;
  status:
    | "starting"
    | "running"
    | "authentication"
    | "unknown"
    | "failed"
    | "cancelled"
    | "succeeded";
  phase: string;
  log: string;
  error: string | null;
  workspaceKey?: string;
  updatedAt: number;
  lastSeen: number;
  cancelRequested?: boolean;
};
type CoreJob = {
  address: string;
  state: "live" | "finished";
  exit_code: number | null;
  signal: number | null;
  cloneId: string | null;
};
const JOBS = "frantss.clean.cloneJobs";
const active = (job: CloneJob) =>
  job.status === "starting" ||
  job.status === "running" ||
  job.status === "authentication" ||
  job.status === "unknown";
const detail = (error: unknown) =>
  error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : JSON.stringify(error);
const baseName = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path;
const qualify = (machine: string | null, address: string) =>
  machine && !address.startsWith(`${machine}/`) ? `${machine}/${address}` : address;

function responseAddress(value: unknown): string {
  if (
    !value ||
    typeof value !== "object" ||
    !("address" in value) ||
    typeof value.address !== "string" ||
    !value.address
  )
    throw new Error("Herdr Core did not return a terminal address.");
  return value.address;
}
function coreJob(text: string, cloneId: string): CoreJob {
  const value: unknown = JSON.parse(text);
  const address = responseAddress(value);
  if (
    !value ||
    typeof value !== "object" ||
    !("state" in value) ||
    (value.state !== "live" && value.state !== "finished")
  )
    throw new Error("Herdr Core returned an unknown terminal state.");
  if (!("exit_code" in value) || (value.exit_code !== null && typeof value.exit_code !== "number"))
    throw new Error("Herdr Core omitted the terminal result.");
  if (
    !("labels" in value) ||
    !value.labels ||
    typeof value.labels !== "object" ||
    !("frantss.clone" in value.labels) ||
    value.labels["frantss.clone"] !== cloneId
  )
    throw new Error("The terminal does not belong to this clone. It was not changed.");
  return {
    address,
    state: value.state,
    exit_code: typeof value.exit_code === "number" ? value.exit_code : null,
    signal: "signal" in value && typeof value.signal === "number" ? value.signal : null,
    cloneId,
  };
}

export function workspaceMachineReady(machine: string | null): boolean {
  return (
    machine === null ||
    machines().some((entry) => entry.name === machine && entry.layout === "ready")
  );
}
function requireMachine(machine: string | null) {
  if (!workspaceMachineReady(machine))
    throw new OperationError(
      "unavailable",
      `${machine || "This Mac"} is disconnected or still loading. Reconnect before changing its folders.`,
    );
}

async function directory(machine: string | null, path: string): Promise<string> {
  requireMachine(machine);
  if (!path.trim()) throw new OperationError("missing", "Choose or enter a folder.");
  if (path !== "~" && !path.startsWith("~/") && !path.startsWith("/"))
    throw new OperationError("invalid-path", "Enter a full path, starting with / or ~/.");
  const script =
    'p=$1; case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#\\~/};; esac; if [ ! -e "$p" ]; then exit 44; fi; if [ ! -d "$p" ]; then exit 43; fi; if [ ! -r "$p" ] || [ ! -x "$p" ]; then exit 45; fi; cd -- "$p" || exit 45; pwd -P';
  let result;
  try {
    result = await exec("sh", ["-c", script, "herdr-folder", path], { on: machine });
  } catch (error) {
    throw new OperationError("unavailable", `Could not check ${path}: ${detail(error)}`);
  }
  if (result.code === 44)
    throw new OperationError("missing", `Folder not found on ${machine || "This Mac"}: ${path}`);
  if (result.code === 43)
    throw new OperationError("not-directory", `This path is not a folder: ${path}`);
  if (result.code === 45)
    throw new OperationError(
      "denied",
      `Permission denied for ${path} on ${machine || "This Mac"}.`,
    );
  if (result.code !== 0)
    throw new OperationError(
      "unavailable",
      result.stderr.trim() || "Could not resolve the folder on this machine.",
    );
  return result.stdout.trim();
}

async function gitPath(machine: string | null, folder: string, flag: string) {
  try {
    return await exec("env", ["LC_ALL=C", "git", "rev-parse", "--path-format=absolute", flag], {
      cwd: folder,
      on: machine,
    });
  } catch (error) {
    throw new OperationError(
      "unavailable",
      `The folder is reachable, but Git could not inspect it: ${detail(error)}`,
    );
  }
}

export async function inspectWorkspacePath(
  machine: string | null,
  path: string,
): Promise<CleanWorkspace> {
  const resolved = await directory(machine, path);
  const result = await gitPath(machine, resolved, "--git-common-dir");
  if (result.code !== 0 && !/not a git repository/i.test(result.stderr))
    throw new OperationError(
      "unavailable",
      result.stderr.trim() || "Git could not identify this folder.",
    );
  const repo = result.code === 0 ? result.stdout.trim() : null;
  let folder = resolved;
  if (repo) {
    const top = await gitPath(machine, resolved, "--show-toplevel");
    if (top.code === 0) folder = top.stdout.trim();
    else if (!/must be run in a work tree/i.test(top.stderr))
      throw new OperationError(
        "unavailable",
        top.stderr.trim() || "Git could not find the checkout.",
      );
  }
  const paths = new Set([folder, resolved]);
  if (path.startsWith("/")) paths.add(path);
  return {
    key: JSON.stringify([machine, repo || folder]),
    machine,
    folder,
    repo,
    name: baseName(repo ? repo.replace(/[\\/]\.git$/, "") : folder).replace(/\.git$/, ""),
    places: [...paths].map((place) => JSON.stringify([machine, place])),
    spaceIds: [],
    saved: false,
  };
}

export function workspaceCloneJobs(): CloneJob[] {
  return (shared(JOBS) as CloneJob[] | null) ?? [];
}
function updateJob(id: string, changes: Partial<CloneJob>) {
  const jobs = workspaceCloneJobs();
  const current = jobs.find((job) => job.id === id);
  if (!current) return;
  for (const field in changes) {
    const key = field as keyof CloneJob;
    if (current[key] === changes[key]) continue;
    setShared(
      JOBS,
      jobs.map((job) => (job.id === id ? { ...job, ...changes, updatedAt: Date.now() } : job)),
    );
    return;
  }
}

function hasControls(text: string): boolean {
  for (const character of text) if (character.charCodeAt(0) < 32) return true;
  return false;
}

export async function cloneDestination(input: CloneInput): Promise<string> {
  requireMachine(input.machine);
  const source = input.source.trim();
  if (!source || source.startsWith("-") || hasControls(source))
    throw new OperationError("invalid-source", "Enter the repository's HTTPS or SSH Git URL.");
  if (
    /^https?:\/\/[^/]*@/i.test(source) ||
    /[?&](?:access_token|token|password|auth|key)=/i.test(source)
  )
    throw new OperationError(
      "invalid-source",
      "Use a URL without embedded credentials. Sign in through the clone terminal instead.",
    );
  if (
    !input.name.trim() ||
    input.name === "." ||
    input.name === ".." ||
    /[\\/]/.test(input.name) ||
    hasControls(input.name)
  )
    throw new OperationError(
      "invalid-name",
      "Use one folder name, without a slash or control character.",
    );
  const parent = await directory(input.machine, input.parent);
  const destination = `${parent.replace(/\/$/, "")}/${input.name}`;
  if (
    workspaceCloneJobs().some(
      (job) => job.machine === input.machine && job.destination === destination && active(job),
    )
  )
    throw new OperationError(
      "unresolved-job",
      "A clone already owns this destination. Return to that job and check its result before trying again.",
    );
  let check;
  try {
    check = await exec(
      "sh",
      [
        "-c",
        'if [ -e "$1" ] || [ -L "$1" ]; then [ -d "$1" ] && [ ! -L "$1" ] || exit 46; [ -r "$1" ] && [ -x "$1" ] || exit 45; [ -z "$(find "$1" -mindepth 1 -maxdepth 1 -print -quit)" ] || exit 46; fi; [ -w "$2" ] || exit 45',
        "herdr-clone-check",
        destination,
        parent,
      ],
      { on: input.machine },
    );
  } catch (error) {
    throw new OperationError("unavailable", `Could not check ${destination}: ${detail(error)}`);
  }
  if (check.code === 46)
    throw new OperationError(
      "nonempty",
      `${destination} is not an empty folder. Choose another destination; nothing will be overwritten.`,
    );
  if (check.code === 45) throw new OperationError("denied", `Cannot create a folder in ${parent}.`);
  if (check.code !== 0)
    throw new OperationError(
      "unavailable",
      check.stderr.trim() || "Could not check the destination.",
    );
  return destination;
}

export async function startWorkspaceClone(input: CloneInput): Promise<CloneJob> {
  const destination = await cloneDestination(input);
  const now = Date.now();
  const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  const job: CloneJob = {
    id,
    machine: input.machine,
    source: input.source.trim(),
    parent: destination.slice(0, destination.lastIndexOf("/")) || "/",
    name: input.name,
    destination,
    terminal: null,
    status: "starting",
    phase: "Starting Git",
    log: "",
    error: null,
    updatedAt: now,
    lastSeen: now,
  };
  if (
    workspaceCloneJobs().some(
      (other) =>
        active(other) && other.machine === job.machine && other.destination === destination,
    )
  )
    throw new OperationError("unresolved-job", "A clone already owns this destination.");
  setShared(JOBS, [...workspaceCloneJobs(), job]);
  const args = [
    "run",
    "--bg",
    "--json",
    "--no-parent",
    "--no-notify",
    "--name",
    `clone-${id}`,
    "--label",
    `frantss.clone=${id}`,
    "--cwd",
    job.parent,
    ...(job.machine ? ["--on", job.machine] : []),
    "--",
    // Core defaults Git to noninteractive mode; this job's PTY handles authentication.
    "env",
    "LC_ALL=C",
    "GIT_TERMINAL_PROMPT=1",
    "GIT_ASKPASS=",
    "git",
    "clone",
    "--progress",
    "--",
    job.source,
    destination,
  ];
  try {
    const result = await hc(args);
    if (result.code !== 0) {
      updateJob(id, {
        status: "unknown",
        error:
          result.stderr.trim() ||
          "The launch was not acknowledged. Check the original job before retrying.",
      });
    } else {
      const address = responseAddress(JSON.parse(result.stdout));
      updateJob(id, {
        terminal: qualify(job.machine, address),
        status: "running",
        phase: "Running Git",
        lastSeen: Date.now(),
      });
    }
  } catch (error) {
    updateJob(id, { status: "unknown", error: `Launch status unknown: ${detail(error)}` });
  }
  const saved = workspaceCloneJobs().find((entry) => entry.id === id);
  if (!saved) throw new Error("The clone record is no longer available.");
  return saved;
}

async function findTerminal(job: CloneJob): Promise<CoreJob | null> {
  if (job.terminal) {
    const result = await hc(["get", job.terminal, "--json"]);
    if (result.code !== 0)
      throw new Error(result.stderr.trim() || "The original terminal cannot be checked.");
    return coreJob(result.stdout, job.id);
  }
  const result = job.machine
    ? await exec("hc", ["ls", "--all", "--json", "--label", `frantss.clone=${job.id}`], {
        on: job.machine,
      })
    : await hc(["ls", "--all", "--json", "--label", `frantss.clone=${job.id}`]);
  if (result.code !== 0)
    throw new Error(result.stderr.trim() || "The original clone cannot be checked.");
  const listing: unknown = JSON.parse(result.stdout);
  if (
    !listing ||
    typeof listing !== "object" ||
    !("terminals" in listing) ||
    !Array.isArray(listing.terminals)
  )
    throw new Error("Herdr Core returned an invalid terminal list.");
  if (listing.terminals.length > 1)
    throw new Error("More than one terminal claims this clone. No terminal was changed.");
  const found: unknown = listing.terminals[0];
  if (!found) return null;
  const address = qualify(job.machine, responseAddress(found));
  updateJob(job.id, { terminal: address });
  const full = await hc(["get", address, "--json"]);
  if (full.code !== 0) throw new Error(full.stderr.trim() || "Could not read the clone terminal.");
  return coreJob(full.stdout, job.id);
}

function phase(log: string): { phase: string; authentication: boolean } {
  let last: string | undefined;
  for (const match of log.matchAll(
    /(?:Enumerating objects|Counting objects|Compressing objects|Receiving objects|Resolving deltas|Updating files|Checking out files)[^\r\n]*|(?:Username for|Password for|Enter passphrase|authenticity of host|Are you sure you want to continue connecting)[^\r\n]*/gi,
  ))
    last = match[0];
  const authentication = Boolean(
    last && /Username for|Password for|Enter passphrase|authenticity|Are you sure/i.test(last),
  );
  return {
    phase: authentication ? "Waiting for authentication" : last || "Running Git",
    authentication,
  };
}

let refreshing: Promise<void> | null = null;
export function refreshWorkspaceClones(): Promise<void> {
  if (refreshing) return refreshing;
  refreshing = refreshClones().finally(() => {
    refreshing = null;
  });
  return refreshing;
}
async function refreshClones() {
  for (const job of workspaceCloneJobs().filter(active)) {
    if (job.status === "starting" && Date.now() - job.updatedAt < 5000) continue;
    if (!workspaceMachineReady(job.machine)) {
      if (job.status !== "unknown")
        updateJob(job.id, {
          status: "unknown",
          error: "Machine disconnected. Git may still be running; reconnect to check this job.",
        });
      continue;
    }
    try {
      const terminal = await findTerminal(job);
      if (!terminal) {
        updateJob(job.id, {
          status: "unknown",
          error:
            "The original clone terminal is not listed. Check its outcome before cloning again.",
        });
        continue;
      }
      const address = qualify(job.machine, terminal.address);
      const output = await hc(["read", address, "--json", "--lines", "100000"]);
      if (output.code !== 0)
        throw new Error(output.stderr.trim() || "Could not read the clone output.");
      const read: unknown = JSON.parse(output.stdout);
      if (!read || typeof read !== "object" || !("text" in read) || typeof read.text !== "string")
        throw new Error("Herdr Core did not return the clone output.");
      const log = read.text;
      const progress = phase(log);
      const current = workspaceCloneJobs().find((entry) => entry.id === job.id);
      if (!current || !active(current)) continue;
      if (terminal.state !== "finished") {
        updateJob(job.id, {
          terminal: address,
          log,
          status: progress.authentication ? "authentication" : "running",
          phase: current.cancelRequested ? "Stopping clone" : progress.phase,
          error: null,
          lastSeen: Date.now(),
        });
        continue;
      }
      if (current.cancelRequested) {
        updateJob(job.id, {
          status: "cancelled",
          phase: "Cancelled",
          log,
          error: null,
          lastSeen: Date.now(),
        });
      } else if (terminal.exit_code === 0) {
        const workspace = await inspectWorkspacePath(job.machine, job.destination);
        if (!workspace.repo) {
          updateJob(job.id, {
            status: "failed",
            phase: "Clone validation failed",
            log,
            error: "Git exited successfully, but the destination is not a repository.",
            lastSeen: Date.now(),
          });
          continue;
        }
        const existing = cleanWorkspaces().find(
          (entry) =>
            entry.key === workspace.key ||
            entry.places.includes(JSON.stringify([job.machine, job.destination])),
        );
        saveCleanWorkspace(workspace);
        if (!existing) setWorkspaceHidden(workspace, false);
        updateJob(job.id, {
          status: "succeeded",
          phase: "Clone complete",
          log,
          workspaceKey: workspace.key,
          error: null,
          lastSeen: Date.now(),
        });
      } else {
        updateJob(job.id, {
          status: "failed",
          phase: "Clone failed",
          log,
          error:
            terminal.exit_code === null
              ? `Git stopped${terminal.signal ? ` (signal ${terminal.signal})` : ""}. Existing files are unchanged by Herdr.`
              : `Git exited with code ${terminal.exit_code}.`,
          lastSeen: Date.now(),
        });
      }
    } catch (error) {
      updateJob(job.id, {
        status: "unknown",
        error: `Could not confirm the clone state: ${detail(error)}`,
      });
    }
  }
}

export async function cancelWorkspaceClone(id: string): Promise<void> {
  const job = workspaceCloneJobs().find((entry) => entry.id === id);
  if (!job || !active(job)) return;
  requireMachine(job.machine);
  const terminal = await findTerminal(job);
  if (!terminal)
    throw new OperationError(
      "unresolved-job",
      "The original terminal is unknown. Reconnect and check it before cancelling.",
    );
  if (terminal.state === "finished") {
    await refreshWorkspaceClones();
    return;
  }
  const address = qualify(job.machine, terminal.address);
  const result = await hc(["kill", address]);
  if (result.code !== 0)
    throw new OperationError(
      "unavailable",
      result.stderr.trim() || "The clone could not be stopped.",
    );
  updateJob(id, { cancelRequested: true, status: "running", phase: "Stopping clone" });
  await refreshWorkspaceClones();
}

export function openWorkspaceCloneTerminal(job: CloneJob): void {
  if (job.terminal && workspaceMachineReady(job.machine))
    run("terminal.keep", { terminal: job.terminal, place: "tab" });
}
