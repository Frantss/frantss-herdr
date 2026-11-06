import { lstatSync, lutimesSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { refreshPackage } from "./link.ts";

export function forwardChange(root: string, appHome: string, filename: string): boolean {
  const parts = filename.split(sep);
  const [group, name] = parts;
  if (group !== "themes" || parts.length !== 2) return false;
  if (!name.endsWith(".json")) return false;
  const target = join(appHome, filename);
  if (!lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  if (resolve(dirname(target), readlinkSync(target)) !== resolve(root, filename)) return false;
  const now = new Date();
  lutimesSync(target, now, now);
  return true;
}

export function refreshInstall(root: string, appHome: string, previousRoot?: string): number {
  const result = refreshPackage(root, appHome, previousRoot);
  let refreshed = result.linked;
  for (const name of readdirSync(join(root, "themes")))
    if (forwardChange(root, appHome, join("themes", name))) refreshed++;
  return refreshed;
}
