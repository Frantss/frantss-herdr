# Clean layout: design proposal (decided)

Date: 2026-11-03 (revision 4)
Status: design only. Native capability probes completed separately; no production layout implementation. Visual source: `designs/frantss-clean/frantss-clean.pen`.
Author: Claude Opus 5.5 worker, for coordinator `t19z`.
Preservation checklist: `output/clean-layout-feature-inventory.md`.

**Baseline.** The working tree is authoritative. File and line references are from the tree as read on 2026-11-03 and can move. `output/rail-cohesion-review-2026-11-02.md` is design history only.

**Revision 4 adds the approved workspace-management scope.** The earlier functional layout decisions remain, transparency and blur stay excluded, and the quick visibility picker is supplemented by a Manage workspaces dialog.

## Labels used in this document

- **Decision (user)**: final. Do not reopen it.
- **Fact (source)**: confirmed in the repository, with a reference.
- **Fact (coordinator)**: from the coordinator's native renders or the inventory.
- **Recommendation**: this worker's design choice inside the user's decisions.
- **Unverified**: a runtime API or Herdr behavior not yet exercised. See [Runtime capability findings](#runtime-capability-findings) for completed probes and remaining checks.

## Decisions (user, final)

1. **Keep the rail and the workspace concept.** One rail, with the workspace tree (Approach A, "Quiet rail"). Approach B is rejected.
2. **Workspace focus.** The user can choose a subset of workspaces to show in the rail and hide the rest. Hiding never closes, stops, parks or settles anything.
3. **Tools.** Files and Changes are direct header buttons. Agents, History and GitHub are in a **Panels** menu.
4. **Quota.** A warning only at the existing ≥90% threshold. No summary below it.
5. **Pane actions.** In menus and shortcuts. A lone pane has no header.
6. **Visual finish.** Opaque, quiet neutral surfaces inspired by installed Stencil Tern's organization, spacing and restrained chrome. Transparency and blur are out of scope.
7. **Attention in hidden workspaces.** One **compact background badge** with one global count. It opens the hidden blocked and unread agents on demand. Hidden agents never expand into the shown rail.
8. **Workspace management.** Add library, organization, folder/clone, connected-machine, worktree and recovery flows through a Manage dialog. The complete decisions and safety contract are in [Workspace management](../designs/frantss-clean/workspace-management.md); there is no workspace-wide stop action.

Also kept from revision 1 (no new decision needed): the additive layout `frantss-clean`; the `frantss` layout does not change; separate clean presentation storage; static state icons and words (no pulse); bounded Attention; existing shortcuts kept.

## Default chrome

The [editable Pen document](../designs/frantss-clean/frantss-clean.pen) replaces the earlier ASCII schematic. [All states](../designs/frantss-clean/exports/00-contact-sheet.png), [dark default](../designs/frantss-clean/exports/01-default-dark.png), [light default](../designs/frantss-clean/exports/02-default-light.png) and [design notes](../designs/frantss-clean/design-notes.md) are saved beside it. Names, terminal output and counts in these mockups are illustrative, not live session data.

- **Header, left**: the existing breadcrumb, with the active space's ↑/↓ after the space crumb. The breadcrumb always shows the current location, including when that location is in a hidden workspace.
- **Header, right** (Decision 3):
  - **Files** and **Changes** are labeled buttons. Changes shows its existing count. The open one shows the existing active indication.
  - **Panels ▾** opens Agents, History and GitHub. An **Open beside pane** submenu includes all five tools, including Files and Changes, preserving their split-pane access without relying on ⌥-click. The button shows the GitHub action count when it is above zero. When a specialist tool is open, the button names it (for example "GitHub ▾").
  - No icon-only tool buttons (tooltips do not show in this layout; memory `frantss-tooltips-missing`, unverified for the new layout).
  - Window buttons as today.
- **Rail**, top to bottom:
  1. **Attention**: pinned, then blocked, then done agents **in shown workspaces**. Shown only when it has rows. At most 5 visible rows, then it scrolls on its own (the Recently closed pattern, `mods/frantss/main.ts` `recentlyClosed()`). Not collapsible. Each row has a state word and a static dot. The header count is blocked + done only.
  2. **Workspaces**: the tree, filtered by workspace focus (see next section). It takes the remaining height and scrolls on its own. Space rows lose the branch tail and ↑/↓ (the header shows them for the active space). "Other worktrees" is behind "Show other worktrees" in the workspace menu.
  3. **Working N**, **Idle N**: collapsed sections, shown workspaces only.
  4. **Recently closed N**: collapsed section, global (history is not filtered).
  5. **Footer**, one row: the quota warning at ≥90% only, `⋯` (global menu) and `⚙` (Settings).
- **Focused context meter**: in the `value` slot of the focused agent's tree row, and in its Attention row when it has one. Revision 1 made the tree-row meter optional. It is now required, because Working and Idle are collapsed and the focused agent can be in a hidden-but-visited workspace (see below). It reuses `contextMeter()` (`main.ts` agent-row `value`, around line 1987).
- **Hide the rail**: a key and "Hide sidebar" in `⋯` run `layout.toggle {id: "clean-rail"}` (`types/herdr.d.ts:66`). While the rail is hidden, the header shows one chip, `⚠ N` and, when hidden attention exists, `· M hidden`. Choosing it shows the rail.

## Workspace focus

### What it is, and what it is not

- **Workspace focus is visibility in this rail, nothing else.** It is a per-screen presentation choice, like Herdr's own settled-tab state ("Selection, focus, zoom and settled state belong to this screen only", `types/herdr.d.ts:84`).
- It is **not** a status, activity, priority or lifecycle state. A hidden workspace's spaces, tabs and terminals keep running. Remote machines stay connected and remote sessions keep running. hc state (pins, unread, agent order, history) does not change.
- It does not stop Herdr's own notifications and sounds. Herdr posts them itself (`types/herdr.d.ts:369-370`); the clean layout does not filter them.
- UI words: "Shown" and "Hidden". Do not use "focus" in UI copy: the app already uses "focused" for the pane and agent that has the keyboard (`agent.focus`, `focused()`).

### Identity

A workspace is the unit that the rail already groups by (Fact, source):

- Open spaces: `workspaceKey()` returns `[machine | null, repo]` after the repository lookup, else the place `[machine | null, cwd]` (`mods/frantss/main.ts:661-666`, `spaceGroups()` at `1068-1086`).
- Legacy saved workspaces (local only): `[null, repo]` after lookup, else `folderKey(folder)` (`main.ts:1088-1097`; `mods/frantss/workspaces.ts`). The manager's local/remote extension must preserve that old reader's safe local-only behavior.

Rules (recommendation):

1. **Hide by workspace key.** All spaces and linked worktrees of one repo on one machine share one key, so they hide and show together.
2. **Machine is part of identity.** The same repo on two machines is two workspaces, hidden separately. Hiding the local `herdr` does not hide `build-box`'s `herdr`.
3. **Repository lookups are asynchronous** (`lookUp()`, `main.ts:681-693`). Until a lookup returns, a space is keyed by its place, so a hidden repo key cannot match it yet. To prevent hidden workspaces flashing into the rail at every start, each hidden entry also records the place keys of its spaces at hide time, and a pending space whose place matches is treated as hidden. When a lookup resolves to a hidden repo key, the rail adds the new place to that entry. This write keeps the alias list current; it never changes what is hidden.
4. **A lookup that fails** (a machine that cannot answer groups by folder) keeps the place key. The place alias still matches.
5. **A space with no hidden match is shown.** The rail never hides something by guess. A new workspace (a new repo, a space another client opened, a new remote machine) appears shown.
6. **Stale entries are kept.** An entry for a disconnected or removed machine stays in storage, so the workspace stays hidden when the machine comes back. "Show all" removes every entry, including stale ones.

### Storage and persistence

- Key: `shared("frantss.clean.hiddenWorkspaces")`, value `{ key: string; places: string[] }[]` (recommendation).
- **A hidden list, not a shown list.** With a shown list, every new workspace would be hidden by default, so new work (including spaces opened by another client of the same core) would disappear. A hidden list hides only what the user hid.
- **Per Herdr app, not per hc.** `shared()` is "a value every mod can see (persisted)" (`types/herdr.d.ts:388-392`), and the rail already keeps local-only state there (`workspaces.ts` header comment, `frantss.collapsed`). The two-client isolation and restart checks are recorded in Runtime capability findings below.
- **Clean layout only.** The `frantss` layout ignores the key and shows every workspace.
- Order does not change. A hidden workspace keeps its place in the saved and open order; when it is shown again it returns to the same position.

### The picker: "Workspaces in rail"

A popup in `frantss-menu` (new mode `workspaces`), reusing `menuList` and its 440px maximum height (`mods/frantss-menu/main.ts:54`, `579`).

```
┌ Workspaces in rail ─────────────────────┐
│ THIS MAC                                │
│ ✓ H herdr          3 spaces     ● 1     │
│ ✓ S site           1 space              │
│   A api            2 spaces     ● 2  📌1│
│   D docs           closed               │
│ BUILD-BOX                               │
│   H herdr          1 space              │
│─────────────────────────────────────────│
│ Show all workspaces                     │
│ Done                               Esc  │
└─────────────────────────────────────────┘
```

- **Rows**: every known workspace (open groups plus saved closed ones), grouped by machine (this Mac first, then remote machines by name), in rail order. Each row has a check mark (shown), the avatar and name, the open-space count or "closed", the count of blocked + done agents with the most urgent static dot, and the pinned count. The counts are information, not filters.
- **Toggle**: Enter or Space on a row toggles it. The change applies and saves at once. The popup stays open (entries without `close`, `mods/frantss-menu/main.ts:565`). Native popup redraw behavior is recorded in Runtime capability findings below; physical keyboard interaction still needs implementation verification.
- **Show all workspaces**: clears the hidden list. No confirmation: nothing is lost except the hidden list itself.
- **Done** and Esc close the popup.
- **No search, filters or saved profiles** (YAGNI). The machine groups and the 440px scroll are enough for the expected count. Add a filter field only if a measured case needs one.
- **Entry points**:
  - Workspaces header: the "3 of 7" count is a button that opens the picker. When nothing is hidden, the header shows the plain count, and a "Choose workspaces" control shows on header hover and focus.
  - `⋯` menu: "Choose workspaces…" and "Show all workspaces" (the latter only while something is hidden).
  - Workspace row menu: "Hide workspace" and "Show only this workspace" (hides every other known workspace).
  - One key binding in a new `layout:frantss-clean` section of `keys.json`. Choose the key during implementation after a conflict check with `keys()`; it must not be taken from terminal input.

### Zero and empty

| Case                     | Rail shows                                                                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No workspaces at all     | Existing empty state: "Add a folder…" (`addWorkspace`). The picker has no rows.                                                                                                              |
| Some hidden              | Header "3 of 7"; the shown tree.                                                                                                                                                             |
| All hidden, none visited | Workspaces header "0 of 7", then one row: "All workspaces are hidden" with a **Show all** action, then a row **Choose workspaces…**. The rail is never blank, and Show all is one step away. |
| All hidden, one visited  | The visited workspace (see below) plus the same two rows.                                                                                                                                    |

Hiding every workspace is allowed. Do not block it: blocking needs extra rules and the empty state already recovers in one step.

### Active location in a hidden workspace ("visiting")

The current space can be in a hidden workspace. This happens through `space.next/prev`, `agent.next/prev`, `agent.focus` from the badge, a toast, the breadcrumb, or another client.

Rules (recommendation):

1. **Show the workspace while it holds the current space.** Its group renders in its normal tree position, marked with the word **Hidden** after its name, using the existing collapse rules (inactive spaces collapsed). The row menu offers **Show in rail**.
2. **Saved focus does not change.** Visiting writes nothing. When the current space moves to a shown workspace, the visited group leaves the rail again.
3. **Counts use saved focus, not visiting.** The header stays "3 of 7". Attention, Working and Idle do not take the visited workspace's agents, and the badge still counts them. This keeps counts stable and keeps the shown rail from changing size while the user moves.
4. **Navigation is not filtered.** `space.next/prev` are native commands and reach every space. `agent.next/prev` keep the global order: compute `setAgentOrder` from all agents exactly as today and filter only what renders. So these keys can enter a hidden workspace, and rule 1 shows where the user is.
5. **Hiding the current workspace** is allowed. It becomes visiting at once. Hiding never moves the user.
6. **Rail keyboard** traverses only rendered rows (shown plus visited).

### Hidden attention: the background badge (Decision 7)

- **Count**: blocked + done ("Needs you" + "Unread") agents whose workspace is hidden in saved focus. One global number. Pinned agents that are working or idle are not counted.
- **Place**: the right side of the Workspaces header, before `+`: `● 2 hidden`, with the static dot of the most urgent hidden state. Below a 200px rail width it shortens to `● 2`; its accessible label is always "2 agents waiting in hidden workspaces". It is hidden when the count is 0. While the rail is hidden, it moves into the header chip (`⚠ N · M hidden`).
- **It does not add rows to the shown rail.** No expansion, no extra Attention rows.
- **On demand**: choosing the badge opens a popup (new `frantss-menu` mode `hidden-attention`, the same `menuList`):
  - Rows: Needs you first, then Unread, each in agent order. Each row: program icon, name, state word, and the location (`avatar workspace / space`, plus the machine name when remote), because the tree does not show these agents.
  - Enter runs `agent.focus {terminal}` (`types/herdr.d.ts:65`). The workspace becomes visiting; saved focus does not change.
  - The row menu (Shift+F10, right-click) adds **Show workspace in rail** and the existing pane menu items.
  - Footer: **Choose workspaces…**.
  - If the count reaches 0 while it is open: "Nothing waiting in hidden workspaces".

### Counts and shared state

| Item                  | Counts                                                                         | Source of truth        |
| --------------------- | ------------------------------------------------------------------------------ | ---------------------- |
| Workspaces header     | shown / total known workspaces ("3 of 7"); plain total when none hidden        | rail, saved focus      |
| Workspaces header dot | most urgent state in shown workspaces only (today: all spaces, `main.ts:1953`) | hc status              |
| Attention header      | blocked + done in shown workspaces                                             | hc status              |
| Background badge      | blocked + done in hidden workspaces                                            | hc status, saved focus |
| Working N, Idle N     | shown workspaces only                                                          | hc status              |
| Recently closed N     | all (history is not workspace-filtered)                                        | local records          |
| Picker row            | spaces, blocked + done, pinned, per workspace                                  | hc, rail               |

Shared-state rules:

- **Pins** stay shared through hc. Hiding never unpins. A pinned agent in a hidden workspace is not in Attention; the picker shows the pinned count so it is not forgotten. Pinning it again elsewhere (another client) has no effect on this screen's focus.
- **Unread** stays shared through hc. Hiding never marks anything read. Focusing an agent from the badge has the same read effect as focusing it anywhere else today; "Mark as unread" stays in the pane menu.
- **Work in hidden workspaces continues**: the PR tracker and closed-agent records are global. The periodic "Other worktrees" refresh runs only for rendered groups (it already runs only for expanded ones, `main.ts:695-714`).

## Workspace management

The approved [feature contract](../designs/frantss-clean/workspace-management.md) defines the expanded library and dialog, including complete add/clone, organization, remote, worktree, Forget and recovery flows. It is the source of truth for this extension; the workspace-visibility rules above still apply.

## Tools, quota and pane actions

- **Tools**: see Default chrome. Panel memory uses a separate clean key, `panels.clean`, so the clean layout starts with every panel closed (the toolbar's current key is `panels`, `mods/frantss-toolbar/main.ts` `init()`, `syncPanel()`). Panel node ids, `followedPlace` and hidden-copy behavior do not change.
- **Quota** (Decision 4): the footer shows `⚠ Claude 93% · resets 2h` only at the existing ≥90% threshold (`main.ts` `subscriptions()` already adds the reset time at 90%). Below 90%, and when there is no value, the footer shows nothing for quota. Full details, Stale and Unavailable stay in `⋯` → Usage….
- **Pane actions** (Decision 5):
  - A lone pane has no header.
  - A split tab shows a minimal header: icon, name and state word, no buttons. The focused pane gets a 2px accent top edge (Tern `split-dark.png`).
  - All former header buttons are in the pane menu and keys: Split right, Split down, Zoom and Close pane already are. **Add "Move to new tab"** to the `pane` case of `frantss-menu`, running the existing `frantss.move-pane:<pane>` under the same condition (a terminal pane in a tab with other panes). Do this before the buttons go.

## Opaque surfaces and typography (Decision 6)

Use the installed Stencil Tern references for spacing, hierarchy and restrained chrome, not compositor materials. Transparency, blur, vibrancy and fake-glass substitutes are excluded.

- **Two tonal surfaces.** Chrome (header, rail, right panel background) is one quiet neutral. The terminal is a separate opaque rounded card. Remove the dot texture (`layouts/frantss.json`).
- **Hairlines only where a region ends.** No row borders. Selection is a quiet rounded fill. State uses an icon and a word, never a tinted row alone.
- **Opaque popups and menus.** Their content must remain readable without depending on what is behind them.
- **Type.** Use sans UI labels and mono terminal text when the installed fonts permit. Known limit: stronger font weights have rendered as regular in mods, so hierarchy must also work through size, color and spacing.
- **Contrast.** Body text must reach 4.5:1; meaningful state icons, dots and boundaries must reach 3:1 against their actual opaque surfaces.
- **Both appearances.** Use semantic theme colors. Do not hard-code dark-only pane backgrounds.

## Narrow windows and geometry

- **Width is measurable.** Root `on_size_change` supplies logical dimensions. In the implementation, measure the combined header width with its actual padding and gaps; do not assume `window()` exposes width.
- **Keep the inspector.** Do not hide or overlay the right panel at every width.
- **Rule**:
  1. Native minimum sizes clamp individual nodes but do not prevent row overflow. Measure whether the rail, terminal and inspector fit; minima alone are insufficient.
  2. Only when rail + panel + a usable terminal cannot fit, hide the rail while the panel is open. Start the usable terminal width at about 80 columns of the current font; tune it natively.
  3. Restore the rail when space returns or the panel closes, **only if the layout hid it**. Never override an explicit user hide or show.
  4. The header chip (`⚠ N · M hidden`) stays visible in every case.
- "Open beside pane" stays an explicit choice, never an automatic substitute.

## State rules

| State                               | Clean behavior                                                                                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Empty                               | "Add a folder…"; no Attention; no badge; picker empty.                                                                                                                                     |
| Single workspace, single agent      | One workspace row and one space row that stands for its tab. The meter is on the tree row.                                                                                                 |
| Many agents                         | Attention shows 5 rows and scrolls; the tree scrolls separately; Working and Idle stay collapsed; agent order unchanged.                                                                   |
| Some workspaces hidden              | Header "3 of 7"; badge only when hidden blocked/done > 0.                                                                                                                                  |
| All hidden                          | "All workspaces are hidden" + Show all + Choose workspaces….                                                                                                                               |
| Current space in a hidden workspace | Visiting group with "Hidden" marker; counts unchanged; saved focus unchanged.                                                                                                              |
| Repository lookup pending           | Existing folder grouping; place aliases keep hidden workspaces hidden.                                                                                                                     |
| Lookup failed                       | Place key; alias match.                                                                                                                                                                    |
| Remote machine disconnected         | Preserve saved locations and metadata, show unavailable/unknown state and recovery routes, and disable remote mutations. Live disconnect behavior still needs implementation verification. |
| Loading / error                     | Existing: "Checking worktrees…", "Reading usage…", Stale/Unavailable, toasts. No quota warning without a value. No PR chips without `gh`.                                                  |
| Narrow window                       | See Narrow windows.                                                                                                                                                                        |

## Keyboard and discoverability

- Keep the rail keyboard contract (`README.md:80-84`; `main.ts` `keyboard()`): Up/Down/Home/End, activation, disclosure, Shift+F10 menus. Attention, the badge and the tree are in the Tab order. Hover controls also show on keyboard focus.
- The picker and the badge popup use the existing menu navigation (Up/Down, Enter, Esc). In the picker, Space also toggles.
- Menus show bound keys (`frantss-menu` `shortcut()`); `⋯` keeps Keybinds (`app.help`).
- `keys.json`: a `layout:frantss-clean` section with the three current bindings (`keys.json:1-7`), plus the rail toggle and the picker. Choose keys after a conflict check.
- Discoverability without tooltips: the "3 of 7" count and the "hidden" word are visible text; every icon-only control is also a labeled menu item.

## Implementation seams (for a later, approved task)

Reuse the rail and menu patterns; do not add a menu framework or palette. The manager, local/remote bookmark compatibility and persistent clone-job lifecycle need an implementation proposal rather than assuming the old folder-only library and bounded `exec` calls are sufficient.

- **Layout** `layouts/frantss-clean.json` (linked by `scripts/link.ts` `linkPackage()`): keep `panel` and its child ids; rail block id `clean-rail`; `"variant": "clean"` for the `frantss` roles `top`, `rail`, `pane` and for `frantss-toolbar`; no texture.
- **Rail** (`mods/frantss/main.ts`): one preset chosen by `props().variant`. New in the clean preset:
  - a `hidden(key, place)` predicate reading `frantss.clean.hiddenWorkspaces`, applied where `workspaceRows` is built (`main.ts:1912-1918`) and to the Attention, Working and Idle agent lists;
  - visiting: render the current space's group even when hidden;
  - `setAgentOrder` input stays the unfiltered list;
  - the badge in the Workspaces header; the all-hidden rows;
  - the tree-row context meter.
- **Menus** (`mods/frantss-menu/main.ts`): modes `workspaces` and `hidden-attention`; "Move to new tab" in `pane`; a `panels` case; extended `global` case. `frantss-workspace`: "Hide workspace", "Show only this workspace", "Show other worktrees".
- **Toolbar**: Files and Changes buttons, Panels menu button, header chip, `panels.clean`, width measured by `on_size_change`.
- **Pane role**: reads the variant; check `"lone": false` natively first.

## Risks and mitigations

| Risk                                                                 | Mitigation                                                                                                         |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A blocked agent sits unseen in a hidden workspace.                   | The badge counts it and is visible in the rail or the header chip; Herdr's own toasts and sounds are not filtered. |
| Hidden workspaces flash at start while lookups run.                  | Place aliases in each hidden entry. Acceptance scenario 6.                                                         |
| "Hidden" is read as stopped or idle.                                 | UI words "Shown/Hidden", no status color for hidden; picker shows live counts; docs state that work keeps running. |
| New work disappears.                                                 | Hidden list, not shown list: unknown workspaces are shown.                                                         |
| `agent.next` jumps into a hidden workspace and the rail looks wrong. | Visiting rule shows where the user is, marked "Hidden".                                                            |
| Visiting changes counts as the user moves.                           | Counts use saved focus only.                                                                                       |
| Show all loses a curated subset.                                     | Acceptable: re-hiding is a few toggles. Add an undo toast only if this proves a real problem.                      |
| Opaque surfaces lose text or state contrast.                         | Check the actual theme color pairs and retain icon/word state labels.                                              |
| Width-based rail hiding fights the user.                             | Restore only what the layout hid; explicit choices always win.                                                     |
| Pane action lost with the header buttons.                            | Add "Move to new tab" first; scenario 16.                                                                          |
| `frantss` changes by accident.                                       | One preset object; tests render both variants; `frantss` output must not change.                                   |

## Acceptance scenarios (after implementation)

Checks: `pnpm test`, `pnpm check`, `pnpm check:mods`; `pnpm run link`; `herdr-app do layout.switch '{"name":"frantss-clean"}'`; for each scenario `herdr-app status` (errors `[]`) and `herdr-app shot`; switch back to `frantss` and confirm it did not change.

1. **Old layout unchanged**: `frantss` tests and shots are identical, with its open panels.
2. **Clean default**: with Files open in `frantss`, switch to `frantss-clean`: every space starts with the panel closed; all workspaces shown; header shows the plain count.
3. **Hide and keep running**: start a working agent in workspace `api`, hide `api`. The rail drops `api`, the header shows "N−1 of N", the agent keeps producing output (check with `hc` or by showing again), and its pin and unread state in another client do not change.
4. **Remote keeps running**: hide a remote machine's workspace. Its terminals keep running and the machine stays connected.
5. **Machine identity**: the same repo open locally and on a remote machine: hiding one leaves the other shown.
6. **Restart persistence**: hide two workspaces, restart Herdr. They stay hidden, and no hidden workspace appears during repository lookups (take shots during start).
7. **New workspace shows**: with some hidden, open a new folder and, from another client, a new space. Both appear shown.
8. **Show all**: from the picker and from `⋯`, all workspaces return in their original order; the hidden list is empty, including entries for an offline machine.
9. **Zero focus**: hide every workspace. The rail shows "All workspaces are hidden", Show all and Choose workspaces…; both work from the keyboard.
10. **Background badge**: one blocked agent and one done agent in hidden workspaces, one pinned working agent in a hidden workspace. The badge says `● 2 hidden`; Attention has no rows for them; the picker shows the pin count. Open the badge: two rows, Needs you first, with location. Enter focuses the agent; the workspace shows as visiting with "Hidden"; the header still reads the same "of" count; after moving to a shown space the workspace leaves the rail; the hidden list is unchanged on disk.
11. **Navigation into hidden**: `agent.next` and `space.next` reach agents and spaces in hidden workspaces in the same order as in `frantss`; the visiting rule shows the location each time.
12. **Hide current**: hide the workspace that holds the current space. The user does not move; the group shows as visiting.
13. **Rail hidden**: hide the rail with hidden attention present. The header chip shows `⚠ N · M hidden`; choosing it shows the rail.
14. **Tools**: Files and Changes open from the header; Agents, History and GitHub from Panels; "Open beside pane" works for each; the Panels button shows the open tool's name and the GitHub count.
15. **Quota**: no footer quota below 90%; a warning with reset time at ≥90%; Usage… shows Stale or Unavailable on error.
16. **Split panes**: no lone-pane header; split headers without buttons; accent edge follows focus; Move to new tab, split, zoom and close work from the pane menu and keys.
17. **Narrow**: at about 900px with the rail shown, open Changes: the terminal keeps a usable width and the panel stays. Close it: a rail the layout hid returns; a rail the user hid stays hidden. Repeat at a wide size: nothing hides.
18. **Opaque light and dark surfaces**: capture both appearances; check text, meaningful state indicators and boundaries against their actual surfaces. All chrome, terminals and popups remain opaque.
19. **Keyboard only**: reach every feature in the inventory, the picker, the badge popup and destructive-action confirmations without a pointer.

## Runtime capability findings

Verified with disposable native clients on Herdr 0.1.12 / core 0.1.17. These checks establish feasibility, not correctness of the unimplemented layout.

| Capability                        | Observed result and remaining check                                                                                                                                                                      |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client-local `shared` state       | Two clients on the same core retained independent values; values survived a client restart.                                                                                                              |
| Open picker redraw                | Existing `menuList` popup retained its overlay and updated checks/counts after `setShared`, without explicit notify or reopen. Verify the implemented picker and its keyboard path.                      |
| Geometry callbacks                | `on_size_change` reported the header's logical dimensions and changed main-area widths after rail visibility changes, without pointer movement. Verify the final header composition and resize behavior. |
| Minimum sizing                    | A requested 50px rail clamped to 160px, but a constrained 900px row allocated 1,140px of children. Implement measured fit and rail hide/restore logic.                                                   |
| Theme-aware pane backgrounds      | Theme names work in light and dark. Use opaque semantic colors for this scope.                                                                                                                           |
| Pane framing and block visibility | Lone-pane suppression, split headers, hover reveal and block toggling worked in the native probe.                                                                                                        |
| Shortcut arguments                | The parser accepted `layout.toggle:clean-rail` in a layout-scoped binding. Physical chord dispatch was not exercised.                                                                                    |
| Capture freshness                 | Background windows can return stale last-frame screenshots. Verify a fresh frame using a foreground disposable client or a fresh client launch. Restore prior app focus after a probe.                   |
| Tooltips                          | Not relied on. Check the implemented layout; visible labels and menu routes remain required.                                                                                                             |
| Remote disconnect                 | Not exercised: no remote machines were configured. Observe during implementation when a remote is available.                                                                                             |

## Rejected and superseded

- **Approach B, top strip and inbox**: rejected by Decision 1.
- **Hidden attention expanded into the shown rail** (rows in Attention, or auto-showing the workspace): rejected by Decision 7.
- **Auto-saving focus on navigation** (visiting a workspace shows it permanently): rejected; it would change saved focus without a request.
- **A shown list (allow list) for storage**: rejected; new work would be hidden.
- **Smart filters, saved focus profiles, automatic prioritization, a picker search**: not needed by any existing behavior (YAGNI).
- **Filtering `agent.next/prev` or `space.next/prev` by focus**: changes existing navigation semantics; rejected.
- **Glass finish (revision 2)**: excluded by the user's latest decision. Opaque neutral surfaces retain Tern-inspired hierarchy without transparency or blur.
- **Panels-only toolbar (revision 1)**: superseded by Decision 3.
- **Icon-only toolbar, a command palette, a popup framework, a lower quota threshold, changing `frantss` in place, copying tern.build**: rejected as in revision 1.

## Preserved behavior constraints

- hc owns state and lifecycle: pins, unread state, agent order, `agent.next/prev`, terminals. Visibility of the rail, a workspace, a panel or a header never stops, parks, settles or kills anything.
- Launch target: the exact machine and checkout show before a launch (`mods/frantss-thread/main.ts` `target()`).
- Turn snapshots stay read-only. Destructive actions keep their confirmations (`README.md:113-135`).
- Per-space panel memory (in `panels.clean`), panel node ids and `followedPlace` do not change.
- Local-only data (saved workspaces, history, PR tracking) stays local.
- The `frantss` layout does not change.

## Coding-standards check

- **KISS/YAGNI**: one hidden-list key, one predicate, two menu modes, reuse of `menuList`, `contextMeter()`, existing commands. No profiles, search or new mod.
- **DIE**: one preset object; the hidden predicate is used for the tree and the agent lists from one place.
- **SOLID**: the rail decides visibility; menus present choices; hc keeps state. The focus feature does not touch lifecycle code.
- **Delete aggressively**: texture, lone-pane header, pane toolbar buttons, branch tails on rows and the always-on quota summary go from the clean layout.
