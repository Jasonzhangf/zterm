
    use super::*;

    #[test]
    fn proof_acceptance_preserves_empty_prefix_semantics() {
        let cold = &DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY;
        let exact = file_transfer_resume_accept_proof_chips()
            .run(cold, AcceptDownloadProofRequest { proof: Some("abc".into()), prefix_sha256: "abc".into(), proof_echoed: None })
            .unwrap();
        assert_eq!(exact, AcceptDownloadProofOutcome { accepted: true, proof_echoed: Some(true) });
        let empty = file_transfer_resume_accept_proof_chips()
            .run(cold, AcceptDownloadProofRequest { proof: None, prefix_sha256: EMPTY_PREFIX_SHA256.into(), proof_echoed: None })
            .unwrap();
        assert_eq!(empty, AcceptDownloadProofOutcome { accepted: true, proof_echoed: Some(false) });
        let mismatch = file_transfer_resume_accept_proof_chips()
            .run(cold, AcceptDownloadProofRequest { proof: Some("abc".into()), prefix_sha256: "def".into(), proof_echoed: Some(false) })
            .unwrap();
        assert!(!mismatch.accepted);
    }

    #[test]
    fn chunk_gate_and_completion_validation() {
        let cold = &DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY;
        let bad_idx = file_transfer_resume_download_chunk_gate_chips()
            .run(cold, DownloadChunkGateRequest { chunk_index: Some(-1.0), total_chunks: Some(2.0), known_total_chunks: None, existing_data: None, incoming_data: Some("YQ==".into()), decoded_length: Some(1.0), received_bytes: Some(0.0), total_bytes: Some(10.0) })
            .unwrap();
        assert_eq!(bad_idx.action, "reject");
        assert_eq!(bad_idx.message.as_deref(), Some("下载分块序号或总数无效。"));
        let duplicate = file_transfer_resume_download_chunk_gate_chips()
            .run(cold, DownloadChunkGateRequest { chunk_index: Some(0.0), total_chunks: Some(2.0), known_total_chunks: Some(2.0), existing_data: Some("YQ==".into()), incoming_data: Some("YQ==".into()), decoded_length: Some(1.0), received_bytes: Some(1.0), total_bytes: Some(10.0) })
            .unwrap();
        assert_eq!(duplicate.action, "ignore");
        let accept = file_transfer_resume_download_chunk_gate_chips()
            .run(cold, DownloadChunkGateRequest { chunk_index: Some(0.0), total_chunks: Some(2.0), known_total_chunks: Some(2.0), existing_data: None, incoming_data: Some("YQ==".into()), decoded_length: Some(1.0), received_bytes: Some(0.0), total_bytes: Some(10.0) })
            .unwrap();
        assert_eq!(accept.action, "accept");
        let complete = file_transfer_resume_validate_complete_chips()
            .run(cold, ValidateDownloadCompleteRequest { total_bytes: Some(10.0), expected_total_bytes: Some(10.0), received_bytes: Some(10.0), completed_chunks: Some(2.0), total_chunks: Some(2.0) })
            .unwrap();
        assert!(complete.valid);
    }

    #[test]
    fn resume_event_progress_and_parent_directory() {
        let cold = &DEFAULT_FILE_TRANSFER_RESUME_COLD_POLICY;
        assert_eq!(file_transfer_resume_select_resume_event_chips().run(cold, SelectResumeEventRequest { state: "PAUSED".into() }).unwrap().event.as_deref(), Some("RESUME"));
        assert_eq!(file_transfer_resume_select_resume_event_chips().run(cold, SelectResumeEventRequest { state: "ERROR".into() }).unwrap().event.as_deref(), Some("RETRY"));
        assert_eq!(file_transfer_resume_select_resume_event_chips().run(cold, SelectResumeEventRequest { state: "TRANSFERRING".into() }).unwrap().event, None);
        assert_eq!(file_transfer_resume_compute_percent_chips().run(cold, ComputeTransferPercentRequest { status: "transferring".into(), completed_chunks: 3.0, total_chunks: 4.0 }).unwrap().percent, 75.0);
        assert_eq!(file_transfer_resume_compute_percent_chips().run(cold, ComputeTransferPercentRequest { status: "done".into(), completed_chunks: 1.0, total_chunks: 4.0 }).unwrap().percent, 100.0);
        assert_eq!(file_transfer_resume_resolve_parent_directory_chips().run(cold, ResolveParentDirectoryRequest { dir_path: "/Users/fanzhang/Downloads".into() }).unwrap().path.as_deref(), Some("/Users/fanzhang"));
        assert_eq!(file_transfer_resume_resolve_parent_directory_chips().run(cold, ResolveParentDirectoryRequest { dir_path: "/Users".into() }).unwrap().path.as_deref(), Some("/"));
        assert_eq!(file_transfer_resume_resolve_parent_directory_chips().run(cold, ResolveParentDirectoryRequest { dir_path: "/".into() }).unwrap().path, None);
    }

