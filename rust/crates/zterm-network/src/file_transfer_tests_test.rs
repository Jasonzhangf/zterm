
    use super::*;

    fn initial(state: &str) -> FileTransferMemory {
        FileTransferMemory {
            state: state.to_string(),
            transfer_id: "tx".to_string(),
            direction: "upload".to_string(),
            bytes_transferred: 0.0,
            total_bytes: 0.0,
            entered_state_at_ms: 0.0,
            error_message: None,
            last_transition_reason: None,
        }
    }

    #[test]
    fn enabled_ops_separate_resume_from_retry_and_block_terminals() {
        let paused = file_transfer_enabled_ops_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferEnabledOpsRequest {
                    memory: initial("PAUSED"),
                },
            )
            .unwrap();
        assert!(paused.operations.iter().any(|op| op.op == "resume" && op.enabled));
        assert!(paused.operations.iter().any(|op| op.op == "retry" && !op.enabled));
        let done = file_transfer_enabled_ops_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferEnabledOpsRequest {
                    memory: initial("DONE"),
                },
            )
            .unwrap();
        assert!(done.operations.iter().all(|op| !op.enabled));
    }

    #[test]
    fn transition_applies_progress_fail_and_refusal_without_mutation() {
        let mut memory = initial("TRANSFERRING");
        memory.total_bytes = 1024.0;
        let progress = file_transfer_transition_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferTransitionRequest {
                    memory: memory.clone(),
                    event: FileTransferEventInput {
                        event_type: "CHUNK_PROGRESS".to_string(),
                        total_bytes: None,
                        bytes_transferred: Some(5.6),
                        message: None,
                    },
                    ctx: FileTransferEvalContext { now_ms: 10.0 },
                },
            )
            .unwrap();
        assert_eq!(progress.next_memory.unwrap().bytes_transferred, 6.0);
        let failed = file_transfer_transition_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferTransitionRequest {
                    memory: memory.clone(),
                    event: FileTransferEventInput {
                        event_type: "FAIL".to_string(),
                        total_bytes: None,
                        bytes_transferred: None,
                        message: Some("timeout".to_string()),
                    },
                    ctx: FileTransferEvalContext { now_ms: 20.0 },
                },
            )
            .unwrap();
        assert_eq!(failed.next_memory.unwrap().error_message.as_deref(), Some("timeout"));
        let refused = file_transfer_transition_chips()
            .run(
                &DEFAULT_FILE_TRANSFER_COLD_POLICY,
                FileTransferTransitionRequest {
                    memory: initial("DONE"),
                    event: FileTransferEventInput {
                        event_type: "CANCEL".to_string(),
                        total_bytes: None,
                        bytes_transferred: None,
                        message: None,
                    },
                    ctx: FileTransferEvalContext { now_ms: 30.0 },
                },
            )
            .unwrap();
        assert!(!refused.ok);
        assert!(refused.next_memory.is_none());
    }

