// The Bench layout's own look, kept in its layout file: the theme it follows and its interface
// font. Each profile has its own copy of the layout, and the installer keeps these personal look
// fields when the template changes (scripts/layout-copy.ts). Only the Bench layout itself is read
// or written: its name and its root id. A clone keeps the root id under another name and is left
// alone, so nothing here changes another layout.
import { layout, run, shared } from "herdr";
import type { LayoutNode } from "./panel.ts";

export const BENCH_LAYOUT = "frantss-bench";

export const isBenchLayout = (tree: LayoutNode | null) =>
  shared("layout") === BENCH_LAYOUT && tree?.id === BENCH_LAYOUT;

// System follows the system's light or dark; Dark and Light keep that one. A theme picked in the
// app (app.theme) still wins over the layout's.
export type ThemeMode = "system" | "dark" | "light";
const THEMES = { light: "frantss-clean-light", dark: "frantss-clean-dark" };
export const DEFAULT_UI_FONT = "Geist";

interface Look {
  theme?: { light?: string; dark?: string };
  ui_font?: string;
}

// The shown layout's root while it is the Bench layout, else null.
function benchRoot() {
  const tree = layout() as LayoutNode | null;
  return isBenchLayout(tree) ? (tree as LayoutNode & Look) : null;
}

export function themeMode(): ThemeMode {
  const pair = benchRoot()?.theme;
  for (const mode of ["dark", "light"] as const)
    if (pair?.light === THEMES[mode] && pair.dark === THEMES[mode]) return mode;
  return "system";
}

export const uiFont = () => benchRoot()?.ui_font ?? DEFAULT_UI_FONT;

// Writes the change into the shown Bench layout's root in one layout.set, and returns whether it
// did (false on any other layout). From an event handler or a task, never during render.
function setLook(change: Look) {
  const root = benchRoot();
  if (!root) return false;
  run("layout.set", { layout: { ...root, ...change } });
  return true;
}

export const setThemeMode = (mode: ThemeMode) =>
  setLook({
    theme: mode === "system" ? { ...THEMES } : { light: THEMES[mode], dark: THEMES[mode] },
  });

export const setUiFont = (font: string) => setLook({ ui_font: font });
