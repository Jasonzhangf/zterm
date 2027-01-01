//! Single authoritative zterm v3 domain Ontology (`@table:objects` and `@table:relations`).
//!
//! Covers all 6 L1 domain crates:
//! - `terminal-buffer`
//! - `transport-mux`
//! - `remote-window`
//! - `file-hub`
//! - `agent-delivery`
//! - `workspace-projection`

use pipeline_runtime::ontology::{ObjectRule, RelationRule};

// @table:objects id=zterm_v3_config.objects
pub const OBJECTS: &[ObjectRule] = &[
    // Root / host identity
    ObjectRule::new("ClientApp", "appId", "client_app_state", "AppShellSnapshot", "workspace-projection", true),
    ObjectRule::new("HostNode", "hostId", "~/.zterm-v3/config.json", "/v1/health,/v1/status", "transport-mux", true),
    // transport-mux domain
    ObjectRule::new("ConnectionTarget", "targetId", "connection_target_store", "TargetListSnapshot", "transport-mux", true),
    ObjectRule::new("TransportGeneration", "generationId", "transport_mux_owner", "TransportFlowSnapshot", "transport-mux", true),
    // terminal-buffer domain
    ObjectRule::new("TerminalSession", "sessionKey", "source_backend_truth", "SessionCatalogSnapshot", "terminal-buffer", true),
    ObjectRule::new("TerminalMirror", "mirrorKey", "daemon_mirror_store", "DomRendererProjection", "terminal-buffer", true),
    ObjectRule::new("BufferFrameAssembly", "assemblyId", "client_buffer_frame_assembly", "BufferRepairIntent", "terminal-buffer", true),
    ObjectRule::new("AdaptiveWidthLease", "widthLeaseId", "adaptive_width_lease_owner", "WidthModeSnapshot", "terminal-buffer", true),
    // remote-window domain
    ObjectRule::new("RemoteWindowStream", "streamId", "active_window_streams", "RemoteWindowStageView", "remote-window", true),
    ObjectRule::new("DesktopStage", "stageId", "desktop_stage_manager", "StageLayoutSnapshot", "remote-window", true),
    // file-hub domain
    ObjectRule::new("FileTransferSession", "transferId", "~/.zterm-v3/transfers", "TransferProgressView", "file-hub", true),
    ObjectRule::new("FileHubItem", "itemId", "~/.zterm-v3/file-hub-index.json", "FileHubDrawerView", "file-hub", true),
    ObjectRule::new("ClipboardSyncItem", "contentHash", "clipboard_hub_store", "ClipboardDrawerView", "file-hub", true),
    // agent-delivery domain
    ObjectRule::new("RelayAccount", "accountId", "relay_account_store", "/v1/auth/status", "agent-delivery", true),
    ObjectRule::new("AgentDelivery", "deliveryId", "~/.zterm-v3/deliveries/outbox.json", "/api/v1/deliveries,DeliveryHistoryView", "agent-delivery", true),
    ObjectRule::new("ScheduleJob", "jobId", "~/.zterm-v3/schedules.json", "ScheduleStateSnapshot", "agent-delivery", true),
    // workspace-projection domain
    ObjectRule::new("WorkspaceLayout", "layoutId", "~/.zterm-v3/workspace-layout.json", "JunctionPreviewLattice", "workspace-projection", true),
    ObjectRule::new("SessionTabGroup", "groupId", "workspace_tab_groups", "OpenTabsProjection", "workspace-projection", true),
];

// @table:relations id=zterm_v3_config.relations
pub const RELATIONS: &[RelationRule] = &[
    // Host / Client ownership hierarchy (downward 0..* with distinct id_fields)
    RelationRule { from: "ClientApp", relation: "owns", to: "WorkspaceLayout", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "ClientApp", relation: "owns", to: "SessionTabGroup", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "ClientApp", relation: "owns", to: "ConnectionTarget", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "RelayAccount", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "TerminalSession", cardinality: "0..256", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "RemoteWindowStream", cardinality: "0..32", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "DesktopStage", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "FileTransferSession", cardinality: "0..64", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "FileHubItem", cardinality: "0..4096", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "ClipboardSyncItem", cardinality: "0..128", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "AgentDelivery", cardinality: "0..1024", direction: "downward" },
    RelationRule { from: "HostNode", relation: "owns", to: "ScheduleJob", cardinality: "0..256", direction: "downward" },
    // Domain operational edges
    RelationRule { from: "ConnectionTarget", relation: "owns", to: "TransportGeneration", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "TransportGeneration", relation: "connects_to", to: "HostNode", cardinality: "1..1", direction: "forward" },
    RelationRule { from: "TransportGeneration", relation: "multiplexes", to: "TerminalSession", cardinality: "0..256", direction: "forward" },
    RelationRule { from: "TerminalSession", relation: "owns", to: "TerminalMirror", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "TerminalSession", relation: "owns", to: "AdaptiveWidthLease", cardinality: "0..8", direction: "downward" },
    RelationRule { from: "TerminalMirror", relation: "owns", to: "BufferFrameAssembly", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteWindowStream", relation: "renders_on", to: "DesktopStage", cardinality: "0..1", direction: "forward" },
    RelationRule { from: "WorkspaceLayout", relation: "arranges", to: "TerminalSession", cardinality: "0..16", direction: "forward" },
    RelationRule { from: "WorkspaceLayout", relation: "arranges", to: "RemoteWindowStream", cardinality: "0..16", direction: "forward" },
    RelationRule { from: "SessionTabGroup", relation: "groups", to: "TerminalSession", cardinality: "0..32", direction: "forward" },
    RelationRule { from: "ScheduleJob", relation: "targets", to: "TerminalSession", cardinality: "0..1", direction: "forward" },
    RelationRule { from: "AgentDelivery", relation: "references", to: "FileHubItem", cardinality: "0..16", direction: "forward" },
];

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::ontology::Ownership;
    use std::collections::BTreeSet;

    #[test]
    fn ontology_covers_all_six_l1_domains() {
        let owners: BTreeSet<&str> = OBJECTS.iter().map(|o| o.owner).collect();
        for domain in [
            "terminal-buffer",
            "transport-mux",
            "remote-window",
            "file-hub",
            "agent-delivery",
            "workspace-projection",
        ] {
            assert!(owners.contains(domain), "missing L1 domain in ontology: {domain}");
        }
    }

    #[test]
    fn ontology_ownership_edges_load_cleanly() {
        for edge in RELATIONS.iter().filter(|r| r.relation == "owns") {
            let loaded = Ownership::load(OBJECTS, RELATIONS, edge.from, edge.to);
            assert!(
                loaded.is_ok(),
                "Ownership::load failed for {} -> {}: {:?}",
                edge.from,
                edge.to,
                loaded.err()
            );
        }
    }
}
