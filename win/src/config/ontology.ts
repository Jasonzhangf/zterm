// @policy-table
// @table:objects module=zterm_win
export const WIN_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'WindowsWorkbench', idField: 'workspaceId', authorityStore: 'windows-workspace.ts', derivedViews: 'WindowsDesktopApp', owner: 'win_workspace', stateful: true },
  { object: 'WindowsProfile', idField: 'profileId', authorityStore: 'windows-profile-store.ts', derivedViews: 'WindowsSidebar', owner: 'win_profile', stateful: true },
  { object: 'WindowsTerminalSession', idField: 'sessionKey', authorityStore: 'windows-terminal-registry.ts', derivedViews: 'MacTerminalView', owner: 'win_session', stateful: true },
  { object: 'WindowsFileBrowser', idField: 'panelId', authorityStore: 'WindowsFileBrowserPanel.tsx', derivedViews: 'FileBrowserView', owner: 'win_files', stateful: true },
]);

// @table:relations module=zterm_win
export const WIN_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'WindowsWorkbench', relation: 'owns', to: 'WindowsProfile', cardinality: '0..64', direction: 'downward' },
  { from: 'WindowsWorkbench', relation: 'owns', to: 'WindowsTerminalSession', cardinality: '0..32', direction: 'downward' },
  { from: 'WindowsWorkbench', relation: 'owns', to: 'WindowsFileBrowser', cardinality: '0..8', direction: 'downward' },
]);

// @table:decisions object=WindowsWorkbench module=zterm_win
export const WINDOWS_REMOTE_ACCESS_DECISION_ROWS = Object.freeze([
  { state: 'connecting_remote', fact: 'cleanup_requested', op: 'windows.workspace.cleanup_runtime', escalation: 'none', terminalStatus: 'cleaned_up', showFileBrowser: false },
  { state: 'connecting_remote', fact: 'profile_missing', op: 'windows.profile_store.select', escalation: 'select_profile', terminalStatus: 'awaiting_profile', showFileBrowser: false },
  { state: 'connecting_remote', fact: 'transport_disconnected', op: 'windows.session_transport.bind_shared', escalation: 'reconnect_bridge', terminalStatus: 'reconnecting', showFileBrowser: false },
  { state: 'connecting_remote', fact: 'connected_with_files', op: 'windows.file_browser.project', escalation: 'none', terminalStatus: 'ready', showFileBrowser: true },
  { state: 'connecting_remote', fact: 'connected_terminal_only', op: 'windows.shell.render_shared_terminal', escalation: 'none', terminalStatus: 'ready', showFileBrowser: false },
]);

export const WINDOWS_REMOTE_ACCESS_OWNER_BINDINGS = Object.freeze([
  Object.freeze(['windows.profile_store.select', 'src/windows-profile-store.ts', 'createWindowsProfileStore'] as const),
  Object.freeze(['windows.profile_store.resolve_target', 'src/windows-profile-store.ts', 'resolveTarget'] as const),
  Object.freeze(['windows.session_catalog.list', 'src/windows-terminal-session.ts', 'createWindowsSessionControl'] as const),
  Object.freeze(['windows.sidebar.project', 'src/WindowsDesktopApp.tsx', 'WindowsSidebar'] as const),
  Object.freeze(['windows.session_transport.bind_shared', 'src/windows-terminal-session.ts', 'openBridgeConnection'] as const),
  Object.freeze(['windows.workspace.compose', 'src/windows-workspace.ts', 'splitWindowsWorkspace'] as const),
  Object.freeze(['windows.shell.render_shared_terminal', 'src/WindowsDesktopApp.tsx', 'MacTerminalView'] as const),
  Object.freeze(['windows.statusbar.project', 'src/WindowsStatusBar.tsx', 'WindowsSessionStatus'] as const),
  Object.freeze(['windows.file_browser.project', 'src/WindowsFileBrowserPanel.tsx', 'WindowsFileBrowserPanel'] as const),
  Object.freeze(['windows.workspace.cleanup_runtime', 'src/windows-workspace.ts', 'closeWindowsWorkspaceTarget'] as const),
]);
