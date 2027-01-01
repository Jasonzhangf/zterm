// @chip:circuit-pure
//! L2 composite circuits wiring the 6 L1 domain crates and 12 generic L0 chips
//! with cold policy injection from `zterm-v3-config` and L1 canonical tables.
//!
//! Every circuit uses `#[compile_chips(typed)]` + `StaticChain::bind_chips`,
//! passes read-only requests by reference (`<= 128B` ports, zero clone), keeps
//! zero handwritten branches outside `#[cfg(test)]`, and guarantees
//! `l0_reuse_fanin >= 2` across all 12 L0 chips.

pub mod agent_delivery;
pub mod file_hub;
pub mod remote_window;
pub mod terminal_buffer;
pub mod transport_mux;
pub mod workspace_projection;

pub use agent_delivery::{
    outbox_dispatch_circuit, AgentDeliveryCircuitOut, AgentDeliveryCircuitPolicy,
    AgentDeliveryRequest, AGENT_DELIVERY_CIRCUIT_ID,
};
pub use file_hub::{
    transfer_relay_circuit, FileHubCircuitOut, FileHubCircuitPolicy, FileHubRequest,
    FILE_HUB_CIRCUIT_ID,
};
pub use remote_window::{
    stream_control_circuit, RemoteWindowCircuitOut, RemoteWindowCircuitPolicy,
    RemoteWindowRequest, REMOTE_WINDOW_CIRCUIT_ID,
};
pub use terminal_buffer::{
    sync_and_scroll_circuit, TerminalBufferCircuitOut, TerminalBufferCircuitPolicy,
    TerminalBufferRequest, TERMINAL_BUFFER_CIRCUIT_ID,
};
pub use transport_mux::{
    admit_and_route_circuit, TransportMuxCircuitOut, TransportMuxCircuitPolicy,
    TransportMuxRequest, TRANSPORT_MUX_CIRCUIT_ID,
};
pub use workspace_projection::{
    shell_frame_circuit, WorkspaceProjectionCircuitOut, WorkspaceProjectionCircuitPolicy,
    WorkspaceProjectionRequest, WORKSPACE_PROJECTION_CIRCUIT_ID,
};

pub fn run_terminal_buffer_circuit(
    policy: &TerminalBufferCircuitPolicy,
    req: &TerminalBufferRequest<'_>,
) -> Result<TerminalBufferCircuitOut, String> {
    pipeline_runtime::ontology::CompositeChip::run(&sync_and_scroll_circuit(), policy, req)
}

pub fn run_transport_mux_circuit(
    policy: &TransportMuxCircuitPolicy,
    req: &TransportMuxRequest<'_>,
) -> Result<TransportMuxCircuitOut, String> {
    pipeline_runtime::ontology::CompositeChip::run(&admit_and_route_circuit(), policy, req)
}

pub fn run_remote_window_circuit(
    policy: &RemoteWindowCircuitPolicy,
    req: &RemoteWindowRequest<'_>,
) -> Result<RemoteWindowCircuitOut, String> {
    pipeline_runtime::ontology::CompositeChip::run(&stream_control_circuit(), policy, req)
}

pub fn run_file_hub_circuit(
    policy: &FileHubCircuitPolicy,
    req: &FileHubRequest<'_>,
) -> Result<FileHubCircuitOut, String> {
    pipeline_runtime::ontology::CompositeChip::run(&transfer_relay_circuit(), policy, req)
}

pub fn run_agent_delivery_circuit(
    policy: &AgentDeliveryCircuitPolicy,
    req: &AgentDeliveryRequest<'_>,
) -> Result<AgentDeliveryCircuitOut, String> {
    pipeline_runtime::ontology::CompositeChip::run(&outbox_dispatch_circuit(), policy, req)
}

pub fn run_workspace_projection_circuit(
    policy: &WorkspaceProjectionCircuitPolicy,
    req: &WorkspaceProjectionRequest,
) -> Result<WorkspaceProjectionCircuitOut, String> {
    pipeline_runtime::ontology::CompositeChip::run(&shell_frame_circuit(), policy, req)
}
