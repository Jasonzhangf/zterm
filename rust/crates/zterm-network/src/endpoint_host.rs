// @chip:circuit-pure
//! Pure traversal endpoint host parsing/classification (`endpoint_host.*`).
//!
//! Migrated from `packages/shared/src/connection/traversal/endpoint-host.ts`.
//! Zero IO: platform WebSocket/fetch and route construction stay in shells.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{logic, lut};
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
    let parts: Vec<&str> = host.split('.').collect();
    let valid_len = parts.len() == 4;
    let parsed: Option<Vec<u8>> = valid_len
        .then(|| {
            parts
                .iter()
                .map(|part| {
                    logic::and(
                        !part.is_empty(),
                        logic::and(part.len() <= 3, part.bytes().all(|b| b.is_ascii_digit())),
                    )
                    .then(|| part.parse::<u32>().ok())
                    .flatten()
                    .filter(|value| *value <= 255)
                    .map(|value| value as u8)
                })
                .collect()
        })
        .flatten();
    parsed.and_then(|octets| <[u8; 4]>::try_from(octets.as_slice()).ok())
}

pub(crate) fn extract_url_host(value: &str) -> Option<String> {
    let after_scheme = value
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(value);
    let authority = after_scheme
        .split(|c| c == '/' || c == '?' || c == '#')
        .next()
        .unwrap_or("");
    let userless = authority.rsplit('@').next().unwrap_or(authority);
    let bracketed = userless
        .strip_prefix('[')
        .and_then(|rest| rest.split_once(']'))
        .and_then(|(inside, _)| (!inside.is_empty()).then(|| inside.to_string()));
    let colon_count = userless.matches(':').count();
    let plain = (colon_count <= 1).then(|| {
        userless
            .split(':')
            .next()
            .unwrap_or("")
            .to_string()
    });
    bracketed
        .or(plain)
        .filter(|host| logic::and(!host.is_empty(), !host.contains(char::is_whitespace)))
        .map(|host| host.to_lowercase())
}

pub(crate) fn parse_endpoint_host_value(endpoint: Option<&str>) -> String {
    let value = endpoint.unwrap_or("").trim();
    extract_url_host(value).unwrap_or_else(|| {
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
    octets.map_or(false, |[a, b, _, _]| {
        logic::or3(
            logic::or(a == 10, a == 127),
            logic::and(a == 169, b == 254),
            logic::or3(
                logic::and(a == 172, logic::and(b >= 16, b <= 31)),
                logic::and(a == 192, b == 168),
                false,
            ),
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
    }
}
