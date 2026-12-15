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
