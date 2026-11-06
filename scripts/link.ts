import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appHome, outputRoot, packageRoot } from "./paths.ts";
import { prepareLayoutCopy, type LayoutCopy } from "./layout-copy.ts";

// Native layout writes must stay inside a profile; mod assets also require real files.
const OWNER_FILE = ".frantss-herdr";

export interface InstallResult {
  linked: number;
  backup: string | null;
}

const generated = (name: string) =>
  name.endsWith(".d.ts") || name === "jsconfig.json" || name.startsWith(".");

export function sameContents(source: string, target: string): boolean {
  if (lstatSync(source).isDirectory() !== lstatSync(target).isDirectory()) return false;
  if (!lstatSync(source).isDirectory()) return readFileSync(source).equals(readFileSync(target));
  const names = (path) =>
    readdirSync(path)
      .filter((name) => !generated(name))
      .sort();
  const left = names(source),
    right = names(target);
  return (
    JSON.stringify(left) === JSON.stringify(right) &&
    left.every((name) => sameContents(join(source, name), join(target, name)))
  );
}

export function ownsMod(packageRoot: string, target: string): boolean {
  const owner = join(target, OWNER_FILE);
  return (
    lstatSync(target, { throwIfNoEntry: false })?.isDirectory() === true &&
    existsSync(owner) &&
    resolve(readFileSync(owner, "utf8").trim()) === resolve(packageRoot)
  );
}

export function installMod(packageRoot: string, source: string, target: string) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(target, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isDirectory() || generated(entry.name)) continue;
    if (!existsSync(join(source, relative(target, path)))) rmSync(path);
  }
  cpSync(source, target, { recursive: true, filter: (path) => !generated(basename(path)) });
  writeFileSync(join(target, OWNER_FILE), resolve(packageRoot));
}

function installPackage(
  packageRoot: string,
  appHome: string,
  previousRoot: string | undefined,
  refresh: boolean,
): InstallResult {
  const installed = existsSync(join(appHome, "installed.json"))
    ? JSON.parse(readFileSync(join(appHome, "installed.json"), "utf8"))
    : {};
  const groups = ["layouts", "themes", "mods"];
  for (const group of groups) {
    const directory = join(appHome, group);
    const stat = lstatSync(directory, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
      throw new Error(`Refusing installation directory: ${directory}`);
  }
  const entries = groups.flatMap((group) =>
    readdirSync(join(packageRoot, group))
      .filter(
        (name) =>
          group === "mods" ||
          (name.endsWith(".json") && (group !== "layouts" || !name.endsWith(".state.json"))),
      )
      .map((name) => ({
        group,
        relative: join(group, name),
        source: join(packageRoot, group, name),
        target: join(appHome, group, name),
      })),
  );
  const pending: ((typeof entries)[number] & {
    layout?: LayoutCopy;
    retain?: boolean;
  })[] = [];
  for (const entry of entries) {
    const stat = lstatSync(entry.target, { throwIfNoEntry: false });
    if (refresh && !stat) continue;
    if (entry.group === "layouts") {
      const layout = prepareLayoutCopy(packageRoot, appHome, basename(entry.target), previousRoot);
      if (layout.content !== null || layout.baselineContent !== null)
        pending.push({ ...entry, layout });
      continue;
    }
    const copied = entry.group === "mods";
    const linked = stat?.isSymbolicLink()
      ? resolve(dirname(entry.target), readlinkSync(entry.target))
      : null;
    const ownedLink =
      linked === resolve(entry.source) ||
      (linked !== null && !!previousRoot && linked === resolve(previousRoot, entry.relative));
    const ownedMod = copied && !!stat && ownsMod(packageRoot, entry.target);
    // Build refreshes update installed package entries, not unrelated or uninstalled mods/themes.
    if (refresh && !(copied ? ownedMod || ownedLink : ownedLink)) continue;
    if (copied && installed[entry.relative.slice(5)])
      throw new Error(`Refusing to replace a shipped mod: ${entry.relative}`);
    if (stat?.isSymbolicLink()) {
      if (!ownedLink) throw new Error(`Already linked elsewhere: ${entry.target}`);
      if (!copied && linked === resolve(entry.source)) continue;
    } else if (stat) {
      if (ownedMod) {
        if (sameContents(entry.source, entry.target)) continue;
      } else if (!sameContents(entry.source, entry.target)) {
        throw new Error(`Different files at ${entry.target}. Reconcile them before linking.`);
      }
    }
    pending.push({ ...entry, retain: ownedMod });
  }
  if (!pending.length) return { linked: 0, backup: null };

  let backup: string | null = null;
  const changed: { target: string; original: string | null }[] = [];
  const replace = (
    target: string,
    relativePath: string,
    install: () => void,
    keepDirectory = false,
  ) => {
    mkdirSync(dirname(target), { recursive: true });
    let original: string | null = null;
    if (lstatSync(target, { throwIfNoEntry: false })) {
      if (!backup) {
        mkdirSync(join(appHome, "backups"), { recursive: true });
        backup = mkdtempSync(join(appHome, "backups", `frantss-herdr-${Date.now()}-`));
      }
      original = join(backup, relativePath);
      mkdirSync(dirname(original), { recursive: true });
      if (keepDirectory) cpSync(target, original, { recursive: true });
      else renameSync(target, original);
    }
    changed.push({ target, original });
    install();
  };
  try {
    for (const entry of pending) {
      if (entry.layout) {
        const { content, baselinePath, baselineContent } = entry.layout;
        if (content !== null)
          replace(entry.target, entry.relative, () => writeFileSync(entry.target, content));
        if (baselineContent !== null)
          replace(baselinePath, relative(appHome, baselinePath), () =>
            writeFileSync(baselinePath, baselineContent),
          );
      } else {
        replace(
          entry.target,
          entry.relative,
          () => {
            if (entry.group === "mods") installMod(packageRoot, entry.source, entry.target);
            else symlinkSync(resolve(entry.source), entry.target, "file");
          },
          entry.retain,
        );
      }
    }
  } catch (error) {
    for (const entry of changed.reverse()) {
      const stat = lstatSync(entry.target, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) unlinkSync(entry.target);
      else if (stat) rmSync(entry.target, { recursive: true });
      if (entry.original) renameSync(entry.original, entry.target);
    }
    throw error;
  }
  return { linked: pending.length, backup };
}

export function linkPackage(packageRoot: string, appHome: string, previousRoot?: string) {
  return installPackage(packageRoot, appHome, previousRoot, false);
}

export function refreshPackage(packageRoot: string, appHome: string, previousRoot?: string) {
  return installPackage(packageRoot, appHome, previousRoot, true);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const linkedModDirectories = readdirSync(join(outputRoot, "mods")).some(
      (name) =>
        lstatSync(join(appHome, "mods", name), { throwIfNoEntry: false })?.isSymbolicLink() &&
        lstatSync(join(outputRoot, "mods", name)).isDirectory(),
    );
    const result = linkPackage(outputRoot, appHome, packageRoot);
    console.log(`Installed ${result.linked} entries to ${appHome}.`);
    if (result.backup) {
      console.log(`Originals: ${result.backup}`);
      if (linkedModDirectories)
        console.log(
          "Restart Herdr once to load the replaced entries. Its core keeps terminals running.",
        );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
