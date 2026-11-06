import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { lastVisited, neighbour, shownTab, visit } from "./navigation.ts";
import type { Remembered } from "./store.ts";

// Visits in order, as the shell records them, all within one millisecond.
function visits(...steps: [string, string][]) {
  let remembered: Record<string, Remembered> = {};
  for (const [project, space] of steps)
    remembered = visit(remembered, project, space, 1) ?? remembered;
  return remembered;
}

test("a project grouped late returns to the worktree visited last, under whichever key", () => {
  const remembered = visits(["key-A", "A"], ["key-B", "B"], ["key-Q", "Q"]);
  assert.equal(
    lastVisited(["key-A", "key-B"], remembered, () => true),
    "B",
  );
});

test("returning to a worktree makes it the newest visit again", () => {
  const remembered = visits(["key-A", "A"], ["key-B", "B"], ["key-A", "A"], ["key-Q", "Q"]);
  assert.equal(
    lastVisited(["key-A", "key-B"], remembered, () => true),
    "A",
  );
});

test("a closed last worktree falls back to the newest one still open in the project", () => {
  const remembered = visits(["key-A", "A"], ["key-B", "B"], ["key-Q", "Q"]);
  assert.equal(
    lastVisited(["key-A", "key-B"], remembered, (id) => id !== "B"),
    "A",
  );
  assert.equal(
    lastVisited(["key-A", "key-B"], remembered, (id) => id === "Q"),
    null,
  );
});

test("staying on the newest visit records nothing", () => {
  const remembered = visits(["key-A", "A"]);
  assert.equal(visit(remembered, "key-A", "A", 2), null);
  assert.notEqual(visit(remembered, "key-A", "A2", 2), null);
  assert.notEqual(visit(remembered, "key-B", "A", 2), null);
});

test("entries stored before visit times were kept are older than any new visit", () => {
  const legacy = { "key-A": { space: "A", at: 0 }, "key-B": { space: "B", at: 0 } };
  assert.equal(
    lastVisited(["key-A", "key-B"], legacy, () => true),
    "A",
  );
  const next = visit(legacy, "key-B", "B", 5);
  assert.equal(
    lastVisited(["key-A", "key-B"], next, () => true),
    "B",
  );
});

test("staying on a worktree stored before visit times records it once, whatever the key order", () => {
  // Stored in another order than the merged project's keys: key-B reads as the newest legacy entry.
  const legacy = { "key-B": { space: "B", at: 0 }, "key-A": { space: "A", at: 0 } };
  const seen = visit(legacy, "key-B", "B", 5);
  assert.notEqual(seen, null);
  assert.equal(
    lastVisited(["key-A", "key-B"], seen, () => true),
    "B",
  );
  assert.equal(visit(seen, "key-B", "B", 6), null);
});

test("a remembered tab shows while its agent or terminal lives", () => {
  assert.deepEqual(shownTab({ kind: "agent", id: "t2" }, null, ["t1", "t2"], ["t9"]), {
    kind: "agent",
    id: "t2",
  });
  assert.deepEqual(shownTab({ kind: "terminal", id: "t9" }, "t2", ["t1", "t2"], ["t9"]), {
    kind: "terminal",
    id: "t9",
  });
  assert.deepEqual(shownTab({ kind: "new" }, null, [], []), { kind: "new" });
});

test("an ended terminal returns to the agent it was opened from, else the first agent", () => {
  assert.deepEqual(shownTab({ kind: "terminal", id: "t9" }, "t2", ["t1", "t2"], []), {
    kind: "agent",
    id: "t2",
  });
  assert.deepEqual(shownTab({ kind: "terminal", id: "t9" }, "t5", ["t1", "t2"], []), {
    kind: "agent",
    id: "t1",
  });
});

test("an ended agent falls back to the worktree's first agent, not an older terminal's origin", () => {
  assert.deepEqual(shownTab({ kind: "agent", id: "t3" }, "t2", ["t1", "t2"], []), {
    kind: "agent",
    id: "t1",
  });
});

test("a worktree without agents shows no tab, whatever was remembered", () => {
  assert.equal(shownTab({ kind: "agent", id: "t1" }, "t1", [], ["t9"]), null);
  assert.equal(shownTab(null, null, [], []), null);
});

test("an address on another machine is not the same terminal as a local one", () => {
  assert.deepEqual(shownTab({ kind: "agent", id: "t1" }, null, ["vps/t1", "t4"], []), {
    kind: "agent",
    id: "vps/t1",
  });
  assert.equal(shownTab({ kind: "terminal", id: "vps/t9" }, null, [], ["t9"]), null);
});

test("a closed worktree hands over to the next open one in its project, else the nearest before", () => {
  const all = ["a", "b", "c", "d"];
  assert.equal(
    neighbour(all, "b", (id) => id !== "b"),
    "c",
  );
  assert.equal(
    neighbour(all, "b", (id) => id === "a" || id === "d"),
    "d",
  );
  assert.equal(
    neighbour(all, "d", (id) => id !== "d"),
    "c",
  );
  assert.equal(
    neighbour(all, "c", (id) => id === "a"),
    "a",
  );
});

test("no hand-over when nothing in the project is open or the worktree wasn't in it", () => {
  assert.equal(
    neighbour(["a", "b"], "a", () => false),
    null,
  );
  assert.equal(
    neighbour(["a", "b"], "z", () => true),
    null,
  );
});
