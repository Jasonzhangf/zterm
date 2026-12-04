use serde_json::{json, Value};
use zterm_core::workspace_profile::canonicalize;

fn profile() -> Value {
    json!({
        "kind": "zterm.workspace-profile",
        "schemaVersion": 2,
        "activePaneId": "pane-b",
        "layout": {
            "type": "split", "direction": "row", "ratio": 0.6,
            "first": { "type": "pane", "paneId": "pane-a" },
            "second": { "type": "pane", "paneId": "pane-b" }
        },
        "panes": [
            { "id": "pane-a", "tabs": [{ "id": "tab-a", "title": "shell-a",
                "target": { "type": "remote-tui", "hostId": "host", "sessionName": "shell-a" }
            }], "activeTabId": "tab-a" },
            { "id": "pane-b", "tabs": [{ "id": "tab-b", "title": "shell-b",
                "target": { "type": "remote-tui", "hostId": "host", "sessionName": "shell-b" }
            }], "activeTabId": "tab-b" }
        ]
    })
}

#[test]
fn preserves_split_tree_tab_targets_and_focus() {
    let mut input = profile();
    input["panes"][1]["tabs"][0]["target"]["type"] = json!("remote-stream");
    let encoded = canonicalize(input.to_string().as_bytes()).unwrap();
    let decoded: Value = serde_json::from_slice(&encoded).unwrap();
    assert_eq!(decoded, input);
}

#[test]
fn rejects_missing_references_unknown_versions_and_runtime_fields() {
    let mut invalid = profile();
    invalid["activePaneId"] = json!("missing");
    assert!(canonicalize(invalid.to_string().as_bytes()).is_err());

    let mut invalid = profile();
    invalid["schemaVersion"] = json!(3);
    assert!(canonicalize(invalid.to_string().as_bytes()).is_err());

    let mut invalid = profile();
    invalid["panes"][1]["tabs"][0]["target"]["authToken"] = json!("runtime");
    assert!(canonicalize(invalid.to_string().as_bytes()).is_err());

    let mut invalid = profile();
    invalid["layout"]["second"]["paneId"] = json!("pane-a");
    assert!(canonicalize(invalid.to_string().as_bytes()).is_err());
}
