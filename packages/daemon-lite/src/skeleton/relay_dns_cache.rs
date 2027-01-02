//! Atomic persistent DNS cache and hostname-preserving fallback helpers for Relay HTTP/WS.

use anyhow::{Context, Result};
use futures_util::future::Either;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::future::{ready, Future};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::net::{lookup_host, TcpStream};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::handshake::client::Response as WsResponse;
use tokio_tungstenite::{client_async_tls_with_config, connect_async, MaybeTlsStream, WebSocketStream};

pub(crate) const RELAY_DNS_CACHE_FILE: &str = "relay-dns-cache.json";
pub(crate) const RELAY_DNS_CACHE_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub(crate) const RELAY_DNS_CACHE_MAX_ENTRIES: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelayDnsCacheEntry {
    pub(crate) addrs: Vec<SocketAddr>,
    pub(crate) updated_at_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelayDnsCache {
    #[serde(default)]
    pub(crate) hosts: BTreeMap<String, RelayDnsCacheEntry>,
}

pub(crate) fn relay_dns_cache_path(state_dir: &Path) -> PathBuf {
    state_dir.join(RELAY_DNS_CACHE_FILE)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn normalize_host(host: &str) -> String {
    let trimmed = host.trim().to_ascii_lowercase();
    trimmed
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(trimmed.as_str())
        .to_string()
}

fn is_ip_literal(host: &str) -> bool {
    normalize_host(host).parse::<IpAddr>().is_ok()
}

pub(crate) fn extract_url_host_port(raw_url: &str) -> Option<(String, u16)> {
    let parsed = url::Url::parse(raw_url).ok()?;
    let host = normalize_host(parsed.host_str()?);
    let port = parsed.port_or_known_default()?;
    Some((host, port)).filter(|(h, _)| !h.is_empty())
}

fn dedup_socket_addrs(addrs: impl IntoIterator<Item = SocketAddr>) -> Vec<SocketAddr> {
    addrs.into_iter().fold(Vec::new(), |mut acc, addr| {
        let missing = !acc.contains(&addr);
        pipeline_runtime::operators::mux::mux2_lazy(missing, addr, |a| Some(acc.push(a)), |_| None);
        acc
    })
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> std::io::Result<()> {
    let parent_result = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(fs::create_dir_all)
        .transpose();
    parent_result?;
    let serialized = serde_json::to_string_pretty(value)
        .map_err(|err| std::io::Error::new(std::io::ErrorKind::InvalidData, err))?;
    let tmp_name = format!(
        "{}.tmp.{}.{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(RELAY_DNS_CACHE_FILE),
        std::process::id(),
        uuid::Uuid::new_v4()
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, serialized)?;
    let _ = fs::File::open(&tmp_path).and_then(|f| f.sync_all());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp_path, path)?;
    Ok(())
}

fn entry_is_fresh(entry: &RelayDnsCacheEntry, now: u64) -> bool {
    entry.updated_at_ms > 0 && entry.updated_at_ms <= now && now - entry.updated_at_ms < RELAY_DNS_CACHE_TTL_MS
}

pub(crate) fn load_dns_cache(cache_path: &Path) -> RelayDnsCache {
    let mut cache = fs::read_to_string(cache_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<RelayDnsCache>(&raw).ok())
        .unwrap_or_default();
    let now = now_ms();
    cache.hosts.retain(|_, entry| entry_is_fresh(entry, now) && !entry.addrs.is_empty());
    if cache.hosts.len() > RELAY_DNS_CACHE_MAX_ENTRIES {
        let mut entries: Vec<(String, RelayDnsCacheEntry)> = cache.hosts.into_iter().collect();
        entries.sort_by(|(host_a, a), (host_b, b)| {
            b.updated_at_ms.cmp(&a.updated_at_ms).then_with(|| host_a.cmp(host_b))
        });
        entries.truncate(RELAY_DNS_CACHE_MAX_ENTRIES);
        cache.hosts = entries.into_iter().collect();
    }
    cache
}

pub(crate) fn persist_resolved_addrs(
    cache_path: &Path,
    host: &str,
    addrs: &[SocketAddr],
) -> std::io::Result<()> {
    let key = normalize_host(host);
    let deduped = dedup_socket_addrs(addrs.iter().copied());
    let skip = key.is_empty() || is_ip_literal(&key) || deduped.is_empty();
    pipeline_runtime::operators::mux::mux2_lazy(
        skip,
        (),
        |_| Ok(()),
        |_| {
            let mut cache = load_dns_cache(cache_path);
            cache.hosts.insert(
                key,
                RelayDnsCacheEntry {
                    addrs: deduped,
                    updated_at_ms: now_ms(),
                },
            );
            while cache.hosts.len() > RELAY_DNS_CACHE_MAX_ENTRIES {
                let oldest = cache
                    .hosts
                    .iter()
                    .min_by(|(host_a, a), (host_b, b)| a.updated_at_ms.cmp(&b.updated_at_ms).then_with(|| host_a.cmp(host_b)))
                    .map(|(host, _)| host.clone());
                if let Some(oldest_host) = oldest {
                    cache.hosts.remove(&oldest_host);
                }
            }
            atomic_write_json(cache_path, &cache)
        },
    )
}

pub(crate) fn load_cached_addrs(cache_path: &Path, host: &str, port: u16) -> Vec<SocketAddr> {
    let key = normalize_host(host);
    let cache = load_dns_cache(cache_path);
    let entries = cache
        .hosts
        .get(&key)
        .map(|entry| entry.addrs.iter().map(|addr| SocketAddr::new(addr.ip(), port)).collect::<Vec<_>>())
        .unwrap_or_default();
    dedup_socket_addrs(entries)
}

pub(crate) async fn resolve_and_cache_addrs(
    cache_path: &Path,
    host: &str,
    port: u16,
) -> Result<Vec<SocketAddr>> {
    let normalized = normalize_host(host);
    let resolved = lookup_host((normalized.as_str(), port))
        .await
        .with_context(|| format!("DNS lookup failed for {normalized}:{port}"))?;
    let deduped = dedup_socket_addrs(resolved);
    let _ = persist_resolved_addrs(cache_path, &normalized, &deduped);
    Ok(deduped)
}

fn try_cached_addrs<'a, T, F, Fut>(
    addrs: Vec<SocketAddr>,
    last_err: anyhow::Error,
    attempt: F,
) -> Pin<Box<dyn Future<Output = Result<T>> + Send + 'a>>
where
    T: Send + 'a,
    F: Fn(SocketAddr) -> Fut + Send + 'a,
    Fut: Future<Output = Result<T>> + Send + 'a,
{
    Box::pin(async move {
        let mut iter = addrs.into_iter();
        let first = iter.next();
        let rest: Vec<SocketAddr> = iter.collect();
        let addr = first.ok_or(last_err)?;
        let outcome = attempt(addr).await;
        let is_ok = outcome.is_ok();
        pipeline_runtime::operators::mux::mux2_lazy(
            is_ok,
            outcome,
            |res| Either::Left(ready(res)),
            |res| Either::Right(try_cached_addrs(rest, res.err().expect("checked is_err"), attempt)),
        )
        .await
    })
}

fn build_json_request(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    bearer_token: Option<&str>,
    payload: Option<&serde_json::Value>,
) -> reqwest::RequestBuilder {
    let req = client.request(method, url);
    let req = match bearer_token.filter(|t| !t.trim().is_empty()) {
        Some(token) => req.bearer_auth(token.trim()),
        None => req,
    };
    match payload {
        Some(body) => req.json(body),
        None => req,
    }
}

async fn send_json_with_dns_fallback(
    method: reqwest::Method,
    url: &str,
    bearer_token: Option<&str>,
    payload: Option<&serde_json::Value>,
    timeout: Duration,
    cache_path: &Path,
    label: &str,
) -> Result<reqwest::Response> {
    let host_port = extract_url_host_port(url);
    let dns_failed = resolve_dns_failed(cache_path, host_port.as_ref()).await;

    let primary_client = reqwest::Client::builder().timeout(timeout).build()?;
    let primary_result = build_json_request(&primary_client, method.clone(), url, bearer_token, payload)
        .send()
        .await;
    let should_try_cache = primary_result
        .as_ref()
        .err()
        .is_some_and(|err| dns_failed || err.is_connect());

    let primary_outcome = primary_result.with_context(|| format!("{label} request failed: {url}"));
    let fallback_addrs = host_port
        .as_ref()
        .filter(|(host, _)| should_try_cache && !is_ip_literal(host))
        .map(|(host, port)| (host.clone(), load_cached_addrs(cache_path, host, *port)))
        .filter(|(_, addrs)| !addrs.is_empty());

    let bearer_owned = bearer_token.map(ToString::to_string);
    let payload_owned = payload.cloned();
    let label_owned = label.to_string();
    pipeline_runtime::operators::mux::mux2_lazy(
        fallback_addrs.is_some(),
        (primary_outcome, fallback_addrs),
        |(err_res, pair)| {
            let (host, addrs) = pair.expect("checked is_some");
            let url_owned = url.to_string();
            let method_owned = method.clone();
            let bearer_owned = bearer_owned.clone();
            let payload_owned = payload_owned.clone();
            let label_owned = label_owned.clone();
            let primary_err = err_res.err().expect("checked is_err");
            Either::Left(try_cached_addrs(addrs, primary_err, move |cached_addr| {
                let host = host.clone();
                let url_owned = url_owned.clone();
                let method_owned = method_owned.clone();
                let bearer_owned = bearer_owned.clone();
                let payload_owned = payload_owned.clone();
                let label_owned = label_owned.clone();
                async move {
                    let client = reqwest::Client::builder()
                        .timeout(timeout)
                        .resolve(&host, cached_addr)
                        .build()?;
                    build_json_request(
                        &client,
                        method_owned,
                        &url_owned,
                        bearer_owned.as_deref(),
                        payload_owned.as_ref(),
                    )
                    .send()
                    .await
                    .with_context(|| {
                        format!("{label_owned} cached-DNS fallback failed ({cached_addr}): {url_owned}")
                    })
                }
            }))
        },
        |(res, _)| Either::Right(ready(res)),
    )
    .await
}

pub(crate) async fn post_json_with_dns_fallback(
    url: &str,
    payload: &serde_json::Value,
    timeout: Duration,
    cache_path: &Path,
) -> Result<reqwest::Response> {
    send_json_with_dns_fallback(
        reqwest::Method::POST,
        url,
        None,
        Some(payload),
        timeout,
        cache_path,
        "relay login",
    )
    .await
}

pub(crate) async fn get_json_with_bearer_dns_fallback(
    url: &str,
    bearer_token: &str,
    timeout: Duration,
    cache_path: &Path,
) -> Result<reqwest::Response> {
    send_json_with_dns_fallback(
        reqwest::Method::GET,
        url,
        Some(bearer_token),
        None,
        timeout,
        cache_path,
        "relay telemetry pull",
    )
    .await
}

pub(crate) async fn post_json_with_bearer_dns_fallback(
    url: &str,
    bearer_token: &str,
    payload: &serde_json::Value,
    timeout: Duration,
    cache_path: &Path,
) -> Result<reqwest::Response> {
    send_json_with_dns_fallback(
        reqwest::Method::POST,
        url,
        Some(bearer_token),
        Some(payload),
        timeout,
        cache_path,
        "relay telemetry ack",
    )
    .await
}

async fn resolve_dns_failed(cache_path: &Path, host_port: Option<&(String, u16)>) -> bool {
    let target = host_port.filter(|(host, _)| !is_ip_literal(host));
    pipeline_runtime::operators::mux::mux2_lazy(
        target.is_some(),
        target,
        |pair| {
            let (host, port) = pair.expect("checked is_some");
            Either::Left(async move { resolve_and_cache_addrs(cache_path, host, *port).await.is_err() })
        },
        |_| Either::Right(ready(false)),
    )
    .await
}

fn is_ws_io_error(err: &tokio_tungstenite::tungstenite::Error) -> bool {
    matches!(err, tokio_tungstenite::tungstenite::Error::Io(_))
}

pub(crate) async fn connect_ws_with_dns_fallback(
    ws_url: &str,
    cache_path: &Path,
) -> Result<(WebSocketStream<MaybeTlsStream<TcpStream>>, WsResponse)> {
    let host_port = extract_url_host_port(ws_url);
    let dns_failed = resolve_dns_failed(cache_path, host_port.as_ref()).await;

    let primary_result = connect_async(ws_url).await;
    let should_try_cache = primary_result
        .as_ref()
        .err()
        .is_some_and(|err| dns_failed || is_ws_io_error(err));

    let primary_outcome = primary_result.map_err(anyhow::Error::from);
    let fallback_addrs = host_port
        .as_ref()
        .filter(|(host, _)| should_try_cache && !is_ip_literal(host))
        .map(|(host, port)| (host.clone(), load_cached_addrs(cache_path, host, *port)))
        .filter(|(_, addrs)| !addrs.is_empty());

    pipeline_runtime::operators::mux::mux2_lazy(
        fallback_addrs.is_some(),
        (primary_outcome, fallback_addrs),
        |(err_res, pair)| {
            let (_host, addrs) = pair.expect("checked is_some");
            let ws_url_owned = ws_url.to_string();
            let primary_err = err_res.err().expect("checked is_err");
            Either::Left(try_cached_addrs(addrs, primary_err, move |cached_addr| {
                let ws_url_owned = ws_url_owned.clone();
                async move {
                    let tcp = TcpStream::connect(cached_addr)
                        .await
                        .with_context(|| format!("relay ws tcp connect failed ({cached_addr})"))?;
                    let req = ws_url_owned
                        .as_str()
                        .into_client_request()
                        .context("invalid relay ws client request")?;
                    client_async_tls_with_config(req, tcp, None, None)
                        .await
                        .with_context(|| {
                            format!("relay ws cached-DNS TLS fallback failed ({cached_addr}): {ws_url_owned}")
                        })
                }
            }))
        },
        |(res, _)| Either::Right(ready(res)),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use serde_json::json;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio_tungstenite::{accept_async, tungstenite::Message};

    fn temp_cache_path(label: &str) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "zterm-relay-dns-cache-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        let path = relay_dns_cache_path(&dir);
        (dir, path)
    }

    #[test]
    fn atomic_dns_cache_persists_reloads_and_rewrites_port() {
        let (dir, cache_path) = temp_cache_path("persist");
        let addrs: Vec<SocketAddr> = vec![
            "203.0.113.10:443".parse().unwrap(),
            "203.0.113.10:443".parse().unwrap(),
            "203.0.113.11:443".parse().unwrap(),
        ];

        persist_resolved_addrs(&cache_path, "Relay.CodeWhisper.CC", &addrs).unwrap();
        let reloaded = load_cached_addrs(&cache_path, "relay.codewhisper.cc", 8443);
        assert_eq!(
            reloaded,
            vec![
                "203.0.113.10:8443".parse().unwrap(),
                "203.0.113.11:8443".parse().unwrap(),
            ]
        );

        // IP literals must not pollute the DNS cache.
        persist_resolved_addrs(&cache_path, "127.0.0.1", &["127.0.0.1:3333".parse().unwrap()]).unwrap();
        assert!(load_cached_addrs(&cache_path, "127.0.0.1", 3333).is_empty());

        // Atomic write leaves no temp files behind.
        let names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec![RELAY_DNS_CACHE_FILE.to_string()]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_cache_file_returns_empty_without_panicking() {
        let (dir, cache_path) = temp_cache_path("corrupt");
        fs::create_dir_all(&dir).unwrap();
        fs::write(&cache_path, "{not-valid-json").unwrap();
        assert!(load_cached_addrs(&cache_path, "relay.example.test", 443).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn expired_cache_entries_are_ignored_and_cache_is_compacted_to_max_entries() {
        let (dir, cache_path) = temp_cache_path("ttl-max");
        let now = now_ms();
        let mut hosts = BTreeMap::new();
        hosts.insert(
            "expired.example.test".to_string(),
            RelayDnsCacheEntry {
                addrs: vec!["203.0.113.1:443".parse().unwrap()],
                updated_at_ms: now.saturating_sub(RELAY_DNS_CACHE_TTL_MS + 1),
            },
        );
        hosts.insert(
            "future.example.test".to_string(),
            RelayDnsCacheEntry {
                addrs: vec!["203.0.113.2:443".parse().unwrap()],
                updated_at_ms: now.saturating_add(60_000),
            },
        );
        let cache = RelayDnsCache { hosts };
        atomic_write_json(&cache_path, &cache).unwrap();
        assert!(load_cached_addrs(&cache_path, "expired.example.test", 443).is_empty());
        assert!(load_cached_addrs(&cache_path, "future.example.test", 443).is_empty());

        for index in 0..(RELAY_DNS_CACHE_MAX_ENTRIES + 6) {
            let host = format!("host-{index}.example.test");
            let addr: SocketAddr = format!("203.0.113.{}:443", (index % 200) + 1).parse().unwrap();
            persist_resolved_addrs(&cache_path, &host, &[addr]).unwrap();
        }
        let loaded = load_dns_cache(&cache_path);
        assert_eq!(loaded.hosts.len(), RELAY_DNS_CACHE_MAX_ENTRIES);
        assert!(!loaded.hosts.contains_key("host-0.example.test"));
        assert!(loaded.hosts.contains_key(&format!("host-{}.example.test", RELAY_DNS_CACHE_MAX_ENTRIES + 5)));
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn login_http_falls_back_to_cached_ip_preserving_host_header() {
        let (dir, cache_path) = temp_cache_path("http-fallback");
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        // RFC 6761 `.invalid` hostname guarantees OS DNS failure.
        let fake_host = "relay-dns-fallback.invalid";
        persist_resolved_addrs(
            &cache_path,
            fake_host,
            &[SocketAddr::new("127.0.0.1".parse().unwrap(), port)],
        )
        .unwrap();

        let (host_tx, host_rx) = tokio::sync::oneshot::channel::<String>();
        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let host_header = req
                .lines()
                .find_map(|line| {
                    let (k, v) = line.split_once(':')?;
                    k.eq_ignore_ascii_case("host").then(|| v.trim().to_string())
                })
                .unwrap_or_default();
            let _ = host_tx.send(host_header);
            let body = json!({ "accessToken": "tok-fallback" }).to_string();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        });

        let url = format!("http://{fake_host}:{port}/api/auth/login");
        let resp = post_json_with_dns_fallback(
            &url,
            &json!({ "username": "u", "password": "p" }),
            Duration::from_secs(5),
            &cache_path,
        )
        .await
        .expect("cached DNS HTTP fallback must succeed");
        assert!(resp.status().is_success());
        let body: serde_json::Value = resp.json().await.unwrap();
        assert_eq!(body["accessToken"], "tok-fallback");
        assert_eq!(host_rx.await.unwrap(), format!("{fake_host}:{port}"));

        let _ = server.await;
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn ws_connect_falls_back_to_cached_ip_preserving_host_header() {
        let (dir, cache_path) = temp_cache_path("ws-fallback");
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let fake_host = "relay-ws-fallback.invalid";
        persist_resolved_addrs(
            &cache_path,
            fake_host,
            &[SocketAddr::new("127.0.0.1".parse().unwrap(), port)],
        )
        .unwrap();

        let (host_tx, host_rx) = tokio::sync::oneshot::channel::<String>();
        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_hdr_async(
                tcp,
                |req: &tokio_tungstenite::tungstenite::handshake::server::Request, resp| {
                    let host = req
                        .headers()
                        .get("host")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let _ = host_tx.send(host);
                    Ok(resp)
                },
            )
            .await
            .unwrap();
            ws.send(Message::Text("hello-fallback".into())).await.unwrap();
            let _ = ws.close(None).await;
        });

        let ws_url = format!("ws://{fake_host}:{port}/ws/host?token=t");
        let (mut ws_stream, _) = connect_ws_with_dns_fallback(&ws_url, &cache_path)
            .await
            .expect("cached DNS WS fallback must succeed");
        let msg = ws_stream.next().await.expect("frame").expect("ok");
        assert_eq!(msg.into_text().unwrap(), "hello-fallback");
        assert_eq!(host_rx.await.unwrap(), format!("{fake_host}:{port}"));

        let _ = server.await;
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resolve_and_cache_skips_bad_first_cached_ip_and_uses_second() {
        let (dir, _cache_path) = temp_cache_path("multi-addr");
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let good_port = listener.local_addr().unwrap().port();
        // Reserve and immediately release a dead port to force connection refused on first addr.
        let dead_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        drop(dead_listener);

        let server = tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            let mut ws = accept_async(tcp).await.unwrap();
            ws.send(Message::Text("second-ok".into())).await.unwrap();
            let _ = ws.close(None).await;
        });

        let addrs = vec![
            SocketAddr::new("127.0.0.1".parse().unwrap(), dead_port),
            SocketAddr::new("127.0.0.1".parse().unwrap(), good_port),
        ];
        let (mut ws, _) = try_cached_addrs(addrs, anyhow::anyhow!("dns down"), |addr| async move {
            let tcp = TcpStream::connect(addr).await?;
            let req = format!("ws://relay-ws-multi.invalid:{good_port}/ws/host")
                .into_client_request()?;
            Ok(client_async_tls_with_config(req, tcp, None, None).await?)
        })
        .await
        .expect("second cached addr must succeed");
        let msg = ws.next().await.unwrap().unwrap();
        assert_eq!(msg.into_text().unwrap(), "second-ok");

        let _ = server.await;
        let _ = fs::remove_dir_all(&dir);
    }
}
