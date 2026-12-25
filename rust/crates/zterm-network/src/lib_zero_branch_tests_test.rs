
    fn strip_comments_and_strings(src: &str) -> String {
        let bytes = src.as_bytes();
        let mut out = String::with_capacity(src.len());
        let mut i = 0;
        while i < bytes.len() {
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                i += 2;
                while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
                i += 2;
                continue;
            }
            if bytes[i] == b'"' {
                i += 1;
                while i < bytes.len() {
                    if bytes[i] == b'\\' {
                        i += 2;
                        continue;
                    }
                    if bytes[i] == b'"' {
                        i += 1;
                        break;
                    }
                    if bytes[i] == b'\n' {
                        out.push('\n');
                    }
                    i += 1;
                }
                continue;
            }
            if bytes[i] == b'\'' && i + 2 < bytes.len() && (bytes[i + 2] == b'\'' || bytes[i + 1] == b'\\') {
                i += if bytes[i + 1] == b'\\' { 4 } else { 3 };
                continue;
            }
            out.push(bytes[i] as char);
            i += 1;
        }
        out
    }

    fn strip_cfg_test(src: &str) -> &str {
        src.split("#[cfg(test)]").next().unwrap_or(src)
    }

    #[test]
    fn pure_policy_circuits_have_zero_handwritten_if_or_match_and_use_global_operators() {
        let files = [
            ("scenario.rs", include_str!("scenario.rs")),
            ("route_fsm.rs", include_str!("route_fsm.rs")),
            ("ice_policy.rs", include_str!("ice_policy.rs")),
            ("pacer_policy.rs", include_str!("pacer_policy.rs")),
            ("qos_tables.rs", include_str!("qos_tables.rs")),
            ("qos_fsm.rs", include_str!("qos_fsm.rs")),
            ("qos_circuit.rs", include_str!("qos_circuit.rs")),
            ("client_route.rs", include_str!("client_route.rs")),
            ("client_abr.rs", include_str!("client_abr.rs")),
            ("path_prober.rs", include_str!("path_prober.rs")),
            ("relay_directory.rs", include_str!("relay_directory.rs")),
            ("file_browser.rs", include_str!("file_browser.rs")),
            ("route_auth.rs", include_str!("route_auth.rs")),
            ("recovery_policy.rs", include_str!("recovery_policy.rs")),
            ("endpoint_host.rs", include_str!("endpoint_host.rs")),
            ("route_health.rs", include_str!("route_health.rs")),
            ("route_selector.rs", include_str!("route_selector.rs")),
            ("bridge_settings.rs", include_str!("bridge_settings.rs")),
            ("bridge_endpoint.rs", include_str!("bridge_endpoint.rs")),
            ("connection_config_share.rs", include_str!("connection_config_share.rs")),
            ("socket_backends.rs", include_str!("socket_backends.rs")),
            ("traversal_socket.rs", include_str!("traversal_socket.rs")),
            ("network_diagnostics.rs", include_str!("network_diagnostics.rs")),
            ("recovery_gate.rs", include_str!("recovery_gate.rs")),
            ("receiver_engine.rs", include_str!("receiver_engine.rs")),
        ];
        for (name, raw) in files {
            assert!(
                raw.starts_with("// @chip:circuit-pure"),
                "{name} must start with // @chip:circuit-pure"
            );
            let prod = strip_cfg_test(raw);
            assert!(
                prod.contains("pipeline_runtime::operators"),
                "{name} must import pipeline_runtime::operators"
            );
            let code = strip_comments_and_strings(prod);
            for (line_no, line) in code.lines().enumerate() {
                let bytes = line.as_bytes();
                for kw in ["if", "match"] {
                    let kbytes = kw.as_bytes();
                    let mut start = 0;
                    while let Some(pos) = line[start..].find(kw) {
                        let idx = start + pos;
                        let end = idx + kbytes.len();
                        let prev_ok = idx == 0
                            || !(bytes[idx - 1].is_ascii_alphanumeric() || bytes[idx - 1] == b'_');
                        let next_ok = end < bytes.len() && bytes[end].is_ascii_whitespace();
                        assert!(
                            !(prev_ok && next_ok),
                            "forbidden handwritten `{kw}` branch in {name}:{}: {}",
                            line_no + 1,
                            line.trim()
                        );
                        start = end;
                    }
                }
            }
        }
    }

