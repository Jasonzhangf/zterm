import { WIN_ONTOLOGY_OBJECTS, WIN_ONTOLOGY_RELATIONS, WINDOWS_REMOTE_ACCESS_DECISION_ROWS } from './ontology.tables.generated';
// @policy-table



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

export { WIN_ONTOLOGY_OBJECTS, WIN_ONTOLOGY_RELATIONS, WINDOWS_REMOTE_ACCESS_DECISION_ROWS };
