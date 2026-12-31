/**
 * Canonical global domain Ontology SSOT projection for TypeScript.
 *
 * Mirrors `rust/crates/zterm-protocol/src/ontology_objects.rs` (18 roots, 23 relations)
 * 1:1. Verified by `canonical-ontology.test.ts`. Do NOT declare ad-hoc policy
 * tables as domain objects in platform ontology registries.
 */

export interface CanonicalOntologyObject {
  readonly object: CanonicalOntologyObjectName;
  readonly idField: string;
  readonly authorityStore: string;
  readonly derivedViews: string;
  readonly owner: string;
  readonly stateful: boolean;
}

export interface CanonicalOntologyRelation {
  readonly from: CanonicalOntologyObjectName;
  readonly relation: string;
  readonly to: CanonicalOntologyObjectName;
  readonly cardinality: string;
  readonly direction: string;
}

export type CanonicalOntologyObjectName =
  | 'HostNode'
  | 'RelayAccount'
  | 'ConnectionRoute'
  | 'TransportMux'
  | 'TerminalSession'
  | 'BufferMirror'
  | 'InputQueue'
  | 'RemoteWindowStream'
  | 'DesktopStage'
  | 'WorkspaceLayout'
  | 'FileTransferJob'
  | 'DeliveryAttachment'
  | 'FileHubItem'
  | 'ClipboardSyncItem'
  | 'AppLease'
  | 'PeerMessage'
  | 'ReleaseUpdate'
  | 'GovernanceRuntime';

export const CANONICAL_ONTOLOGY_OBJECTS: readonly CanonicalOntologyObject[] = Object.freeze([
  { object: 'HostNode', idField: 'hostId', authorityStore: '~/.zterm/config.json', derivedViews: '/health,/status,/api/status', owner: 'host_node', stateful: true },
  { object: 'RelayAccount', idField: 'accountId', authorityStore: 'RelayAccountClient/TraversalRelayServer', derivedViews: '/v1/auth/status', owner: 'relay_account', stateful: true },
  { object: 'ConnectionRoute', idField: 'routeId', authorityStore: 'AndroidConnectionService/ClientTransportMux', derivedViews: 'ConnectionSnapshot,NetworkBadge', owner: 'connection_route', stateful: true },
  { object: 'TransportMux', idField: 'muxId', authorityStore: 'protocol', derivedViews: 'MuxStatusView,TransportStatus', owner: 'transport_mux', stateful: true },
  { object: 'TerminalSession', idField: 'sessionKey', authorityStore: 'pty/tmux', derivedViews: 'terminal-sessions-list,TerminalShellView', owner: 'terminal_session', stateful: true },
  { object: 'BufferMirror', idField: 'sessionKey', authorityStore: 'mirror_store', derivedViews: 'DomRendererView', owner: 'buffer_mirror', stateful: true },
  { object: 'InputQueue', idField: 'batchId', authorityStore: 'ReliableInputQueue', derivedViews: 'MuxChannelSend', owner: 'input_queue', stateful: true },
  { object: 'RemoteWindowStream', idField: 'streamId', authorityStore: 'active_streams', derivedViews: '/api/status#activeStreams,RemoteWindow', owner: 'remote_window_stream', stateful: true },
  { object: 'DesktopStage', idField: 'stageId', authorityStore: 'DesktopStageManager', derivedViews: '/api/status#desktopStage,RemoteWindowStage', owner: 'desktop_stage', stateful: true },
  { object: 'WorkspaceLayout', idField: 'layoutId', authorityStore: 'synced-layout', derivedViews: 'WorkspaceLayoutLibrary,MacWorkbench', owner: 'workspace_layout', stateful: true },
  { object: 'FileTransferJob', idField: 'transferId', authorityStore: '~/.zterm/uploads', derivedViews: '/api/transfers,FileTransferView', owner: 'file_transfer', stateful: true },
  { object: 'DeliveryAttachment', idField: 'attachmentId', authorityStore: '~/.zterm/deliveries/queue.json', derivedViews: '/api/deliveries,AttachmentHistoryView', owner: 'delivery_attachment', stateful: true },
  { object: 'FileHubItem', idField: 'itemId', authorityStore: '~/.zterm/file-hub-config.json', derivedViews: '/v1/file-hub/items,FileHubDrawer', owner: 'file_hub', stateful: true },
  { object: 'ClipboardSyncItem', idField: 'contentHash', authorityStore: 'clipboard_hub', derivedViews: 'ClipboardDrawer', owner: 'clipboard_sync', stateful: true },
  { object: 'AppLease', idField: 'appId', authorityStore: 'public_v1::apps', derivedViews: '/v1/apps', owner: 'app_lease', stateful: true },
  { object: 'PeerMessage', idField: 'messageId', authorityStore: '~/.zterm/public-v1-state.json', derivedViews: '/v1/messages', owner: 'peer_message', stateful: true },
  { object: 'ReleaseUpdate', idField: 'version', authorityStore: 'ReleaseUpdateClient', derivedViews: 'UpdatePromptView', owner: 'release_update', stateful: true },
  { object: 'GovernanceRuntime', idField: 'runtimeId', authorityStore: 'DAGPipe/ChipNetlist', derivedViews: 'dagpipe-inspect,/api/dagpipe', owner: 'governance_runtime', stateful: false },
]);

export const CANONICAL_ONTOLOGY_RELATIONS: readonly CanonicalOntologyRelation[] = Object.freeze([
  { from: 'HostNode', relation: 'owns', to: 'RelayAccount', cardinality: '0..1', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'ConnectionRoute', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'TransportMux', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'TerminalSession', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'RemoteWindowStream', cardinality: '0..32', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'DesktopStage', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'WorkspaceLayout', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'FileTransferJob', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'DeliveryAttachment', cardinality: '0..512', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'FileHubItem', cardinality: '0..4096', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'ClipboardSyncItem', cardinality: '0..128', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'AppLease', cardinality: '0..64', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'PeerMessage', cardinality: '0..128', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'ReleaseUpdate', cardinality: '0..16', direction: 'downward' },
  { from: 'HostNode', relation: 'owns', to: 'GovernanceRuntime', cardinality: '0..256', direction: 'downward' },
  { from: 'HostNode', relation: 'exposes', to: 'GovernanceRuntime', cardinality: '1..*', direction: 'forward' },
  { from: 'ConnectionRoute', relation: 'carries', to: 'TransportMux', cardinality: '0..8', direction: 'downward' },
  { from: 'TransportMux', relation: 'multiplexes', to: 'TerminalSession', cardinality: '0..256', direction: 'downward' },
  { from: 'TerminalSession', relation: 'projects', to: 'BufferMirror', cardinality: '1..1', direction: 'downward' },
  { from: 'TerminalSession', relation: 'queues', to: 'InputQueue', cardinality: '0..1', direction: 'downward' },
  { from: 'RemoteWindowStream', relation: 'renders_on', to: 'DesktopStage', cardinality: '0..1', direction: 'forward' },
  { from: 'WorkspaceLayout', relation: 'arranges', to: 'RemoteWindowStream', cardinality: '0..16', direction: 'forward' },
  { from: 'WorkspaceLayout', relation: 'arranges', to: 'TerminalSession', cardinality: '0..16', direction: 'forward' },
]);

export function selectCanonicalOntologySlice(
  names: readonly CanonicalOntologyObjectName[],
): {
  readonly objects: readonly CanonicalOntologyObject[];
  readonly relations: readonly CanonicalOntologyRelation[];
} {
  const allowed = new Set<CanonicalOntologyObjectName>(names);
  return Object.freeze({
    objects: Object.freeze(CANONICAL_ONTOLOGY_OBJECTS.filter((entry) => allowed.has(entry.object))),
    relations: Object.freeze(
      CANONICAL_ONTOLOGY_RELATIONS.filter((edge) => allowed.has(edge.from) && allowed.has(edge.to)),
    ),
  });
}
