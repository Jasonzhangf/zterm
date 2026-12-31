// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const DESKTOP_GATEWAY_OBJECTS = Object.freeze([
  { object: 'HostNode', idField: 'hostId', authorityStore: '~/.zterm/config.json', derivedViews: '/health,/status,/api/status', owner: 'host_node', stateful: true },
  { object: 'GovernanceRuntime', idField: 'runtimeId', authorityStore: 'DAGPipe/ChipNetlist', derivedViews: 'dagpipe-inspect,/api/dagpipe', owner: 'governance_runtime', stateful: false },
  { object: 'WorkspaceLayout', idField: 'layoutId', authorityStore: 'synced-layout', derivedViews: 'WorkspaceLayoutLibrary,MacWorkbench', owner: 'workspace_layout', stateful: true },
  { object: 'FileTransferJob', idField: 'transferId', authorityStore: '~/.zterm/uploads', derivedViews: '/api/transfers,FileTransferView', owner: 'file_transfer', stateful: true },
] as const);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const DESKTOP_GATEWAY_RELATIONS = Object.freeze([
  { from: 'HostNode', relation: 'owns', to: 'WorkspaceLayout', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'FileTransferJob', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'GovernanceRuntime', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'exposes', to: 'GovernanceRuntime', cardinality: '1..*', direction: 'forward' },
] as const);

// @table:decisions id=desktop_gateway.desktop_gateway_decision_rows object=GovernanceRuntime module=desktop_gateway
export const DESKTOP_GATEWAY_DECISION_ROWS = Object.freeze([
  { validWire: false, plan: 'INVALID_COMMAND' },
  { validWire: true, positiveGeneration: false, plan: 'INVALID_GENERATION' },
  { validWire: true, positiveGeneration: true, staleGeneration: true, plan: 'STALE_GENERATION' },
  { validWire: true, positiveGeneration: true, staleGeneration: false, hasExecutor: false, plan: 'UNKNOWN_COMMAND' },
  { validWire: true, positiveGeneration: true, staleGeneration: false, hasExecutor: true, plan: 'EXECUTE' },
]);
