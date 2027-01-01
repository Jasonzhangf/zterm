//! Cold-path JSON dispatch handlers for Domain 6 (`zterm-v3-l1-agent-delivery::app_update_policy`).

use serde::{Deserialize, Serialize};
use zterm_v3_l1_agent_delivery::{
    candidate_priority, check_projection, default_candidate_priority_policy,
    default_check_projection_policy, default_ota_state_policy, default_route_manifest_policy,
    ota_state_resolve, route_manifest, CandidatePriorityIn, CheckProjectionIn, OtaStateIn,
    RouteManifestIn,
};

use crate::cold_ops::{run_json, ERR_BAD_INPUT};

pub const COLD_OP_APP_UPDATE_OTA_STATE_RESOLVE: u32 = 22;
pub const COLD_OP_APP_UPDATE_CANDIDATE_PRIORITY: u32 = 23;
pub const COLD_OP_APP_UPDATE_ROUTE_MANIFEST: u32 = 24;
pub const COLD_OP_APP_UPDATE_CHECK_PROJECTION: u32 = 25;

#[derive(Deserialize)]
struct OtaStateReq {
    stage_ota_state: String,
    installing: bool,
    checking: bool,
    has_available_manifest: bool,
}

#[derive(Serialize)]
struct OtaStateResp {
    source_code: u16,
    source: String,
    ota_state: String,
}

#[derive(Deserialize)]
struct CandidatePriorityReq {
    manifest_url: String,
    manifest_source: String,
}

#[derive(Serialize)]
struct CandidatePriorityResp {
    class_code: u16,
    network_class: String,
    rank: u8,
}

#[derive(Deserialize)]
struct RouteManifestReq {
    persisted_url: String,
    manifest_source: String,
    route_resolved_path: String,
    tailscale_candidate_url: String,
    relay_candidate_url: String,
    exact_endpoint_candidate_url: String,
    explicitly_selected: bool,
    has_active_route: bool,
    has_candidates: bool,
}

#[derive(Serialize)]
struct RouteManifestResp {
    source_code: u16,
    source: String,
    resolved_url: String,
}

#[derive(Deserialize)]
struct CheckProjectionReq {
    suppressed_reason: String,
    manifest_version_code: u32,
    runtime_version_code: u32,
    #[serde(default)]
    rollback_source_version_code: Option<u32>,
    manual_check: bool,
}

#[derive(Serialize)]
struct CheckProjectionResp {
    disposition_code: u16,
    available_disposition: String,
    update_available: bool,
    expose_rollback_to_previous: bool,
}

/// Dispatches Domain 6 (`app_update_policy`) cold opcodes (`22..=25`). Returns `None` if unrecognized.
pub(crate) fn dispatch_app_update_op(op_code: u32, req_bytes: &[u8]) -> Option<Result<Vec<u8>, i32>> {
    match op_code {
        COLD_OP_APP_UPDATE_OTA_STATE_RESOLVE => Some(run_json(req_bytes, |req: OtaStateReq| {
            let policy = default_ota_state_policy();
            let out = ota_state_resolve(
                &policy,
                OtaStateIn {
                    stage_ota_state: &req.stage_ota_state,
                    installing: req.installing,
                    checking: req.checking,
                    has_available_manifest: req.has_available_manifest,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(OtaStateResp {
                source_code: out.source_code,
                source: out.source.to_string(),
                ota_state: out.ota_state.to_string(),
            })
        })),
        COLD_OP_APP_UPDATE_CANDIDATE_PRIORITY => Some(run_json(req_bytes, |req: CandidatePriorityReq| {
            let policy = default_candidate_priority_policy();
            let out = candidate_priority(
                &policy,
                CandidatePriorityIn {
                    manifest_url: &req.manifest_url,
                    manifest_source: &req.manifest_source,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(CandidatePriorityResp {
                class_code: out.class_code,
                network_class: out.network_class.to_string(),
                rank: out.rank,
            })
        })),
        COLD_OP_APP_UPDATE_ROUTE_MANIFEST => Some(run_json(req_bytes, |req: RouteManifestReq| {
            let policy = default_route_manifest_policy();
            let out = route_manifest(
                &policy,
                RouteManifestIn {
                    persisted_url: &req.persisted_url,
                    manifest_source: &req.manifest_source,
                    route_resolved_path: &req.route_resolved_path,
                    tailscale_candidate_url: &req.tailscale_candidate_url,
                    relay_candidate_url: &req.relay_candidate_url,
                    exact_endpoint_candidate_url: &req.exact_endpoint_candidate_url,
                    explicitly_selected: req.explicitly_selected,
                    has_active_route: req.has_active_route,
                    has_candidates: req.has_candidates,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(RouteManifestResp {
                source_code: out.source_code,
                source: out.source.to_string(),
                resolved_url: out.resolved_url.to_string(),
            })
        })),
        COLD_OP_APP_UPDATE_CHECK_PROJECTION => Some(run_json(req_bytes, |req: CheckProjectionReq| {
            let policy = default_check_projection_policy();
            let out = check_projection(
                &policy,
                CheckProjectionIn {
                    suppressed_reason: &req.suppressed_reason,
                    manifest_version_code: req.manifest_version_code,
                    runtime_version_code: req.runtime_version_code,
                    rollback_source_version_code: req.rollback_source_version_code,
                    manual_check: req.manual_check,
                },
            )
            .map_err(|_| ERR_BAD_INPUT)?;
            Ok(CheckProjectionResp {
                disposition_code: out.disposition_code,
                available_disposition: out.available_disposition.to_string(),
                update_available: out.update_available,
                expose_rollback_to_previous: out.expose_rollback_to_previous,
            })
        })),
        _ => None,
    }
}
