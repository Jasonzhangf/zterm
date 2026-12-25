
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
    fn terminal_policy_circuit_has_zero_handwritten_if_or_match_and_uses_global_operators() {
        let raw = include_str!("terminal_planner.rs");
        assert!(
            raw.starts_with("// @chip:circuit-pure"),
            "terminal_planner.rs must start with // @chip:circuit-pure"
        );
        let prod = strip_cfg_test(raw);
        assert!(
            prod.contains("pipeline_runtime::operators"),
            "terminal_planner.rs must import pipeline_runtime::operators"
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
                        "forbidden handwritten `{kw}` branch in terminal_planner.rs:{}: {}",
                        line_no + 1,
                        line.trim()
                    );
                    start = end;
                }
            }
        }
    }

