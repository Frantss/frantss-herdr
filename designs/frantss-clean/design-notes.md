# Frantss Clean: design notes

Design only. These artboards are not a native implementation. Source of decisions: `brief.md`, `workspace-management.md` and `output/clean-layout-design-proposal.md` (revision 4).

## Files

- `frantss-clean.pen`: the editable document (Pen desktop 1.2.21, Pen MCP). Open it in Pen. The layout-only baseline is `revisions/01-layout-only.pen`.
- `exports/01…08-*.png`: one 2x PNG for each layout artboard. `exports/00-contact-sheet.png`: artboards 01–08 in one image.
- `exports/management/m1…m8-*.png`: one 2x PNG for each workspace-management board. `exports/management/00-management-contact-sheet.png`: M1–M8 in one image.
- `exports/frantss-clean-artboards.pdf`: all 18 artboards, one page each (01–08, then M1–M8).
- `exports/cli-headless/` and `exports/management/cli-headless/`: the same artboards, exported by Pen CLI 0.3.14 in headless mode from the saved file. They match the desktop exports in size and layout. About 0.3–0.8% of pixels differ, all at glyph anti-aliasing edges.

| Artboard | State                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 01 / 02  | Quiet default, dark and light. Panels closed, lone pane without header, quota below 90% is absent.                                       |
| 03       | Workspace picker, opened from the "3 of 7" control. The hidden-attention badge is visible. Adds Manage workspaces….                      |
| 04a      | Hidden-attention popup, opened from the badge.                                                                                           |
| 04b      | Visiting a hidden workspace (api) after Enter in 04a. Saved counts do not change.                                                        |
| 05       | Wide (1600): split panes with minimal headers, focus edge, Changes inspector.                                                            |
| 06       | Constrained (900): the layout hid the rail, the inspector stays, the header chip keeps the counts.                                       |
| 07       | All workspaces hidden: recovery rows, current space visiting.                                                                            |
| 08       | Menus and details: Panels, Open beside pane, pane menu, workspace menu, More menu, quota ≥90%, Usage, Forget confirmation, Add (+) menu. |

### Workspace management (approved extension)

| Board     | State                                                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M1 / M2   | Manage workspaces dialog over the quiet default, dark and light. List grouped by machine; herdr selected; saved settings apart from Live now.                               |
| M3a / M3b | Constrained width (900): one-column list step, then details step with All workspaces back, inner scroll and a pinned footer.                                                |
| M4        | Add existing folder: Add menu, local (system picker, full path), connected machine (typed path), path checks, duplicate, result 4 of 8.                                     |
| M5        | Clone: setup, progress, authentication, return route, connection lost (status unknown), failed, cancelled (partial folder kept), succeeded.                                 |
| M6        | Appearance tab (display name, initials, 16 color presets, restore), the presets in dark and light with their states, reorder within a machine and the search-blocked state. |
| M7        | Checkouts tab, removal preview, removed/skipped result, offline machine, loading/stale/unavailable rows.                                                                    |
| M8        | Missing folder and Locate, disconnected machine, Forget confirmation, after Forget (still listed as detected), detected-only Save workspace.                                |

Entry points: 03 picker and 08 More menu (Manage workspaces…), 08 workspace menu (Manage workspace…, Forget saved workspace…), 08 and M4 Add (+) menu (Add folder…, Clone repository…). The other layout artboards are unchanged; their re-exports are pixel-identical to the accepted ones.

## Tools

- Skill loaded: `https://unpkg.com/@pen.dev/cli@0.3.14/SKILL.md`, plus the MCP skill docs (`SKILL.md`, `pen-schema.md`, `execute.md`, `guide/components.md`).
- Pen MCP (server `pencil`, Pen desktop 1.2.21): built the document with `execute` (tokens, components, artboards, fixes), then checked it with `Export` and screenshots.
- Pen CLI 0.3.14, `pen interactive --app desktop` (no `--in`): `get_app_state()`, `read_skill()`, `save()` (wrote the live document to `frantss-clean.pen`), and a validation `execute`. That layout-only validation (before the management extension; current totals are below) found 9 artboards, 36 variables on the `mode` dark/light axis, 8 components, 0 horizontal overflows and 0 effect nodes, and the counts agree across artboards.
- Pen CLI headless, `pen interactive --in frantss-clean.pen --out <scratch copy>`: reopened the saved file and exported every artboard (`exports/cli-headless/`).
- Management extension: built with Pen MCP `execute` on `frantss-clean.pen` by path (the desktop had another document active and it was not touched). Saved with `pen interactive --app desktop --in frantss-clean.pen` → `save()` before every export. A fresh headless reopen of the final save found 32 top-level frames (18 artboards, 13 notes, the component library), 11 components, 38 variables on the `mode` axis, 0 effects, 0 alpha fills, 0 non-regular weights, and one partial clip: M3b's scroll area, which clips on purpose.
- Color presets (M6 only): built with Pen MCP `execute` on `frantss-clean.pen` by path, saved with `pen interactive --app desktop --in frantss-clean.pen` → `save()`. A fresh headless reopen of that save found 32 top-level frames, 12 components, 58 variables, 0 effects, 0 alpha fills, 0 non-regular weights, 0 clipped nodes in M6, and token values equal to the measured values. Its M1–M5 and M7–M8 exports are pixel-identical to the earlier headless exports. Its M6 export differs from the desktop export in 0.93% of pixels, at glyph edges.

## Illustrative fixture (not live data)

All names, agents, terminal text, file paths, diff lines and percentages are invented for the mock.

- 7 known workspaces. This Mac: herdr (2 spaces), site (1), docs (closed), api (2), notes (1), infra (closed). build-box: herdr (1).
- Shown: herdr, site, docs (3 of 7). Hidden: api, notes, infra, herdr on build-box.
- Shown agents: herdr/fix-rail claude (Working, focused, 41% context; its terminal shows an activity line and "esc to interrupt", not an input prompt), herdr/fix-rail codex (Needs you), herdr/main pi (Working, pinned), site claude (Unread), site omp (Idle).
  - Attention = pi (pinned), codex, claude(site); urgent count 2. Working 2, Idle 1, Recently closed 3.
- Hidden agents: api/main claude (Needs you, 63% context when focused), api/auth opencode (Working, pinned), notes/draft codex (Unread).
  - Badge = 2 hidden. Picker api row: 1 urgent, 1 pinned.
- 07 (all hidden): badge 4 = codex, claude(site), claude(api), codex(notes). Attention, Working and Idle are empty, so they are omitted.
- Changes: 3 files (1 staged, 2 unstaged), which matches the header count. GitHub count 1, shown on Panels.
- Management (M1–M8), same 7 known / 3 shown:
  - Paths: herdr `~/dev/herdr`, site `~/dev/site`, docs `~/dev/docs`, api `~/dev/api`, notes `~/notes`, infra `~/dev/infra`; build-box herdr `~/src/herdr`. Machines: This Mac (local), build-box (connected), studio (configured, offline, no workspaces).
  - Saved: all except notes, which is detected-only (open, never saved). infra's folder is missing.
  - herdr checkouts (6): main, fix-rail (open, uncommitted changes), old-ui, try-search, spike (locked), with-vendor (`~/dev/herdr-with-vendor`, contains submodules). The existing removal guard skips a linked checkout that contains submodules; submodules are not listed as checkouts.
  - Separate branches, each starting from the base fixture: M4 add and M5 clone success each give web as the 8th workspace, shown by default (8 known, 4 shown). M5 connection lost and M8 disconnected show build-box dropped. M6 shows herdr after renaming it to "Herdr core". M8 Forget acts on site, which stays listed as detected (still 7 known, 3 shown).
  - Alternative outcomes (M5 nonempty destination, M8 duplicate on Locate) are separate captioned fragments, never extra messages inside a valid or successful dialog. Plain gray text outside a panel is a board annotation, not UI copy.
  - Clone URL `https://git.example.com/acme/web.git` and Git output are invented. Progress figures are illustrative, not a promised overall percentage.

## System

- Tokens: document variables with a `mode` theme axis (dark/light). Colors come from `themes/frantss-*.json`. Three tokens are additions: `bg-popover` dark `#141414` (so a menu shows on the `#111111` terminal), `card-edge` (light needs a hairline, because the white card on `#fafafa` has too little separation), and the workspace avatar pairs.
- Contrast: every text and state token is at least 4.5:1 (WCAG AA) on every surface (chrome, surface, hover, selected, popover), measured from the hex values. The theme values failed on hover and selected rows. These design tokens differ from `themes/frantss-*.json`. The theme files are unchanged; apply these values only if implementation approves them:

  | Token                    | Theme dark → design   | Theme light → design  |
  | ------------------------ | --------------------- | --------------------- |
  | `text-dim`, `state-idle` | `#7d7d7d` → `#8a8a8a` | `#737373` → `#666666` |
  | `bg-selected`            | `#201d28` → `#1a1822` | `#f0e9fb` → `#f7f3fd` |
  | `bg-hover`               | unchanged             | `#efefef` → `#f4f4f4` |
  | `state-blocked`          | unchanged             | `#e7000b` → `#d10009` |
  | `state-working`          | unchanged             | `#15803d` → `#137a39` |
  | `state-done`             | unchanged             | `#a16207` → `#9a5b07` |

- All surfaces are opaque. There is no blur, alpha surface, gradient or glass shadow.
- Type: Geist for UI and Geist Mono for terminal and counts, at regular weight only. Hierarchy comes from size, color and spacing, because Herdr mods render heavier weights as regular.
- State: a static icon plus a word (Working ▷, Needs you !, Unread ⊙, Idle ○), so state does not depend on color alone. There are no tinted rows. Selection uses `bg-selected`; keyboard focus is a 1px accent outline. The color preset grid is the exception (see below).
- Components: Status/Working, Status/Needs you, Status/Unread, Status/Idle, MenuItem, HeaderButton, Avatar, ContextMeter, plus Button, Tag, Field and ColorSwatch for the management dialogs.
- Color presets: 16 named presets in a 2 × 8 grid, in hue order: warm, cool, then neutrals. Each is an opaque `-bg`/`-fg` token pair. The seven original pairs keep their values, and the fixture workspaces keep their colors:

  | Row 1  | Tokens        | Row 2   | Tokens         |
  | ------ | ------------- | ------- | -------------- |
  | Red    | `av-red-*`    | Blue    | `av-api-*`     |
  | Orange | `av-docs-*`   | Indigo  | `av-indigo-*`  |
  | Amber  | `av-amber-*`  | Violet  | `av-herdr-*`   |
  | Yellow | `av-yellow-*` | Magenta | `av-magenta-*` |
  | Lime   | `av-lime-*`   | Pink    | `av-notes-*`   |
  | Green  | `av-site-*`   | Sand    | `av-sand-*`    |
  | Teal   | `av-web-*`    | Slate   | `av-slate-*`   |
  | Sky    | `av-sky-*`    | Gray    | `av-infra-*`   |
  - Initials on their own tile: 7.13–10.43:1 dark, 5.56–8.77:1 light (normal text needs 4.5). The lowest pairs are Indigo (dark) and Amber (light).
  - Selected: a 2px `selected-ring` outline inside the tile plus a check instead of "Aa": 11.82:1 or more against every tile and 15.73:1 / 17.92:1 against the panel. Focus: a 2px `focus-ring` (the accent value) outside the tile with a 2px gap: 6.76:1 dark, 7.10:1 light against the panel. Both thresholds are 3:1.
  - Neighbouring hues are at least 17° OKLCH apart (Indigo/Violet is the closest). The closest pairs (Blue/Sky, Violet/Indigo, Amber/Yellow) are 0.044 or more apart in combined tile + initial OKLab distance.
  - The control rules (names, keyboard, caption fallback, restore, no hex picker) are on the M6 board, in "Color preset control".

- The dialog is an opaque `bg-popover` panel with a `border-strong` edge. There is no scrim, because a scrim would need alpha.

## Decisions made inside the brief

- Rail footer: icon-only More (⋯) and Settings (⚙), so the ≥90% quota warning fits on one row. Settings… also appears as a labeled item in More.
- In 06, the header chip reads "Attention 2 · 2 hidden", because "2 · 2 hidden" was ambiguous.
- Narrow-width rule shown in 06 (a design choice; not tested in Herdr):
  - The layout hides the rail when rail (260) + inspector + an 80-column terminal + gaps and padding (16) do not fit. With the 300px inspector, that is below about 1235px.
  - Measured: Geist Mono 13px is 7.81px per glyph, and the terminal card has 34px of padding and stroke. 80 columns need a 659px card.
  - At 900px with the rail hidden and the inspector at 300px, the terminal gets a 576px card, which is **69 columns**. This is a disclosed tradeoff and does not meet 80. With the inspector open, 80 columns need about 983px.
  - Rejected: an inspector at its 280px native minimum. It gives 71 columns, but the diff lines clip (259px of content in a 248px row).
  - Inside the brief's rule (keep the inspector; never turn it into a split), the terminal takes the remaining width. This design sets no terminal minimum below 69 columns.

## Limitations

- Shortcut labels are shown only where the inventory confirms them (⌘W, Esc, Shift+F10). Other bindings are not chosen yet. The manager adds no key bindings: reorder uses the visible Move up/Move down buttons, and the list uses standard arrow, Enter and Tab navigation.
- The manager flows are mockups. Clone jobs, remote path checks, duplicate detection and Forget are not implemented or runtime-tested. The existing `frantss` saved-folder reader is local-only, so it must not receive remote paths.
- Pen renders Geist; Herdr's available UI font comes from `fonts()` and can differ.
- Contrast was measured from token hex values, not sampled from the rendered PNGs. Terminal ANSI colors (`term-*`) come from the theme files and were not adjusted.
- Tooltips do not currently show in the frantss layout, so the caption under the preset grid is the visible name. The tooltip is an addition, not the only name.
- The Red and Yellow/Amber presets share hues with Needs you and Unread. They stay distinct by form (initials on a tile versus an icon and a word), not by hue.
- The unselected tile edge (`border`) is below 3:1 against the panel. Each tile is identified by its name and its "Aa" text, not by its edge.
