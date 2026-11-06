import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  lstatSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installMod } from "./link.ts";
import { forwardChange, refreshInstall } from "./watch.ts";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "frantss-herdr-watch-"));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "repo"),
    home = join(dir, "home");
  for (const base of [root, home]) {
    mkdirSync(join(base, "mods"), { recursive: true });
    mkdirSync(join(base, "layouts"), { recursive: true });
    mkdirSync(join(base, "themes"), { recursive: true });
  }
  mkdirSync(join(root, "mods/personal"));
  writeFileSync(join(root, "mods/personal/main.js"), "first");
  writeFileSync(join(root, "layouts/personal.json"), "{}");
  installMod(root, join(root, "mods/personal"), join(home, "mods/personal"));
  symlinkSync(join(root, "layouts/personal.json"), join(home, "layouts/personal.json"));
  return { root, home };
}

test("refresh converts legacy layout links and installs changed owned mods", (t) => {
  const { root, home } = fixture(t);
  writeFileSync(join(root, "mods/personal/main.js"), "uses layout.set");
  refreshInstall(root, home);
  assert.ok(lstatSync(join(home, "layouts/personal.json")).isFile());
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "uses layout.set");
  writeFileSync(join(home, "layouts/personal.json"), '{"font_size":19}');
  refreshInstall(root, home);
  assert.equal(readFileSync(join(home, "layouts/personal.json"), "utf8"), '{"font_size":19}');
  assert.equal(readFileSync(join(root, "layouts/personal.json"), "utf8"), "{}");
});

test("theme forwarding ignores application data and never follows foreign links", (t) => {
  const { root, home } = fixture(t);
  writeFileSync(join(home, "shared.json"), '{"personal":"state"}');
  writeFileSync(join(root, "themes/personal.json"), '{"colors":{"accent":"first"}}');
  symlinkSync(join(root, "themes/personal.json"), join(home, "themes/personal.json"));
  writeFileSync(join(root, "themes/personal.json"), '{"colors":{"accent":"second"}}');
  assert.equal(forwardChange(root, home, "themes/personal.json"), true);
  assert.equal(
    readFileSync(join(home, "themes/personal.json"), "utf8"),
    '{"colors":{"accent":"second"}}',
  );
  for (const filename of ["shared.json", "mods/personal/main.js", "layouts/personal.json"])
    assert.equal(forwardChange(root, home, filename), false);
  rmSync(join(home, "themes/personal.json"));
  writeFileSync(join(root, "foreign.json"), '{"foreign":true}');
  symlinkSync(join(root, "foreign.json"), join(home, "themes/personal.json"));
  assert.equal(forwardChange(root, home, "themes/personal.json"), false);
  assert.equal(readFileSync(join(home, "themes/personal.json"), "utf8"), '{"foreign":true}');
  assert.equal(readFileSync(join(home, "shared.json"), "utf8"), '{"personal":"state"}');
});

test("successful build copies changed owned mods and skips foreign ones", (t) => {
  const { root, home } = fixture(t);
  refreshInstall(root, home);
  writeFileSync(join(root, "mods/personal/main.js"), "second");
  mkdirSync(join(root, "mods/foreign"));
  mkdirSync(join(home, "mods/foreign"));
  writeFileSync(join(root, "mods/foreign/main.js"), "ours");
  writeFileSync(join(home, "mods/foreign/main.js"), "theirs");
  refreshInstall(root, home);
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "second");
  assert.equal(readFileSync(join(home, "mods/foreign/main.js"), "utf8"), "theirs");
});

test("a foreign layout aborts refresh before a changed mod can activate", (t) => {
  const { root, home } = fixture(t);
  writeFileSync(join(root, "mods/personal/main.js"), "must not activate");
  rmSync(join(home, "layouts/personal.json"));
  const foreign = join(root, "foreign.json");
  writeFileSync(foreign, '{"font":"Foreign"}');
  symlinkSync(foreign, join(home, "layouts/personal.json"));
  assert.throws(() => refreshInstall(root, home), /Already linked elsewhere/);
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "first");
  assert.equal(readFileSync(foreign, "utf8"), '{"font":"Foreign"}');
  assert.ok(lstatSync(join(home, "layouts/personal.json")).isSymbolicLink());
});

test("refresh honors shipped-mod protection before migrating any layout", (t) => {
  const { root, home } = fixture(t);
  writeFileSync(join(home, "installed.json"), '{"personal":{}}');
  writeFileSync(join(root, "mods/personal/main.js"), "must not activate");
  assert.throws(() => refreshInstall(root, home), /shipped mod/);
  assert.ok(lstatSync(join(home, "layouts/personal.json")).isSymbolicLink());
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "first");
  assert.equal(readFileSync(join(home, "installed.json"), "utf8"), '{"personal":{}}');
});

test("refresh preserves native look and session files while advancing structure and untouched defaults", (t) => {
  const { root, home } = fixture(t);
  refreshInstall(root, home);
  const state = {
    "shared.json": '{"terminal":"t42"}',
    "layouts/personal.state": '{"panes":["t42"]}',
    "layouts/personal.state.json": '{"cursor":7}',
  };
  for (const [name, text] of Object.entries(state)) writeFileSync(join(home, name), text);
  writeFileSync(
    join(home, "layouts/personal.json"),
    '{"colors":{"accent":"personal"},"font_size":19}',
  );
  writeFileSync(
    join(root, "layouts/personal.json"),
    '{"type":"column","children":[{"id":"new"}],"colors":{"accent":"default","selected":"new"},"font_size":13,"ui_font":"New UI"}',
  );
  writeFileSync(join(root, "mods/personal/main.js"), "updated");
  refreshInstall(root, home);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8")), {
    type: "column",
    children: [{ id: "new" }],
    colors: { accent: "personal", selected: "new" },
    font_size: 19,
    ui_font: "New UI",
  });
  for (const [name, text] of Object.entries(state))
    assert.equal(readFileSync(join(home, name), "utf8"), text);
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "updated");
});

test("source-to-output watch migration requires the explicit previous package root", (t) => {
  const { root, home } = fixture(t);
  const output = join(root, "dist");
  for (const group of ["layouts", "mods", "themes"])
    mkdirSync(join(output, group), { recursive: true });
  writeFileSync(join(output, "layouts/personal.json"), '{"type":"column"}');
  assert.throws(() => refreshInstall(output, home), /Already linked elsewhere/);
  refreshInstall(output, home, root);
  assert.ok(lstatSync(join(home, "layouts/personal.json")).isFile());
  assert.deepEqual(JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8")), {
    type: "column",
  });
});
