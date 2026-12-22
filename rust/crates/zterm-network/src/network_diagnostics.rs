// @chip:circuit-pure
//! Pure network diagnostics policy (`diagnostics.*`).
//!
//! Migrated from `packages/shared/src/diagnostics/network-diagnostics-chips.ts`.
//! URL parsing, diagnostic check objects and human-readable summary formatting
//! stay in the TS shell; status rollups, DNS target mode, topology kind and
//! report upload route are decided by these circuits.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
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

#[compile_chips(typed)]
pub fn network_diagnostics_layer_status_rollup_chips() -> impl CompositeChip<
    NetworkDiagnosticsColdPolicy,
    LayerRollupRequest,
    LayerRollupOutcome,
> {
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
}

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

#[compile_chips(typed)]
pub fn network_diagnostics_dns_target_classify_chips() -> impl CompositeChip<
    NetworkDiagnosticsColdPolicy,
    DnsTargetRequest,
    DnsTargetOutcome,
> {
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
}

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

#[compile_chips(typed)]
pub fn network_diagnostics_topology_summary_chips() -> impl CompositeChip<
    NetworkDiagnosticsColdPolicy,
    TopologySummaryRequest,
    TopologySummaryOutcome,
> {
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
}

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

#[compile_chips(typed)]
pub fn network_diagnostics_report_upload_route_chips() -> impl CompositeChip<
    NetworkDiagnosticsColdPolicy,
    ReportUploadRequest,
    ReportUploadOutcome,
> {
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
}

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
}
