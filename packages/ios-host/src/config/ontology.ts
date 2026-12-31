// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const IOS_HOST_OBJECTS = Object.freeze([
  { object: 'HostNode', idField: 'hostId', authorityStore: '~/.zterm/config.json', derivedViews: '/health,/status,/api/status', owner: 'host_node', stateful: true },
  { object: 'ConnectionRoute', idField: 'routeId', authorityStore: 'AndroidConnectionService/ClientTransportMux', derivedViews: 'ConnectionSnapshot,NetworkBadge', owner: 'connection_route', stateful: true },
  { object: 'WorkspaceLayout', idField: 'layoutId', authorityStore: 'synced-layout', derivedViews: 'WorkspaceLayoutLibrary,MacWorkbench', owner: 'workspace_layout', stateful: true },
  { object: 'InputQueue', idField: 'batchId', authorityStore: 'ReliableInputQueue', derivedViews: 'MuxChannelSend', owner: 'input_queue', stateful: true },
] as const);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const IOS_HOST_RELATIONS = Object.freeze([
  { from: 'HostNode', relation: 'owns', to: 'ConnectionRoute', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'WorkspaceLayout', cardinality: '0..64', direction: 'downward' },
] as const);
