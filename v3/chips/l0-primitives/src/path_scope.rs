// @chip:circuit-pure
use pipeline_runtime::operators::{
    logic, mux,
    parse_gate::{
        extract_url_host, has_delimited_token, ipv4_in_cidr, normalize_rel_path, parse_duration_ms,
        parse_ipv4_octets, path_within_prefixes, split_host_port,
    },
};

pub const PATH_SCOPE_CHIP_ID: &str = "l0.path_scope";

#[derive(Debug, Clone, Copy)]
pub struct ScopePrefixTable<'a> {
    pub allowed_prefixes: &'a [&'a str],
    pub default_duration_unit_ms: u64,
    pub cidr_network: [u8; 4],
    pub cidr_prefix_len: u8,
    pub empty_prefix_allows_all: bool,
    pub reject_parent_traversal: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScopePortIn<'a> {
    pub path: &'a str,
    pub endpoint: &'a str,
    pub duration_token: &'a str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScopeCheckOut {
    pub duration_ms: u64,
    pub parsed_port: u16,
    pub path_allowed: bool,
    pub in_cidr: bool,
    pub host_valid: bool,
    pub has_port: bool,
    pub duration_ok: bool,
}

const _: () = assert!(core::mem::size_of::<ScopePortIn<'_>>() <= 64);
const _: () = assert!(core::mem::size_of::<ScopeCheckOut>() <= 64);

fn is_path_sep(b: u8) -> bool {
    b == b'/'
}

pub fn normalize_scoped_path(
    policy: &ScopePrefixTable<'_>,
    raw_path: &str,
) -> Result<String, &'static str> {
    let normalized = normalize_rel_path(raw_path);
    let has_parent = has_delimited_token(&normalized, "..", is_path_sep);
    let safe = logic::implies(policy.reject_parent_traversal, logic::not(has_parent));
    mux::require(safe, "SCOPE_PARENT_TRAVERSAL")?;
    let within = path_within_prefixes(
        &normalized,
        policy.allowed_prefixes,
        policy.empty_prefix_allows_all,
    );
    mux::require(within, "SCOPE_PREFIX_DENIED")?;
    Ok(normalized)
}

pub fn extract_endpoint_host(
    policy: &ScopePrefixTable<'_>,
    raw_endpoint: &str,
) -> Option<(String, bool)> {
    let host_opt = extract_url_host(raw_endpoint);
    mux::mux_opt_lazy(
        host_opt,
        |host| {
            let cidr_ok = mux::mux_opt_lazy(
                parse_ipv4_octets(&host),
                |ip| ipv4_in_cidr(ip, policy.cidr_network, policy.cidr_prefix_len),
                || false,
            );
            Some((host, cidr_ok))
        },
        || None,
    )
}

pub fn check_path_scope(policy: &ScopePrefixTable<'_>, input: ScopePortIn<'_>) -> ScopeCheckOut {
    let path_allowed = normalize_scoped_path(policy, input.path).is_ok();
    let (host_valid, in_cidr, has_port, parsed_port) = mux::mux_opt_lazy(
        split_host_port(input.endpoint),
        |(host, port_opt)| {
            let cidr_hit = mux::mux_opt_lazy(
                parse_ipv4_octets(host),
                |ip| ipv4_in_cidr(ip, policy.cidr_network, policy.cidr_prefix_len),
                || false,
            );
            let (has_p, port_v) = mux::mux_opt_lazy(port_opt, |p| (true, p), || (false, 0));
            (true, cidr_hit, has_p, port_v)
        },
        || (false, false, false, 0),
    );
    let (duration_ok, duration_ms) = mux::mux_result_lazy(
        parse_duration_ms(input.duration_token, policy.default_duration_unit_ms),
        |ms| (true, ms),
        |_| (false, 0),
    );
    ScopeCheckOut {
        duration_ms,
        parsed_port,
        path_allowed,
        in_cidr,
        host_valid,
        has_port,
        duration_ok,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_swap_mutates_prefix_cidr_and_unit() {
        let req = ScopePortIn {
            path: ".\\alpha\\sub\\item.bin",
            endpoint: "10.0.1.9:8443",
            duration_token: "15",
        };
        let pol_a = ScopePrefixTable {
            allowed_prefixes: &["alpha"],
            default_duration_unit_ms: 1_000,
            cidr_network: [10, 0, 0, 0],
            cidr_prefix_len: 16,
            empty_prefix_allows_all: false,
            reject_parent_traversal: true,
        };
        let pol_b = ScopePrefixTable {
            allowed_prefixes: &["beta"],
            default_duration_unit_ms: 1,
            cidr_network: [192, 168, 0, 0],
            cidr_prefix_len: 16,
            ..pol_a
        };
        let out_a = check_path_scope(&pol_a, req);
        let out_b = check_path_scope(&pol_b, req);
        assert!(out_a.path_allowed && out_a.in_cidr && out_a.has_port);
        assert_eq!((out_a.parsed_port, out_a.duration_ms), (8443, 15_000));
        assert!(!out_b.path_allowed && !out_b.in_cidr);
        assert_eq!(out_b.duration_ms, 15);
        assert_eq!(
            extract_endpoint_host(&pol_a, "https://10.0.1.9:8443/v1"),
            Some(("10.0.1.9".to_string(), true))
        );
    }
}
