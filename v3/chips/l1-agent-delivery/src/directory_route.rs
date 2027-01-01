// @chip:circuit-pure
//! Relay directory scope/endpoint checks, peer route preference, slot snapshot diffing,
//! and protocol header verification composed on `l0.path_scope`, `l0.route_rank`,
//! `l0.snapshot_projection`, and `l0.protocol_gate`.

use pipeline_runtime::operators::{
    fold::KeyedDiffEntry,
    identity::AliasRow,
    lut::RangeBucketRow,
    parse_gate::PrefixRouteRow,
};
use zterm_v3_l0::{
    path_scope::{check_path_scope, ScopeCheckOut, ScopePortIn, ScopePrefixTable},
    protocol_gate::{eval_protocol_gate, ProtocolFrameIn, ProtocolGateOut, ProtocolNegotiationTable},
    route_rank::{pick_best_candidate, RouteCandidateIn, RoutePickOut, RouteScorePolicyTable},
    snapshot_projection::{
        canonicalize_entry_key, diff_and_page_entries, ProjectionCursorIn, ProjectionOrderTable,
        ProjectionPageMetaOut,
    },
};
use zterm_v3_protocol::{PROTOCOL_MAJOR_VERSION, WIRE_MAGIC};

pub const L1_DIRECTORY_ROUTE_CHIP_ID: &str = "l1.agent_delivery.directory_route";

// @table:protocols id=l1_agent_delivery.slot_aliases direction=req_in
pub const DEFAULT_DIRECTORY_ALIASES: &[AliasRow] = &[
    AliasRow { alias: "inbox", canonical: "deliveries" },
    AliasRow { alias: "queue", canonical: "deliveries" },
    AliasRow { alias: "dir", canonical: "directory" },
    AliasRow { alias: "sched", canonical: "schedules" },
];

// @table:protocols id=l1_agent_delivery.directory_routes direction=wire_in
pub const DEFAULT_DIRECTORY_PREFIX_ROUTES: &[PrefixRouteRow<u16>] = &[
    PrefixRouteRow { prefix: b"DIR:", action: 10 },
    PrefixRouteRow { prefix: b"DLV:", action: 20 },
    PrefixRouteRow { prefix: b"SCH:", action: 30 },
];

// @table:decisions id=l1_agent_delivery.route_cost_buckets hit=ordered
pub const DEFAULT_ROUTE_COST_BUCKETS: &[RangeBucketRow<u64, u8>] = &[
    RangeBucketRow { min_incl: None, max_excl: Some(50), out: 1 },
    RangeBucketRow { min_incl: Some(50), max_excl: Some(150), out: 2 },
    RangeBucketRow { min_incl: Some(150), max_excl: None, out: 3 },
];

#[derive(Debug, Clone, Copy)]
pub struct DirectoryRoutePolicy<'a> {
    pub scope: ScopePrefixTable<'a>,
    pub rank: RouteScorePolicyTable<'a>,
    pub projection: ProjectionOrderTable<'a>,
    pub protocol: ProtocolNegotiationTable<'a, u16>,
    pub required_major: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirectoryCheckIn<'a> {
    pub path: &'a str,
    pub endpoint: &'a str,
    pub ttl_token: &'a str,
    pub frame: &'a [u8],
    pub version_text: &'a str,
    pub payload_offset: usize,
    pub payload_len: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DirectoryCheckOut {
    pub scope: ScopeCheckOut,
    pub protocol: ProtocolGateOut,
    pub protocol_major_ok: bool,
}

const _: () = assert!(core::mem::size_of::<DirectoryCheckIn<'_>>() <= 128);
const _: () = assert!(core::mem::size_of::<DirectoryCheckOut>() <= 128);

pub fn default_directory_policy<'a>(
    allowed_prefixes: &'a [&'a str],
) -> DirectoryRoutePolicy<'a> {
    DirectoryRoutePolicy {
        scope: ScopePrefixTable {
            allowed_prefixes,
            default_duration_unit_ms: 1_000,
            cidr_network: [100, 64, 0, 0],
            cidr_prefix_len: 10,
            empty_prefix_allows_all: false,
            reject_parent_traversal: true,
        },
        rank: RouteScorePolicyTable {
            cost_buckets: DEFAULT_ROUTE_COST_BUCKETS,
            ema_prev_weight: 3,
            ema_total_weight: 4,
            max_cost_limit: 500,
            prefer_highest_weight: false,
        },
        projection: ProjectionOrderTable {
            aliases: DEFAULT_DIRECTORY_ALIASES,
            max_page_limit: 64,
            priority_threshold: 0,
            dedup_keep_sum: false,
        },
        protocol: ProtocolNegotiationTable {
            magic: WIRE_MAGIC,
            routes: DEFAULT_DIRECTORY_PREFIX_ROUTES,
            required_major: u64::from(PROTOCOL_MAJOR_VERSION),
            min_minor: 0,
            min_payload_len: 4,
        },
        required_major: PROTOCOL_MAJOR_VERSION,
    }
}

pub fn check_directory_endpoint(
    policy: &DirectoryRoutePolicy<'_>,
    input: DirectoryCheckIn<'_>,
) -> Result<DirectoryCheckOut, &'static str> {
    let scope = check_path_scope(
        &policy.scope,
        ScopePortIn {
            path: input.path,
            endpoint: input.endpoint,
            duration_token: input.ttl_token,
        },
    );
    let protocol = eval_protocol_gate(
        &policy.protocol,
        ProtocolFrameIn {
            frame: input.frame,
            version_text: input.version_text,
            payload_offset: input.payload_offset,
            payload_len: input.payload_len,
        },
    )?;
    let protocol_major_ok = protocol.major == u64::from(policy.required_major);
    Ok(DirectoryCheckOut {
        scope,
        protocol,
        protocol_major_ok,
    })
}

pub fn select_relay_peer(
    policy: &DirectoryRoutePolicy<'_>,
    peers: &[RouteCandidateIn],
) -> Result<RoutePickOut, &'static str> {
    pick_best_candidate(&policy.rank, peers)
}

pub fn diff_slot_catalog<'a>(
    policy: &DirectoryRoutePolicy<'_>,
    before: &[(&'a str, u32)],
    after: &[(&'a str, u32)],
    cursor: ProjectionCursorIn,
) -> Result<(ProjectionPageMetaOut, Vec<(&'a str, u32)>, Vec<KeyedDiffEntry<&'a str>>), &'static str> {
    diff_and_page_entries(&policy.projection, before, after, cursor)
}

pub fn normalize_actor_slot_key(
    policy: &DirectoryRoutePolicy<'_>,
    raw: &str,
) -> Result<String, &'static str> {
    canonicalize_entry_key(&policy.projection, raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_endpoint_route_rank_and_slot_diff_work_together() {
        let prefixes = ["directory", "deliveries"];
        let pol = default_directory_policy(&prefixes);
        let out = check_directory_endpoint(
            &pol,
            DirectoryCheckIn {
                path: "directory/nodes.json",
                endpoint: "100.77.11.8:8787",
                ttl_token: "30",
                frame: b"ZTV3DIR:list",
                version_text: "v3.0.0",
                payload_offset: 4,
                payload_len: 8,
            },
        )
        .unwrap();
        assert!(out.scope.path_allowed && out.scope.in_cidr && out.scope.has_port);
        assert_eq!((out.scope.parsed_port, out.scope.duration_ms), (8787, 30_000));
        assert_eq!(out.protocol.route_code, 10);
        assert!(out.protocol_major_ok);

        let peers = [
            RouteCandidateIn {
                prev_cost: Some(20),
                sample_cost: 28,
                weight_score: 50,
                candidate_id: 1,
                tier_order: 1,
                enabled: true,
            },
            RouteCandidateIn {
                prev_cost: Some(100),
                sample_cost: 140,
                weight_score: 99,
                candidate_id: 2,
                tier_order: 1,
                enabled: true,
            },
        ];
        assert_eq!(select_relay_peer(&pol, &peers).unwrap().selected_id, 1);

        let (meta, page, diffs) = diff_slot_catalog(
            &pol,
            &[("slot-a", 1)],
            &[("slot-a", 2), ("slot-b", 4)],
            ProjectionCursorIn {
                offset: 0,
                requested_limit: 10,
                total_before: 1,
                total_after: 2,
            },
        )
        .unwrap();
        assert_eq!((meta.returned_count, diffs.len(), page.len()), (2, 2, 2));
        assert_eq!(normalize_actor_slot_key(&pol, "inbox").unwrap(), "deliveries");
    }

    #[test]
    fn table_swap_mutates_route_preference_prefix_and_alias() {
        const ALT_PREFIXES: &[&str] = &["schedules"];
        const ALT_ALIASES: &[AliasRow] = &[AliasRow { alias: "inbox", canonical: "archive" }];
        let pol_a = default_directory_policy(&["directory"]);
        let pol_b = DirectoryRoutePolicy {
            scope: ScopePrefixTable {
                allowed_prefixes: ALT_PREFIXES,
                ..pol_a.scope
            },
            rank: RouteScorePolicyTable {
                prefer_highest_weight: true,
                ..pol_a.rank
            },
            projection: ProjectionOrderTable {
                aliases: ALT_ALIASES,
                ..pol_a.projection
            },
            ..pol_a
        };
        let peers = [
            RouteCandidateIn {
                prev_cost: Some(10),
                sample_cost: 10,
                weight_score: 10,
                candidate_id: 1,
                tier_order: 1,
                enabled: true,
            },
            RouteCandidateIn {
                prev_cost: Some(80),
                sample_cost: 80,
                weight_score: 90,
                candidate_id: 2,
                tier_order: 1,
                enabled: true,
            },
        ];
        assert_eq!(select_relay_peer(&pol_a, &peers).unwrap().selected_id, 1);
        assert_eq!(select_relay_peer(&pol_b, &peers).unwrap().selected_id, 2);
        assert_eq!(normalize_actor_slot_key(&pol_a, "inbox").unwrap(), "deliveries");
        assert_eq!(normalize_actor_slot_key(&pol_b, "inbox").unwrap(), "archive");

        let req = DirectoryCheckIn {
            path: "directory/nodes.json",
            endpoint: "100.77.11.8:8787",
            ttl_token: "10",
            frame: b"ZTV3DIR:list",
            version_text: "v3.0.0",
            payload_offset: 4,
            payload_len: 8,
        };
        assert!(check_directory_endpoint(&pol_a, req).unwrap().scope.path_allowed);
        assert!(!check_directory_endpoint(&pol_b, req).unwrap().scope.path_allowed);
    }
}
