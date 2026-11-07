import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import type { ChatTurn } from "./conversation.ts";
import {
  ageLabel,
  clearMessage,
  editedPaths,
  oldestFirst,
  railTiles,
  reportPermission,
  reviewSummary,
} from "./decision-queue.ts";

// The permission reports' text the harness probe read (claude-code 2.1.318, omp 18.16.0).
const CLAUDE_PERMISSION = "approve Bash: touch probe2.txt";
const OMP_PERMISSION = "Allow tool: bash Command: touch probe2.txt";

const turn = (...edited: string[]): ChatTurn => ({ parts: [], edited: new Set(edited) });

test("an agent's own edits name worktree files, recorded absolute, via /tmp, or relative", () => {
  const root = "/private/tmp/fixture/demo-fix-rail";
  assert.deepEqual(
    [
      ...editedPaths(
        [
          turn(`${root}/mods/rail.ts`, "/tmp/fixture/demo-fix-rail/mods/rail-order.ts"),
          turn("./mods/rail.test.ts", "/private/tmp/fixture/demo/README.md", "../outside.ts"),
        ],
        root,
      ),
    ].sort(),
    ["mods/rail-order.ts", "mods/rail.test.ts", "mods/rail.ts"],
  );
  assert.equal(editedPaths([turn()], root).size, 0);
});

test("a permission report names its tool and exact command", () => {
  assert.deepEqual(reportPermission(CLAUDE_PERMISSION), {
    tool: "Bash",
    command: "touch probe2.txt",
  });
  assert.deepEqual(reportPermission(OMP_PERMISSION), { tool: "bash", command: "touch probe2.txt" });
  assert.deepEqual(reportPermission("Allow tool: edit"), { tool: "edit", command: null });
  assert.equal(reportPermission("May I?"), null);
  assert.equal(reportPermission(null), null);
});

test("the queue is oldest first, and ones not seen yet go last in their order", () => {
  const items = ["t1", "t2", "t3", "t4"].map((address) => ({ address }));
  assert.deepEqual(
    oldestFirst(items, { t3: 10, t1: 30, t4: 20 }).map((item) => item.address),
    ["t3", "t4", "t1", "t2"],
  );
});

test("wait ages read now, minutes, hours and days", () => {
  assert.equal(ageLabel(59_000), "now");
  assert.equal(ageLabel(14 * 60_000), "14m");
  assert.equal(ageLabel(3 * 3_600_000), "3h");
  assert.equal(ageLabel(50 * 3_600_000), "2d");
  assert.equal(ageLabel(-5), "now");
});

test("the rail shows five tiles, then +N for the rest", () => {
  assert.deepEqual(railTiles(4), { tiles: 4, more: 0 });
  assert.deepEqual(railTiles(5), { tiles: 5, more: 0 });
  assert.deepEqual(railTiles(9), { tiles: 5, more: 4 });
});

test("the clear message counts decisions and working agents", () => {
  assert.equal(clearMessage(4, 3), "4 decided. 3 agents still working.");
  assert.equal(clearMessage(1, 1), "1 decided. 1 agent still working.");
  assert.equal(clearMessage(0, 0), "Nothing waits on you.");
});

test("a review sums its lines only when every file was counted", () => {
  assert.deepEqual(
    reviewSummary([
      { add: 70, del: 20, counted: true },
      { add: 4, del: 4, counted: true },
    ]),
    { files: "2 files", add: 74, del: 24 },
  );
  assert.deepEqual(reviewSummary([{ add: 0, del: 0, counted: false }]), {
    files: "1 file",
    add: null,
    del: null,
  });
});
