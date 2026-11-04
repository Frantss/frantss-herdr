# Workspace management: approved feature contract

Design scope for `frantss-clean`, approved after the workspace-management questions. This extends `brief.md`; it does not implement a manager or change the existing Herdr layout. Transparency, blur and ACP remain out of scope.

## User decisions

| Decision        | Approved choice                                                                                                 |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| Workspace model | One repository/folder on one machine, not a multi-folder project.                                               |
| Creation        | Existing folders and cloning Git repositories. No new-repository initialization or hosted-repository creation.  |
| Machines        | Local and connected machines, with disconnected/retry states.                                                   |
| Lifecycle       | No workspace-wide stop/close action. Existing per-space/per-agent actions remain available outside the manager. |
| Surface         | Retain the quick visibility picker; add a larger Manage workspaces dialog. No dedicated manager tab.            |

## Meaning and invariants

- Retain the existing identity model: the repository's shared Git directory on its machine, or the folder/place when it is not a repository. Linked worktrees are one workspace. Independent clones are separate workspaces even when they have the same origin URL; the same path on two machines is also distinct.
- A saved workspace is a bookmark, not a process. Open spaces/tabs/agents are detected independently. Forgetting a bookmark can leave an open workspace visible.
- Show/Hide, metadata, ordering, search and manager visibility never stop, close, park, settle, unpin or mark agents read. Global space/agent navigation remains unfiltered.
- Preserve the existing clean visibility rules: new workspaces are shown by default; visiting a hidden workspace does not change saved visibility or counts; hidden attention stays in its badge.
- Saved library metadata and visibility preferences are per Herdr app. Do not imply that they synchronize through hc or are written into repository configuration.
- Existing `frantss` behavior must remain safe. Its saved-workspace records currently contain only a local `folder`; implementation must not feed remote paths to that old local-only reader as though they were local folders.

## Entry points and surface

- Workspaces count/header retains the compact Shown/Hidden picker. It remains a quick chooser, not an administration screen, and does not gain search or profiles.
- Add a labeled **Manage workspaces…** route from that picker and the global More menu.
- The rail's add control offers **Add folder…** and **Clone repository…**. Workspace context menus offer **Manage workspace…**, opening the dialog with that workspace selected.
- The manager is a dialog with a workspace list and selected-workspace details. Keep the quiet rail and default terminal layout unchanged when it is closed.
- Provide a constrained-width dialog arrangement, scrolling and visible keyboard focus. No action depends only on hover or dragging.

## Library and organization

- List saved and detected-open workspaces, grouped by machine. Show display name, location/machine, saved versus detected-only, Shown/Hidden, open-space/session counts and attention summary.
- Search names and paths inside the manager only. Search is temporary filtering, not a change to rail visibility or saved state.
- Open/reopen a saved workspace, or focus its existing open location without creating an accidental duplicate. Opening a hidden workspace follows the visiting rule unless the user explicitly chooses Show in rail.
- Edit a display alias, avatar initials and a preset color. These are presentation metadata, never folder, Git repository or machine renames. Provide a way to restore the derived name/appearance.
- Offer 16 named color presets spanning warm, cool and neutral hues, with opaque light/dark variants. Keep the palette in Appearance; identify selection with a checkmark as well as color, and provide a distinct keyboard-focus indicator. Workspace colors do not encode agent status.
- Reorder within a machine group, with keyboard-accessible Move up/down as well as any drag affordance. Reordering cannot move a workspace to another machine or change global agent order. Clear search before reordering the full list.
- Allow Show/Hide, Show only this workspace and Show all. Preserve the all-hidden recovery state and hidden-attention counts.

## Add existing folder

- Choose the machine first. Local uses Herdr's existing system folder picker; also make the chosen full path visible before saving/opening.
- Remote uses a connected-machine selector and path input with validation. The current native `pickFolder()` is local-only: do not draw an OS remote-folder picker as an available feature. Do not build a remote file-browser product for this scope.
- Validate directory accessibility on the selected machine. Explain missing paths, permission failures and disconnected machines without replacing unknown values with zero/empty results.
- Detect an already-known folder/repository family on that machine. Offer the existing workspace or checkout instead of creating a duplicate saved entry. A matching path on another machine is not a duplicate.
- Saving and opening are explicit choices. Do not launch an agent as a side effect of adding a bookmark. New entries default to Shown; an explicit Hide choice may override that.

## Clone repository

- Support a Git source URL (HTTPS or SSH), target machine, destination parent and editable destination-folder name. Display the resulting full destination and machine before starting.
- Validate the destination. Never overwrite or merge into a nonempty directory. A workspace is added/opened only after a successful clone and validation.
- Show the clone's actual phase and available Git progress/logs. Do not promise a fabricated overall percentage or immediate completion. Fixture progress is illustrative in the design.
- The clone is a background operation: closing the manager does not cancel it. Provide a way to return to an active clone from the workspace-management entry point.
- Authentication belongs to Git on the target machine. Show an authentication-required state and an **Open clone terminal** route for interactive Git/SSH prompts. Do not collect passwords, tokens or private keys in this dialog, and do not automatically accept SSH host keys.
- Success offers Open workspace and keeps the new bookmark. Failure offers a concrete recovery route (retry when appropriate, inspect logs, or choose another destination).
- Losing the remote connection does not prove the clone failed or stopped. Show status unknown and reconnect/check the original job before offering another clone; do not start duplicate jobs on a blind retry.
- Explicit Cancel stops only that clone job, never existing workspace sessions. If a partial destination remains after Git exits, show its path and preserve it; do not add automatic repository-folder deletion or cleanup.

## Workspace details and worktrees

- Show the selected workspace's full machine/location, repository versus plain-folder status, visibility and display customization. Keep live session information separate from these settings.
- For repositories, expose main and linked checkouts with branch, path, open/dirty/locked state and loading/stale/unavailable states.
- Reuse current routes to open a checkout, create/open a worktree and start a thread in the exact machine/checkout. Keep target clarity before any launch.
- Retain existing single/batch worktree-removal eligibility checks and preview/confirmation. Main, open/opening, dirty and locked checkouts, and checkouts containing submodules, are not removable. Recheck before deletion; results distinguish removed and skipped.
- Worktree-removal copy must say that checkout contents, including ignored files, are deleted while the Git branch is kept. This is the existing guarded exception, not permission for a general Delete workspace action.

## Forget and recovery

- Use **Forget saved workspace…**, not ambiguous Delete workspace or Close workspace labels.
- Confirm that the action removes the saved bookmark/display customization, not files or running sessions. Keep Shown/Hidden preferences separate from this action.
- A detected-open workspace remains available after Forget; explain this in the result rather than pretending it disappeared. Forget is unavailable for a detected-only workspace; offer Save workspace instead.
- Missing saved local folder: explain the missing path, offer Locate folder and Forget. Correcting a bookmark never changes the cwd of a running session or silently retargets its history.
- Remote unavailable: preserve the saved location and metadata, indicate disconnected/unknown state, and offer retry or the existing machine-connection route. Do not run validation, clone or worktree mutations against an offline machine.
- Duplicate recovery must not silently merge unrelated saved entries or discard metadata. Offer the already-known workspace instead.

## Explicit exclusions

No multi-folder projects, collections, favorites system, archive lifecycle, workspace-wide stop/close, general repository-folder deletion, workspace templates/startup commands/environment settings, credential storage, new SSH administration UI, Git initialization, hosted repository creation, visibility profiles, collaboration or cloud synchronization.

## Design deliverables

Extend the existing editable `frantss-clean.pen` and reuse its components, tokens, opaque surfaces and regular-weight type. Preserve the nine accepted artboards except for the necessary management entry points and revised Forget wording.

Cover these complete flows with as few readable additional artboards/detail boards as needed:

1. Manager overview and selected details, dark and light, plus a constrained-width arrangement.
2. Add an existing local folder and a connected-remote path, including validation and duplicate handling.
3. Clone setup, progress/authentication, success, error and explicit cancellation/partial-destination states.
4. Edit alias/avatar/color and reorder a workspace without changing its folder/machine or running sessions.
5. Worktree details and the existing guarded cleanup preview/confirmation/result.
6. Missing-folder location correction and disconnected-machine recovery.
7. Forget confirmation and the detected-open result, including the opposite Save workspace action for detected-only rows.
8. Update quick picker, add control and menus so every new route is discoverable without crowding the default.

Keep fixture counts internally consistent. If an add/clone success starts from the prior 7-workspace fixture, it creates an eighth workspace and defaults to Shown; state explicitly when boards depict separate branches of that flow. Do not reuse old 3-of-7 counts on a successful new-workspace state.

Save the updated editable document, individually readable PNGs, a workspace-management contact sheet and updated design notes. Use both Pen MCP and authenticated Pen CLI 0.3.14, load the exact linked Pen skill, save before export, and verify a fresh headless reopen/export from the saved file. These remain design mockups, not claims of working native behavior.
