//! Thin re-export adapter delegating ICE candidate classification, Tailscale/LAN
//! priority scheduling, and SDP rewriting to the standalone `zterm-network` crate.

use pipeline_runtime::ontology::Inspection;
pub(crate) use zterm_network::ice_policy::{
    allow_ipv6_ice, extract_host_private_lan_prefix, is_ipv6_ice_candidate,
    is_lan_direct_pair_str, is_relay_pair_str, prioritize_and_classify_ice_candidate,
    split_and_prioritize_sdp_candidates, summarize_ice_candidate_for_log,
};

pub(crate) fn inspect_ice_chips() -> Inspection {
    zterm_network::ice_policy::inspect_ice_chips()
}

#[cfg(test)]
#[path = "ice_tests_test.rs"]
mod tests;
