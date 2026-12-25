
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    fn eval(c: &impl CompositeChip<AndroidTerminalColdPolicy, TerminalValueRequest, Value>, table: Value, input: Value) -> Value {
        c.run(&DEFAULT_ANDROID_TERMINAL_COLD_POLICY, TerminalValueRequest { table, input }).unwrap_or_else(|e| panic!("{e}"))
    }
    #[test]
    fn keyboard_chips_match_tables() {
        let out = eval(&android_terminal_terminal_keyboard_shell_height_chips(), json!([
            {"isAndroid": true, "hasImeActivity": true, "keyboardViewportAlreadyResized": false, "keepPreImeHeight": true, "heightSource": "stable-pre-ime", "syncStableHeight": false}
        ]), json!({"isAndroid": true, "terminalKeyboardRequested": true, "rawShellHeight": 100, "stableLayoutViewportHeight": 640, "currentLayoutViewportHeight": 400}));
        assert_eq!(out["shellHeight"], json!(640.0));
        let out = eval(&android_terminal_terminal_keyboard_ime_key_route_chips(), json!([
            {"sessionEligible": true, "hasRemoteWindowInputContext": true, "action": "forward-remote-window-key"}
        ]), json!({"hasActiveSession": false, "hasRemoteWindowInputContext": true}));
        assert_eq!(out, json!("forward-remote-window-key"));
    }

