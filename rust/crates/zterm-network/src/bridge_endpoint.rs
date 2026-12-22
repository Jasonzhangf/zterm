// @chip:circuit-pure
//! Pure bridge endpoint host/port normalization policy (`bridge_endpoint.*`).
//!
//! Migrated from `packages/shared/src/connection/bridge-endpoint.ts`.
//! WHATWG URL parsing for explicit `ws://` / `wss://` endpoints and error
//! message capture remain in the TS shell; port normalization and plain
//! host-literal parsing/assembly live in zero-import WASM circuits.

use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy)]
pub struct BridgeEndpointColdPolicy {
    pub default_port: i64,
}

pub const DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY: BridgeEndpointColdPolicy = BridgeEndpointColdPolicy {
    default_port: 3333,
};

fn normalize_port_value(port: Option<f64>, cold: &BridgeEndpointColdPolicy) -> i64 {
    port.filter(|value| logic::and(value.is_finite(), *value > 0.0))
        .map(|value| value.floor() as i64)
        .unwrap_or(cold.default_port)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEndpointNormalizePortRequest {
    #[serde(default)]
    pub port: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEndpointNormalizePortOutcome {
    pub port: i64,
}

#[derive(Debug, Clone)]
struct BridgeEndpointPortFacts {
    port: Option<f64>,
}

fn chip_classify_port(
    _: &BridgeEndpointColdPolicy,
    input: BridgeEndpointNormalizePortRequest,
) -> Result<BridgeEndpointPortFacts, String> {
    Ok(BridgeEndpointPortFacts { port: input.port })
}

fn chip_decide_port(
    cold: &BridgeEndpointColdPolicy,
    facts: BridgeEndpointPortFacts,
) -> Result<BridgeEndpointNormalizePortOutcome, String> {
    Ok(BridgeEndpointNormalizePortOutcome {
        port: normalize_port_value(facts.port, cold),
    })
}

#[compile_chips(typed)]
pub fn bridge_endpoint_normalize_port_chips() -> impl CompositeChip<
    BridgeEndpointColdPolicy,
    BridgeEndpointNormalizePortRequest,
    BridgeEndpointNormalizePortOutcome,
> {
    StaticChain::bind_chips(
        "bridge_endpoint.normalize_port",
        "bridge_endpoint_normalize_port_request",
        "bridge_endpoint_normalize_port_outcome",
        [
            Chip::new(
                "classify_bridge_endpoint_port",
                "bridge_endpoint_normalize_port_request",
                "bridge_endpoint_port_facts",
                Effect::Pure,
                chip_classify_port,
            ),
            Chip::new(
                "decide_bridge_endpoint_port",
                "bridge_endpoint_port_facts",
                "bridge_endpoint_normalize_port_outcome",
                Effect::Pure,
                chip_decide_port,
            ),
        ],
    )
}

// ---------------------------------------------------------------------------
// Plain host literal resolution (`ws://` / `wss://` handled by TS URL shell)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEndpointResolvePlainRequest {
    #[serde(default)]
    pub bridge_host: String,
    #[serde(default)]
    pub bridge_port: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeEndpointResolvePlainOutcome {
    pub bridge_host: String,
    pub normalized_host: String,
    pub effective_port: i64,
    pub display_endpoint: String,
    pub key: String,
    pub uses_explicit_url: bool,
}

fn all_ascii_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn normalize_digit_port(text: &str, cold: &BridgeEndpointColdPolicy) -> i64 {
    let parsed = text.parse::<f64>().ok();
    normalize_port_value(parsed, cold)
}

fn parse_bracketed(raw: &str, cold: &BridgeEndpointColdPolicy) -> Option<(String, Option<i64>)> {
    let inner = raw.strip_prefix('[')?;
    let end_index = inner.find(']')?;
    let inside = &inner[..end_index];
    let after = &inner[end_index + 1..];
    let tail_ok = after.is_empty().then(|| true).unwrap_or_else(|| {
        after
            .strip_prefix(':')
            .map_or(false, |port| all_ascii_digits(port))
    });
    let port = after
        .strip_prefix(':')
        .filter(|port| all_ascii_digits(port))
        .map(|port| normalize_digit_port(port, cold));
    logic::and(!inside.is_empty(), tail_ok)
        .then(|| (format!("[{inside}]"), port))
}

fn parse_single_colon(raw: &str, cold: &BridgeEndpointColdPolicy) -> Option<(String, Option<i64>)> {
    let colon_count = raw.bytes().filter(|byte| cmp::eq(*byte, b':')).count();
    cmp::eq(colon_count, 1)
        .then(|| raw.rsplit_once(':'))
        .flatten()
        .and_then(|(host, port)| {
            let host_literal = host.trim();
            let port_literal = port.trim();
            logic::and(!host_literal.is_empty(), all_ascii_digits(port_literal)).then(|| {
                (
                    host_literal.to_string(),
                    Some(normalize_digit_port(port_literal, cold)),
                )
            })
        })
}

fn parse_raw_host_literal(
    raw: &str,
    cold: &BridgeEndpointColdPolicy,
) -> (String, Option<i64>) {
    parse_bracketed(raw, cold)
        .or_else(|| parse_single_colon(raw, cold))
        .unwrap_or_else(|| (raw.to_string(), None))
}

#[derive(Debug, Clone)]
struct BridgeEndpointPlainFacts {
    bridge_host: String,
    normalized_port: i64,
    normalized_host: String,
    embedded_port: Option<i64>,
    is_empty: bool,
}

fn chip_classify_plain_endpoint(
    cold: &BridgeEndpointColdPolicy,
    input: BridgeEndpointResolvePlainRequest,
) -> Result<BridgeEndpointPlainFacts, String> {
    let bridge_host = input.bridge_host.trim().to_string();
    let normalized_port = normalize_port_value(input.bridge_port, cold);
    let is_empty = bridge_host.is_empty();
    let (normalized_host, embedded_port) = parse_raw_host_literal(&bridge_host, cold);
    Ok(BridgeEndpointPlainFacts {
        bridge_host,
        normalized_port,
        normalized_host,
        embedded_port,
        is_empty,
    })
}

fn chip_assemble_plain_endpoint(
    _: &BridgeEndpointColdPolicy,
    facts: BridgeEndpointPlainFacts,
) -> Result<BridgeEndpointResolvePlainOutcome, String> {
    let effective_port = facts.embedded_port.unwrap_or(facts.normalized_port);
    let display_endpoint = facts
        .is_empty
        .then(|| format!(":{}", facts.normalized_port))
        .unwrap_or_else(|| format!("{}:{}", facts.normalized_host, effective_port));
    let key = display_endpoint.to_lowercase();
    Ok(BridgeEndpointResolvePlainOutcome {
        bridge_host: facts.bridge_host,
        normalized_host: facts.normalized_host,
        effective_port,
        display_endpoint,
        key,
        uses_explicit_url: false,
    })
}

#[compile_chips(typed)]
pub fn bridge_endpoint_resolve_plain_chips() -> impl CompositeChip<
    BridgeEndpointColdPolicy,
    BridgeEndpointResolvePlainRequest,
    BridgeEndpointResolvePlainOutcome,
> {
    StaticChain::bind_chips(
        "bridge_endpoint.resolve_plain",
        "bridge_endpoint_resolve_plain_request",
        "bridge_endpoint_resolve_plain_outcome",
        [
            Chip::new(
                "classify_bridge_endpoint_plain_facts",
                "bridge_endpoint_resolve_plain_request",
                "bridge_endpoint_plain_facts",
                Effect::Pure,
                chip_classify_plain_endpoint,
            ),
            Chip::new(
                "assemble_bridge_endpoint_plain_outcome",
                "bridge_endpoint_plain_facts",
                "bridge_endpoint_resolve_plain_outcome",
                Effect::Pure,
                chip_assemble_plain_endpoint,
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_ports() {
        let run = |port: Option<f64>| {
            bridge_endpoint_normalize_port_chips()
                .run(
                    &DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY,
                    BridgeEndpointNormalizePortRequest { port },
                )
                .unwrap()
                .port
        };
        assert_eq!(run(Some(40807.9)), 40807);
        assert_eq!(run(Some(0.0)), 3333);
        assert_eq!(run(Some(-1.0)), 3333);
        assert_eq!(run(Some(f64::NAN)), 3333);
        assert_eq!(run(None), 3333);
    }

    #[test]
    fn parses_plain_hosts_and_embeds_ports() {
        let run = |host: &str, port: Option<f64>| {
            bridge_endpoint_resolve_plain_chips()
                .run(
                    &DEFAULT_BRIDGE_ENDPOINT_COLD_POLICY,
                    BridgeEndpointResolvePlainRequest {
                        bridge_host: host.to_string(),
                        bridge_port: port,
                    },
                )
                .unwrap()
        };
        let bare = run("  100.127.23.27:40807  ", Some(3333.0));
        assert_eq!(bare.normalized_host, "100.127.23.27");
        assert_eq!(bare.effective_port, 40807);
        assert_eq!(bare.display_endpoint, "100.127.23.27:40807");
        assert_eq!(bare.key, "100.127.23.27:40807");

        let ipv6 = run("[fe80::1]:9999", Some(3333.0));
        assert_eq!(ipv6.normalized_host, "[fe80::1]");
        assert_eq!(ipv6.effective_port, 9999);
        assert_eq!(ipv6.display_endpoint, "[fe80::1]:9999");

        let empty = run("   ", Some(4444.0));
        assert_eq!(empty.normalized_host, "");
        assert_eq!(empty.display_endpoint, ":4444");
        assert_eq!(empty.key, ":4444");
    }
}