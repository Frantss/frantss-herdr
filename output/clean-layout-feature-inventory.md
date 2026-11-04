# Current layout feature inventory

Scope: the `frantss` layout, its custom chrome, five tool panels, launchers and context menus. This is research for a new layout, not an implementation or a full accessibility audit. No features below are proposed for deletion. Source behavior is distinguished from the live screenshot.

## Observed layout

- Live app: `frantss`; `herdr-app status` returned no errors. Screenshot: `/tmp/frantss-layout-before.png`.
- `layouts/frantss.json:15-44`: 40 px top row, including a fixed 560 px toolbar allocation.
- `layouts/frantss.json:50-64`: 240 px navigation rail, resizable from 160 to 400 px.
- `layouts/frantss.json:74-98`: active tab's terminal panes; always-visible 28 px pane headers, border, rounded corners, 12 px inter-pane gap. Work area also has 12 px padding/gap.
- `layouts/frantss.json:102-147`: Files, Changes, Agents, History and GitHub share one right panel; 368 px initially, 280–900 px range; hidden in the layout JSON.
- `mods/frantss-toolbar/main.ts:86-115`: selected panel/open state is restored per space. The live screenshot shows Files open, not the clean-install default.
- Light/dark themes, Geist Mono terminal and UI type, textured chrome, transparent terminal background and window dragging: `layouts/frantss.json:163-186`.

## Feature inventory and existing access

### 1. Project/workspace navigation

- Saved workspace folders, including closed workspaces that can be reopened.
- Automatically grouped repository checkouts/worktrees on the same machine; non-repositories grouped by folder.
- Workspace initials/colors, name, total count and urgent status summary.
- Open/collapse workspace groups; current space/tab/pane selection markers.
- Main checkout versus linked worktree indication; branch name plus commits ahead/behind.
- Space → tab → pane nesting; a single-pane/single-tab space compresses into one row.
- Inactive spaces initially collapsed; active space expanded unless explicitly closed.
- Add workspace using a folder picker; keep/remove a saved workspace; new space for its folder.
- Workspace/branch/tab breadcrumbs with contextual menus.

Sources: `mods/frantss/main.ts:661-693,1068-1193,1475-1795,1948-1955`; `mods/frantss-workspace/main.ts:15-31`.

### 2. Agent attention and monitoring

- Global Pinned, Needs you, Unread, Working and Idle groups; empty groups omitted; groups collapsible.
- Agent provider/program icon, session/pane name, originating workspace/space, state, time in state.
- Focused agent's context usage: percentage/bar when the provider exposes a window, token count for Claude; unknown context hidden.
- Agent navigation order follows the global group order.
- Open-PR chip per live/retained agent, colored by urgent PR status, opens GitHub's agent list.
- Pin/unpin and mark unread use shared terminal state across clients.
- Focus agent, peek terminal, reply, interrupt while working, copy terminal address/folder and confirmed kill.
- Hover/focus quick actions and context menus.

Sources: `mods/frantss/main.ts:144-148,458-507,1382-1456,1481-1488,1919-1996`; `mods/frantss-menu/main.ts:106-131`; `README.md:74-102,137-153,328-337`.

### 3. Tabs and panes

- Select tabs/panes, split right/down, focus neighboring panes, zoom/unzoom, close pane.
- Move a terminal pane into a new tab; rename pane independently of tab; rename tab and space.
- User names persist; unnamed one-pane tabs can follow pane/program names.
- Settle a tab without stopping its terminals; expand settled tabs and restore them.
- A settled tab returns when its agent needs attention or has unread output.
- Pane header: program icon, title, branch/folder, status and split controls; move-to-tab/zoom/close for multi-pane tabs.
- Send right-clicks to terminal program or retain Herdr's menu; Shift-right-click escape route.
- Park a child/agent back under its parent (Send back), keep a detached child as a tab, remove finished child records.
- Cmd+W closes focused pane in multi-pane tabs; otherwise confirms tab closure. F2 renames tab, Shift+F2 space, if repo bindings are installed.

Sources: `mods/frantss/main.ts:421-455,1492-1685,2296-2369`; `mods/frantss-menu/main.ts:155-172,193-274`; `mods/frantss-toolbar/main.ts:58-81`; `keys.json:1-7`; `README.md:92-102`.

### 4. Launchers

- Start a terminal or any installed known agent; installed-agent detection and unavailable/error/loading states.
- Contextual New thread: Local or Worktree, showing exact checkout/folder/machine target.
- Project-level launch prefers the open main checkout identified by Git; otherwise first open checkout.
- Local launch creates a tab in the specified checkout, or opens a space if necessary.
- Worktree launch opens Herdr's existing worktree dialog with the selected agent.
- General new menu: terminal, agents, new space, new worktree and open worktree, with keyboard accelerators.
- Open local project/folder/file in discovered external apps.
- Codex starts/resumes with `--no-daemon`; OMP, Pi, Claude and other known agents retain their own launch/resume behavior.

Sources: `mods/frantss-thread/main.ts:1-147`; `mods/frantss-new-menu/main.ts:60-157`; `mods/frantss-open/main.ts:1-69`; `shared/agent-launch.ts`; `README.md:69-72,104-111`.

### 5. Worktree discovery and maintenance

- Other worktrees disclosure under each open repository, including checkouts made outside Herdr.
- Count, explicit refresh, periodic refresh while expanded, stale/unavailable/loading/empty states.
- Open checkout, start thread in it, remove eligible linked worktree with confirmation.
- Bulk remove eligible worktrees with a preview/confirmation and removals/skips report.
- Never remove main, open/opening, dirty, locked or submodule worktrees; recheck before deletion.
- Removal deletes checkout contents including ignored files but preserves the Git branch.
- Existing New/Open/Remove worktree dialogs also available through space/new menus.

Sources: `mods/frantss/main.ts:695-767,846-1022,1798-1906`; `mods/frantss-menu/main.ts:143-153`; `README.md:113-135`.

### 6. Recently closed sessions

- Retain local closed agents and show session age/history.
- View terminal history even if no saved working folder exists.
- Resume supported provider's session picker in saved folder; unavailable without a folder.
- Open-PR links retained until forgotten.
- Forget history with confirmation; independently scrollable list, capped to five visible rows.

Sources: `mods/frantss/main.ts:543-659,2236-2264`; `mods/frantss-menu/main.ts:182-192`; `README.md:109-111`.

### 7. Usage

- Claude and Codex subscription quota consumed.
- Collapsed footer summary: provider's most-used window, reset time when at least 90%.
- Expanded: all windows, percentage/bar, reset times, refresh age and errors.
- Automatic five-minute refresh and manual refresh; stale last-known values, expired-window handling.
- Distinct from the focused session's context usage.

Sources: `mods/frantss/main.ts:509-533,2063-2233`; `README.md:137-153`.

### 8. Tool-panel shell

- Five persistent toolbar labels: Files, Changes, Agents, History and GitHub.
- Changed-file and GitHub-action counts; active panel indication.
- Click toggles/selects the right panel; Option-click opens the same tool beside a terminal as a real split pane.
- Right-panel selection/open state remembered per space.
- Panel follows focused terminal's folder and machine; focusing a mod pane preserves the previously followed terminal where possible.
- Hidden copies avoid unnecessary panel work; standalone pane copies work while visible.

Sources: `mods/frantss-toolbar/main.ts:29-35,86-115,191-282`; `shared/panel.ts:13-75`.

### 9. Files

- Directory tree, file-type icons, Git marks and ignored-file dimming; live refresh/polling.
- Text/code read-only preview with syntax language detection, Markdown rendered/source toggle, image preview (local), file-loading/error/unsupported states.
- Open/edit file in Fresh terminal editor; local VS Code button; discovered external-app submenu.
- Expand/collapse directories; copy absolute/relative path.
- Create file/folder, inline rename with conflict checks, move to Trash with confirmation.
- Explicit listing/preview limits and error messages, remote text browsing and remote-aware operations; local-only OS integrations hidden when unavailable.

Sources: `mods/frantss-files/main.ts:109-155,265-292,592-676,748-845,874-925,1011-1150,1343-1455`; `mods/frantss-files/menu.ts:20-48`; `README.md:59-67`.

### 10. Changes and review

- Working-tree staged/unstaged/untracked files, additions/deletions, flat-list/tree toggle, folder disclosures and totals.
- Syntax-colored diff preview, staged versus unstaged diff and new-file contents.
- Stage/unstage file, folder or section; confirmed discard of unstaged changes; untracked files go to Trash.
- Commit draft/message, Commit or Commit all (stages all when none staged), amend last commit.
- Sync pulls then pushes; Publish when no upstream; ahead/behind counts.
- Stash and pop latest stash.
- Add/edit/remove line review comments; review note, choose target agent, send review, discard review.
- View / turn selector: Working tree or recorded Turn changes; previous/next recorded request, snapshot reload and explicit read-only historical view. Historic changes do not expose staging/commit/comment mutation.
- Live watching, per-place cached state, errors/loading/not-a-repository and unavailable-recording states.

Sources: `mods/frantss-changes/main.ts:604-835,1188-1287,1456-1730,1766-1931,2117-2249,2287-2385`; `README.md:213-221`.

### 11. Agent graph

- Parent/child agent and terminal hierarchy, shared agents and detached subagents.
- Workspace, Space, Tab and All scopes with counts.
- Tree presentation; automatically falls back to outline when too narrow.
- State, duration, exit code/reason; focus/open terminal, peek, working-agent interrupt and full context menu.
- Blocked-agent question preview, direct reply or Enter/Esc actions.
- Fold/unfold descendants; retained recent finished children, Clear hides finished records without deleting hc history.
- New agent launcher.

Sources: `mods/agent-graph/main.ts:99-104,476-582,600-697,734-855`.

### 12. Git History

- Commit graph with branches/tags, subject, author, short hash and date.
- Current branch or All branches scope; refresh and history-changed notice.
- Select commit, collapsible metadata/message and changed-file details, select file for read-only diff, Back.
- Keyboard commit/file navigation and refresh; diff size warning, loading/empty/error states.

Sources: `mods/git-history/main.ts:470-526,529-619,646-828,831-994`.

### 13. GitHub

- Repository PR Inbox groups for failed CI, comments, requested review and ready PRs; ongoing linked agents shown separately.
- PR details, checks/reviews/conflicts/comments and browser links.
- Start an agent to fix CI, address comments or review; select provider, select multiple tasks and batch launch, extra confirmation above three agents.
- Existing launch policy: agents commit, do not push automatically; ready-to-merge opens GitHub rather than merging in-app.
- Agents tab lists tracked live/closed agent PRs (open, merged, closed), status urgency and source association; focus live agent and supported retained-session actions.
- Per-agent PR chips open this tab; updates/error/stale/loading and authentication/tool prerequisites.
- Remote agent PR attribution is not currently tracked by the local-gh tracker.

Sources: `mods/github/main.ts:45-64,400-465,529-658,832-987,1009-1150,1175-1243`; `mods/github/github.ts:39-50`; `README.md:328-337`.

### 14. Global app and accessibility routes

- Settings and Add machine are fixed rail-footer rows.
- Light/dark theme pair, native app settings, window controls and draggable chrome.
- Contextual menus plus global New space, keybind help and theme choices.
- Rail keyboard traversal (Up/Down/Home/End, activation, disclosure), Shift+F10 context menus; menu navigation and Escape dismissal.
- Native pane.go navigation includes visible Files, Changes and Git History; existing shortcuts must not be accidentally intercepted by terminal text input.
- Remote machine context is preserved in spaces, launches and followed tool panels. Session lifecycle belongs to hc, not to panel visibility.

Sources: `mods/frantss/main.ts:769-844,2266-2293`; `mods/frantss-menu/main.ts:275-283`; `mods/frantss-toolbar/main.ts:283-291`; `README.md:74-90`; `layouts/frantss.json:175-195`.

## Current crowding, evidence and design implications

- Same sessions appear in workspace nesting and global status lists: `mods/frantss/main.ts:1662-1685,1948-1996`; visible in the live screenshot. Keep one primary navigation representation; expose a separate global attention view without duplicating every working/idle session by default.
- Context repeats in breadcrumb, tree, agent tail and pane header: `mods/frantss/main.ts:1099-1193,1531-1565,1925-1943,2296-2320`. Show full location once, details on demand; retain machine/checkout clarity before actions.
- Fixed five-tool strip reserves 560 px even when tools are closed: JSON/header and toolbar references above. Promote the common tools and group specialist tools.
- Recently closed, quota, Settings and Add machine compete with working sessions for rail height: `mods/frantss/main.ts:2046-2056,2236-2293`. Move occasional tasks behind visible labelled entry points.
- These are hierarchy recommendations, not verified accessibility failures or measured productivity claims.

## Tern reference identity

The installed `/Applications/Tern.app/Contents/MacOS/tern --help` identifies Stencil Tern, with `https://docs.stencil.so/tern/` documentation. `tern.build` is a different namesake product and is not used as the design reference. Native isolated reference rendering and its resulting observations are recorded separately in the design proposal/report.

## Native Tern observations

Ran the installed Stencil Tern binary's isolated `shot` mode with a temporary scenario, at 1280×800 in dark appearance. It exited 0 and produced four screenshots. Headless mode uses unsaved default settings and deterministic shell data; it does not show or alter the user's existing Tern sessions. The ordinary `ctl state` route was unavailable because no control socket existed.

Evidence directory: `/tmp/frantss-tern-reference/frantss-tern-reference/`.

- `single-dark.png`: one quiet top strip, session selector, tab, plus and compact tool controls. No sidebar or right panel in this default render; terminal fills the remaining space.
- `split-dark.png`: two terminal surfaces; a thin active-pane top edge rather than repeated action-filled pane headers.
- `palette-dark.png`: on-demand commands and navigation, with All, Commands, Files, Sessions and Hosts scopes and keyboard hints.
- `vertical-tabs-dark.png`: optional single left tab list, grouped by session, with a bottom filter; no second duplicate status-group list.

Applicable inspiration: progressive disclosure, one primary navigation list, active-pane emphasis with little chrome, optional sidebars and explicit command discovery. This is not a request to add Tern's unrelated editors, databases, canvases, browser blocks or other product features.

Primary documentation: [navigation](https://docs.stencil.so/tern/scripts/navigation.md), [terminal and attention](https://docs.stencil.so/tern/scripts/terminal.md), [Files](https://docs.stencil.so/tern/scripts/files.md), [script isolation](https://docs.stencil.so/tern/scripts/index.md).

### Glass material follow-up

After the user's visual-direction decision, ran an additional isolated native Tern scenario with vertical tabs, `style glass` and `glass 80`, in both appearances. It exited 0 and produced four screenshots under `/tmp/frantss-tern-glass-reference/frantss-tern-glass-reference/`. Inspected `glass-rail-dark.png`, `glass-rail.png` and `glass-palette-dark.png`.

Observed: subtle neutral translucency, quiet edges and a more opaque terminal surface. PNG alpha inspection confirms transparency in the dark capture; the light chrome sample was opaque. The command's `80` is not a measurement of each rendered surface's final opacity. These offscreen captures do not establish native desktop blur, nor that Herdr supports the same compositor material. The design must preserve readable terminal content and a solid fallback; do not substitute a wallpaper image for real transparency.
