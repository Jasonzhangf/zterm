include!("generated/relay_policy_tables.rs");
use anyhow::Result;
use pipeline_runtime::operators::mux;

#[derive(Debug, Clone, Copy)]
struct RelayReconnectBackoffRule {
    min_attempt: u32,
    max_attempt_excl: u32,
    delay_ms: u64,
}

// consecutive disconnect attempts -> reconnect delay (ms)

pub(crate) fn resolve_relay_reconnect_delay_ms(attempt: u32) -> u64 {
    table_engine::decide(
        RELAY_RECONNECT_BACKOFF_RULES,
        table_engine::Mode::Unique,
        |row| attempt >= row.min_attempt && attempt < row.max_attempt_excl,
        |row| Ok(row.delay_ms),
    )
    .map(|plan| plan[0])
    .unwrap_or(3_000)
}

pub(crate) fn normalize_relay_base(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    format!("{trimmed}/")
}

#[derive(Debug, Clone, Copy)]
struct RelayWsSchemeRule {
    from_scheme: Option<&'static str>,
    to_scheme: &'static str,
}


pub(crate) fn to_ws_url(base: &str, path: &str) -> Result<String> {
    let mut parsed = url::Url::parse(base)?.join(path)?;
    let scheme = parsed.scheme();
    let target = table_engine::decide(
        RELAY_WS_SCHEME_RULES,
        table_engine::Mode::Ordered,
        |row| row.from_scheme.is_none_or(|value| value == scheme),
        |row| Ok(row.to_scheme),
    )
    .map(|plan| plan[0])
    .unwrap_or("");
    let _ = mux::mux2_lazy(!target.is_empty(), (), |_| Some(parsed.set_scheme(target)), |_| None);
    Ok(parsed.to_string())
}

