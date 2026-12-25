
    use super::*;

    #[test]
    fn ws_transfer_decision_tables_and_circuits_cover_every_row() {
        assert_eq!(ws_dispatch_inspection().graph.id, "daemon.transfer.ws_dispatch");
        assert_eq!(download_admission_inspection().graph.id, "daemon.transfer.download_admission");

        for row in WS_TRANSFER_ROUTE_RULES {
            let plan = ws_transfer_dispatch_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    WsTransferDispatchInput {
                        wire_type: row.wire_type,
                        target_dir: "zterm-paste-staging",
                        paste_target_kind: Some("downloads-reveal"),
                    },
                )
                .unwrap();
            assert_eq!(plan.op, row.op);
            assert_eq!(plan.bulk_reply, row.bulk_reply);
        }
        assert_eq!(resolve_upload_finalize_mode("zterm-paste-staging"), "paste-image");
        assert_eq!(resolve_upload_finalize_mode("/tmp/uploads"), "upload-file");
        assert_eq!(resolve_attach_dest_mode(&DEFAULT_WS_TRANSFER_POLICY, Some("downloads-reveal")), "downloads-reveal");
        assert_eq!(resolve_attach_dest_mode(&DEFAULT_WS_TRANSFER_POLICY, Some("other")), "attach-file");
        assert_eq!(resolve_attach_dest_mode(&DEFAULT_WS_TRANSFER_POLICY, None), "attach-file");

        for row in WS_UPLOAD_RESUME_RULES {
            assert_eq!(resolve_upload_start_action(row.resume_or_part_exists, row.has_resumed_chunks), row.action);
        }
        for row in DIR_ENTRY_KIND_RULES {
            assert_eq!(
                classify_dir_entry_kind(row.is_symlink.unwrap_or(false), row.is_dir.unwrap_or(false)),
                row.kind
            );
        }

        let valid_hex = "0123456789abcdef".repeat(4);
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: None, start_chunk: 5, total_chunks: 10, expected_total: None, total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::DirectSeek
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some(&valid_hex), start_chunk: 11, total_chunks: 10, expected_total: Some(100), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::RejectInvalidIndex
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some("bad"), start_chunk: 1, total_chunks: 10, expected_total: Some(100), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::RejectInvalidProof
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some(&valid_hex), start_chunk: 1, total_chunks: 10, expected_total: Some(99), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::RejectFileChanged
        );
        assert_eq!(
            download_admission_pipeline()
                .run(
                    &DEFAULT_WS_TRANSFER_POLICY,
                    DownloadAdmissionInput { proof_str: Some(&valid_hex), start_chunk: 1, total_chunks: 10, expected_total: Some(100), total_bytes: 100 }
                )
                .unwrap()
                .action,
            DownloadProofAction::VerifyPrefixHash
        );
        assert!(!is_safe_path_segment("", false));
        assert!(!is_safe_path_segment("a/b", false));
        assert!(!is_safe_path_segment("..", false));
        assert!(is_safe_path_segment("a..b", false));
        assert!(!is_safe_path_segment("a..b", true));
        assert!(is_safe_path_segment("ok.apk", true));
    }

