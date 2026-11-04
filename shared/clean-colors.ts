import type { Color } from "gpui-kit";
import { theme } from "herdr";
import { workspacePresentation, type CleanWorkspace } from "./clean-workspaces.ts";

export type WorkspacePreset = {
  id: string;
  name: string;
  dark: { bg: Color; fg: Color };
  light: { bg: Color; fg: Color };
};
export const WORKSPACE_PRESETS: readonly WorkspacePreset[] = [
  {
    id: "red",
    name: "Red",
    dark: { bg: "#401f1f", fg: "#fda19e" },
    light: { bg: "#ffe4e3", fg: "#a1252f" },
  },
  {
    id: "orange",
    name: "Orange",
    dark: { bg: "#33261a", fg: "#fdba74" },
    light: { bg: "#fbeadb", fg: "#9a3412" },
  },
  {
    id: "amber",
    name: "Amber",
    dark: { bg: "#332913", fg: "#f8ca65" },
    light: { bg: "#f9eaca", fg: "#7b5601" },
  },
  {
    id: "yellow",
    name: "Yellow",
    dark: { bg: "#2d2b13", fg: "#ebe050" },
    light: { bg: "#f0eec7", fg: "#635d02" },
  },
  {
    id: "lime",
    name: "Lime",
    dark: { bg: "#252e17", fg: "#bce669" },
    light: { bg: "#e3f2ce", fg: "#426101" },
  },
  {
    id: "green",
    name: "Green",
    dark: { bg: "#13322a", fg: "#6ee7b7" },
    light: { bg: "#dcf3ea", fg: "#065f46" },
  },
  {
    id: "teal",
    name: "Teal",
    dark: { bg: "#0f2e33", fg: "#67e8f9" },
    light: { bg: "#d9f3f6", fg: "#155e75" },
  },
  {
    id: "sky",
    name: "Sky",
    dark: { bg: "#122e3b", fg: "#81d3fd" },
    light: { bg: "#d8efff", fg: "#025a8d" },
  },
  {
    id: "blue",
    name: "Blue",
    dark: { bg: "#1c2b40", fg: "#93c5fd" },
    light: { bg: "#dde8f8", fg: "#1e40af" },
  },
  {
    id: "indigo",
    name: "Indigo",
    dark: { bg: "#232745", fg: "#a6b2f7" },
    light: { bg: "#e8e9ff", fg: "#493ab0" },
  },
  {
    id: "violet",
    name: "Violet",
    dark: { bg: "#2a2340", fg: "#c4b5fd" },
    light: { bg: "#ede5fb", fg: "#5b21b6" },
  },
  {
    id: "magenta",
    name: "Magenta",
    dark: { bg: "#37203a", fg: "#e8a4f3" },
    light: { bg: "#f8e3fb", fg: "#80238f" },
  },
  {
    id: "pink",
    name: "Pink",
    dark: { bg: "#3a1f2e", fg: "#f9a8d4" },
    light: { bg: "#fbe1ee", fg: "#9d174d" },
  },
  {
    id: "sand",
    name: "Sand",
    dark: { bg: "#2f2920", fg: "#dccbb5" },
    light: { bg: "#f2eade", fg: "#5b4d3a" },
  },
  {
    id: "slate",
    name: "Slate",
    dark: { bg: "#242b33", fg: "#beccde" },
    light: { bg: "#e5ecf5", fg: "#404e60" },
  },
  {
    id: "gray",
    name: "Gray",
    dark: { bg: "#262626", fg: "#d4d4d4" },
    light: { bg: "#ececec", fg: "#404040" },
  },
];

export function presetColor(id: string): { bg: Color; fg: Color } {
  const preset =
    WORKSPACE_PRESETS.find((entry) => entry.id === id) ??
    WORKSPACE_PRESETS.find((entry) => entry.id === "violet");
  const background = theme().background;
  const channels = [1, 3, 5].map(
    (offset) => parseInt(background.slice(offset, offset + 2), 16) / 255,
  );
  const linear = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  const light = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2] > 0.5;
  return light ? preset.light : preset.dark;
}

export function workspaceColor(workspace: CleanWorkspace): { bg: Color; fg: Color } {
  return presetColor(workspacePresentation(workspace).color);
}
