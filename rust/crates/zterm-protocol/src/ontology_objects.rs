// Canonical global domain Ontology SSOT (18 roots, 23 relations) included by
// `packages/daemon-lite/src/config/ontology.rs`,
// `rust/bins/zterm-media-rs/src/ontology.rs`, and
// `android/native/dagpipe/src/ontology.rs`.
// Do NOT declare duplicate `@table:objects` or `@table:relations` elsewhere.

// @table:objects id=zterm_protocol.global_objects module=zterm_protocol
pub const OBJECTS: &[ObjectRule] = &[
    ObjectRule::new("HostNode", "hostId", "~/.zterm/config.json", "/health,/status,/api/status", "host_node", true),
    ObjectRule::new("RelayAccount", "accountId", "RelayAccountClient/TraversalRelayServer", "/v1/auth/status", "relay_account", true),
    ObjectRule::new("ConnectionRoute", "routeId", "AndroidConnectionService/ClientTransportMux", "ConnectionSnapshot,NetworkBadge", "connection_route", true),
    ObjectRule::new("TransportMux", "muxId", "protocol", "MuxStatusView,TransportStatus", "transport_mux", true),
    ObjectRule::new("TerminalSession", "sessionKey", "pty/tmux", "terminal-sessions-list,TerminalShellView", "terminal_session", true),
    ObjectRule::new("BufferMirror", "sessionKey", "mirror_store", "DomRendererView", "buffer_mirror", true),
    ObjectRule::new("InputQueue", "batchId", "ReliableInputQueue", "MuxChannelSend", "input_queue", true),
    ObjectRule::new("RemoteWindowStream", "streamId", "active_streams", "/api/status#activeStreams,RemoteWindow", "remote_window_stream", true),
    ObjectRule::new("DesktopStage", "stageId", "DesktopStageManager", "/api/status#desktopStage,RemoteWindowStage", "desktop_stage", true),
    ObjectRule::new("WorkspaceLayout", "layoutId", "synced-layout", "WorkspaceLayoutLibrary,MacWorkbench", "workspace_layout", true),
    ObjectRule::new("FileTransferJob", "transferId", "~/.zterm/uploads", "/api/transfers,FileTransferView", "file_transfer", true),
    ObjectRule::new("DeliveryAttachment", "attachmentId", "~/.zterm/deliveries/queue.json", "/api/deliveries,AttachmentHistoryView", "delivery_attachment", true),
    ObjectRule::new("FileHubItem", "itemId", "~/.zterm/file-hub-config.json", "/v1/file-hub/items,FileHubDrawer", "file_hub", true),
    ObjectRule::new("ClipboardSyncItem", "contentHash", "clipboard_hub", "ClipboardDrawer", "clipboard_sync", true),
    ObjectRule::new("AppLease", "appId", "public_v1::apps", "/v1/apps", "app_lease", true),
    ObjectRule::new("PeerMessage", "messageId", "~/.zterm/public-v1-state.json", "/v1/messages", "peer_message", true),
    ObjectRule::new("ReleaseUpdate", "version", "ReleaseUpdateClient", "UpdatePromptView", "release_update", true),
    ObjectRule::new("GovernanceRuntime", "runtimeId", "DAGPipe/ChipNetlist", "dagpipe-inspect,/api/dagpipe", "governance_runtime", false),
];

// @table:relations id=zterm_protocol.global_relations module=zterm_protocol
pub const RELATIONS: &[RelationRule] = &[
    RelationRule { from: "HostNode", relation: "owns", to: "RelayAccount", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "ConnectionRoute", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "TransportMux", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "TerminalSession", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "RemoteWindowStream", cardinality: "0..32", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "DesktopStage", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "WorkspaceLayout", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "FileTransferJob", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "DeliveryAttachment", cardinality: "0..512", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "FileHubItem", cardinality: "0..4096", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "ClipboardSyncItem", cardinality: "0..128", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "AppLease", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "PeerMessage", cardinality: "0..128", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "ReleaseUpdate", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "GovernanceRuntime", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "HostNode", relation: "exposes", to: "GovernanceRuntime", cardinality: "1..*", direction: "forward" },
    RelationRule { from: "ConnectionRoute", relation: "carries", to: "TransportMux", cardinality: "0..8", direction: "downward" },
    RelationRule { from: "TransportMux", relation: "multiplexes", to: "TerminalSession", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "TerminalSession", relation: "projects", to: "BufferMirror", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "TerminalSession", relation: "queues", to: "InputQueue", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteWindowStream", relation: "renders_on", to: "DesktopStage", cardinality: "0..1", direction: "forward" },
    RelationRule { from: "WorkspaceLayout", relation: "arranges", to: "RemoteWindowStream", cardinality: "0..16", direction: "forward" },
    RelationRule { from: "WorkspaceLayout", relation: "arranges", to: "TerminalSession", cardinality: "0..16", direction: "forward" },
];

// @table:events id=zterm_protocol.global_events module=zterm_protocol
#[allow(dead_code)]
pub const GLOBAL_EVENTS: &[(&str, &str, &str, &str, bool, bool)] = &[
    ("buffer.frame_chunk", "daemon.buffer_publisher", "client_buffer_frame_assembly", "applyBufferChunk", false, true),
    ("buffer.head_update", "daemon.buffer_publisher", "client_sparse_buffer", "reconcileHead", true, true),
    ("transport.route_changed", "AndroidConnectionService", "client_transport_mux", "reconcileRoute", true, true),
    ("remote_window.stream_state", "zterm-media-rs", "RemoteWindowStage", "projectStreamState", true, true),
    ("remote_window.pip_state", "MainActivity", "useRemoteWindowPipSync", "applyPipState", true, true),
    ("remote_window.android_back", "MainActivity", "RemoteWindowImmersiveControls", "handleAndroidBack", false, true),
    ("delivery.receipt_updated", "daemon.delivery", "AttachmentHistoryView", "reconcileDelivery", true, true),
    ("network.policy_updated", "traversal-relay-client", "ConnectionSettings", "applyNetworkPolicy", true, true),
    ("transfer.hub_updated", "MacPanelScreenshot", "UnifiedTransferHubDrawer", "refreshTransferHub", true, true),
];

// @table:resources id=zterm_protocol.global_resources module=zterm_protocol
#[allow(dead_code)]
pub const GLOBAL_RESOURCES: &[(&str, &str, &str, &str, bool, bool)] = &[
    ("client_buffer_frame_assembly", "per-session", "createFrameAssembly", "clearFrameAssembly", true, true),
    ("mirror_writer", "per-session", "attachMirrorWriter", "detachMirrorWriter", true, true),
    ("active_streams", "per-host", "initStreamRegistry", "drainStreamRegistry", true, true),
    ("hardware_encoder_pool", "per-host", "initEncoderPool", "releaseEncoderPool", true, true),
    ("reliable_input_queue", "per-session", "createInputQueue", "disposeInputQueue", true, true),
];

// @table:config id=zterm_protocol.global_config module=zterm_protocol
#[allow(dead_code)]
pub const GLOBAL_CONFIG: &[(&str, &str, &str, &str, &str)] = &[
    ("file_transfer_chunk_bytes", "16384", "1024..65536", "file_transfer", "restart"),
    ("file_transfer_window_chunks", "8", "1..32", "file_transfer", "restart"),
    ("rtc_send_high_watermark_bytes", "131072", "32768..1048576", "connection_route", "restart"),
    ("rtc_send_low_watermark_bytes", "65536", "16384..524288", "connection_route", "restart"),
    ("remote_window_max_streams", "32", "1..64", "remote_window_stream", "live"),
    ("app_lease_max_population", "64", "1..512", "app_lease", "live"),
];
