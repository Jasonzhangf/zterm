// @chip:circuit-pure
//! Pure traversal endpoint host parsing/classification (`endpoint_host.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/endpoint-host.ts`.
//! Zero IO: platform WebSocket/fetch and route construction stay in shells.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut, parse_gate};
use pipeline_runtime::operators::mux;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EndpointHostTokenRule {
    pub token: &'static str,
}

// @table:decisions object=EndpointHostLoopbackToken module=zterm_network
pub const ENDPOINT_HOST_LOOPBACK_DIRECT_TOKENS: &[EndpointHostTokenRule] = &[
    EndpointHostTokenRule { token: "::1" },
    EndpointHostTokenRule { token: "[::1]" },
    EndpointHostTokenRule { token: "0:0:0:0:0:0:0:1" },
];

// @table:decisions object=EndpointHostLoopbackToken module=zterm_network
pub const ENDPOINT_HOST_LOOPBACK_PARSED_TOKENS: &[EndpointHostTokenRule] = &[
    EndpointHostTokenRule { token: "localhost" },
    EndpointHostTokenRule { token: "::1" },
    EndpointHostTokenRule { token: "0:0:0:0:0:0:0:1" },
];

// @table:decisions object=EndpointHostLoopbackSuffix module=zterm_network
pub const ENDPOINT_HOST_LOOPBACK_SUFFIXES: &[EndpointHostTokenRule] =
    &[EndpointHostTokenRule { token: ".localhost" }];

#[derive(Debug, Clone, Copy)]
pub struct EndpointHostColdPolicy {
    pub loopback_direct_tokens: &'static [EndpointHostTokenRule],
    pub loopback_parsed_tokens: &'static [EndpointHostTokenRule],
    pub loopback_suffixes: &'static [EndpointHostTokenRule],
}

pub const DEFAULT_ENDPOINT_HOST_COLD_POLICY: EndpointHostColdPolicy = EndpointHostColdPolicy {
    loopback_direct_tokens: ENDPOINT_HOST_LOOPBACK_DIRECT_TOKENS,
    loopback_parsed_tokens: ENDPOINT_HOST_LOOPBACK_PARSED_TOKENS,
    loopback_suffixes: ENDPOINT_HOST_LOOPBACK_SUFFIXES,
};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostParseRequest {
    #[serde(default)]
    pub endpoint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostParseOutcome {
    pub host: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostPrivateLanRequest {
    #[serde(default)]
    pub host: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostPrivateLanOutcome {
    pub is_private_lan: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostSplitPortRequest {
    #[serde(default)]
    pub raw: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostSplitPortOutcome {
    pub valid: bool,
    pub host: String,
    pub port: Option<u16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostLoopbackRequest {
    #[serde(default)]
    pub host: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EndpointHostLoopbackOutcome {
    pub is_loopback: bool,
}

// ---------------------------------------------------------------------------
// Pure helpers (zero handwritten branches)
// ---------------------------------------------------------------------------

fn token_in(rows: &[EndpointHostTokenRule], value: &str) -> bool {
    lut::lookup_unique(rows, |rule| logic::and(rule.token == value, !value.is_empty())).is_ok()
}

pub(crate) fn parse_ipv4_octets(host: &str) -> Option<[u8; 4]> {
    parse_gate::parse_ipv4_octets(host)
}

pub(crate) fn is_rfc1918_octets(octets: [u8; 4]) -> bool {
    let [a, b, _, _] = octets;
    logic::or3(
        a == 10,
        logic::and(a == 172, logic::and(b >= 16, b <= 31)),
        logic::and(a == 192, b == 168),
    )
}

pub(crate) fn parse_rfc1918_ipv4(host: &str) -> Option<[u8; 4]> {
    let octets = parse_ipv4_octets(host)?;
    is_rfc1918_octets(octets).then_some(octets)
}

pub(crate) fn is_tailscale_cgnat_ipv4(host: &str) -> bool {
    parse_ipv4_octets(host).map_or(false, |[a, b, _, _]| {
        logic::and(a == 100, logic::and(b >= 64, b <= 127))
    })
}

pub(crate) fn extract_url_host(value: &str) -> Option<String> {
    parse_gate::extract_url_host(value)
}

pub(crate) fn parse_endpoint_host_value(endpoint: Option<&str>) -> String {
    let value = endpoint.unwrap_or("").trim();
    mux::mux_opt_lazy(extract_url_host(value), |value| value, || {
        value
            .split(':')
            .next()
            .unwrap_or("")
            .to_lowercase()
    })
}

pub(crate) fn is_private_lan_ipv4_value(host: Option<&str>) -> bool {
    let value = host.unwrap_or("").trim().to_lowercase();
    let octets = parse_ipv4_octets(&value);
    octets.map_or(false, |value_octets| {
        let [a, b, _, _] = value_octets;
        logic::or3(
            is_rfc1918_octets(value_octets),
            a == 127,
            logic::and(a == 169, b == 254),
        )
    })
}

pub(crate) fn is_loopback_host_value(cold: &EndpointHostColdPolicy, host: Option<&str>) -> bool {
    let raw = host.unwrap_or("").trim().to_lowercase();
    let empty_raw = raw.is_empty();
    let direct = logic::and(!empty_raw, token_in(cold.loopback_direct_tokens, &raw));
    let value = parse_endpoint_host_value(Some(&raw));
    let named = logic::or(
        token_in(cold.loopback_parsed_tokens, &value),
        cold.loopback_suffixes
            .iter()
            .any(|rule| value.ends_with(rule.token)),
    );
    let loopback_ipv4 = value
        .strip_prefix("127.")
        .and_then(|rest| parse_ipv4_octets(&format!("127.{rest}")))
        .map_or(false, |octets| octets[0] == 127);
    logic::or(
        direct,
        logic::and(!value.is_empty(), logic::or(named, loopback_ipv4)),
    )
}

// ---------------------------------------------------------------------------
// Chip 1: parse
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParseFacts {
    trimmed: String,
}

fn chip_classify_parse(
    _cold: &EndpointHostColdPolicy,
    input: EndpointHostParseRequest,
) -> Result<ParseFacts, String> {
    Ok(ParseFacts {
        trimmed: input.endpoint.unwrap_or_default().trim().to_string(),
    })
}

fn chip_decide_parse(
    _cold: &EndpointHostColdPolicy,
    facts: ParseFacts,
) -> Result<EndpointHostParseOutcome, String> {
    Ok(EndpointHostParseOutcome {
        host: parse_endpoint_host_value(Some(&facts.trimmed)),
    })
}

#[compile_chips(typed)]
pub fn endpoint_host_parse_chips(
) -> impl CompositeChip<EndpointHostColdPolicy, EndpointHostParseRequest, EndpointHostParseOutcome> {
    StaticChain::bind_chips(
        "endpoint_host.parse",
        "endpoint_host_parse_request",
        "endpoint_host_parse_outcome",
        [
            Chip::new(
                "classify_parse",
                "endpoint_host_parse_request",
                "parse_facts",
                Effect::Pure,
                chip_classify_parse,
            ),
            Chip::new(
                "decide_parse",
                "parse_facts",
                "endpoint_host_parse_outcome",
                Effect::Pure,
                chip_decide_parse,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 2: private_lan
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct HostFacts {
    host: String,
}

fn chip_classify_private_lan(
    _cold: &EndpointHostColdPolicy,
    input: EndpointHostPrivateLanRequest,
) -> Result<HostFacts, String> {
    Ok(HostFacts {
        host: input.host.unwrap_or_default(),
    })
}

fn chip_decide_private_lan(
    _cold: &EndpointHostColdPolicy,
    facts: HostFacts,
) -> Result<EndpointHostPrivateLanOutcome, String> {
    Ok(EndpointHostPrivateLanOutcome {
        is_private_lan: is_private_lan_ipv4_value(Some(&facts.host)),
    })
}

#[compile_chips(typed)]
pub fn endpoint_host_private_lan_chips(
) -> impl CompositeChip<EndpointHostColdPolicy, EndpointHostPrivateLanRequest, EndpointHostPrivateLanOutcome>
{
    StaticChain::bind_chips(
        "endpoint_host.private_lan",
        "endpoint_host_private_lan_request",
        "endpoint_host_private_lan_outcome",
        [
            Chip::new(
                "classify_private_lan",
                "endpoint_host_private_lan_request",
                "host_facts",
                Effect::Pure,
                chip_classify_private_lan,
            ),
            Chip::new(
                "decide_private_lan",
                "host_facts",
                "endpoint_host_private_lan_outcome",
                Effect::Pure,
                chip_decide_private_lan,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 3: loopback
// ---------------------------------------------------------------------------

fn chip_classify_loopback(
    _cold: &EndpointHostColdPolicy,
    input: EndpointHostLoopbackRequest,
) -> Result<HostFacts, String> {
    Ok(HostFacts {
        host: input.host.unwrap_or_default(),
    })
}

fn chip_decide_loopback(
    cold: &EndpointHostColdPolicy,
    facts: HostFacts,
) -> Result<EndpointHostLoopbackOutcome, String> {
    Ok(EndpointHostLoopbackOutcome {
        is_loopback: is_loopback_host_value(cold, Some(&facts.host)),
    })
}

#[compile_chips(typed)]
pub fn endpoint_host_loopback_chips(
) -> impl CompositeChip<EndpointHostColdPolicy, EndpointHostLoopbackRequest, EndpointHostLoopbackOutcome> {
    StaticChain::bind_chips(
        "endpoint_host.loopback",
        "endpoint_host_loopback_request",
        "endpoint_host_loopback_outcome",
        [
            Chip::new(
                "classify_loopback",
                "endpoint_host_loopback_request",
                "loopback_host_facts",
                Effect::Pure,
                chip_classify_loopback,
            ),
            Chip::new(
                "decide_loopback",
                "loopback_host_facts",
                "endpoint_host_loopback_outcome",
                Effect::Pure,
                chip_decide_loopback,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Chip 4: split host and port
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
struct SplitPortFacts {
    raw: String,
}

fn chip_classify_split_port(
    _cold: &EndpointHostColdPolicy,
    input: EndpointHostSplitPortRequest,
) -> Result<SplitPortFacts, String> {
    Ok(SplitPortFacts {
        raw: input.raw.unwrap_or_default(),
    })
}

fn chip_decide_split_port(
    _cold: &EndpointHostColdPolicy,
    facts: SplitPortFacts,
) -> Result<EndpointHostSplitPortOutcome, String> {
    let (host, port, valid) = mux::mux_opt_lazy(
        parse_gate::split_host_port(facts.raw.trim()),
        |(host, port)| {
            let normalized_host = host
                .strip_prefix('[')
                .and_then(|inner| inner.strip_suffix(']'))
                .unwrap_or(host)
                .to_string();
            (normalized_host, port, true)
        },
        || (String::new(), None, false),
    );
    Ok(EndpointHostSplitPortOutcome { valid, host, port })
}

#[compile_chips(typed)]
pub fn endpoint_host_split_port_chips(
) -> impl CompositeChip<EndpointHostColdPolicy, EndpointHostSplitPortRequest, EndpointHostSplitPortOutcome>
{
    StaticChain::bind_chips(
        "endpoint_host.split_port",
        "endpoint_host_split_port_request",
        "endpoint_host_split_port_outcome",
        [
            Chip::new(
                "classify_split_port",
                "endpoint_host_split_port_request",
                "split_port_facts",
                Effect::Pure,
                chip_classify_split_port,
            ),
            Chip::new(
                "decide_split_port",
                "split_port_facts",
                "endpoint_host_split_port_outcome",
                Effect::Pure,
                chip_decide_split_port,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Public convenience wrappers
// ---------------------------------------------------------------------------

pub fn parse_endpoint_host(endpoint: Option<&str>) -> Result<EndpointHostParseOutcome, String> {
    endpoint_host_parse_chips().run(
        &DEFAULT_ENDPOINT_HOST_COLD_POLICY,
        EndpointHostParseRequest {
            endpoint: endpoint.map(str::to_string),
        },
    )
}

pub fn is_private_lan_ipv4_host(host: Option<&str>) -> Result<EndpointHostPrivateLanOutcome, String> {
    endpoint_host_private_lan_chips().run(
        &DEFAULT_ENDPOINT_HOST_COLD_POLICY,
        EndpointHostPrivateLanRequest {
            host: host.map(str::to_string),
        },
    )
}

pub fn is_loopback_host(host: Option<&str>) -> Result<EndpointHostLoopbackOutcome, String> {
    endpoint_host_loopback_chips().run(
        &DEFAULT_ENDPOINT_HOST_COLD_POLICY,
        EndpointHostLoopbackRequest {
            host: host.map(str::to_string),
        },
    )
}

pub fn split_endpoint_host_port(raw: Option<&str>) -> Result<EndpointHostSplitPortOutcome, String> {
    endpoint_host_split_port_chips().run(
        &DEFAULT_ENDPOINT_HOST_COLD_POLICY,
        EndpointHostSplitPortRequest {
            raw: raw.map(str::to_string),
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_endpoint_hosts_and_ports() {
        assert_eq!(parse_endpoint_host(Some("wss://192.168.1.25:8765/ws?x=1")).unwrap().host, "192.168.1.25");
        assert_eq!(parse_endpoint_host(Some("MyBox.TailNet.TS.NET:443")).unwrap().host, "mybox.tailnet.ts.net");
        assert_eq!(parse_endpoint_host(Some("[fd7a:115c:a1e0::42]:8765")).unwrap().host, "fd7a:115c:a1e0::42");
        assert_eq!(parse_endpoint_host(Some("   ")).unwrap().host, "");
        assert_eq!(parse_endpoint_host(None).unwrap().host, "");
    }

    #[test]
    fn classifies_private_lan_and_loopback_hosts() {
        assert!(is_private_lan_ipv4_host(Some("192.168.1.2")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("10.0.0.9")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("172.20.1.2")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("127.0.0.1")).unwrap().is_private_lan);
        assert!(is_private_lan_ipv4_host(Some("169.254.1.2")).unwrap().is_private_lan);
        assert!(!is_private_lan_ipv4_host(Some("172.32.0.1")).unwrap().is_private_lan);
        assert!(!is_private_lan_ipv4_host(Some("203.0.113.5")).unwrap().is_private_lan);
        assert!(is_loopback_host(Some("localhost")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("foo.localhost")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("localhost:8765")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("127.1.2.3")).unwrap().is_loopback);
        assert!(is_loopback_host(Some("[::1]:8765")).unwrap().is_loopback);
        assert!(!is_loopback_host(Some("127.999.1.1")).unwrap().is_loopback);
        assert!(!is_loopback_host(Some("example.com")).unwrap().is_loopback);
        assert!(!is_private_lan_ipv4_host(Some("192.168.bad")).unwrap().is_private_lan);
        assert!(!is_private_lan_ipv4_host(Some("10.bad")).unwrap().is_private_lan);
        assert!(!is_tailscale_cgnat_ipv4("100.64.bad"));
        assert!(is_tailscale_cgnat_ipv4("100.64.1.2"));
        assert!(!is_tailscale_cgnat_ipv4("100.128.1.2"));
    }

    #[test]
    fn splits_endpoint_hosts_and_validates_ports() {
        let ipv4 = split_endpoint_host_port(Some("192.168.1.2:3333")).unwrap();
        assert!(ipv4.valid);
        assert_eq!(ipv4.host, "192.168.1.2");
        assert_eq!(ipv4.port, Some(3333));
        let ipv6 = split_endpoint_host_port(Some("[fd7a:115c:a1e0::42]:8765")).unwrap();
        assert!(ipv6.valid);
        assert_eq!(ipv6.host, "fd7a:115c:a1e0::42");
        assert_eq!(ipv6.port, Some(8765));
        let bare = split_endpoint_host_port(Some("macstudio.tailnet.ts.net")).unwrap();
        assert!(bare.valid);
        assert_eq!(bare.host, "macstudio.tailnet.ts.net");
        assert_eq!(bare.port, None);
        let bare_ipv6 = split_endpoint_host_port(Some("fd7a:115c:a1e0::42")).unwrap();
        assert!(bare_ipv6.valid);
        assert_eq!(bare_ipv6.host, "fd7a:115c:a1e0::42");
        assert_eq!(bare_ipv6.port, None);
        assert!(!split_endpoint_host_port(Some("host:99999")).unwrap().valid);
        assert!(!split_endpoint_host_port(Some("host:bad")).unwrap().valid);
        assert!(!split_endpoint_host_port(Some("   ")).unwrap().valid);
    }
}
