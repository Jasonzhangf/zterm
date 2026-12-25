// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Pure network diagnostics policy (`diagnostics.*`).
//!
//! Migrated from `packages/shared/src/diagnostics/network-diagnostics-chips.ts`.
//! URL parsing, diagnostic check objects and human-readable summary formatting
//! stay in the TS shell; status rollups, DNS target mode, topology kind and
//! report upload route are decided by these circuits.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Default)]
pub struct NetworkDiagnosticsColdPolicy;

pub const DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY: NetworkDiagnosticsColdPolicy =
    NetworkDiagnosticsColdPolicy;

fn bool_wildcard(expected: Option<bool>, actual: bool) -> bool {
    expected.map_or(true, |value| value == actual)
}

// ---------------------------------------------------------------------------
// 1. Diagnostic layer status rollup
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerStatusRow {
    pub all_skipped: bool,
    #[serde(default)]
    pub has_fail: Option<bool>,
    #[serde(default)]
    pub has_warn: Option<bool>,
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerCheckFact {
    #[serde(default)]
    pub ok: bool,
    #[serde(default)]
    pub status: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerRollupHotInput {
    #[serde(default)]
    pub layer: String,
    #[serde(default)]
    pub checks: Vec<LayerCheckFact>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerRollupRequest {
    #[serde(default)]
    pub table: Vec<LayerStatusRow>,
    #[serde(default)]
    pub layer_titles: HashMap<String, String>,
    pub input: LayerRollupHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayerRollupOutcome {
    pub layer: String,
    pub title: String,
    pub status: String,
    pub passed_count: usize,
    pub total_count: usize,
}

#[derive(Debug, Clone)]
struct LayerRollupFacts {
    table: Vec<LayerStatusRow>,
    layer_titles: HashMap<String, String>,
    layer: String,
    passed_count: usize,
    total_count: usize,
    all_skipped: bool,
    has_fail: bool,
    has_warn: bool,
}

fn chip_aggregate_layer_counts(
    _: &NetworkDiagnosticsColdPolicy,
    input: LayerRollupRequest,
) -> Result<LayerRollupFacts, String> {
    let checks = input.input.checks;
    let total_count = checks.len();
    let passed_count = checks.iter().filter(|check| check.ok).count();
    let all_skipped = logic::and(
        total_count > 0,
        checks.iter().all(|check| cmp::eq(check.status.as_str(), "skipped")),
    );
    let has_fail = checks.iter().any(|check| cmp::eq(check.status.as_str(), "fail"));
    let has_warn = checks.iter().any(|check| cmp::eq(check.status.as_str(), "warn"));
    Ok(LayerRollupFacts {
        table: input.table,
        layer_titles: input.layer_titles,
        layer: input.input.layer,
        passed_count,
        total_count,
        all_skipped,
        has_fail,
        has_warn,
    })
}

fn chip_decide_layer_status(
    _: &NetworkDiagnosticsColdPolicy,
    facts: LayerRollupFacts,
) -> Result<LayerRollupOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.all_skipped, facts.all_skipped),
                logic::and(
                    bool_wildcard(row.has_fail, facts.has_fail),
                    bool_wildcard(row.has_warn, facts.has_warn),
                ),
            )
        })
        .ok_or_else(|| "layer status rollup table has no matching row".to_string())?;
    let title = facts
        .layer_titles
        .get(facts.layer.as_str())
        .cloned()
        .unwrap_or_default();
    Ok(LayerRollupOutcome {
        layer: facts.layer,
        title,
        status: row.status.clone(),
        passed_count: facts.passed_count,
        total_count: facts.total_count,
    })
}

zterm_chips_typed!(
    pub network_diagnostics_layer_status_rollup_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, LayerRollupRequest, LayerRollupOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.layer_status_rollup",
        "diagnostics_layer_status_rollup_request",
        "diagnostics_layer_status_rollup_outcome",
        [
            Chip::new(
                "aggregate_layer_check_counts",
                "diagnostics_layer_status_rollup_request",
                "aggregated_layer_facts",
                Effect::Pure,
                chip_aggregate_layer_counts,
            ),
            Chip::new(
                "decide_layer_rollup_status",
                "aggregated_layer_facts",
                "diagnostics_layer_status_rollup_outcome",
                Effect::Pure,
                chip_decide_layer_status,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 2. DNS target pre-classification
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsTargetRow {
    pub has_valid_host: bool,
    #[serde(default)]
    pub is_ip_literal: Option<bool>,
    #[serde(default)]
    pub has_custom_dns_lookup: Option<bool>,
    pub mode: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsTargetHotInput {
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub has_custom_dns_lookup: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsTargetRequest {
    #[serde(default)]
    pub table: Vec<DnsTargetRow>,
    pub input: DnsTargetHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DnsTargetOutcome {
    pub mode: String,
    pub host: Option<String>,
}

#[derive(Debug, Clone)]
struct DnsTargetFacts {
    table: Vec<DnsTargetRow>,
    host: Option<String>,
    has_valid_host: bool,
    is_ip_literal: bool,
    has_custom_dns_lookup: bool,
}

fn host_is_ip_literal(host: &str) -> bool {
    let without_open = host.strip_prefix('[').unwrap_or(host);
    let clean = without_open.strip_suffix(']').unwrap_or(without_open);
    let octets: Vec<&str> = clean.split('.').collect();
    let ipv4_shape = logic::and(
        cmp::eq(octets.len(), 4),
        octets.iter().all(|part| {
            logic::and(
                logic::and(part.len() >= 1, part.len() <= 3),
                part.chars().all(|ch| ch.is_ascii_digit()),
            )
        }),
    );
    logic::or(ipv4_shape, clean.contains(':'))
}

fn chip_parse_dns_target_facts(
    _: &NetworkDiagnosticsColdPolicy,
    input: DnsTargetRequest,
) -> Result<DnsTargetFacts, String> {
    let host = input.input.host;
    let has_valid_host = host.is_some();
    let is_ip_literal = host
        .as_deref()
        .map_or(false, host_is_ip_literal);
    Ok(DnsTargetFacts {
        table: input.table,
        host,
        has_valid_host,
        is_ip_literal,
        has_custom_dns_lookup: input.input.has_custom_dns_lookup,
    })
}

fn chip_decide_dns_target_mode(
    _: &NetworkDiagnosticsColdPolicy,
    facts: DnsTargetFacts,
) -> Result<DnsTargetOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.has_valid_host, facts.has_valid_host),
                logic::and(
                    bool_wildcard(row.is_ip_literal, facts.is_ip_literal),
                    bool_wildcard(row.has_custom_dns_lookup, facts.has_custom_dns_lookup),
                ),
            )
        })
        .ok_or_else(|| "dns target table has no matching row".to_string())?;
    Ok(DnsTargetOutcome {
        mode: row.mode.clone(),
        host: facts.host,
    })
}

zterm_chips_typed!(
    pub network_diagnostics_dns_target_classify_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, DnsTargetRequest, DnsTargetOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.dns_target_classify",
        "diagnostics_dns_target_classify_request",
        "diagnostics_dns_target_classify_outcome",
        [
            Chip::new(
                "parse_dns_target_host_and_ip_literal",
                "diagnostics_dns_target_classify_request",
                "parsed_dns_target_facts",
                Effect::Pure,
                chip_parse_dns_target_facts,
            ),
            Chip::new(
                "decide_dns_target_probe_mode",
                "parsed_dns_target_facts",
                "diagnostics_dns_target_classify_outcome",
                Effect::Pure,
                chip_decide_dns_target_mode,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 3. Three-node topology relationship summary
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologySummaryRow {
    pub relay_and_direct_both_down: bool,
    #[serde(default)]
    pub daemon_offline_without_direct: Option<bool>,
    #[serde(default)]
    pub has_reachable_direct: Option<bool>,
    #[serde(default)]
    pub has_rtc_or_turn_channel: Option<bool>,
    pub kind: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectProbeFact {
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologySummaryHotInput {
    #[serde(default)]
    pub daemon_display_name: String,
    #[serde(default)]
    pub relay_https_ok: bool,
    #[serde(default)]
    pub relay_https_rtt_ms: Option<f64>,
    #[serde(default)]
    pub relay_daemon_observed: bool,
    #[serde(default)]
    pub relay_daemon_online: bool,
    #[serde(default)]
    pub reachable_direct_probes: Vec<DirectProbeFact>,
    #[serde(default)]
    pub p2p_ready: bool,
    #[serde(default)]
    pub turn_ready: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologySummaryRequest {
    #[serde(default)]
    pub table: Vec<TopologySummaryRow>,
    pub input: TopologySummaryHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TopologySummaryOutcome {
    pub kind: String,
    #[serde(default)]
    pub fastest_probe_index: Option<usize>,
}

#[derive(Debug, Clone)]
struct TopologyFacts {
    table: Vec<TopologySummaryRow>,
    relay_and_direct_both_down: bool,
    daemon_offline_without_direct: bool,
    has_reachable_direct: bool,
    has_rtc_or_turn_channel: bool,
    fastest_probe_index: Option<usize>,
}

fn chip_derive_topology_predicates(
    _: &NetworkDiagnosticsColdPolicy,
    input: TopologySummaryRequest,
) -> Result<TopologyFacts, String> {
    let hot = input.input;
    let has_reachable_direct = !hot.reachable_direct_probes.is_empty();
    let fastest_probe_index = hot
        .reachable_direct_probes
        .iter()
        .enumerate()
        .min_by(|(_, left), (_, right)| {
            left.rtt_ms
                .unwrap_or(9999.0)
                .partial_cmp(&right.rtt_ms.unwrap_or(9999.0))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .map(|(index, _)| index);
    Ok(TopologyFacts {
        table: input.table,
        relay_and_direct_both_down: logic::and(!hot.relay_https_ok, !has_reachable_direct),
        daemon_offline_without_direct: logic::and(
            hot.relay_daemon_observed,
            logic::and(!hot.relay_daemon_online, !has_reachable_direct),
        ),
        has_reachable_direct,
        has_rtc_or_turn_channel: logic::or(hot.p2p_ready, hot.turn_ready),
        fastest_probe_index,
    })
}

fn chip_decide_topology_kind(
    _: &NetworkDiagnosticsColdPolicy,
    facts: TopologyFacts,
) -> Result<TopologySummaryOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.relay_and_direct_both_down, facts.relay_and_direct_both_down),
                logic::and(
                    bool_wildcard(
                        row.daemon_offline_without_direct,
                        facts.daemon_offline_without_direct,
                    ),
                    logic::and(
                        bool_wildcard(row.has_reachable_direct, facts.has_reachable_direct),
                        bool_wildcard(row.has_rtc_or_turn_channel, facts.has_rtc_or_turn_channel),
                    ),
                ),
            )
        })
        .ok_or_else(|| "topology summary table has no matching row".to_string())?;
    Ok(TopologySummaryOutcome {
        kind: row.kind.clone(),
        fastest_probe_index: facts.fastest_probe_index,
    })
}

zterm_chips_typed!(
    pub network_diagnostics_topology_summary_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, TopologySummaryRequest, TopologySummaryOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.topology_summary",
        "diagnostics_topology_summary_request",
        "diagnostics_topology_summary_outcome",
        [
            Chip::new(
                "derive_topology_reachability_predicates",
                "diagnostics_topology_summary_request",
                "topology_reachability_predicates",
                Effect::Pure,
                chip_derive_topology_predicates,
            ),
            Chip::new(
                "decide_and_format_topology_relationship",
                "topology_reachability_predicates",
                "diagnostics_topology_summary_outcome",
                Effect::Pure,
                chip_decide_topology_kind,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 4. Diagnostics report upload route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportUploadRow {
    pub has_relay_ws_credentials: bool,
    #[serde(default)]
    pub has_reachable_daemon_http: Option<bool>,
    #[serde(default)]
    pub has_http_base_url: Option<bool>,
    pub strategy: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportUploadCheckFact {
    #[serde(default)]
    pub layer: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub ok: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportUploadHotInput {
    #[serde(default)]
    pub checks: Vec<ReportUploadCheckFact>,
    #[serde(default)]
    pub normalized_http_base_url: String,
    #[serde(default)]
    pub relay_ws_devices_url: Option<String>,
    #[serde(default)]
    pub relay_ws_access_token: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportUploadRequest {
    #[serde(default)]
    pub table: Vec<ReportUploadRow>,
    pub input: ReportUploadHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportUploadOutcome {
    pub strategy: String,
}

#[derive(Debug, Clone)]
struct ReportUploadFacts {
    table: Vec<ReportUploadRow>,
    has_relay_ws_credentials: bool,
    has_reachable_daemon_http: bool,
    has_http_base_url: bool,
}

fn non_empty_trimmed(value: Option<&str>) -> bool {
    value.map_or(false, |text| !text.trim().is_empty())
}

fn chip_inspect_upload_endpoints(
    _: &NetworkDiagnosticsColdPolicy,
    input: ReportUploadRequest,
) -> Result<ReportUploadFacts, String> {
    let hot = input.input;
    let has_relay_ws_credentials = logic::and(
        non_empty_trimmed(hot.relay_ws_devices_url.as_deref()),
        non_empty_trimmed(hot.relay_ws_access_token.as_deref()),
    );
    let has_reachable_daemon_http = hot.checks.iter().any(|check| {
        logic::and(
            cmp::eq(check.layer.as_str(), "server"),
            logic::and(check.id.starts_with("daemon-"), check.ok),
        )
    });
    Ok(ReportUploadFacts {
        table: input.table,
        has_relay_ws_credentials,
        has_reachable_daemon_http,
        has_http_base_url: !hot.normalized_http_base_url.is_empty(),
    })
}

fn chip_decide_report_upload_strategy(
    _: &NetworkDiagnosticsColdPolicy,
    facts: ReportUploadFacts,
) -> Result<ReportUploadOutcome, String> {
    let row = facts
        .table
        .iter()
        .find(|row| {
            logic::and(
                cmp::eq(row.has_relay_ws_credentials, facts.has_relay_ws_credentials),
                logic::and(
                    bool_wildcard(row.has_reachable_daemon_http, facts.has_reachable_daemon_http),
                    bool_wildcard(row.has_http_base_url, facts.has_http_base_url),
                ),
            )
        })
        .ok_or_else(|| "report upload route table has no matching row".to_string())?;
    Ok(ReportUploadOutcome {
        strategy: row.strategy.clone(),
    })
}

zterm_chips_typed!(
    pub network_diagnostics_report_upload_route_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, ReportUploadRequest, ReportUploadOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.report_upload_route",
        "diagnostics_report_upload_route_request",
        "diagnostics_report_upload_route_outcome",
        [
            Chip::new(
                "inspect_upload_endpoints_and_layer2_reachability",
                "diagnostics_report_upload_route_request",
                "normalized_upload_route_facts",
                Effect::Pure,
                chip_inspect_upload_endpoints,
            ),
            Chip::new(
                "decide_diagnostics_report_upload_strategy",
                "normalized_upload_route_facts",
                "diagnostics_report_upload_route_outcome",
                Effect::Pure,
                chip_decide_report_upload_strategy,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 5. Multi-Packet-Size Probe Profiles & Honest Matrix Verdict
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PacketSizeProbeTier {
    Small,
    Medium,
    Large,
    MtuEdge,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketSizeProbeProfile {
    pub id: &'static str,
    pub tier: PacketSizeProbeTier,
    pub label: &'static str,
    pub packet_bytes: u32,
    pub target_kbps: u32,
    pub duration_ms: u32,
}

// Declarative packet-size probe profiles shared across Relay, Daemon, and WebRTC.
// @table:decisions id=zterm_network.packet_size_probe_profiles object=NetworkDiagnosticsPolicy module=zterm_network
pub const PACKET_SIZE_PROBE_PROFILES: &[PacketSizeProbeProfile] = &[
    PacketSizeProbeProfile {
        id: "small-4m",
        tier: PacketSizeProbeTier::Small,
        label: "小包 256B @ 4M",
        packet_bytes: 256,
        target_kbps: 4_000,
        duration_ms: 1_200,
    },
    PacketSizeProbeProfile {
        id: "medium-4m",
        tier: PacketSizeProbeTier::Medium,
        label: "中包 768B @ 4M",
        packet_bytes: 768,
        target_kbps: 4_000,
        duration_ms: 1_200,
    },
    PacketSizeProbeProfile {
        id: "large-4m",
        tier: PacketSizeProbeTier::Large,
        label: "大包 1150B @ 4M",
        packet_bytes: 1_150,
        target_kbps: 4_000,
        duration_ms: 1_200,
    },
    PacketSizeProbeProfile {
        id: "large-8m",
        tier: PacketSizeProbeTier::Large,
        label: "大包 1150B @ 8M",
        packet_bytes: 1_150,
        target_kbps: 8_000,
        duration_ms: 1_200,
    },
    PacketSizeProbeProfile {
        id: "mtu-edge-4m",
        tier: PacketSizeProbeTier::MtuEdge,
        label: "MTU 边缘 1380B @ 4M",
        packet_bytes: 1_380,
        target_kbps: 4_000,
        duration_ms: 1_200,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PacketSizeMatrixVerdictKind {
    Healthy,
    MtuOrFragmentationDrop,
    RateCapOrBurstOvershoot,
    RouteJitterInstability,
    UnderlyingLinkLoss,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketSizeMatrixVerdictRow {
    #[serde(default)]
    pub small_or_low_loss: Option<bool>,
    #[serde(default)]
    pub small_and_low_clean: Option<bool>,
    #[serde(default)]
    pub large_or_mtu_drop: Option<bool>,
    #[serde(default)]
    pub high_rate_only_drop: Option<bool>,
    #[serde(default)]
    pub jitter_or_gap_high: Option<bool>,
    pub kind: PacketSizeMatrixVerdictKind,
    pub label: String,
    pub detail: String,
}

pub fn default_packet_size_matrix_verdict_rules() -> Vec<PacketSizeMatrixVerdictRow> {
    vec![
        PacketSizeMatrixVerdictRow {
            small_or_low_loss: Some(true),
            small_and_low_clean: None,
            large_or_mtu_drop: None,
            high_rate_only_drop: None,
            jitter_or_gap_high: None,
            kind: PacketSizeMatrixVerdictKind::UnderlyingLinkLoss,
            label: "底层链路真实丢包".to_string(),
            detail: "底层链路真实丢包：低速小包即出现丢包".to_string(),
        },
        PacketSizeMatrixVerdictRow {
            small_or_low_loss: Some(false),
            small_and_low_clean: Some(true),
            large_or_mtu_drop: Some(true),
            high_rate_only_drop: None,
            jitter_or_gap_high: None,
            kind: PacketSizeMatrixVerdictKind::MtuOrFragmentationDrop,
            label: "大包/MTU 分片丢包".to_string(),
            detail: "大包/MTU 分片丢包：小包正常，仅大包或超 MTU 包丢包，非底层断网".to_string(),
        },
        PacketSizeMatrixVerdictRow {
            small_or_low_loss: Some(false),
            small_and_low_clean: None,
            large_or_mtu_drop: Some(false),
            high_rate_only_drop: Some(true),
            jitter_or_gap_high: None,
            kind: PacketSizeMatrixVerdictKind::RateCapOrBurstOvershoot,
            label: "发包速率/突发超通道上限".to_string(),
            detail: "发包速率/突发超通道上限：低速小包稳定，高速发包丢包，属策略问题".to_string(),
        },
        PacketSizeMatrixVerdictRow {
            small_or_low_loss: Some(false),
            small_and_low_clean: None,
            large_or_mtu_drop: Some(false),
            high_rate_only_drop: Some(false),
            jitter_or_gap_high: Some(true),
            kind: PacketSizeMatrixVerdictKind::RouteJitterInstability,
            label: "通道抖动/排队延迟波动".to_string(),
            detail: "通道抖动/排队延迟波动".to_string(),
        },
        PacketSizeMatrixVerdictRow {
            small_or_low_loss: Some(false),
            small_and_low_clean: None,
            large_or_mtu_drop: Some(false),
            high_rate_only_drop: Some(false),
            jitter_or_gap_high: Some(false),
            kind: PacketSizeMatrixVerdictKind::Healthy,
            label: "链路稳定".to_string(),
            detail: "各包长连续发包稳定".to_string(),
        },
    ]
}

// @table:decisions id=zterm_network.packet_size_matrix_verdict_rules object=NetworkDiagnosticsPolicy module=zterm_network
pub const PACKET_SIZE_MATRIX_VERDICT_RULES: &[(&str, PacketSizeMatrixVerdictKind)] = &[
    ("small_or_low_loss", PacketSizeMatrixVerdictKind::UnderlyingLinkLoss),
    ("small_and_low_clean+large_or_mtu_drop", PacketSizeMatrixVerdictKind::MtuOrFragmentationDrop),
    ("high_rate_only_drop", PacketSizeMatrixVerdictKind::RateCapOrBurstOvershoot),
    ("jitter_or_gap_high", PacketSizeMatrixVerdictKind::RouteJitterInstability),
    ("default", PacketSizeMatrixVerdictKind::Healthy),
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketSizeMatrixHotInput {
    pub small_loss_pct: f64,
    pub medium_loss_pct: f64,
    pub large_loss_pct: f64,
    pub mtu_edge_loss_pct: f64,
    pub low_rate_loss_pct: f64,
    pub high_rate_loss_pct: f64,
    pub jitter_ms: f64,
    pub max_gap_ms: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketSizeMatrixVerdictRequest {
    #[serde(default)]
    pub table: Option<Vec<PacketSizeMatrixVerdictRow>>,
    pub input: PacketSizeMatrixHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacketSizeMatrixVerdictOutcome {
    pub kind: PacketSizeMatrixVerdictKind,
    pub label: String,
    pub detail: String,
}

#[derive(Debug, Clone)]
struct PacketSizeMatrixFacts {
    table: Vec<PacketSizeMatrixVerdictRow>,
    small_or_low_loss: bool,
    small_and_low_clean: bool,
    large_or_mtu_drop: bool,
    high_rate_only_drop: bool,
    jitter_or_gap_high: bool,
}

fn finite_non_neg(v: f64) -> f64 {
    pipeline_runtime::operators::mux::mux2(v.is_finite(), v.max(0.0), 0.0)
}

fn chip_classify_packet_size_matrix(
    _: &NetworkDiagnosticsColdPolicy,
    req: PacketSizeMatrixVerdictRequest,
) -> Result<PacketSizeMatrixFacts, String> {
    let small_loss = finite_non_neg(req.input.small_loss_pct);
    let _medium_loss = finite_non_neg(req.input.medium_loss_pct);
    let large_loss = finite_non_neg(req.input.large_loss_pct);
    let mtu_loss = finite_non_neg(req.input.mtu_edge_loss_pct);
    let low_loss = finite_non_neg(req.input.low_rate_loss_pct);
    let high_loss = finite_non_neg(req.input.high_rate_loss_pct);
    let jitter_ms = finite_non_neg(req.input.jitter_ms);
    let max_gap_ms = finite_non_neg(req.input.max_gap_ms);

    let small_or_low_loss = logic::or(cmp::ge(small_loss, 3.0), cmp::ge(low_loss, 3.0));
    let small_and_low_clean = logic::and(cmp::lt(small_loss, 1.0), cmp::lt(low_loss, 2.0));
    let large_or_mtu_drop = logic::or(cmp::ge(mtu_loss, 5.0), cmp::ge(large_loss, 5.0));
    let high_rate_only_drop = logic::and(cmp::lt(low_loss, 1.0), cmp::ge(high_loss, 5.0));
    let all_losses_low = logic::and(
        logic::and(cmp::lt(small_loss, 2.0), cmp::lt(large_loss, 2.0)),
        logic::and(cmp::lt(mtu_loss, 2.0), cmp::lt(high_loss, 2.0)),
    );
    let jitter_or_gap_high = logic::and(
        all_losses_low,
        logic::or(cmp::ge(max_gap_ms, 120.0), cmp::ge(jitter_ms, 40.0)),
    );
    let table = req.table.unwrap_or(default_packet_size_matrix_verdict_rules());
    Ok(PacketSizeMatrixFacts {
        table,
        small_or_low_loss,
        small_and_low_clean,
        large_or_mtu_drop,
        high_rate_only_drop,
        jitter_or_gap_high,
    })
}

fn chip_decide_packet_size_matrix_verdict(
    _: &NetworkDiagnosticsColdPolicy,
    facts: PacketSizeMatrixFacts,
) -> Result<PacketSizeMatrixVerdictOutcome, String> {
    lut::ordered_rule_decide(
        &facts.table,
        |row| {
            logic::and(
                logic::and3(
                    bool_wildcard(row.small_or_low_loss, facts.small_or_low_loss),
                    bool_wildcard(row.small_and_low_clean, facts.small_and_low_clean),
                    bool_wildcard(row.large_or_mtu_drop, facts.large_or_mtu_drop),
                ),
                logic::and(
                    bool_wildcard(row.high_rate_only_drop, facts.high_rate_only_drop),
                    bool_wildcard(row.jitter_or_gap_high, facts.jitter_or_gap_high),
                ),
            )
        },
        |row| {
            Ok(PacketSizeMatrixVerdictOutcome {
                kind: row.kind,
                label: row.label.clone(),
                detail: row.detail.clone(),
            })
        },
        PacketSizeMatrixVerdictOutcome {
            kind: PacketSizeMatrixVerdictKind::Healthy,
            label: "链路稳定".to_string(),
            detail: "各包长连续发包稳定".to_string(),
        },
    )
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub network_diagnostics_packet_size_matrix_verdict_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, PacketSizeMatrixVerdictRequest, PacketSizeMatrixVerdictOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.packet_size_matrix_verdict",
        "diagnostics_packet_size_matrix_verdict_request",
        "diagnostics_packet_size_matrix_verdict_outcome",
        [
            Chip::new(
                "classify_packet_size_matrix_facts",
                "diagnostics_packet_size_matrix_verdict_request",
                "classified_packet_size_matrix_facts",
                Effect::Pure,
                chip_classify_packet_size_matrix,
            ),
            Chip::new(
                "decide_packet_size_matrix_verdict",
                "classified_packet_size_matrix_facts",
                "diagnostics_packet_size_matrix_verdict_outcome",
                Effect::Pure,
                chip_decide_packet_size_matrix_verdict,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 6. RFC 5780 NAT Mapping & Hole-Punch Failure Diagnosis (@table:decisions)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NatHolePunchDiagnosisKind {
    DirectReachable,
    StunFakeIpPoisoned,
    DoubleNatOrRestrictedDrop,
    SymmetricRotatingPort,
    FullConeOrPortPreserving,
    RelayRequired,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NatHolePunchDiagnosisRow {
    #[serde(default)]
    pub direct_udp_succeeded: Option<bool>,
    #[serde(default)]
    pub stun_fake_ip_detected: Option<bool>,
    #[serde(default)]
    pub stun_reachable: Option<bool>,
    #[serde(default)]
    pub port_changes_by_dest: Option<bool>,
    #[serde(default)]
    pub ip_changes_by_dest: Option<bool>,
    #[serde(default)]
    pub unsolicited_inbound_dropped: Option<bool>,
    pub kind: NatHolePunchDiagnosisKind,
    pub label: String,
    pub detail: String,
}

// @table:decisions id=zterm_network.nat_hole_punch_diagnosis_rules object=NetworkDiagnosticsPolicy module=zterm_network
pub const NAT_HOLE_PUNCH_DIAGNOSIS_RULES: &[(&str, NatHolePunchDiagnosisKind)] = &[
    ("direct_udp_succeeded", NatHolePunchDiagnosisKind::DirectReachable),
    ("stun_fake_ip_detected", NatHolePunchDiagnosisKind::StunFakeIpPoisoned),
    ("!stun_reachable", NatHolePunchDiagnosisKind::RelayRequired),
    ("port_changes_by_dest", NatHolePunchDiagnosisKind::SymmetricRotatingPort),
    ("unsolicited_inbound_dropped", NatHolePunchDiagnosisKind::DoubleNatOrRestrictedDrop),
    ("default", NatHolePunchDiagnosisKind::FullConeOrPortPreserving),
];

pub fn default_nat_hole_punch_diagnosis_rules() -> Vec<NatHolePunchDiagnosisRow> {
    vec![
        NatHolePunchDiagnosisRow {
            direct_udp_succeeded: Some(true),
            stun_fake_ip_detected: None,
            stun_reachable: None,
            port_changes_by_dest: None,
            ip_changes_by_dest: None,
            unsolicited_inbound_dropped: None,
            kind: NatHolePunchDiagnosisKind::DirectReachable,
            label: "直连 UDP 已打通".to_string(),
            detail: "两端已建立双向直连 UDP，优先走直连路径".to_string(),
        },
        NatHolePunchDiagnosisRow {
            direct_udp_succeeded: Some(false),
            stun_fake_ip_detected: Some(true),
            stun_reachable: None,
            port_changes_by_dest: None,
            ip_changes_by_dest: None,
            unsolicited_inbound_dropped: None,
            kind: NatHolePunchDiagnosisKind::StunFakeIpPoisoned,
            label: "STUN 域名被 Fake-IP 代理劫持".to_string(),
            detail: "检测到 198.18.0.0/15 或海外代理映射，需改用直连国内 STUN".to_string(),
        },
        NatHolePunchDiagnosisRow {
            direct_udp_succeeded: Some(false),
            stun_fake_ip_detected: Some(false),
            stun_reachable: Some(false),
            port_changes_by_dest: None,
            ip_changes_by_dest: None,
            unsolicited_inbound_dropped: None,
            kind: NatHolePunchDiagnosisKind::RelayRequired,
            label: "STUN 不可达，需要中继".to_string(),
            detail: "UDP 出站或 STUN 服务受阻，暂时回落到可达高速中继".to_string(),
        },
        NatHolePunchDiagnosisRow {
            direct_udp_succeeded: Some(false),
            stun_fake_ip_detected: Some(false),
            stun_reachable: Some(true),
            port_changes_by_dest: Some(true),
            ip_changes_by_dest: None,
            unsolicited_inbound_dropped: None,
            kind: NatHolePunchDiagnosisKind::SymmetricRotatingPort,
            label: "对称型 NAT（端口随目标变化）".to_string(),
            detail: "同一 socket 访问不同 STUN 服务器端口变化，直连打洞易失败".to_string(),
        },
        NatHolePunchDiagnosisRow {
            direct_udp_succeeded: Some(false),
            stun_fake_ip_detected: Some(false),
            stun_reachable: Some(true),
            port_changes_by_dest: Some(false),
            ip_changes_by_dest: None,
            unsolicited_inbound_dropped: Some(true),
            kind: NatHolePunchDiagnosisKind::DoubleNatOrRestrictedDrop,
            label: "多层 NAT 或受限防火墙丢弃入站包".to_string(),
            detail: "端口映射稳定，但对端打洞包被上层路由器/光猫或防火墙丢弃".to_string(),
        },
        NatHolePunchDiagnosisRow {
            direct_udp_succeeded: Some(false),
            stun_fake_ip_detected: Some(false),
            stun_reachable: Some(true),
            port_changes_by_dest: Some(false),
            ip_changes_by_dest: None,
            unsolicited_inbound_dropped: Some(false),
            kind: NatHolePunchDiagnosisKind::FullConeOrPortPreserving,
            label: "全锥形或端口保持 NAT".to_string(),
            detail: "具备直连打洞条件，请检查对端公网 IP 漂移或并发打洞时序".to_string(),
        },
    ]
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NatHolePunchHotInput {
    #[serde(default)]
    pub direct_udp_succeeded: bool,
    #[serde(default)]
    pub stun_fake_ip_detected: bool,
    #[serde(default)]
    pub stun_reachable: bool,
    #[serde(default)]
    pub port_changes_by_dest: bool,
    #[serde(default)]
    pub ip_changes_by_dest: bool,
    #[serde(default)]
    pub unsolicited_inbound_dropped: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NatHolePunchDiagnosisRequest {
    #[serde(default)]
    pub table: Option<Vec<NatHolePunchDiagnosisRow>>,
    pub input: NatHolePunchHotInput,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NatHolePunchDiagnosisOutcome {
    pub kind: NatHolePunchDiagnosisKind,
    pub label: String,
    pub detail: String,
}

#[derive(Debug, Clone)]
struct NatHolePunchFacts {
    table: Vec<NatHolePunchDiagnosisRow>,
    input: NatHolePunchHotInput,
}

fn chip_prepare_nat_hole_punch_facts(
    _: &NetworkDiagnosticsColdPolicy,
    req: NatHolePunchDiagnosisRequest,
) -> Result<NatHolePunchFacts, String> {
    let table = req.table.unwrap_or(default_nat_hole_punch_diagnosis_rules());
    Ok(NatHolePunchFacts {
        table,
        input: req.input,
    })
}

fn chip_decide_nat_hole_punch_diagnosis(
    _: &NetworkDiagnosticsColdPolicy,
    facts: NatHolePunchFacts,
) -> Result<NatHolePunchDiagnosisOutcome, String> {
    let f = facts.input;
    lut::ordered_rule_decide(
        &facts.table,
        |row| {
            logic::and(
                logic::and3(
                    bool_wildcard(row.direct_udp_succeeded, f.direct_udp_succeeded),
                    bool_wildcard(row.stun_fake_ip_detected, f.stun_fake_ip_detected),
                    bool_wildcard(row.stun_reachable, f.stun_reachable),
                ),
                logic::and3(
                    bool_wildcard(row.port_changes_by_dest, f.port_changes_by_dest),
                    bool_wildcard(row.ip_changes_by_dest, f.ip_changes_by_dest),
                    bool_wildcard(row.unsolicited_inbound_dropped, f.unsolicited_inbound_dropped),
                ),
            )
        },
        |row| {
            Ok(NatHolePunchDiagnosisOutcome {
                kind: row.kind,
                label: row.label.clone(),
                detail: row.detail.clone(),
            })
        },
        NatHolePunchDiagnosisOutcome {
            kind: NatHolePunchDiagnosisKind::RelayRequired,
            label: "STUN 不可达，需要中继".to_string(),
            detail: "未匹配到直连条件，回落到可达高速中继".to_string(),
        },
    )
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub network_diagnostics_nat_hole_punch_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, NatHolePunchDiagnosisRequest, NatHolePunchDiagnosisOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.nat_hole_punch_diagnosis",
        "diagnostics_nat_hole_punch_request",
        "diagnostics_nat_hole_punch_outcome",
        [
            Chip::new(
                "prepare_nat_hole_punch_facts",
                "diagnostics_nat_hole_punch_request",
                "prepared_nat_hole_punch_facts",
                Effect::Pure,
                chip_prepare_nat_hole_punch_facts,
            ),
            Chip::new(
                "decide_nat_hole_punch_diagnosis",
                "prepared_nat_hole_punch_facts",
                "diagnostics_nat_hole_punch_outcome",
                Effect::Pure,
                chip_decide_nat_hole_punch_diagnosis,
            ),
        ],
    )
);

// ---------------------------------------------------------------------------
// 7. Measurement-Driven Route Ranking (@table:decisions)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasuredRouteCandidateInput {
    pub id: String,
    pub path_kind: String,
    #[serde(default)]
    pub measured_goodput_kbps: f64,
    #[serde(default)]
    pub loss_pct: f64,
    #[serde(default)]
    pub rtt_ms: f64,
    #[serde(default)]
    pub probe_age_ms: f64,
    #[serde(default = "default_true_flag")]
    pub reachable: bool,
}

fn default_true_flag() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasuredRoutePolicyConfig {
    pub max_fresh_probe_age_ms: f64,
    pub goodput_weight_per_mbps: f64,
    pub loss_penalty_per_pct: f64,
    pub rtt_penalty_per_10ms: f64,
    pub stale_probe_penalty: f64,
    pub unreachable_score: f64,
}

// @table:decisions id=zterm_network.measured_route_rank_rules object=NetworkDiagnosticsPolicy module=zterm_network
pub const MEASURED_ROUTE_RANK_RULES: &[(&str, &str)] = &[
    ("unreachable", "unreachable_score"),
    ("stale_probe", "apply_stale_penalty"),
    ("fresh_reachable", "goodput_minus_loss_rtt"),
];

pub fn default_measured_route_policy() -> MeasuredRoutePolicyConfig {
    MeasuredRoutePolicyConfig {
        max_fresh_probe_age_ms: 600_000.0,
        goodput_weight_per_mbps: 100.0,
        loss_penalty_per_pct: 40.0,
        rtt_penalty_per_10ms: 8.0,
        stale_probe_penalty: 500.0,
        unreachable_score: -100_000.0,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasuredRouteRankRequest {
    #[serde(default)]
    pub policy: Option<MeasuredRoutePolicyConfig>,
    #[serde(default)]
    pub candidates: Vec<MeasuredRouteCandidateInput>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasuredRouteScoredCandidate {
    pub id: String,
    pub path_kind: String,
    pub score: f64,
    pub fresh: bool,
    pub reachable: bool,
    pub measured_goodput_kbps: f64,
    pub loss_pct: f64,
    pub rtt_ms: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeasuredRouteRankOutcome {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub best_id: Option<String>,
    pub ranked: Vec<MeasuredRouteScoredCandidate>,
}

pub(crate) fn score_measured_route(
    policy: &MeasuredRoutePolicyConfig,
    cand: &MeasuredRouteCandidateInput,
) -> MeasuredRouteScoredCandidate {
    let goodput_kbps = finite_non_neg(cand.measured_goodput_kbps);
    let goodput_mbps = goodput_kbps / 1000.0;
    let loss_pct = finite_non_neg(cand.loss_pct).min(100.0);
    let rtt_ms = finite_non_neg(cand.rtt_ms);
    let age_ms = finite_non_neg(cand.probe_age_ms);
    let fresh = cmp::le(age_ms, policy.max_fresh_probe_age_ms);
    let raw_score = goodput_mbps * policy.goodput_weight_per_mbps
        - loss_pct * policy.loss_penalty_per_pct
        - (rtt_ms / 10.0) * policy.rtt_penalty_per_10ms
        - pipeline_runtime::operators::mux::mux2(fresh, 0.0, policy.stale_probe_penalty);
    let score = pipeline_runtime::operators::mux::mux2(
        cand.reachable,
        (raw_score * 100.0).round() / 100.0,
        policy.unreachable_score,
    );
    MeasuredRouteScoredCandidate {
        id: cand.id.clone(),
        path_kind: cand.path_kind.clone(),
        score,
        fresh,
        reachable: cand.reachable,
        measured_goodput_kbps: goodput_kbps,
        loss_pct,
        rtt_ms,
    }
}

#[derive(Debug, Clone)]
struct MeasuredRouteScoredList {
    ranked: Vec<MeasuredRouteScoredCandidate>,
}

fn chip_score_measured_routes(
    _: &NetworkDiagnosticsColdPolicy,
    req: MeasuredRouteRankRequest,
) -> Result<MeasuredRouteScoredList, String> {
    let policy = req.policy.unwrap_or(default_measured_route_policy());
    let ranked: Vec<MeasuredRouteScoredCandidate> = req
        .candidates
        .iter()
        .map(|cand| score_measured_route(&policy, cand))
        .collect();
    Ok(MeasuredRouteScoredList { ranked })
}

fn chip_rank_measured_routes(
    _: &NetworkDiagnosticsColdPolicy,
    mut scored: MeasuredRouteScoredList,
) -> Result<MeasuredRouteRankOutcome, String> {
    scored.ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.rtt_ms.total_cmp(&b.rtt_ms))
            .then_with(|| a.id.cmp(&b.id))
    });
    let best_id = scored
        .ranked
        .first()
        .filter(|item| item.reachable)
        .map(|item| item.id.clone());
    Ok(MeasuredRouteRankOutcome {
        best_id,
        ranked: scored.ranked,
    })
}

zterm_chips_typed!(
    pub network_diagnostics_measured_route_rank_chips,
    CompositeChip< NetworkDiagnosticsColdPolicy, MeasuredRouteRankRequest, MeasuredRouteRankOutcome, >,
    StaticChain::bind_chips(
        "diagnostics.measured_route_rank",
        "diagnostics_measured_route_rank_request",
        "diagnostics_measured_route_rank_outcome",
        [
            Chip::new(
                "score_measured_routes",
                "diagnostics_measured_route_rank_request",
                "scored_measured_routes",
                Effect::Pure,
                chip_score_measured_routes,
            ),
            Chip::new(
                "rank_measured_routes",
                "scored_measured_routes",
                "diagnostics_measured_route_rank_outcome",
                Effect::Pure,
                chip_rank_measured_routes,
            ),
        ],
    )
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layer_rollup_and_dns_target_classification() {
        let rollup = network_diagnostics_layer_status_rollup_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                LayerRollupRequest {
                    table: vec![
                        LayerStatusRow { all_skipped: true, has_fail: None, has_warn: None, status: "skipped".into() },
                        LayerStatusRow { all_skipped: false, has_fail: Some(true), has_warn: None, status: "fail".into() },
                        LayerStatusRow { all_skipped: false, has_fail: Some(false), has_warn: Some(true), status: "warn".into() },
                        LayerStatusRow { all_skipped: false, has_fail: Some(false), has_warn: Some(false), status: "pass".into() },
                    ],
                    layer_titles: HashMap::from([("server".to_string(), "2. 服务器连接".to_string())]),
                    input: LayerRollupHotInput {
                        layer: "server".into(),
                        checks: vec![
                            LayerCheckFact { ok: true, status: "pass".into() },
                            LayerCheckFact { ok: false, status: "warn".into() },
                        ],
                    },
                },
            )
            .unwrap();
        assert_eq!(rollup.status, "warn");
        assert_eq!(rollup.passed_count, 1);
        assert_eq!(rollup.title, "2. 服务器连接");

        let dns = network_diagnostics_dns_target_classify_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                DnsTargetRequest {
                    table: vec![
                        DnsTargetRow { has_valid_host: false, is_ip_literal: None, has_custom_dns_lookup: None, mode: "fail-invalid-url".into() },
                        DnsTargetRow { has_valid_host: true, is_ip_literal: Some(true), has_custom_dns_lookup: None, mode: "pass-ip-literal-bypass".into() },
                        DnsTargetRow { has_valid_host: true, is_ip_literal: Some(false), has_custom_dns_lookup: Some(true), mode: "probe-via-custom-lookup".into() },
                        DnsTargetRow { has_valid_host: true, is_ip_literal: Some(false), has_custom_dns_lookup: Some(false), mode: "probe-via-http-health".into() },
                    ],
                    input: DnsTargetHotInput { host: Some("192.168.1.20".into()), has_custom_dns_lookup: true },
                },
            )
            .unwrap();
        assert_eq!(dns.mode, "pass-ip-literal-bypass");
        assert_eq!(dns.host.as_deref(), Some("192.168.1.20"));
    }

    #[test]
    fn topology_summary_and_report_upload_route() {
        let topo = network_diagnostics_topology_summary_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                TopologySummaryRequest {
                    table: vec![TopologySummaryRow {
                        relay_and_direct_both_down: false,
                        daemon_offline_without_direct: Some(false),
                        has_reachable_direct: Some(false),
                        has_rtc_or_turn_channel: Some(true),
                        kind: "relay-p2p-or-turn-reachable".into(),
                    }],
                    input: TopologySummaryHotInput {
                        daemon_display_name: "MacStudio".into(),
                        relay_https_ok: true,
                        relay_https_rtt_ms: Some(38.0),
                        relay_daemon_observed: true,
                        relay_daemon_online: true,
                        reachable_direct_probes: vec![],
                        p2p_ready: true,
                        turn_ready: true,
                    },
                },
            )
            .unwrap();
        assert_eq!(topo.kind, "relay-p2p-or-turn-reachable");

        let upload = network_diagnostics_report_upload_route_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                ReportUploadRequest {
                    table: vec![
                        ReportUploadRow { has_relay_ws_credentials: true, has_reachable_daemon_http: Some(false), has_http_base_url: None, strategy: "relay-ws-first-then-http".into() },
                        ReportUploadRow { has_relay_ws_credentials: true, has_reachable_daemon_http: Some(true), has_http_base_url: Some(true), strategy: "http-first-then-relay-ws".into() },
                    ],
                    input: ReportUploadHotInput {
                        checks: vec![ReportUploadCheckFact { layer: "server".into(), id: "daemon-lan".into(), ok: false }],
                        normalized_http_base_url: "192.168.1.20:3333".into(),
                        relay_ws_devices_url: Some("/ws/devices".into()),
                        relay_ws_access_token: Some("tok-123".into()),
                    },
                },
            )
            .unwrap();
        assert_eq!(upload.strategy, "relay-ws-first-then-http");
    }

    #[test]
    fn packet_size_matrix_verdict_distinguishes_mtu_rate_jitter_and_underlying_loss() {
        let eval = |input: PacketSizeMatrixHotInput| {
            network_diagnostics_packet_size_matrix_verdict_chips()
                .run(
                    &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                    PacketSizeMatrixVerdictRequest { table: None, input },
                )
                .unwrap()
        };

        let mtu = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 12.0,
            mtu_edge_loss_pct: 40.0,
            low_rate_loss_pct: 0.2,
            high_rate_loss_pct: 12.0,
            jitter_ms: 8.0,
            max_gap_ms: 30.0,
        });
        assert_eq!(mtu.kind, PacketSizeMatrixVerdictKind::MtuOrFragmentationDrop);

        let overshoot = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 0.5,
            mtu_edge_loss_pct: 0.5,
            low_rate_loss_pct: 0.0,
            high_rate_loss_pct: 38.0,
            jitter_ms: 15.0,
            max_gap_ms: 50.0,
        });
        assert_eq!(overshoot.kind, PacketSizeMatrixVerdictKind::RateCapOrBurstOvershoot);

        let real_loss = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 6.5,
            medium_loss_pct: 7.0,
            large_loss_pct: 9.0,
            mtu_edge_loss_pct: 11.0,
            low_rate_loss_pct: 6.0,
            high_rate_loss_pct: 12.0,
            jitter_ms: 12.0,
            max_gap_ms: 40.0,
        });
        assert_eq!(real_loss.kind, PacketSizeMatrixVerdictKind::UnderlyingLinkLoss);

        let jitter = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 0.0,
            mtu_edge_loss_pct: 0.0,
            low_rate_loss_pct: 0.0,
            high_rate_loss_pct: 0.0,
            jitter_ms: 55.0,
            max_gap_ms: 140.0,
        });
        assert_eq!(jitter.kind, PacketSizeMatrixVerdictKind::RouteJitterInstability);

        let healthy = eval(PacketSizeMatrixHotInput {
            small_loss_pct: 0.0,
            medium_loss_pct: 0.0,
            large_loss_pct: 0.0,
            mtu_edge_loss_pct: 0.0,
            low_rate_loss_pct: 0.0,
            high_rate_loss_pct: 0.0,
            jitter_ms: 5.0,
            max_gap_ms: 25.0,
        });
        assert_eq!(healthy.kind, PacketSizeMatrixVerdictKind::Healthy);

        // Table override changes verdict behavior directly without code change.
        let custom_out = network_diagnostics_packet_size_matrix_verdict_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                PacketSizeMatrixVerdictRequest {
                    table: Some(vec![PacketSizeMatrixVerdictRow {
                        small_or_low_loss: None,
                        small_and_low_clean: None,
                        large_or_mtu_drop: None,
                        high_rate_only_drop: None,
                        jitter_or_gap_high: None,
                        kind: PacketSizeMatrixVerdictKind::Healthy,
                        label: "自定义覆写".to_string(),
                        detail: "override-ok".to_string(),
                    }]),
                    input: PacketSizeMatrixHotInput {
                        small_loss_pct: 25.0,
                        medium_loss_pct: 25.0,
                        large_loss_pct: 25.0,
                        mtu_edge_loss_pct: 25.0,
                        low_rate_loss_pct: 25.0,
                        high_rate_loss_pct: 25.0,
                        jitter_ms: 200.0,
                        max_gap_ms: 500.0,
                    },
                },
            )
            .unwrap();
        assert_eq!(custom_out.kind, PacketSizeMatrixVerdictKind::Healthy);
        assert_eq!(custom_out.detail, "override-ok");
    }

    #[test]
    fn nat_hole_punch_diagnosis_and_measured_route_rank_are_table_driven() {
        let diag = |input: NatHolePunchHotInput| {
            network_diagnostics_nat_hole_punch_chips()
                .run(
                    &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                    NatHolePunchDiagnosisRequest { table: None, input },
                )
                .unwrap()
        };
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: true,
                stun_fake_ip_detected: false,
                stun_reachable: true,
                port_changes_by_dest: false,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: false,
            })
            .kind,
            NatHolePunchDiagnosisKind::DirectReachable
        );
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: false,
                stun_fake_ip_detected: true,
                stun_reachable: true,
                port_changes_by_dest: false,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: false,
            })
            .kind,
            NatHolePunchDiagnosisKind::StunFakeIpPoisoned
        );
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: false,
                stun_fake_ip_detected: false,
                stun_reachable: true,
                port_changes_by_dest: false,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: true,
            })
            .kind,
            NatHolePunchDiagnosisKind::DoubleNatOrRestrictedDrop
        );
        assert_eq!(
            diag(NatHolePunchHotInput {
                direct_udp_succeeded: false,
                stun_fake_ip_detected: false,
                stun_reachable: true,
                port_changes_by_dest: true,
                ip_changes_by_dest: false,
                unsolicited_inbound_dropped: true,
            })
            .kind,
            NatHolePunchDiagnosisKind::SymmetricRotatingPort
        );

        let ranked = network_diagnostics_measured_route_rank_chips()
            .run(
                &DEFAULT_NETWORK_DIAGNOSTICS_COLD_POLICY,
                MeasuredRouteRankRequest {
                    policy: None,
                    candidates: vec![
                        MeasuredRouteCandidateInput {
                            id: "claw-relay".into(),
                            path_kind: "rtc-relay".into(),
                            measured_goodput_kbps: 1500.0,
                            loss_pct: 18.5,
                            rtt_ms: 19.0,
                            probe_age_ms: 1000.0,
                            reachable: true,
                        },
                        MeasuredRouteCandidateInput {
                            id: "homewrt-direct".into(),
                            path_kind: "tailscale".into(),
                            measured_goodput_kbps: 50_000.0,
                            loss_pct: 0.0,
                            rtt_ms: 17.0,
                            probe_age_ms: 1000.0,
                            reachable: true,
                        },
                    ],
                },
            )
            .unwrap();
        assert_eq!(ranked.best_id.as_deref(), Some("homewrt-direct"));
        assert_eq!(ranked.ranked[0].id, "homewrt-direct");
        assert!(ranked.ranked[0].score > ranked.ranked[1].score);
    }
}
