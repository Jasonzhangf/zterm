// Authoritative code-state Ontology for @zterm/shared FSMs, protocols, projections, and repo gate.

// @table:objects module=zterm_shared
export const SHARED_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'SharedRuntime', idField: 'runtimeId', authorityStore: 'memory', derivedViews: 'shared', owner: 'shared', stateful: false },
  { object: 'AtlasViewSwitch', idField: 'switchId', authorityStore: 'atlas-view-switch-fsm', derivedViews: 'RemoteWindowStage', owner: 'atlas-view-switch-fsm', stateful: true },
  { object: 'StreamTargetRecoveryPolicy', idField: 'targetId', authorityStore: 'last-stream-target', derivedViews: 'RemoteWindowStage', owner: 'last-stream-target', stateful: false },
  { object: 'HostStreamCapability', idField: 'hostId', authorityStore: 'stream-capability', derivedViews: 'StreamCatalog', owner: 'remote-window', stateful: false },
  { object: 'HostStreamCatalog', idField: 'hostId', authorityStore: 'stream-capability', derivedViews: 'StreamCatalog', owner: 'remote-window', stateful: true },
  { object: 'TerminalBufferWindowPolicy', idField: 'sessionId', authorityStore: 'terminal-buffer-window-table', derivedViews: 'TerminalBuffer', owner: 'terminal-buffer-window-table', stateful: false },
  { object: 'DirectEndpointRoutePolicy', idField: 'endpointKey', authorityStore: 'bridge-route-auth-table', derivedViews: 'RouteSelector', owner: 'bridge-route-auth-table', stateful: false },
  { object: 'VideoRenderPipeline', idField: 'streamId', authorityStore: 'video-render-pipeline-fsm', derivedViews: 'VideoCanvas', owner: 'video-render-pipeline-fsm', stateful: true },
  { object: 'FileTransferSession', idField: 'transferId', authorityStore: 'file-transfer-fsm', derivedViews: 'FileTransfer', owner: 'file-transfer-fsm', stateful: true },
  { object: 'RemoteWindowStream', idField: 'streamId', authorityStore: 'remote-window-stream-fsm', derivedViews: 'RemoteWindow', owner: 'remote-window-stream-fsm', stateful: true },
  { object: 'ClientTransportMux', idField: 'muxId', authorityStore: 'client-transport-mux-fsm', derivedViews: 'MuxTransport', owner: 'client-transport-mux-fsm', stateful: true },
  { object: 'AppUpdateOta', idField: 'releaseId', authorityStore: 'app-update-ota-fsm', derivedViews: 'OtaButton', owner: 'app-update-ota-fsm', stateful: true },
  { object: 'NetworkRoute', idField: 'routeId', authorityStore: 'ui-projection-tables', derivedViews: 'NetworkBadge', owner: 'ui-projection-tables', stateful: true },
  { object: 'ViewportZoomPan', idField: 'viewportId', authorityStore: 'ui-projection-tables', derivedViews: 'ViewportControls', owner: 'ui-projection-tables', stateful: true },
  { object: 'TransportSession', idField: 'sessionId', authorityStore: 'ui-projection-tables', derivedViews: 'TransportStatus', owner: 'ui-projection-tables', stateful: true },
  { object: 'SessionRuntimeCapability', idField: 'sessionId', authorityStore: 'ui-projection-tables', derivedViews: 'CapabilityView', owner: 'ui-projection-tables', stateful: false },
  { object: 'Gate', idField: 'gateId', authorityStore: 'scripts/run-gate.mjs', derivedViews: 'ci-gate', owner: 'governance', stateful: false },
]);

// @table:relations module=zterm_shared
export const SHARED_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'SharedRuntime', relation: 'governs', to: 'AtlasViewSwitch', cardinality: '0..16', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'StreamTargetRecoveryPolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'HostStreamCapability', cardinality: '0..32', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'HostStreamCatalog', cardinality: '0..32', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'TerminalBufferWindowPolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'DirectEndpointRoutePolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'VideoRenderPipeline', cardinality: '0..16', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'FileTransferSession', cardinality: '0..64', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'RemoteWindowStream', cardinality: '0..16', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'ClientTransportMux', cardinality: '0..16', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'governs', to: 'AppUpdateOta', cardinality: '0..1', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'projects', to: 'NetworkRoute', cardinality: '0..16', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'projects', to: 'ViewportZoomPan', cardinality: '0..16', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'projects', to: 'TransportSession', cardinality: '0..64', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'projects', to: 'SessionRuntimeCapability', cardinality: '0..64', direction: 'downward' },
  { from: 'SharedRuntime', relation: 'verifies', to: 'Gate', cardinality: '1..*', direction: 'forward' },
]);
