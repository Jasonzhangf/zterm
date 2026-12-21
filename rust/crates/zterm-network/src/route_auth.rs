// @chip:circuit-pure
//! Pure bridge auth and direct-route classification policy (`route_auth.*`).
//!
//! Migrated from `packages/shared/src/connection/bridge-route-auth-table.ts`.
//! Zero IO: WebSocket close/reason handling, endpoint host extraction and
//! direct traversal route classification evaluate through
//! `pipeline_runtime::operators` chips exported via `network_wasm`.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

// ---------------------------------------------------------------------------
// Cold policy tables
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteAuthCloseCodeRule {
    pub code: i64,
}

// @table:decisions object=RouteAuthCloseCode module=zterm_network
pub const ROUTE_AUTH_CLOSE_CODES: &[RouteAuthCloseCodeRule] = &[
    RouteAuthCloseCodeRule { code: 4001 },
    RouteAuthCloseCodeRule { code: 4003 },
    RouteAuthCloseCodeRule { code: 4401 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteAuthErrorSubstringRule {
    pub token: &'static str,
}

// @table:decisions object=RouteAuthErrorSubstring module=zterm_network
pub const ROUTE_AUTH_ERROR_SUBSTRINGS: &[RouteAuthErrorSubstringRule] = &[
    RouteAuthErrorSubstringRule { token: "unauthorized" },
    RouteAuthErrorSubstringRule { token: "forbidden" },
    RouteAuthErrorSubstringRule { token: "invalid token" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteAuthSchemeRule {
    pub prefix: &'static str,
}

// @table:decisions object=RouteAuthScheme module=zterm_network
pub const ROUTE_AUTH_SCHEME_PREFIXES: &[RouteAuthSchemeRule] = &[
    RouteAuthSchemeRule { prefix: "http://" },
    RouteAuthSchemeRule { prefix: "https://" },
    RouteAuthSchemeRule { prefix: "ws://" },
    RouteAuthSchemeRule { prefix: "wss://" },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RouteAuthDirectRouteRule {
    pub id: &'static str,
    pub fact: &'static str,
    pub op: &'static str,
    pub traversal_path: &'static str,
    pub is_tailscale: Option<bool>,
    pub is_private_lan: Option<bool>,
}

// @table:decisions object=RouteAuthDirectRoute module=zterm_network
pub const ROUTE_AUTH_DIRECT_ROUTE_RULES: &[RouteAuthDirectRouteRule] = &[
    RouteAuthDirectRouteRule {
        id: "tailscale",
        fact: "isTailscaleHost",
        op: "tailscale",
        traversal_path: "tailscale",
        is_tailscale: Some(true),
        is_private_lan: None,
    },
    RouteAuthDirectRouteRule {
        id: "lan",
        fact: "isPrivateLan",
        op: "lan",
        traversal_path: "lan",
        is_tailscale: Some(false),
        is_private_lan: Some(true),
    },
    RouteAuthDirectRouteRule {
        id: "public",
        fact: "defaultHost",
        op: "public",
        traversal_path: "ipv4",
        is_tailscale: Some(false),
        is_private_lan: Some(false),
    },
];

#[derive(Debug, Clone, Copy)]
pub struct RouteAuthColdPolicy {
    pub close_codes: &'static [RouteAuthCloseCodeRule],
    pub error_substrings: &'static [RouteAuthErrorSubstringRule],
    pub scheme_prefixes: &'static [RouteAuthSchemeRule],
    pub direct_route_rules: &'static [RouteAuthDirectRouteRule],
}

pub const DEFAULT_ROUTE_AUTH_COLD_POLICY: RouteAuthColdPolicy = RouteAuthColdPolicy {
    close_codes: ROUTE_AUTH_CLOSE_CODES,
    error_substrings: ROUTE_AUTH_ERROR_SUBSTRINGS,
    scheme_prefixes: ROUTE_AUTH_SCHEME_PREFIXES,
    direct_route_rules: ROUTE_AUTH_DIRECT_ROUTE_RULES,
};

// ---------------------------------------------------------------------------
// Requests and outcomes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthNormalizeCloseCodeRequest {
    #[serde(default)]
    pub code: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthCloseCodeOutcome {
    pub code: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthIsAuthFailureRequest {
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub code: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthAuthFailureOutcome {
    pub is_auth_failure: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthExtractHostRequest {
    #[serde(default)]
    pub raw: Option<String>,
    #[serde(default)]
    pub lower_case: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthHostOutcome {
    pub host: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthClassifyHostRequest {
    #[serde(default)]
    pub raw: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthHostFlagsOutcome {
    pub is_tailscale: bool,
    pub is_private_lan: bool,
    pub is_loopback: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthClassifyDirectRouteRequest {
    #[serde(default)]
    pub raw: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteAuthDirectRouteOutcome {
    pub route_kind: String,
    pub traversal_path: String,
}

// ---------------------------------------------------------------------------
// Pure helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn normalize_close_code_value(value: Option<&Value>) -> Option<f64> {
    let numeric = value
        .and_then(Value::as_f64)
        .filter(|n| logic::and(n.is_finite(), n.fract() == 0.0));
    let string_code = value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| logic::and(!s.is_empty(), s.bytes().all(|b| b.is_ascii_digit())))
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|n| logic::and(n.is_finite(), *n <= MAX_SAFE_INTEGER));
    numeric.or(string_code)
}

fn strip_scheme(trimmed: &str, cold: &RouteAuthColdPolicy) -> String {
    let lower = trimmed.to_ascii_lowercase();
    let matched = cold
        .scheme_prefixes
        .iter()
        .find(|rule| lower.starts_with(rule.prefix));
    matched
        .map(|rule| trimmed[rule.prefix.len()..].to_string())
        .unwrap_or_else(|| trimmed.to_string())
}

fn authority_part(without_scheme: &str) -> &str {
    without_scheme
        .split(|c| c == '/' || c == '?' || c == '#')
        .next()
        .unwrap_or("")
}

fn host_from_authority(authority: &str) -> Option<String> {
    let bracketed = authority.starts_with('[');
    let bracketed_host = authority.find(']').filter(|end| *end > 1).map(|end| authority[1..end].to_string());
    let unbracketed_host = {
        let last = authority.rfind(':');
        let first = authority.find(':');
        let single_colon = last.zip(first).map_or(false, |(l, f)| logic::and(l > 0, f == l));
        single_colon
            .then(|| last.map(|l| authority[..l].to_string()))
            .flatten()
            .unwrap_or_else(|| authority.to_string())
    };
    bracketed
        .then(|| bracketed_host)
        .flatten()
        .or(Some(unbracketed_host))
}

fn extract_host_value(trimmed: &str, lower_case: bool, cold: &RouteAuthColdPolicy) -> String {
    let without_scheme = strip_scheme(trimmed, cold);
    let authority = authority_part(&without_scheme);
    let host = authority
        .is_empty()
        .then(String::new)
        .map(Some)
        .unwrap_or_else(|| host_from_authority(authority))
        .unwrap_or_default();
    host.is_empty()
        .then(String::new)
        .unwrap_or_else(|| lower_case.then(|| host.to_lowercase()).unwrap_or(host))
}

fn is_tailscale_cgnat_ipv4(host: &str) -> bool {
    host.strip_prefix("100.").map_or(false, |rest| {
        rest.split_once('.').map_or(false, |(octet, _)| {
            logic::and(
                logic::or(octet.len() == 2, octet.len() == 3),
                logic::and(
                    octet.bytes().all(|b| b.is_ascii_digit()),
                    logic::and(
                        logic::not(octet.starts_with('0')),
                        octet
                            .parse::<u32>()
                            .map_or(false, |n| logic::and(n >= 64, n <= 127)),
                    ),
                ),
            )
        })
    })
}

fn is_private_lan_ipv4(host: &str) -> bool {
    let direct = logic::or(host.starts_with("192.168."), host.starts_with("10."));
    let class_b = host.strip_prefix("172.").map_or(false, |rest| {
        rest.split_once('.').map_or(false, |(octet, _)| {
            logic::and(
                octet.len() == 2,
                logic::and(
                    octet.bytes().all(|b| b.is_ascii_digit()),
                    logic::and(
                        logic::not(octet.starts_with('0')),
                        octet
                            .parse::<u32>()
                            .map_or(false, |n| logic::and(n >= 16, n <= 31)),
                    ),
                ),
            )
        })
    });
    logic::or(direct, class_b)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct HostFlags {
    is_tailscale: bool,
    is_private_lan: bool,
    is_loopback: bool,
}

fn classify_host_flags(trimmed: &str, cold: &RouteAuthColdPolicy) -> HostFlags {
    let lower = extract_host_value(trimmed, true, cold);
    let raw = extract_host_value(trimmed, false, cold);
    let is_tailscale = logic::or3(
        is_tailscale_cgnat_ipv4(&lower),
        lower.starts_with("fd7a:115c:a1e0:"),
        lower.ends_with(".ts.net"),
    );
    let is_loopback = logic::and(
        !lower.is_empty(),
        logic::or3(lower == "localhost", lower == "127.0.0.1", lower == "::1"),
    );
    HostFlags {
        is_tailscale,
        is_private_lan: is_private_lan_ipv4(&raw),
        is_loopback,
    }
}

pub(crate) fn endpoint_is_private_lan_or_loopback(raw: &str) -> bool {
    let flags = classify_host_flags(raw.trim(), &DEFAULT_ROUTE_AUTH_COLD_POLICY);
    logic::or(flags.is_private_lan, flags.is_loopback)
}

fn auth_reason_matches(cold: &RouteAuthColdPolicy, lower_reason: &str) -> bool {
    let substring_hit = cold
        .error_substrings
        .iter()
        .any(|rule| lower_reason.contains(rule.token));
    let token_hit = lower_reason
        .split(|c: char| !c.is_ascii_digit())
        .filter(|token| !token.is_empty())
        .filter_map(|token| token.parse::<i64>().ok())
        .any(|code| {
            lut::lookup_unique(cold.close_codes, |rule| cmp::eq(rule.code, code)).is_ok()
        });
    logic::or(substring_hit, token_hit)
}

// ---------------------------------------------------------------------------
// Chip 1: normalize_close_code
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
struct NormalizeCloseCodeFacts {
    raw: Option<Value>,
}

fn chip_classify_close_code(
    _cold: &RouteAuthColdPolicy,
    input: RouteAuthNormalizeCloseCodeRequest,
) -> Result<NormalizeCloseCodeFacts, String> {
    Ok(NormalizeCloseCodeFacts { raw: input.code })
}

fn chip_decide_close_code(
    _cold: &RouteAuthColdPolicy,
    facts: NormalizeCloseCodeFacts,
) -> Result<RouteAuthCloseCodeOutcome, String> {
    Ok(RouteAuthCloseCodeOutcome {
        code: normalize_close_code_value(facts.raw.as_ref()),
    })
}

#[compile_chips(typed)]
pub fn route_auth_normalize_close_code_chips(
) -> impl CompositeChip<RouteAuthColdPolicy, RouteAuthNormalizeCloseCodeRequest, RouteAuthCloseCodeOutcome>
{
    StaticChain::bind_chips(
        "route_auth.normalize_close_code",
        "route_auth_normalize_close_code_request",
        "route_auth_normalize_close_code_outcome",
        [
            Chip::new(
                "classify_close_code",
                "route_auth_normalize_close_code_request",
                "close_code_facts",
                Effect::Pure,
                chip_classify_close_code,
            ),
            Chip::new(
                "decide_close_code",
                "close_code_facts",
                "route_auth_normalize_close_code_outcome",
                Effect::Pure,
                chip_decide_close_code,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 2: is_auth_failure
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct AuthFailureFacts {
    normalized_code: Option<i64>,
    lower_reason: String,
}

fn chip_classify_auth_failure(
    _cold: &RouteAuthColdPolicy,
    input: RouteAuthIsAuthFailureRequest,
) -> Result<AuthFailureFacts, String> {
    let code = normalize_close_code_value(input.code.as_ref())
        .filter(|value| logic::and(value.is_finite(), value.fract() == 0.0))
        .map(|value| value as i64);
    Ok(AuthFailureFacts {
        normalized_code: code,
        lower_reason: input.reason.unwrap_or_default().to_lowercase(),
    })
}

fn chip_decide_auth_failure(
    cold: &RouteAuthColdPolicy,
    facts: AuthFailureFacts,
) -> Result<RouteAuthAuthFailureOutcome, String> {
    let code_hit = facts.normalized_code.map_or(false, |code| {
        lut::lookup_unique(cold.close_codes, |rule| cmp::eq(rule.code, code)).is_ok()
    });
    let reason_hit = logic::and(
        !facts.lower_reason.is_empty(),
        auth_reason_matches(cold, &facts.lower_reason),
    );
    Ok(RouteAuthAuthFailureOutcome {
        is_auth_failure: logic::or(code_hit, reason_hit),
    })
}

#[compile_chips(typed)]
pub fn route_auth_is_auth_failure_chips(
) -> impl CompositeChip<RouteAuthColdPolicy, RouteAuthIsAuthFailureRequest, RouteAuthAuthFailureOutcome> {
    StaticChain::bind_chips(
        "route_auth.is_auth_failure",
        "route_auth_is_auth_failure_request",
        "route_auth_is_auth_failure_outcome",
        [
            Chip::new(
                "classify_auth_failure",
                "route_auth_is_auth_failure_request",
                "auth_failure_facts",
                Effect::Pure,
                chip_classify_auth_failure,
            ),
            Chip::new(
                "decide_auth_failure",
                "auth_failure_facts",
                "route_auth_is_auth_failure_outcome",
                Effect::Pure,
                chip_decide_auth_failure,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 3: extract_host
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ExtractHostFacts {
    without_scheme: String,
    lower_case: bool,
}

fn chip_classify_extract_host(
    cold: &RouteAuthColdPolicy,
    input: RouteAuthExtractHostRequest,
) -> Result<ExtractHostFacts, String> {
    let trimmed = input.raw.unwrap_or_default().trim().to_string();
    Ok(ExtractHostFacts {
        without_scheme: strip_scheme(&trimmed, cold),
        lower_case: input.lower_case,
    })
}

fn chip_decide_extract_host(
    _cold: &RouteAuthColdPolicy,
    facts: ExtractHostFacts,
) -> Result<RouteAuthHostOutcome, String> {
    let authority = authority_part(&facts.without_scheme);
    let host = authority
        .is_empty()
        .then(String::new)
        .map(Some)
        .unwrap_or_else(|| host_from_authority(authority))
        .unwrap_or_default();
    let host = host
        .is_empty()
        .then(String::new)
        .unwrap_or_else(|| {
            facts
                .lower_case
                .then(|| host.to_lowercase())
                .unwrap_or(host)
        });
    Ok(RouteAuthHostOutcome { host })
}

#[compile_chips(typed)]
pub fn route_auth_extract_host_chips(
) -> impl CompositeChip<RouteAuthColdPolicy, RouteAuthExtractHostRequest, RouteAuthHostOutcome> {
    StaticChain::bind_chips(
        "route_auth.extract_host",
        "route_auth_extract_host_request",
        "route_auth_extract_host_outcome",
        [
            Chip::new(
                "classify_extract_host",
                "route_auth_extract_host_request",
                "extract_host_facts",
                Effect::Pure,
                chip_classify_extract_host,
            ),
            Chip::new(
                "decide_extract_host",
                "extract_host_facts",
                "route_auth_extract_host_outcome",
                Effect::Pure,
                chip_decide_extract_host,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 4: classify_host
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ClassifyHostFacts {
    trimmed: String,
}

fn chip_classify_host(
    _cold: &RouteAuthColdPolicy,
    input: RouteAuthClassifyHostRequest,
) -> Result<ClassifyHostFacts, String> {
    Ok(ClassifyHostFacts {
        trimmed: input.raw.unwrap_or_default().trim().to_string(),
    })
}

fn chip_decide_classify_host(
    cold: &RouteAuthColdPolicy,
    facts: ClassifyHostFacts,
) -> Result<RouteAuthHostFlagsOutcome, String> {
    let flags = classify_host_flags(&facts.trimmed, cold);
    Ok(RouteAuthHostFlagsOutcome {
        is_tailscale: flags.is_tailscale,
        is_private_lan: flags.is_private_lan,
        is_loopback: flags.is_loopback,
    })
}

#[compile_chips(typed)]
pub fn route_auth_classify_host_chips(
) -> impl CompositeChip<RouteAuthColdPolicy, RouteAuthClassifyHostRequest, RouteAuthHostFlagsOutcome> {
    StaticChain::bind_chips(
        "route_auth.classify_host",
        "route_auth_classify_host_request",
        "route_auth_classify_host_outcome",
        [
            Chip::new(
                "classify_host_facts",
                "route_auth_classify_host_request",
                "classify_host_facts",
                Effect::Pure,
                chip_classify_host,
            ),
            Chip::new(
                "decide_host_flags",
                "classify_host_facts",
                "route_auth_classify_host_outcome",
                Effect::Pure,
                chip_decide_classify_host,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 5: classify_direct_route
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct DirectRouteHostFacts {
    is_tailscale: bool,
    is_private_lan: bool,
}

fn chip_classify_direct_route(
    cold: &RouteAuthColdPolicy,
    input: RouteAuthClassifyDirectRouteRequest,
) -> Result<DirectRouteHostFacts, String> {
    let trimmed = input.raw.unwrap_or_default().trim().to_string();
    let flags = classify_host_flags(&trimmed, cold);
    Ok(DirectRouteHostFacts {
        is_tailscale: flags.is_tailscale,
        is_private_lan: flags.is_private_lan,
    })
}

fn direct_route_rule_matches(rule: &RouteAuthDirectRouteRule, facts: &DirectRouteHostFacts) -> bool {
    logic::and(
        lut::cell_eq(rule.is_tailscale, facts.is_tailscale),
        lut::cell_eq(rule.is_private_lan, facts.is_private_lan),
    )
}

fn chip_decide_direct_route(
    cold: &RouteAuthColdPolicy,
    facts: DirectRouteHostFacts,
) -> Result<RouteAuthDirectRouteOutcome, String> {
    let rule = lut::pla_ordered(
        cold.direct_route_rules,
        |rule| direct_route_rule_matches(rule, &facts),
        |rule| Ok(*rule),
    )?;
    Ok(RouteAuthDirectRouteOutcome {
        route_kind: rule.op.to_string(),
        traversal_path: rule.traversal_path.to_string(),
    })
}

#[compile_chips(typed)]
pub fn route_auth_classify_direct_route_chips(
) -> impl CompositeChip<RouteAuthColdPolicy, RouteAuthClassifyDirectRouteRequest, RouteAuthDirectRouteOutcome>
{
    StaticChain::bind_chips(
        "route_auth.classify_direct_route",
        "route_auth_classify_direct_route_request",
        "route_auth_classify_direct_route_outcome",
        [
            Chip::new(
                "classify_direct_route_host",
                "route_auth_classify_direct_route_request",
                "direct_route_host_facts",
                Effect::Pure,
                chip_classify_direct_route,
            ),
            Chip::new(
                "decide_direct_route",
                "direct_route_host_facts",
                "route_auth_classify_direct_route_outcome",
                Effect::Pure,
                chip_decide_direct_route,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Public convenience wrappers
// ---------------------------------------------------------------------------

pub fn normalize_bridge_close_code(
    code: Option<Value>,
) -> Result<RouteAuthCloseCodeOutcome, String> {
    route_auth_normalize_close_code_chips().run(
        &DEFAULT_ROUTE_AUTH_COLD_POLICY,
        RouteAuthNormalizeCloseCodeRequest { code },
    )
}

pub fn is_bridge_auth_failure(
    reason: Option<String>,
    code: Option<Value>,
) -> Result<RouteAuthAuthFailureOutcome, String> {
    route_auth_is_auth_failure_chips().run(
        &DEFAULT_ROUTE_AUTH_COLD_POLICY,
        RouteAuthIsAuthFailureRequest { reason, code },
    )
}

pub fn extract_normalized_endpoint_host(
    raw: Option<String>,
    lower_case: bool,
) -> Result<RouteAuthHostOutcome, String> {
    route_auth_extract_host_chips().run(
        &DEFAULT_ROUTE_AUTH_COLD_POLICY,
        RouteAuthExtractHostRequest { raw, lower_case },
    )
}

pub fn classify_route_auth_host(
    raw: Option<String>,
) -> Result<RouteAuthHostFlagsOutcome, String> {
    route_auth_classify_host_chips().run(
        &DEFAULT_ROUTE_AUTH_COLD_POLICY,
        RouteAuthClassifyHostRequest { raw },
    )
}

pub fn classify_direct_route(
    raw: Option<String>,
) -> Result<RouteAuthDirectRouteOutcome, String> {
    route_auth_classify_direct_route_chips().run(
        &DEFAULT_ROUTE_AUTH_COLD_POLICY,
        RouteAuthClassifyDirectRouteRequest { raw },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_auth_failures_from_codes_and_reason_tokens() {
        assert!(is_bridge_auth_failure(None, Some(json!(4001))).unwrap().is_auth_failure);
        assert!(is_bridge_auth_failure(None, Some(json!("4003"))).unwrap().is_auth_failure);
        assert!(is_bridge_auth_failure(Some("Unauthorized handshake".into()), None).unwrap().is_auth_failure);
        assert!(is_bridge_auth_failure(Some("403 Forbidden".into()), None).unwrap().is_auth_failure);
        assert!(!is_bridge_auth_failure(Some("network timeout".into()), Some(json!(1006))).unwrap().is_auth_failure);
        assert!(!is_bridge_auth_failure(Some("connect ECONNREFUSED 127.0.0.1:14001".into()), Some(json!(1006))).unwrap().is_auth_failure);
        assert_eq!(normalize_bridge_close_code(Some(json!(4001))).unwrap().code, Some(4001.0));
        assert_eq!(normalize_bridge_close_code(Some(json!("4003"))).unwrap().code, Some(4003.0));
        assert_eq!(normalize_bridge_close_code(Some(json!(1.5))).unwrap().code, None);
    }

    #[test]
    fn extracts_ipv4_hostnames_and_ipv6_hosts() {
        assert_eq!(
            extract_normalized_endpoint_host(Some("wss://192.168.1.25:8765/ws?x=1".into()), false)
                .unwrap()
                .host,
            "192.168.1.25"
        );
        assert_eq!(
            extract_normalized_endpoint_host(Some("[fd7a:115c:a1e0::42]:8765".into()), false)
                .unwrap()
                .host,
            "fd7a:115c:a1e0::42"
        );
        assert_eq!(
            extract_normalized_endpoint_host(Some("fd7a:115c:a1e0::42".into()), false)
                .unwrap()
                .host,
            "fd7a:115c:a1e0::42"
        );
        assert_eq!(
            extract_normalized_endpoint_host(Some("MyBox.TailNet.TS.NET:443".into()), true)
                .unwrap()
                .host,
            "mybox.tailnet.ts.net"
        );
        assert_eq!(extract_normalized_endpoint_host(Some("   ".into()), false).unwrap().host, "");
    }

    #[test]
    fn classifies_tailscale_lan_loopback_and_direct_route() {
        assert!(classify_route_auth_host(Some("100.64.0.1:8765".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("100.127.255.1".into())).unwrap().is_tailscale);
        assert!(!classify_route_auth_host(Some("100.63.255.1".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("fd7a:115c:a1e0::9".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("studio.tail123.ts.net".into())).unwrap().is_tailscale);
        assert!(classify_route_auth_host(Some("192.168.0.3:8765".into())).unwrap().is_private_lan);
        assert!(classify_route_auth_host(Some("10.0.1.9".into())).unwrap().is_private_lan);
        assert!(classify_route_auth_host(Some("172.31.255.4".into())).unwrap().is_private_lan);
        assert!(!classify_route_auth_host(Some("172.32.0.1".into())).unwrap().is_private_lan);
        assert!(classify_route_auth_host(Some("localhost:8765".into())).unwrap().is_loopback);
        assert!(classify_route_auth_host(Some("127.0.0.1:8080".into())).unwrap().is_loopback);
        assert!(classify_route_auth_host(Some("[::1]:8765".into())).unwrap().is_loopback);
        let tailscale = classify_direct_route(Some("100.90.12.3".into())).unwrap();
        assert_eq!(tailscale.route_kind, "tailscale");
        assert_eq!(tailscale.traversal_path, "tailscale");
        let lan = classify_direct_route(Some("192.168.31.8".into())).unwrap();
        assert_eq!(lan.route_kind, "lan");
        assert_eq!(lan.traversal_path, "lan");
        let public = classify_direct_route(Some("203.0.113.10".into())).unwrap();
        assert_eq!(public.route_kind, "public");
        assert_eq!(public.traversal_path, "ipv4");
        assert_eq!(classify_direct_route(Some("localhost".into())).unwrap().route_kind, "public");
    }
}