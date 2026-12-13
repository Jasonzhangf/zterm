# Android Workspace Book

Date: 2026-12-13

## Purpose

The Android client needs one workspace book that owns workspace order, the selected workspace, each workspace's split layout, pane content bindings, and focused pane. Each workspace remains independent while existing TUI session/runtime owners continue to create and restore real sessions.

## Ownership

- `useWorkspaceBook` owns book state and accepts typed user intents.
- `workspace-persistence` owns serialization, validation, and migration from the existing single TUI workspace and last stream page.
- `split-tree-workspace` and the existing terminal workspace operators own split geometry and layout operations.
- App/page-state maps the book's selected page to the existing terminal route. `TerminalPage` projects the selected page and emits intents.
- Existing connection, TUI restore, stream, host browser, and overlay owners retain resource lifecycles. A pane stores stable references only, never credentials, transport objects, live stream ids, or stale rectangles.

## Rules

1. A runtime session list is an observation. An empty or incomplete list cannot delete saved panes or bindings.
2. Attaching content requires an explicit target workspace and pane. Sessions are never copied into every workspace by global synchronization.
3. Workspace switching changes only the selected page projection. Each page retains its own split tree, content references, and focus.
4. Restoring stream content resolves a stable target against the current host directory. A missing target leaves an actionable error in that pane and does not affect other panes.
5. The first run with no book shows a compact create action and settings/restore controls. Host selection appears only after an explicit add-content action.
6. The mobile tab strip keeps the add control and selected tab reachable at narrow widths. Split actions operate on the selected pane.
7. Existing TUI interaction and legacy persisted layouts remain supported during migration.

## Execution path

`App` loads persisted book -> restore owner materializes existing TUI sessions and directory observations -> `useWorkspaceBook` retains unresolved references and resolves available projections -> page-state selects terminal when auto-restore is enabled -> `TerminalPage` renders the active workspace -> typed intents update the book -> persistence writes the complete snapshot.

The lifecycle belongs to `android-session-shell-lifecycle.graph.json`. This change fills the app route and workspace projection edges. Runtime resource creation and stream isolation remain with their existing owners.

## Display and stream lifetime

Each visible stream uses the workspace and pane IDs as its client slot. Changing
pages releases the previous page's streams. Returning opens the saved targets
against the current catalog. Opening the picker or adding a host in one pane
keeps the other panes mounted. A failed request stays in its originating pane.

The Mac service advertises one on-demand virtual display template. The user
selects a preset, the pane aspect ratio or explicit even dimensions. Android
and the host both use the AppSDK Table Engine rules in
`rust/crates/zterm-core/src/workspace_display.rs`. Android calls this Rust
code through the existing workspace Wasm module. Ordinary windows keep their
desktop capture path. A missing virtual display capability, invalid size or
occupied lease stops the request without capturing a physical desktop.

The Android update cannot install the Mac media service. The virtual target
requires a host build with this capability. Browser zoom on macOS uses discrete
keyboard commands. Native system touch injection and pen input are outside
this release.

When Android reports an authentication failure, the native connection service
owns that decision. The socket forwards the failure reason and retryability to
the mux lifecycle. The workspace shows the session error in the requesting
pane. Closing the socket must not turn a refused connection into a transient
disconnect, or replace its reason with a later generic error.
