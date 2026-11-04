# Frantss Clean: Pen design brief

## User request and scope

The user asked for a new Herdr layout that preserves most current features, is cleaner by default, and puts advanced/specific features behind intentional entry points. Use installed Stencil Tern as a reference for organization and restraint, not its branding or a web dashboard. The user explicitly requested a Claude agent using the Pen CLI and MCP and loading https://unpkg.com/@pen.dev/cli@0.3.14/SKILL.md.

Visual scope: **transparency and blur are out of scope**. Use opaque surfaces throughout. This overrides every glass/transparency instruction in the older proposal and inventory. Do not fake glass with a wallpaper, gradients, shadows or overlays. Keep the Tern-inspired hierarchy, spacing and quiet chrome.

This task produces an editable design and previews, not implementation. Do not change source mods, layouts, themes, settings, key bindings, the user's live Herdr state or the ACP stash.

## Authoritative references

- `output/clean-layout-design-proposal.md`: current functional decisions, workspace visibility semantics, menu destinations and state rules.
- `designs/frantss-clean/workspace-management.md`: the approved workspace-management extension, including user decisions, complete flows and safety constraints. Read it before extending the Pen document.
- `output/clean-layout-feature-inventory.md`: current features and preservation checklist. Panel interiors keep their existing capabilities; this task redesigns their placement and host chrome, not five independent applications.
- `themes/frantss-dark.json`, `themes/frantss-light.json`: current semantic colors, violet accent and status tokens. Preserve recognizable status meanings.
- `/tmp/frantss-tern-reference/frantss-tern-reference/`: available Tern organization references; inspect the directory before choosing images.
- `/tmp/frantss-tern-glass-reference/frantss-tern-glass-reference/`: Tern spacing/chrome references only; ignore the transparency.
- `/tmp/hlcap-vYMS1C/evidence/capability-verdicts.json`: measured native capabilities, with further detail in `bc-results.json` and `glass-results.json` beside it.

## Settled functional design

- Additive name: `frantss-clean`. Existing `frantss` remains unchanged.
- Keep one rail and the workspace tree. No top-strip/inbox replacement.
- Header: current-location breadcrumb with active branch ahead/behind. Direct labeled Files and Changes controls. Panels menu contains Agents, History and GitHub, with visible action count when nonzero. Open beside pane exposes all five tools without an undiscoverable modifier-click.
- Clean starts with all panels closed, independently of existing layout panel state.
- Rail: bounded, non-collapsible Attention (up to five visible rows, independent scroll); then the independently scrolling workspace tree; collapsed Working, Idle and Recently closed sections; one footer row with more menu and Settings.
- Attention contains pinned, then blocked, then unread agents from shown workspaces. A pinned working agent is not urgent. Urgent count includes blocked and unread only. Static icon plus word, no pulse or status-colored row backgrounds.
- Focused agent context usage remains visible on its tree row, and its Attention row when present. Do not confuse session context with account quota.
- Workspaces can be Shown or Hidden. Hiding changes only this screen's rail visibility: it never stops, closes, parks, settles or unpins anything and never changes unread state or global navigation order. New workspaces are shown by default.
- Workspace picker is grouped by machine, includes open and saved workspaces, check states, counts, Show all and Done. No search, profiles or smart prioritization.
- Hidden workspaces with blocked/unread agents produce one compact global hidden-attention badge. Its popup lists those agents and their location. No hidden agents expand into the normal Attention list.
- Entering a hidden workspace temporarily shows it with a Hidden marker. Saved visibility and counts do not change. An all-hidden rail has an explicit Show all recovery action and Choose workspaces entry point.
- Quota is absent from the footer below 90%; at 90% or above show the existing warning and reset time. Full usage, stale/unavailable states and refresh stay under the more menu.
- A lone pane has no header. Split panes have minimal icon/name/state headers and an accent focus edge, without action buttons. Pane menus and existing shortcuts retain split, zoom, rename, close and Move to new tab.
- Advanced workspace actions remain reachable from context menus and the new manager: new thread/terminal, exact launch machine and checkout, saved-folder management and worktree discovery/maintenance. Destructive actions retain confirmations. Settings, Add machine, Usage, themes and keybind help remain reachable.
- At constrained width, preserve the inspector and usable terminal space. Hide the rail only when needed and restore it only if the layout hid it. Explicit user visibility wins. Keep the attention chip available when the rail is hidden. Do not silently turn an inspector into a split terminal pane.

## Approved workspace-management extension

The user has approved the feature contract in [workspace-management.md](workspace-management.md). Extend the existing Pen document with those management flows while preserving the accepted layout artboards and the quick visibility picker. The parent preserved the layout-only source as `revisions/01-layout-only.pen`; do not modify that revision.

## Visual deliverables

Use one coherent visual system, not competing directions. Include editable artboards covering:

1. Quiet default, dark theme, one terminal and panels closed; quota below threshold absent.
2. Same default in light theme.
3. Workspace picker plus hidden-attention entry point, with internally consistent counts.
4. Hidden-attention popup and a visited hidden workspace, without changing saved shown/hidden counts.
5. Split panes plus an open Changes or Files inspector at a wide width; minimal pane headers and focus treatment.
6. Constrained-width inspector state with rail auto-hidden and the attention chip preserved.
7. All-workspaces-hidden recovery state.
8. Compact menu/state details sufficient to locate Panels, open beside pane, pane actions, advanced workspace actions and the >=90% quota warning without crowding the default.

These are states of the same layout, not new features. Use illustrative session/terminal content, not screenshots of live private conversations. Mark fixture data as illustrative in the design notes and keep counts consistent across related views.

Save an editable multi-artboard `.pen` document and clear PNG exports under `designs/frantss-clean/`. Use real editable layers, text, meaningful names, reusable components/tokens where useful, and opaque fills. Avoid a flattened screenshot as the design itself. Provide a contact sheet if it helps review, plus individually readable exports.

## Native feasibility and verification

Herdr 0.1.12 / core 0.1.17 supports lone-header suppression, split headers, rail toggle, live menuList updates, app-local persisted shared state, theme-aware backgrounds and on_size_change geometry. Native minimum sizes clamp individual nodes but do not prevent a row overflowing, so show the explicit narrow-window behavior.

Do not rely on undocumented blur, browser-only effects, CSS font-weight hierarchy or hover-only access. In current Herdr mods, stronger font weights have rendered as regular; use size, spacing and contrast for hierarchy. Sans UI type and mono terminal text follow the approved Tern direction. Keep body text readable, state discernible without color alone, visible keyboard focus, and menu/hover actions reachable from the keyboard.

Inspect every exported artboard using Pen screenshots/rendering and fix clipped text, low contrast, overlapping controls, inconsistent counts and lost feature destinations. Report the final files, tool paths used (both CLI and MCP), the exact skill loaded, and any unresolved limitations. Do not claim a generated design is a working native implementation.
