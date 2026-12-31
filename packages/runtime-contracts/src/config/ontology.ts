// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const RUNTIME_CONTRACT_OBJECTS = Object.freeze([
  { object: 'HostNode', idField: 'hostId', authorityStore: '~/.zterm/config.json', derivedViews: '/health,/status,/api/status', owner: 'host_node', stateful: true },
  { object: 'ConnectionRoute', idField: 'routeId', authorityStore: 'AndroidConnectionService/ClientTransportMux', derivedViews: 'ConnectionSnapshot,NetworkBadge', owner: 'connection_route', stateful: true },
  { object: 'TransportMux', idField: 'muxId', authorityStore: 'protocol', derivedViews: 'MuxStatusView,TransportStatus', owner: 'transport_mux', stateful: true },
  { object: 'TerminalSession', idField: 'sessionKey', authorityStore: 'pty/tmux', derivedViews: 'terminal-sessions-list,TerminalShellView', owner: 'terminal_session', stateful: true },
  { object: 'GovernanceRuntime', idField: 'runtimeId', authorityStore: 'DAGPipe/ChipNetlist', derivedViews: 'dagpipe-inspect,/api/dagpipe', owner: 'governance_runtime', stateful: false },
] as const);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const RUNTIME_CONTRACT_RELATIONS = Object.freeze([
  { from: 'HostNode', relation: 'owns', to: 'ConnectionRoute', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'TransportMux', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'TerminalSession', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'GovernanceRuntime', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'exposes', to: 'GovernanceRuntime', cardinality: '1..*', direction: 'forward' },
  { from: 'ConnectionRoute', relation: 'carries', to: 'TransportMux', cardinality: '0..8', direction: 'downward' },
  { from: 'TransportMux', relation: 'multiplexes', to: 'TerminalSession', cardinality: '0..256', direction: 'downward' },
] as const);
