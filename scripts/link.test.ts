import { test } from "vite-plus/test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readlinkSync,
  existsSync,
  lstatSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkPackage } from "./link.ts";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "frantss-herdr-link-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "package"),
    home = join(root, "home");
  for (const dir of [source, home]) {
    mkdirSync(join(dir, "layouts"), { recursive: true });
    mkdirSync(join(dir, "mods", "personal"), { recursive: true });
    mkdirSync(join(dir, "themes"), { recursive: true });
    writeFileSync(join(dir, "layouts", "personal.json"), '{"type":"row"}');
    writeFileSync(join(dir, "mods", "personal", "main.js"), "export default class Personal {}");
    writeFileSync(join(dir, "themes", "personal.json"), "{}");
  }
  return { source, home };
}

test("installs independent writable layouts, copies mods, and leaves session state alone", (t) => {
  const { source, home } = fixture(t);
  writeFileSync(join(home, "shared.json"), '{"layout":"personal"}');
  writeFileSync(join(home, "mods/personal/gpui-kit.d.ts"), "generated");
  mkdirSync(join(source, "mods/personal/icons"));
  writeFileSync(join(source, "mods/personal/icons/app.png"), "png");
  mkdirSync(join(home, "mods/personal/icons"));
  writeFileSync(join(home, "mods/personal/icons/app.png"), "png");
  const result = linkPackage(source, home);
  assert.equal(result.linked, 3);
  assert.ok(!lstatSync(join(home, "mods/personal")).isSymbolicLink());
  assert.ok(!lstatSync(join(home, "mods/personal/icons/app.png")).isSymbolicLink());
  assert.ok(lstatSync(join(home, "layouts/personal.json")).isFile());
  assert.equal(
    readlinkSync(join(home, "themes/personal.json")),
    join(source, "themes/personal.json"),
  );
  const secondHome = join(home, "..", "second-home");
  linkPackage(source, secondHome);
  const nativeLook = '{"type":"row","colors":{"accent":"#123456"},"font_size":17}';
  writeFileSync(join(home, "layouts/personal.json"), nativeLook);
  assert.equal(readFileSync(join(source, "layouts/personal.json"), "utf8"), '{"type":"row"}');
  assert.equal(readFileSync(join(secondHome, "layouts/personal.json"), "utf8"), '{"type":"row"}');
  linkPackage(source, home);
  assert.equal(readFileSync(join(home, "layouts/personal.json"), "utf8"), nativeLook);
  writeFileSync(join(home, "mods/personal/gpui-kit.d.ts"), "native declarations");
  writeFileSync(join(source, "mods/personal/main.js"), "changed");
  rmSync(join(source, "mods/personal/icons/app.png"));
  assert.equal(linkPackage(source, home).linked, 1);
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "changed");
  assert.equal(existsSync(join(home, "mods/personal/icons/app.png")), false);
  assert.equal(
    readFileSync(join(home, "mods/personal/gpui-kit.d.ts"), "utf8"),
    "native declarations",
  );
  assert.equal(
    readFileSync(join(result.backup, "mods/personal/main.js"), "utf8"),
    "export default class Personal {}",
  );
  assert.equal(readFileSync(join(home, "shared.json"), "utf8"), '{"layout":"personal"}');
  assert.deepEqual(linkPackage(source, home), { linked: 0, backup: null });
});

test("a changed destination aborts before replacing any files", (t) => {
  const { source, home } = fixture(t);
  writeFileSync(join(home, "themes/personal.json"), '{"changed":true}');
  assert.throws(() => linkPackage(source, home), /Different files/);
  assert.equal(readFileSync(join(home, "layouts/personal.json"), "utf8"), '{"type":"row"}');
  assert.equal(existsSync(join(home, "backups")), false);
});

test("refuses shipped mods", (t) => {
  const { source, home } = fixture(t);
  writeFileSync(join(home, "installed.json"), '{"personal":{}}');
  assert.throws(() => linkPackage(source, home), /shipped mod/);
  assert.equal(existsSync(join(home, "backups")), false);
});

test("refuses a link owned by another package", (t) => {
  const { source, home } = fixture(t);
  rmSync(join(home, "layouts/personal.json"));
  symlinkSync(join(source, "themes/personal.json"), join(home, "layouts/personal.json"));
  assert.throws(() => linkPackage(source, home), /Already linked elsewhere/);
  assert.equal(existsSync(join(home, "backups")), false);
});

test("installs into missing layout, mod and theme directories", (t) => {
  const { source, home } = fixture(t);
  rmSync(home, { recursive: true });
  assert.deepEqual(linkPackage(source, home), { linked: 3, backup: null });
  assert.equal(readFileSync(join(home, "themes/personal.json"), "utf8"), "{}");
});

test("migrates links from this checkout's source to its build output", (t) => {
  const { source, home } = fixture(t);
  const output = join(source, "dist");
  for (const group of ["layouts", "mods", "themes"]) {
    const name = group === "mods" ? "personal" : "personal.json";
    const live = join(home, group, name);
    rmSync(live, { recursive: true });
    symlinkSync(join(source, group, name), live);
    mkdirSync(join(output, group), { recursive: true });
    if (group === "mods") {
      mkdirSync(join(output, group, name));
      writeFileSync(join(output, group, name, "main.js"), "compiled");
    } else writeFileSync(join(output, group, name), "{}");
  }
  assert.throws(() => linkPackage(output, home), /Already linked elsewhere/);
  const result = linkPackage(output, home, source);
  assert.equal(result.linked, 3);
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "compiled");
  assert.equal(readlinkSync(join(result.backup, "mods/personal")), join(source, "mods/personal"));
  assert.deepEqual(linkPackage(output, home, source), { linked: 0, backup: null });
});

test("replaces a mod linked to the build output with a copy", (t) => {
  const { source, home } = fixture(t);
  rmSync(join(home, "mods/personal"), { recursive: true });
  symlinkSync(join(source, "mods/personal"), join(home, "mods/personal"));
  const result = linkPackage(source, home);
  assert.equal(result.linked, 3);
  assert.ok(!lstatSync(join(home, "mods/personal")).isSymbolicLink());
  assert.equal(readlinkSync(join(result.backup, "mods/personal")), join(source, "mods/personal"));
});

test("template refresh updates structure and defaults but preserves actual personal root-look deltas", (t) => {
  const { source, home } = fixture(t);
  const template = {
    type: "row",
    children: [{ id: "old-view" }],
    theme: { light: "old-light", dark: "old-dark" },
    colors: { accent: "#111111", foreground: "#eeeeee", removed: "#999999" },
    font: "Template Mono",
    font_size: 12,
    ui_font: "Old UI",
    terminal_padding: [8, 8],
    terminal_opacity: 1,
    paneFrame: { width: 1, color: "border" },
  };
  writeFileSync(join(source, "layouts/personal.json"), JSON.stringify(template));
  rmSync(join(home, "layouts/personal.json"));
  linkPackage(source, home);
  const personal = {
    ...template,
    children: [{ id: "native-tree" }],
    theme: { light: "personal-light", dark: "old-dark" },
    colors: { accent: "#abcdef", foreground: "#eeeeee", personal: "#123456" },
    font: "Personal Mono",
    terminal_padding: [2, 4],
    terminal_opacity: 0,
    paneFrame: { width: 1, color: "#fedcba" },
  };
  const nativeText = JSON.stringify(personal);
  writeFileSync(join(home, "layouts/personal.json"), nativeText);
  linkPackage(source, home);
  assert.equal(readFileSync(join(home, "layouts/personal.json"), "utf8"), nativeText);

  const next = {
    ...template,
    type: "column",
    children: [{ id: "new-view" }],
    theme: { light: "new-light", dark: "new-dark" },
    colors: { accent: "#222222", foreground: "#dddddd", removed: "#888888", selected: "#333333" },
    font: "New Template Mono",
    font_size: 15,
    ui_font: "New UI",
    terminal_padding: [16, 12],
    paneFrame: { width: 2, color: "new-border" },
  };
  writeFileSync(join(source, "layouts/personal.json"), JSON.stringify(next));
  const result = linkPackage(source, home);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8")), {
    ...next,
    theme: { light: "personal-light", dark: "new-dark" },
    colors: { accent: "#abcdef", foreground: "#dddddd", selected: "#333333", personal: "#123456" },
    font: "Personal Mono",
    terminal_padding: [2, 4],
    terminal_opacity: 0,
    paneFrame: { width: 2, color: "#fedcba" },
  });
  assert.equal(readFileSync(join(result.backup, "layouts/personal.json"), "utf8"), nativeText);

  // Returning a personal value to the current default allows later defaults to advance.
  const reverted = JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8"));
  reverted.font = next.font;
  writeFileSync(join(home, "layouts/personal.json"), JSON.stringify(reverted));
  writeFileSync(
    join(source, "layouts/personal.json"),
    JSON.stringify({ ...next, font: "Third Mono" }),
  );
  linkPackage(source, home);
  assert.equal(
    JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8")).font,
    "Third Mono",
  );
});

test("migrates only known legacy layout links and retains their actual look without inventing a baseline", (t) => {
  const { source, home } = fixture(t);
  const output = join(source, "dist");
  for (const group of ["layouts", "mods", "themes"])
    mkdirSync(join(output, group), { recursive: true });
  writeFileSync(join(source, "layouts/personal.json"), '{"type":"row","font":"Legacy Personal"}');
  writeFileSync(
    join(output, "layouts/personal.json"),
    '{"type":"column","font":"New Default","font_size":15}',
  );
  rmSync(join(home, "layouts/personal.json"));
  symlinkSync(join(source, "layouts/personal.json"), join(home, "layouts/personal.json"));
  const result = linkPackage(output, home, source);
  assert.ok(lstatSync(join(home, "layouts/personal.json")).isFile());
  assert.deepEqual(JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8")), {
    type: "column",
    font: "Legacy Personal",
    font_size: 15,
  });
  assert.equal(
    readlinkSync(join(result.backup, "layouts/personal.json")),
    join(source, "layouts/personal.json"),
  );
  writeFileSync(join(home, "layouts/personal.json"), '{"font":"Changed Natively"}');
  assert.equal(
    readFileSync(join(source, "layouts/personal.json"), "utf8"),
    '{"type":"row","font":"Legacy Personal"}',
  );
  assert.equal(
    readFileSync(join(output, "layouts/personal.json"), "utf8"),
    '{"type":"column","font":"New Default","font_size":15}',
  );
});

test("foreign regular layouts and foreign ownership metadata abort before changing owned entries", (t) => {
  const { source, home } = fixture(t);
  writeFileSync(join(home, "layouts/personal.json"), '{"font":"Unmanaged Personal"}');
  assert.throws(() => linkPackage(source, home), /Different files/);
  assert.equal(
    readFileSync(join(home, "mods/personal/main.js"), "utf8"),
    "export default class Personal {}",
  );
  assert.equal(existsSync(join(home, "backups")), false);

  writeFileSync(join(home, "layouts/personal.json"), '{"type":"row"}');
  linkPackage(source, home);
  const baseline = join(home, ".frantss-herdr-layouts/personal.json");
  const foreign = JSON.parse(readFileSync(baseline, "utf8"));
  foreign.owner = join(source, "..", "another-package");
  writeFileSync(baseline, JSON.stringify(foreign));
  writeFileSync(join(source, "mods/personal/main.js"), "new mod");
  assert.throws(() => linkPackage(source, home), /foreign or invalid layout ownership/);
  assert.equal(
    readFileSync(join(home, "mods/personal/main.js"), "utf8"),
    "export default class Personal {}",
  );
  assert.equal(JSON.parse(readFileSync(baseline, "utf8")).owner, foreign.owner);
});

test("a failed mod install restores changed layouts and their prior baseline for a safe retry", (t) => {
  const { source, home } = fixture(t);
  linkPackage(source, home);
  const nativeText = '{"type":"row","font_size":18}';
  writeFileSync(join(home, "layouts/personal.json"), nativeText);
  const baseline = join(home, ".frantss-herdr-layouts/personal.json");
  const oldBaseline = readFileSync(baseline, "utf8");
  writeFileSync(join(source, "layouts/personal.json"), '{"type":"column","font_size":13}');
  rmSync(join(source, "mods/personal"), { recursive: true });
  writeFileSync(join(source, "mods/personal"), "invalid compiled mod directory");
  assert.throws(() => linkPackage(source, home));
  assert.equal(readFileSync(join(home, "layouts/personal.json"), "utf8"), nativeText);
  assert.equal(readFileSync(baseline, "utf8"), oldBaseline);
  assert.equal(
    readFileSync(join(home, "mods/personal/main.js"), "utf8"),
    "export default class Personal {}",
  );

  rmSync(join(source, "mods/personal"));
  mkdirSync(join(source, "mods/personal"));
  writeFileSync(join(source, "mods/personal/main.js"), "valid retry");
  linkPackage(source, home);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "layouts/personal.json"), "utf8")), {
    type: "column",
    font_size: 18,
  });
  assert.equal(readFileSync(join(home, "mods/personal/main.js"), "utf8"), "valid retry");
});

test("does not install state files or change unrelated profile entries", (t) => {
  const { source, home } = fixture(t);
  writeFileSync(join(source, "layouts/personal.state.json"), '{"from":"build"}');
  const untouched = {
    "shared.json": '{"terminal":"t42"}',
    "layouts/personal.state": '{"panes":["t42"]}',
    "layouts/personal.state.json": '{"native":true}',
    "layouts/unrelated.json": '{"font":"Unrelated"}',
    "themes/unrelated.json": '{"colors":{"accent":"unrelated"}}',
  };
  for (const [name, text] of Object.entries(untouched)) writeFileSync(join(home, name), text);
  linkPackage(source, home);
  for (const [name, text] of Object.entries(untouched))
    assert.equal(readFileSync(join(home, name), "utf8"), text);
  assert.equal(existsSync(join(home, ".frantss-herdr-layouts/personal.state.json")), false);
});

test("ownership metadata links cannot redirect layout baseline writes", (t) => {
  const { source, home } = fixture(t);
  linkPackage(source, home);
  const baseline = join(home, ".frantss-herdr-layouts/personal.json");
  rmSync(baseline);
  symlinkSync(join(source, "layouts/personal.json"), baseline);
  assert.throws(() => linkPackage(source, home), /Refusing layout ownership file/);
  assert.equal(readFileSync(join(source, "layouts/personal.json"), "utf8"), '{"type":"row"}');
  assert.equal(readFileSync(join(home, "layouts/personal.json"), "utf8"), '{"type":"row"}');
});

test("same-target legacy migration keeps observed Look until a pristine template establishes the baseline", (t) => {
  const { source, home } = fixture(t);
  const deletedHome = join(home, "..", "deleted-home");
  const sourcePath = join(source, "layouts/personal.json");
  const path = (profile: string) => join(profile, "layouts/personal.json");
  const read = (profile: string) => JSON.parse(readFileSync(path(profile), "utf8"));
  const legacy = {
    type: "row",
    children: [{ id: "legacy" }],
    colors: { accent: "#aabbcc", selected: "#112233" },
    font: "Personal Mono",
    font_size: 17,
    theme: { light: "personal-light" },
  };
  const legacyText = JSON.stringify(legacy);
  writeFileSync(sourcePath, legacyText);
  rmSync(path(home));
  mkdirSync(join(deletedHome, "layouts"), { recursive: true });
  for (const profile of [home, deletedHome]) {
    symlinkSync(sourcePath, path(profile));
    linkPackage(source, profile);
    assert.deepEqual(read(profile), legacy);
    const migratedText = readFileSync(path(profile), "utf8");
    linkPackage(source, profile);
    assert.equal(readFileSync(path(profile), "utf8"), migratedText);
  }
  const deleted = read(deletedHome);
  delete deleted.font;
  delete deleted.colors.selected;
  const deletedText = JSON.stringify(deleted);
  writeFileSync(path(deletedHome), deletedText);
  linkPackage(source, deletedHome);
  assert.equal(readFileSync(path(deletedHome), "utf8"), deletedText);

  const pristine = {
    type: "column",
    children: [{ id: "new-structure" }],
    colors: { accent: "#000000", selected: "#333333", foreground: "#eeeeee" },
    font: "Default Mono",
    font_size: 13,
    theme: { light: "template-light", dark: "new-dark" },
    ui_font: "New UI",
  };
  writeFileSync(sourcePath, JSON.stringify(pristine));
  for (const profile of [home, deletedHome]) linkPackage(source, profile);
  assert.deepEqual(read(home), {
    ...pristine,
    colors: { accent: "#aabbcc", selected: "#112233", foreground: "#eeeeee" },
    font: "Personal Mono",
    font_size: 17,
    theme: { light: "personal-light", dark: "new-dark" },
  });
  const withoutFont: Record<string, unknown> = { ...pristine };
  delete withoutFont.font;
  assert.deepEqual(read(deletedHome), {
    ...withoutFont,
    colors: { accent: "#aabbcc", foreground: "#eeeeee" },
    font_size: 17,
    theme: { light: "personal-light", dark: "new-dark" },
  });

  // Once a genuine new template was observed, returning to its default removes the override.
  const reset = read(home);
  reset.font = pristine.font;
  reset.colors.accent = pristine.colors.accent;
  writeFileSync(path(home), JSON.stringify(reset));
  writeFileSync(
    sourcePath,
    JSON.stringify({
      ...pristine,
      font: "Next Default",
      colors: { ...pristine.colors, accent: "#666666", foreground: "#dddddd" },
      theme: { ...pristine.theme, dark: "next-dark" },
      ui_font: "Next UI",
    }),
  );
  for (const profile of [home, deletedHome]) linkPackage(source, profile);
  assert.equal(read(home).font, "Next Default");
  assert.equal(read(home).colors.accent, "#666666");
  assert.equal(read(home).colors.foreground, "#dddddd");
  assert.equal(read(home).theme.dark, "next-dark");
  assert.equal(read(home).ui_font, "Next UI");
  assert.equal(Object.hasOwn(read(deletedHome), "font"), false);
  assert.equal(Object.hasOwn(read(deletedHome).colors, "selected"), false);
});
