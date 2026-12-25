
    use super::*;

    #[test]
    fn ontology_catalog_and_compiled_chip_graphs_bind_and_inspect_cleanly() {
        let inspected = dagpipe_inspect_json().expect("dagpipe inspect");
        assert_eq!(inspected["commands"].as_array().unwrap().len(), 4);
        assert_eq!(inspected["objects"].as_array().unwrap().len(), 17);
        assert_eq!(inspected["relations"].as_array().unwrap().len(), 16);
        assert_eq!(inspected["permissions"].as_array().unwrap().len(), 3);
        assert_eq!(inspected["protocols"].as_array().unwrap().len(), 14);
        assert_eq!(inspected["graphs"].as_array().unwrap().len(), 15);
        assert!(inspected["execution"]["daemon.cli.dispatch"].is_array());
        assert!(inspected["execution"]["daemon.transfer.paste_image"].is_array());
        assert!(inspected["execution"]["daemon.transfer.commit_upload"].is_array());
        assert!(inspected["execution"]["daemon.delivery.enqueue"].is_array());
        assert!(inspected["execution"]["daemon.delivery.receipt"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.app_lease"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.file_hub_publish"].is_array());
        assert!(inspected["execution"]["daemon.unlock.evaluate_request"].is_array());
        assert!(inspected["execution"]["daemon.protocol.route_frame"].is_array());
        assert!(inspected["execution"]["daemon.protocol.adaptive_width_plan"].is_array());
        assert!(inspected["execution"]["daemon.ws.auth_and_route"].is_array());
        assert!(inspected["execution"]["daemon.ws.dispatch_inbound"].is_array());
        assert!(inspected["execution"]["daemon.transfer.ws_dispatch"].is_array());
        assert!(inspected["execution"]["daemon.transfer.download_admission"].is_array());
        assert!(inspected["execution"]["daemon.public_v1.peer_deliver"].is_array());

        let fh = config::ontology::file_hub_chip().expect("file hub chip");
        assert_eq!(
            fh.ownership
                .keys(&json!({ "daemonHostId": "h1", "itemId": "hub-1" })),
            Ok(("h1", "hub-1"))
        );

        let deliv = config::ontology::delivery_chip().expect("delivery chip");
        assert_eq!(
            deliv
                .ownership
                .keys(&json!({ "daemonHostId": "h1", "attachmentId": "att-1" })),
            Ok(("h1", "att-1"))
        );
        let xfer = config::ontology::transfer_chip().expect("transfer chip");
        assert_eq!(
            xfer.ownership
                .keys(&json!({ "daemonHostId": "h1", "requestId": "req-1" })),
            Ok(("h1", "req-1"))
        );
    }

