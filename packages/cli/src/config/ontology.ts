// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const CLI_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'HostNode', idField: 'hostId', authorityStore: '~/.zterm/config.json', derivedViews: '/health,/status,/api/status', owner: 'host_node', stateful: true },
  { object: 'RelayAccount', idField: 'accountId', authorityStore: 'RelayAccountClient/TraversalRelayServer', derivedViews: '/v1/auth/status', owner: 'relay_account', stateful: true },
  { object: 'ConnectionRoute', idField: 'routeId', authorityStore: 'AndroidConnectionService/ClientTransportMux', derivedViews: 'ConnectionSnapshot,NetworkBadge', owner: 'connection_route', stateful: true },
  { object: 'TransportMux', idField: 'muxId', authorityStore: 'protocol', derivedViews: 'MuxStatusView,TransportStatus', owner: 'transport_mux', stateful: true },
  { object: 'TerminalSession', idField: 'sessionKey', authorityStore: 'pty/tmux', derivedViews: 'terminal-sessions-list,TerminalShellView', owner: 'terminal_session', stateful: true },
  { object: 'BufferMirror', idField: 'sessionKey', authorityStore: 'mirror_store', derivedViews: 'DomRendererView', owner: 'buffer_mirror', stateful: true },
  { object: 'FileTransferJob', idField: 'transferId', authorityStore: '~/.zterm/uploads', derivedViews: '/api/transfers,FileTransferView', owner: 'file_transfer', stateful: true },
  { object: 'DeliveryAttachment', idField: 'attachmentId', authorityStore: '~/.zterm/deliveries/queue.json', derivedViews: '/api/deliveries,AttachmentHistoryView', owner: 'delivery_attachment', stateful: true },
  { object: 'FileHubItem', idField: 'itemId', authorityStore: '~/.zterm/file-hub-config.json', derivedViews: '/v1/file-hub/items,FileHubDrawer', owner: 'file_hub', stateful: true },
  { object: 'AppLease', idField: 'appId', authorityStore: 'public_v1::apps', derivedViews: '/v1/apps', owner: 'app_lease', stateful: true },
  { object: 'PeerMessage', idField: 'messageId', authorityStore: '~/.zterm/public-v1-state.json', derivedViews: '/v1/messages', owner: 'peer_message', stateful: true },
  { object: 'ReleaseUpdate', idField: 'version', authorityStore: 'ReleaseUpdateClient', derivedViews: 'UpdatePromptView', owner: 'release_update', stateful: true },
  { object: 'GovernanceRuntime', idField: 'runtimeId', authorityStore: 'DAGPipe/ChipNetlist', derivedViews: 'dagpipe-inspect,/api/dagpipe', owner: 'governance_runtime', stateful: false },
] as const);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const CLI_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'HostNode', relation: 'owns', to: 'RelayAccount', cardinality: '0..1', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'ConnectionRoute', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'TransportMux', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'TerminalSession', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'FileTransferJob', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'DeliveryAttachment', cardinality: '0..512', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'FileHubItem', cardinality: '0..4096', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'AppLease', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'PeerMessage', cardinality: '0..128', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'ReleaseUpdate', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'GovernanceRuntime', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'exposes', to: 'GovernanceRuntime', cardinality: '1..*', direction: 'forward' },
  { from: 'ConnectionRoute', relation: 'carries', to: 'TransportMux', cardinality: '0..8', direction: 'downward' },
  { from: 'TransportMux', relation: 'multiplexes', to: 'TerminalSession', cardinality: '0..256', direction: 'downward' },
  { from: 'TerminalSession', relation: 'projects', to: 'BufferMirror', cardinality: '1..1', direction: 'downward' },
] as const);
