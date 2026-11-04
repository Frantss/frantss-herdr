import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import type { exec as Exec } from "herdr";
import { CheckoutLists } from "./checkouts.ts";

type Tree = { locked?: boolean; changes?: string; submodule?: boolean; unreadable?: boolean };
const TREES: Record<string, Tree> = {
  "/repo": {},
  "/repo-clean": {},
  "/repo-dirty": { changes: " M a.ts\0" },
  "/repo-locked": { locked: true },
  "/repo-vendor": { submodule: true },
  "/repo-gone": { unreadable: true },
};
const LIST = Object.entries(TREES)
  .map(
    ([path, tree]) =>
      `worktree ${path}\0HEAD abc\0branch refs/heads/${path.slice(1)}\0${tree.locked ? "locked\0" : ""}\0`,
  )
  .join("");
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

// Git as each checkout would answer it, enough for the list and the read-only eligibility checks.
const exec = (async (_command: string, args: string[], options?: { cwd?: string }) => {
  const tree = TREES[options?.cwd ?? ""];
  if (args.includes("worktree") && args.includes("list")) return ok(LIST);
  if (args[0] === "rev-parse")
    return tree?.unreadable
      ? { code: 128, stdout: "", stderr: "fatal: not a git repository" }
      : ok(`${options.cwd}\n`);
  if (args[0] === "status") return ok(tree?.changes ?? "");
  if (args[0] === "ls-files")
    return ok(tree?.submodule ? "160000 abc 0\tvendor\0" : "100644 abc 0\ta.ts\0");
  throw new Error(`unexpected git ${args.join(" ")}`);
}) as typeof Exec;

test("each checkout shows the state that keeps it from removal, or Clean", async () => {
  const lists = new CheckoutLists(exec);
  let changes = 0;
  await lists.load(null, "/repo/.git", () => changes++);
  const list = lists.get(JSON.stringify([null, "/repo/.git"]));
  assert.equal(list.loading, false);
  assert.equal(list.error, null);
  assert.equal(changes, 2);
  const states = Object.fromEntries(list.checkouts.map((c) => [c.path, c.state]));
  assert.deepEqual(states, {
    "/repo": "main",
    "/repo-clean": "clean",
    "/repo-dirty": "dirty",
    "/repo-locked": "locked",
    "/repo-vendor": "submodules",
    "/repo-gone": "unavailable",
  });
  assert.equal(list.checkouts[0].path, "/repo");
  assert.match(list.checkouts.find((c) => c.path === "/repo-gone").detail, /Verify worktree root/);
});

test("a finished removal drops its worktrees at once, and a load already running reads Git again", async () => {
  const present = new Set(["/repo", "/repo-clean"]);
  let hold: Promise<void> | null = null;
  // Git's list as it is when asked; a held answer arrives later, already out of date.
  const git = (async (command: string, args: string[], options?: { cwd?: string }) => {
    if (!(args.includes("worktree") && args.includes("list"))) return exec(command, args, options);
    const listed = [...present].map(
      (path) => `worktree ${path}\0HEAD abc\0branch refs/heads/x\0\0`,
    );
    if (hold) {
      const wait = hold;
      hold = null;
      await wait;
    }
    return ok(listed.join(""));
  }) as typeof Exec;
  const lists = new CheckoutLists(git);
  const paths = () =>
    lists.get(JSON.stringify([null, "/repo/.git"])).checkouts.map((checkout) => checkout.path);
  await lists.afterRemoval(null, "/repo/.git", ["/repo-clean"], true, () => {});
  assert.equal(lists.get(JSON.stringify([null, "/repo/.git"])), undefined, "Nothing loads unasked");

  await lists.load(null, "/repo/.git", () => {});
  assert.deepEqual(paths(), ["/repo", "/repo-clean"]);
  let release: () => void;
  hold = new Promise((resolve) => (release = resolve));
  const loading = lists.load(null, "/repo/.git", () => {});
  present.delete("/repo-clean");
  await lists.afterRemoval(null, "/repo/.git", ["/repo-clean"], true, () => {});
  assert.deepEqual(paths(), ["/repo"]);

  release();
  await loading;
  assert.deepEqual(paths(), ["/repo"], "The stale answer is replaced by a fresh read");
  assert.equal(lists.get(JSON.stringify([null, "/repo/.git"])).loading, false);
});

test("a failed list keeps the last known checkouts and reports the error", async () => {
  let failing = false;
  const flaky = (async (command: string, args: string[], options?: { cwd?: string }) =>
    failing && args.includes("worktree")
      ? { code: 1, stdout: "", stderr: "fatal: cannot reach build-box" }
      : exec(command, args, options)) as typeof Exec;
  const lists = new CheckoutLists(flaky);
  await lists.load("build-box", "/repo/.git", () => {});
  failing = true;
  await lists.load("build-box", "/repo/.git", () => {});
  const list = lists.get(JSON.stringify(["build-box", "/repo/.git"]));
  assert.equal(list.error, "fatal: cannot reach build-box");
  assert.equal(list.checkouts.length, Object.keys(TREES).length);
});
