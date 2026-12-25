
    use super::*;
    use pipeline_runtime::ontology::CompositeChip;
    use serde_json::json;

    fn row(index: i64, text: &str) -> Value {
        let cells: Vec<Value> = text
            .chars()
            .map(|ch| {
                json!({
                    "char": ch as u32,
                    "fg": 256,
                    "bg": 256,
                    "flags": 0,
                    "width": 1,
                })
            })
            .collect();
        json!({ "index": index, "cells": cells })
    }

    fn payload(rev: i64, chunk_index: i64, start: i64, end: i64, prefix: &str) -> Value {
        let lines: Vec<Value> = (start..end)
            .map(|index| row(index, &format!("{prefix}-{index}")))
            .collect();
        json!({
            "revision": rev,
            "startIndex": start,
            "endIndex": end,
            "frameStartIndex": 100,
            "frameEndIndex": 104,
            "frameChunkIndex": chunk_index,
            "frameChunkCount": 2,
            "generatedAt": 1234,
            "availableStartIndex": 100,
            "availableEndIndex": 104,
            "cols": 80,
            "rows": 24,
            "cursorKeysApp": false,
            "cursor": null,
            "lines": lines,
        })
    }

    fn request(current: Option<FrameStateSummary>, payload: Value, previous: Option<Value>, received_at: f64) -> FrameAssembleRequest {
        FrameAssembleRequest {
            current,
            payload_bytes: 128.0,
            payload,
            previous_chunk: previous,
            received_at,
        }
    }

    fn run(req: FrameAssembleRequest) -> FrameAssemblyAction {
        frame_assemble_chips()
            .run(&crate::terminal_planner::DEFAULT_TERMINAL_COLD_POLICY, req)
            .unwrap()
    }

    #[test]
    fn incomplete_then_complete_keeps_pending_and_assembles() {
        let first = run(request(None, payload(11, 0, 100, 102, "new"), None, 1000.0));
        let pending_state = match first {
            FrameAssemblyAction::PendingStore { state, chunk_source, .. } => {
                assert_eq!(chunk_source, FrameChunkSource::Empty);
                state
            }
            other => panic!("expected pending-store, got {other:?}"),
        };

        let second_payload = payload(11, 1, 102, 104, "new");
        let first_payload = payload(11, 0, 100, 102, "new");
        let current = FrameStateSummary {
            frame_key: pending_state.frame_key.clone(),
            revision: pending_state.revision,
            frame_start_index: pending_state.frame_start_index,
            frame_end_index: pending_state.frame_end_index,
            frame_chunk_count: pending_state.frame_chunk_count,
            generated_at: pending_state.generated_at,
            first_received_at: 1000.0,
            retained_bytes: 128.0,
            chunks: vec![StoredChunkSummary {
                chunk_index: 0.0,
                payload: project_chunk_payload(&first_payload),
            }],
        };
        let second = run(request(Some(current), second_payload, None, 1001.0));
        match second {
            FrameAssemblyAction::Complete { chunk_indices, .. } => {
                assert_eq!(chunk_indices, vec![0.0, 1.0]);
            }
            other => panic!("expected complete, got {other:?}"),
        }
    }

    #[test]
    fn rejects_conflicting_duplicate_chunk_and_stale_revision() {
        let first_payload = payload(11, 0, 100, 102, "new");
        let frame_key = validate_frame_chunk_metadata(&first_payload)
            .unwrap()
            .frame_key;
        let state = FrameStateSummary {
            frame_key,
            revision: 11.0,
            frame_start_index: 100.0,
            frame_end_index: 104.0,
            frame_chunk_count: 2.0,
            generated_at: 1234.0,
            first_received_at: 1000.0,
            retained_bytes: 128.0,
            chunks: vec![StoredChunkSummary {
                chunk_index: 0.0,
                payload: project_chunk_payload(&first_payload),
            }],
        };
        let stale = run(request(
            Some(state.clone()),
            payload(10, 1, 102, 104, "new"),
            None,
            1001.0,
        ));
        assert!(matches!(
            stale,
            FrameAssemblyAction::Rejected { error: FrameAssemblyError::StaleFrame, state_policy: FrameStatePolicy::Keep, .. }
        ));

        let conflict = run(request(
            Some(state),
            payload(11, 0, 100, 102, "conflict"),
            Some(first_payload),
            1001.0,
        ));
        assert!(matches!(
            conflict,
            FrameAssemblyAction::Rejected { error: FrameAssemblyError::ConflictingDuplicateChunk, .. }
        ));
    }

    #[test]
    fn expires_pending_frame_after_max_age() {
        let current = FrameStateSummary {
            frame_key: "key".to_string(),
            revision: 11.0,
            frame_start_index: 100.0,
            frame_end_index: 104.0,
            frame_chunk_count: 2.0,
            generated_at: 1234.0,
            first_received_at: 1000.0,
            retained_bytes: 128.0,
            chunks: vec![],
        };
        let outcome = frame_expire_chips()
            .run(
                &crate::terminal_planner::DEFAULT_TERMINAL_COLD_POLICY,
                FrameExpireRequest {
                    current: Some(current),
                    received_at: 1000.0 + FRAME_MAX_AGE_MS + 1.0,
                },
            )
            .unwrap();
        assert!(matches!(
            outcome,
            FrameExpireOutcome::Rejected { error: FrameAssemblyError::FrameAssemblyExpired, .. }
        ));
    }

