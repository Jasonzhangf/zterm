// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const HARMONY_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'HostNode', idField: 'hostId', authorityStore: '~/.zterm/config.json', derivedViews: '/health,/status,/api/status', owner: 'host_node', stateful: true },
  { object: 'WorkspaceLayout', idField: 'layoutId', authorityStore: 'synced-layout', derivedViews: 'WorkspaceLayoutLibrary,MacWorkbench', owner: 'workspace_layout', stateful: true },
  { object: 'FileHubItem', idField: 'itemId', authorityStore: '~/.zterm/file-hub-config.json', derivedViews: '/v1/file-hub/items,FileHubDrawer', owner: 'file_hub', stateful: true },
  { object: 'ReleaseUpdate', idField: 'version', authorityStore: 'ReleaseUpdateClient', derivedViews: 'UpdatePromptView', owner: 'release_update', stateful: true },
] as const);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const HARMONY_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'HostNode', relation: 'owns', to: 'WorkspaceLayout', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'FileHubItem', cardinality: '0..4096', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'ReleaseUpdate', cardinality: '0..16', direction: 'downward' },
] as const);
