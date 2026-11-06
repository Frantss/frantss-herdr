import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface LayoutCopy {
  content: string | null;
  baselinePath: string;
  baselineContent: string | null;
}
type Layout = Record<string, unknown>;
const LOOK_KEYS = [
  "theme",
  "colors",
  "font",
  "font_size",
  "ui_font",
  "terminal_padding",
  "terminal_opacity",
  "paneFrame",
];

const record = (value: unknown): value is Layout =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const look = (layout: Layout): Layout =>
  Object.fromEntries(
    LOOK_KEYS.filter((key) => Object.hasOwn(layout, key)).map((key) => [key, layout[key]]),
  );

function readLayout(path: string): { text: string; value: Layout } {
  const text = readFileSync(path, "utf8");
  const value: unknown = JSON.parse(text);
  if (!record(value)) throw new Error(`Invalid layout object at ${path}`);
  return { text, value };
}

// Only differences from the prior template are personal. Arrays are indivisible look values.
function preserveLook(before: Layout, current: Layout, next: Layout): Layout {
  const merged = Object.assign(Object.create(null) as Layout, next);
  for (const key of new Set([...Object.keys(before), ...Object.keys(current)])) {
    const had = Object.hasOwn(before, key),
      has = Object.hasOwn(current, key);
    if (had === has && isDeepStrictEqual(before[key], current[key])) continue;
    if (!has) delete merged[key];
    else if (
      record(current[key]) &&
      (!had || record(before[key])) &&
      (!Object.hasOwn(next, key) || record(next[key]))
    ) {
      merged[key] = preserveLook(
        had ? (before[key] as Layout) : {},
        current[key],
        (next[key] as Layout) ?? {},
      );
    } else merged[key] = current[key];
  }
  return merged;
}

function retainLegacyLook(next: Layout, observed: Layout): Layout {
  const merged = Object.assign(Object.create(null) as Layout, next);
  for (const [key, value] of Object.entries(observed))
    merged[key] = record(value) && record(next[key]) ? retainLegacyLook(next[key], value) : value;
  return merged;
}

export function prepareLayoutCopy(
  root: string,
  home: string,
  name: string,
  previousRoot?: string,
): LayoutCopy {
  const source = join(root, "layouts", name),
    target = join(home, "layouts", name),
    baselineDir = join(home, ".frantss-herdr-layouts"),
    baselinePath = join(baselineDir, name);
  const directory = lstatSync(baselineDir, { throwIfNoEntry: false });
  if (directory && (!directory.isDirectory() || directory.isSymbolicLink()))
    throw new Error(`Refusing layout ownership directory: ${baselineDir}`);
  const metadata = lstatSync(baselinePath, { throwIfNoEntry: false });
  if (metadata && !metadata.isFile())
    throw new Error(`Refusing layout ownership file: ${baselinePath}`);
  const prior = metadata ? readLayout(baselinePath) : null;
  const baseline = prior?.value;
  if (
    baseline &&
    (typeof baseline.owner !== "string" ||
      ![resolve(root), ...(previousRoot ? [resolve(previousRoot)] : [])].includes(baseline.owner) ||
      typeof baseline.template !== "string" ||
      !/^[a-f0-9]{64}$/.test(baseline.template) ||
      !record(baseline.look) ||
      (Object.hasOwn(baseline, "legacyLook") && !record(baseline.legacyLook)))
  )
    throw new Error(`Refusing foreign or invalid layout ownership: ${baselinePath}`);

  const stat = lstatSync(target, { throwIfNoEntry: false });
  const linked = stat?.isSymbolicLink() ?? false;
  let incomingLink = false;
  if (linked) {
    const destination = resolve(dirname(target), readlinkSync(target));
    incomingLink = destination === resolve(source);
    if (!incomingLink && (!previousRoot || destination !== resolve(previousRoot, "layouts", name)))
      throw new Error(`Already linked elsewhere: ${target}`);
  } else if (stat && !stat.isFile())
    throw new Error(`Different files at ${target}. Reconcile them before linking.`);

  const template = readLayout(source);
  const current = stat && existsSync(target) ? readLayout(target) : null;
  if (stat && !linked && !baseline && current?.text !== template.text)
    throw new Error(`Different files at ${target}. Reconcile them before linking.`);

  const fingerprint = createHash("sha256").update(JSON.stringify(template.value)).digest("hex");
  const templateLook = look(template.value);
  const changedTemplate = baseline != null && baseline.template !== fingerprint;
  // A link into the incoming artifact can already have written personal Look into that artifact.
  const legacyLook = record(baseline?.legacyLook)
    ? look(baseline.legacyLook)
    : incomingLink && current
      ? look(current.value)
      : null;
  const baselineContent =
    JSON.stringify(
      {
        owner: resolve(root),
        template: fingerprint,
        look: templateLook,
        ...(legacyLook && (linked || !changedTemplate) ? { legacyLook } : {}),
      },
      null,
      2,
    ) + "\n";
  let content: string | null = null;
  if (!stat || linked || !baseline || baseline.template !== fingerprint) {
    const next = { ...template.value };
    if (current && (baseline || linked)) {
      let nextLook = templateLook;
      if (linked) nextLook = retainLegacyLook(nextLook, look(current.value));
      else if (legacyLook) nextLook = retainLegacyLook(nextLook, legacyLook);
      const preserved = baseline
        ? preserveLook(baseline.look as Layout, look(current.value), nextLook)
        : nextLook;
      for (const key of LOOK_KEYS) delete next[key];
      Object.assign(next, preserved);
    }
    const text = isDeepStrictEqual(next, template.value)
      ? template.text
      : JSON.stringify(next, null, 2) + "\n";
    if (!stat || linked || !baseline || text !== current?.text) content = text;
  }
  return {
    content,
    baselinePath,
    baselineContent: baselineContent === prior?.text ? null : baselineContent,
  };
}
