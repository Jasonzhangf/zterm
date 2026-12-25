
    use super::*;

    #[test]
    fn transition_tables_are_first_match_and_apply_declarative_effects() {
        let table = json!({
            "eventPath": "event.type",
            "statePath": "state.phase",
            "rows": [
                {
                    "on": "SELECT",
                    "from": "idle",
                    "when": { "$notEmpty": { "$get": "event.targetId" } },
                    "effects": [
                        { "op": "set", "path": "state.phase", "value": "selected" },
                        { "op": "set", "path": "state.activeTargetId", "value": { "$get": "event.targetId" } },
                        { "op": "pushUnique", "path": "state.log", "value": { "$get": "event.targetId" } }
                    ]
                },
                { "on": "*", "effects": [{ "op": "merge", "path": "state", "value": { "phase": "error" } }] }
            ]
        });
        let input = json!({ "state": { "phase": "idle", "log": [] }, "event": { "type": "SELECT", "targetId": "a" } });
        let (out, matched) = run_transition(&input, &table).expect("row match");
        assert!(matched);
        assert_eq!(out["state"]["phase"], "selected");
        assert_eq!(out["state"]["activeTargetId"], "a");
        assert_eq!(out["state"]["log"], json!(["a"]));

        let empty_target = json!({ "state": { "phase": "idle" }, "event": { "type": "SELECT", "targetId": "" } });
        let (fallback, _) = run_transition(&empty_target, &table).expect("fallback row");
        assert_eq!(fallback["state"]["phase"], "error");
    }

    #[test]
    fn policy_behavior_changes_with_cold_table_data_not_code() {
        let input = json!({ "event": { "type": "GO" }, "state": { "phase": "idle" } });
        let to_a = json!({ "eventPath": "event.type", "statePath": "state.phase", "rows": [
            { "on": "GO", "effects": [{ "op": "set", "path": "state.phase", "value": "A" }] }
        ]});
        let to_b = json!({ "eventPath": "event.type", "statePath": "state.phase", "rows": [
            { "on": "GO", "effects": [{ "op": "set", "path": "state.phase", "value": "B" }] }
        ]});
        assert_eq!(run_transition(&input, &to_a).unwrap().0["state"]["phase"], "A");
        assert_eq!(run_transition(&input, &to_b).unwrap().0["state"]["phase"], "B");
    }

    #[test]
    fn rules_and_array_effects_are_data_driven() {
        let rules = json!([
            { "when": { "$gt": [{ "$get": "n" }, 2] }, "result": { "kind": "large" } },
            { "result": { "kind": "small" } }
        ]);
        assert_eq!(pick_rule(&json!({ "n": 3 }), &rules).unwrap()["kind"], "large");
        assert_eq!(pick_rule(&json!({ "n": 1 }), &rules).unwrap()["kind"], "small");
        let table = json!([
            { "when": { "$gte": [{ "$get": "n" }, 8] }, "result": "exhausted" },
            { "result": { "$index": [[80, 250, 600], { "$min": [2, { "$get": "n" }] }] } }
        ]);
        assert_eq!(pick_rule(&json!({ "n": 1 }), &table).unwrap(), json!(250));
        assert_eq!(pick_rule(&json!({ "n": 8 }), &table).unwrap(), json!("exhausted"));

        let ctx = json!({ "items": [{ "id": "a", "state": "old" }], "incoming": "b" });
        let table = json!({ "rows": [{ "on": "UPSERT", "effects": [
            { "op": "arrayUpsert", "path": "items", "key": "id", "keyValue": { "$get": "incoming" }, "insert": { "state": "open" } },
            { "op": "arrayUpsert", "path": "items", "key": "id", "keyValue": "a", "update": { "state": "closed" } }
        ]}]});
        let input = json!({ "event": { "type": "UPSERT" }, "items": ctx["items"], "incoming": "b" });
        let (out, _) = run_transition(&input, &table).unwrap();
        assert_eq!(out["items"], json!([
            { "id": "a", "state": "closed" },
            { "id": "b", "state": "open" }
        ]));
    }

