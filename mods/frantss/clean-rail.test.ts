import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import { cleanAgentSections, mergeCleanCatalog } from "./clean-rail.ts";

const agent = (address: string, status: string, pinned = false, space = "s") =>
  ({ address, status, pinned, space }) as any;
const place = (folder: string, machine: string | null = null) => JSON.stringify([machine, folder]);
const workspace = (key: string, machine: string | null, places: string[], other = {}) => ({
  key,
  machine,
  folder: JSON.parse(places[0])[1],
  repo: null as string | null,
  name: "w",
  places,
  spaceIds: [] as string[],
  saved: false,
  ...other,
});

test("Attention lists pinned, then blocked, then done once each, and counts only blocked and done", () => {
  const list = [
    agent("idle", "idle"),
    agent("done", "done"),
    agent("pinned-working", "working", true),
    agent("blocked", "blocked"),
    agent("pinned-blocked", "blocked", true),
    agent("working", "working"),
    agent("hidden-blocked", "blocked", false, "hidden"),
  ];
  const sections = cleanAgentSections(list, (a) => a.space !== "hidden");
  assert.deepEqual(
    sections.attention.map((a) => a.address),
    ["pinned-working", "pinned-blocked", "blocked", "done"],
  );
  assert.equal(sections.waiting, 3);
  assert.deepEqual(
    sections.working.map((a) => a.address),
    ["working"],
  );
  assert.deepEqual(
    sections.idle.map((a) => a.address),
    ["idle"],
  );
});

test("a saved workspace joins its open group by place on its own machine only", () => {
  const repo = JSON.stringify([null, "/dev/api/.git"]);
  const local = workspace(repo, null, [place("/dev/api")], {
    repo: "/dev/api/.git",
    spaceIds: ["a"],
  });
  const remote = workspace(place("/dev/api", "box"), "box", [place("/dev/api", "box")], {
    spaceIds: ["b"],
  });
  const saved = workspace(place("/dev/api"), null, [place("/dev/api")], { saved: true });
  const merged = mergeCleanCatalog([local, remote], [saved]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].key, repo);
  assert.equal(merged[0].saved, true);
  assert.equal(merged[1].saved, false);
});

test("a saved repository key replaces a group's place key while its lookup is pending", () => {
  const pending = workspace(place("/dev/api/feature"), null, [place("/dev/api/feature")], {
    spaceIds: ["a"],
  });
  const saved = workspace(
    JSON.stringify([null, "/dev/api/.git"]),
    null,
    [place("/dev/api"), place("/dev/api/feature")],
    { repo: "/dev/api/.git", saved: true, name: "api" },
  );
  const [entry, ...rest] = mergeCleanCatalog([pending], [saved]);
  assert.equal(rest.length, 0);
  assert.equal(entry.key, saved.key);
  assert.equal(entry.name, "api");
  assert.deepEqual(entry.spaceIds, ["a"]);
  assert.deepEqual(entry.places, [place("/dev/api/feature"), place("/dev/api")]);
});
