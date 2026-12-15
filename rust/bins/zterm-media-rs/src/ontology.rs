//! Authoritative V1 Media Service Ontology, Scoped Populations, WS Permissions,
//! and Compiled `CompositeChip` (`#[compile_chips(typed)]`) Stream Admission Pipeline (`media.stream.admit`).

use appsdk_table_engine as table_engine;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{
    BoundRelation, Chip, CompositeChip, Effect, ObjectRule, Ontology, Ownership, RelationRule,
    StaticChain,
};
use serde_json::{json, Value};
use std::sync::OnceLock;

// @table:objects module=zterm_media_rs
pub const OBJECTS: &[ObjectRule] = &[
    ObjectRule::new(
        "MediaHost",
        "hostId",
        "zterm-media-rs::AppState",
        "/api/status",
        "media",
        false,
    ),
    ObjectRule::new(
        "DesktopStage",
        "stageId",
        "virtual_stage::DesktopStageManager",
        "/api/status#desktopStage",
        "virtual_stage",
        true,
    ),
    ObjectRule::new(
        "VirtualDisplay",
        "displayId",
        "virtual_display::Admission",
        "/api/targets",
        "virtual_display",
        true,
    ),
    ObjectRule::new(
        "HardwareEncoder",
        "encoderKey",
        "encoder_pool::shared_encoders",
        "/api/status#activeEncoders",
        "encoder_pool",
        true,
    ),
    ObjectRule::new(
        "StreamSubscription",
        "streamId",
        "AppState::active_streams",
        "/api/status#activeStreams",
        "stream_start",
        true,
    ),
    ObjectRule::new("StreamPlacement", "placementId", "virtual_stage::StreamPlacement", "/api/status#desktopStage", "virtual_stage", false),
    ObjectRule::new("RequestedSurface", "surfaceId", "virtual_stage::RequestedSurface", "/api/status#desktopStage", "virtual_stage", false),
    ObjectRule::new("LiveCell", "cellId", "virtual_stage::LiveCell", "/api/status#desktopStage", "virtual_stage", true),
    ObjectRule::new("EncoderAdmission", "encoderKey", "encoder_pool::EncoderAdmission", "/api/status#activeEncoders", "encoder_pool", false),
    ObjectRule::new("EncodingTier", "tierId", "encoder_pool::EncodingTier", "/api/status#activeEncoders", "encoder_pool", false),
    ObjectRule::new("EncoderPermissions", "encoderKey", "encoder_fsm::EncoderPermissions", "/api/status#activeEncoders", "encoder_fsm", false),
    ObjectRule::new("EncoderLifecycle", "encoderKey", "encoder_fsm::EncoderLifecycle", "/api/status#activeEncoders", "encoder_fsm", true),
    ObjectRule::new("StageCapacity", "stageId", "stage_fsm::StageCapacity", "/api/status#desktopStage", "stage_fsm", true),
    ObjectRule::new("MacDisplayCaptureWakePolicy", "displayId", "zterm_capture_vt::WakePolicy", "/api/targets", "zterm-capture-vt", false),
    ObjectRule::new("VideoQos", "streamId", "zterm_webrtc::qos_fsm", "/api/status#activeStreams", "qos_fsm", true),
    ObjectRule::new("StageTransfer", "streamId", "input_dispatch::TRANSFER_GRANTS", "/api/status#desktopStage", "remote_window_input", false),
    ObjectRule::new("RemoteInput", "streamId", "input_dispatch::INPUT_GRANTS", "/api/status#activeStreams", "remote_window_input", false),
    ObjectRule::new("InitialEncoderBudget", "encoderKey", "stream_start::INITIAL_ENCODER_BUDGET_FLOORS", "/api/status#activeEncoders", "stream_start", false),
    ObjectRule::new("WorkspaceAction", "streamId", "workspace_access::GRANTS", "/api/status#activeStreams", "workspace_access", false),
    ObjectRule::new("AtlasBudget", "encoderKey", "zterm_capture_vt::atlas_budget::ROI", "/api/status#activeEncoders", "zterm-capture-vt", true),
    ObjectRule::new("AtlasQuality", "encoderKey", "zterm_capture_vt::ATLAS_QUALITY", "/api/status#activeEncoders", "zterm-capture-vt", false),
    ObjectRule::new("RemoteEditableHit", "windowId", "zterm_input::macos::EDITOR_ROLES", "/api/status#activeStreams", "macos_accessibility", false),
    ObjectRule::new("WindowFocus", "windowId", "zterm_input::macos::FOCUSED_TARGETS", "/api/status#activeStreams", "macos_accessibility", false),
    ObjectRule::new(
        "Graph",
        "id",
        "DAGPipe",
        "/api/dagpipe",
        "dagpipe",
        false,
    ),
];

// @table:relations module=zterm_media_rs
pub const RELATIONS: &[RelationRule] = &[
    RelationRule {
        from: "MediaHost",
        relation: "owns",
        to: "DesktopStage",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "MediaHost",
        relation: "owns",
        to: "VirtualDisplay",
        cardinality: "0..1",
        direction: "downward",
    },
    RelationRule {
        from: "MediaHost",
        relation: "owns",
        to: "HardwareEncoder",
        cardinality: "0..8",
        direction: "downward",
    },
    RelationRule {
        from: "MediaHost",
        relation: "owns",
        to: "StreamSubscription",
        cardinality: "0..32",
        direction: "downward",
    },
    RelationRule { from: "DesktopStage", relation: "governs", to: "StageCapacity", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "places", to: "StreamPlacement", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "projects", to: "RequestedSurface", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "renders", to: "LiveCell", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "admits", to: "EncoderAdmission", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "selects", to: "EncodingTier", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "authorizes", to: "EncoderPermissions", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "tracks", to: "EncoderLifecycle", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "VirtualDisplay", relation: "wakes_via", to: "MacDisplayCaptureWakePolicy", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "regulates", to: "VideoQos", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "DesktopStage", relation: "authorizes_transfer_via", to: "StageTransfer", cardinality: "0..16", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "authorizes_input_via", to: "RemoteInput", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "budgets_initial_via", to: "InitialEncoderBudget", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "StreamSubscription", relation: "authorizes_workspace_via", to: "WorkspaceAction", cardinality: "1..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "allocates_roi_via", to: "AtlasBudget", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "HardwareEncoder", relation: "adapts_tiles_via", to: "AtlasQuality", cardinality: "0..4", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "probes_editor_via", to: "RemoteEditableHit", cardinality: "0..1", direction: "downward" },
    RelationRule { from: "RemoteInput", relation: "focuses_window_via", to: "WindowFocus", cardinality: "0..1", direction: "downward" },
    RelationRule {
        from: "MediaHost",
        relation: "exposes",
        to: "Graph",
        cardinality: "1..*",
        direction: "forward",
    },
];

pub struct WsPermissionRule {
    pub actor: &'static str,
    pub channel: &'static str,
    pub target: &'static str,
    pub effect: &'static str,
    pub guard: fn(&WsUpgradeFacts) -> bool,
}

pub struct WsUpgradeFacts {
    pub has_cross_origin_header: bool,
    pub token_valid: bool,
}

fn same_origin_and_token_valid(facts: &WsUpgradeFacts) -> bool {
    !facts.has_cross_origin_header && facts.token_valid
}

// @table:permissions module=zterm_media_rs
pub const MEDIA_WS_PERMISSIONS: &[WsPermissionRule] = &[WsPermissionRule {
    actor: "daemon_bridge",
    channel: "ws_ipc",
    target: "media.stream",
    effect: "allow",
    guard: same_origin_and_token_valid,
}];

pub fn model() -> Result<&'static Ontology<'static>, &'static str> {
    static MODEL: OnceLock<Result<Ontology<'static>, &'static str>> = OnceLock::new();
    MODEL
        .get_or_init(|| Ontology::load(OBJECTS, RELATIONS))
        .as_ref()
        .map_err(|e| *e)
}

pub struct StreamOntologyBinding {
    pub subscription_population: BoundRelation<'static>,
    pub subscription_ownership: Ownership<'static>,
    pub encoder_population: BoundRelation<'static>,
}

pub fn stream_binding() -> Result<&'static StreamOntologyBinding, &'static str> {
    static BINDING: OnceLock<Result<StreamOntologyBinding, &'static str>> = OnceLock::new();
    BINDING
        .get_or_init(|| {
            let m = model()?;
            let sub_rel = m.relation("MediaHost", "owns", "StreamSubscription")?;
            let enc_rel = m.relation("MediaHost", "owns", "HardwareEncoder")?;
            Ok(StreamOntologyBinding {
                subscription_population: sub_rel.bind("downward")?,
                subscription_ownership: Ownership::bind(sub_rel.from, sub_rel.rule, sub_rel.to)?,
                encoder_population: enc_rel.bind("downward")?,
            })
        })
        .as_ref()
        .map_err(|e| *e)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WsAuthError {
    ForbiddenOrigin,
    UnauthorizedToken,
}

pub fn authorize_ws_upgrade(
    has_cross_origin_header: bool,
    token_valid: bool,
) -> Result<(), WsAuthError> {
    if has_cross_origin_header {
        return Err(WsAuthError::ForbiddenOrigin);
    }
    let facts = WsUpgradeFacts {
        has_cross_origin_header,
        token_valid,
    };
    table_engine::authorize(
        MEDIA_WS_PERMISSIONS,
        |row| row.actor == "daemon_bridge" && row.channel == "ws_ipc" && row.target == "media.stream",
        |row| row.effect == "allow",
        "MEDIA_WS_FORBIDDEN",
        |row| {
            (row.guard)(&facts)
                .then_some(())
                .ok_or("MEDIA_WS_UNAUTHORIZED")
        },
    )
    .map(|_| ())
    .map_err(|_| WsAuthError::UnauthorizedToken)
}

#[derive(Debug, Clone, Copy)]
pub struct StreamAdmissionInput {
    pub has_composite_virtual_display: bool,
    pub virtual_admission_error: Option<&'static str>,
    pub requires_window_capture: bool,
    pub window_capture_available: bool,
    pub relay_only: bool,
    pub has_udp_turn: bool,
    pub next_subscription_count: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdmittedStreamReceipt {
    pub relay_only: bool,
    pub next_subscription_count: usize,
}

fn chip_validate_capture_source(ctx: &StreamAdmissionInput, _: ()) -> Result<(), String> {
    if ctx.has_composite_virtual_display {
        return Err("SOURCE:触控扩展屏不能作为组合窗口。".into());
    }
    if let Some(msg) = ctx.virtual_admission_error {
        return Err(format!("SOURCE:{msg}"));
    }
    if ctx.requires_window_capture && !ctx.window_capture_available {
        return Err("SOURCE:此主机暂不支持应用窗口采集。".into());
    }
    Ok(())
}

fn chip_validate_turn_transport(ctx: &StreamAdmissionInput, _: ()) -> Result<(), String> {
    if ctx.relay_only && !ctx.has_udp_turn {
        return Err("TURN:仅中继串流需要可用的 TURN/UDP 服务器。".into());
    }
    Ok(())
}

fn chip_enforce_subscription_population(ctx: &StreamAdmissionInput, _: ()) -> Result<(), String> {
    let binding = stream_binding().map_err(str::to_string)?;
    binding
        .subscription_population
        .check_count(ctx.next_subscription_count)
        .map_err(|_| "CAPACITY:主机串流订阅数量已达上限（上限 32 路），请先关闭闲置串流。".to_string())?;
    Ok(())
}

fn chip_produce_admission_receipt(
    ctx: &StreamAdmissionInput,
    _: (),
) -> Result<AdmittedStreamReceipt, String> {
    Ok(AdmittedStreamReceipt {
        relay_only: ctx.relay_only,
        next_subscription_count: ctx.next_subscription_count,
    })
}

#[compile_chips(typed)]
fn stream_admit_pipeline() -> impl CompositeChip<StreamAdmissionInput, (), AdmittedStreamReceipt> {
    StaticChain::bind_chips(
        "media.stream.admit",
        "request",
        "admitted",
        [
            Chip::new(
                "validate_capture_source",
                "request",
                "source_checked",
                Effect::Pure,
                chip_validate_capture_source,
            ),
            Chip::new(
                "validate_turn_transport",
                "source_checked",
                "transport_checked",
                Effect::Pure,
                chip_validate_turn_transport,
            ),
            Chip::new(
                "enforce_subscription_population",
                "transport_checked",
                "population_checked",
                Effect::Read,
                chip_enforce_subscription_population,
            ),
            Chip::new(
                "produce_admission_receipt",
                "population_checked",
                "admitted",
                Effect::Pure,
                chip_produce_admission_receipt,
            ),
        ],
    )
}

pub fn admit_stream_start(input: &StreamAdmissionInput) -> Result<AdmittedStreamReceipt, String> {
    stream_admit_pipeline().run(input, ())
}

pub fn inspect_media_dagpipe() -> Result<Value, String> {
    let _ = stream_binding().map_err(str::to_string)?;
    let insp = stream_admit_pipeline().inspect();
    let objects: Vec<Value> = OBJECTS
        .iter()
        .map(|o| {
            json!({
                "object": o.object,
                "id_field": o.id_field,
                "authority_store": o.authority_store,
                "derived_views": o.derived_views,
                "owner": o.owner,
                "stateful": o.stateful,
            })
        })
        .collect();
    let relations: Vec<Value> = RELATIONS
        .iter()
        .map(|r| {
            json!({
                "from": r.from,
                "relation": r.relation,
                "to": r.to,
                "cardinality": r.cardinality,
                "direction": r.direction,
            })
        })
        .collect();
    Ok(json!({
        "objects": objects,
        "relations": relations,
        "execution": {
            insp.graph.id.clone(): insp.execution,
        },
        "graphs": [insp.graph],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_ontology_and_stream_admit_chips_enforce_bounds_and_permissions() {
        let inspected = inspect_media_dagpipe().expect("inspect media dagpipe");
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 24);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 23);
        assert_eq!(
            inspected["execution"]["media.stream.admit"]
                .as_array()
                .unwrap()
                .len(),
            4
        );

        let binding = stream_binding().expect("stream binding");
        assert_eq!(
            binding
                .subscription_ownership
                .keys(&json!({ "hostId": "macbookair", "streamId": "rw-1" })),
            Ok(("macbookair", "rw-1"))
        );
        assert!(binding.encoder_population.check_count(8).is_ok());
        assert_eq!(
            binding.encoder_population.check_count(9),
            Err("ONTOLOGY_CARDINALITY_MISMATCH")
        );

        // Valid admission
        let ok = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: true,
            window_capture_available: true,
            relay_only: true,
            has_udp_turn: true,
            next_subscription_count: 32,
        })
        .expect("32 subscriptions allowed");
        assert_eq!(ok.next_subscription_count, 32);

        // 33rd subscription rejected by Ontology BoundRelation::check_count
        let over = admit_stream_start(&StreamAdmissionInput {
            has_composite_virtual_display: false,
            virtual_admission_error: None,
            requires_window_capture: false,
            window_capture_available: true,
            relay_only: false,
            has_udp_turn: false,
            next_subscription_count: 33,
        })
        .expect_err("33rd subscription must be refused");
        assert!(over.starts_with("CAPACITY:"));

        // WS permissions
        assert_eq!(authorize_ws_upgrade(false, true), Ok(()));
        assert_eq!(
            authorize_ws_upgrade(true, true),
            Err(WsAuthError::ForbiddenOrigin)
        );
        assert_eq!(
            authorize_ws_upgrade(false, false),
            Err(WsAuthError::UnauthorizedToken)
        );
    }
}
