
    use super::*;
    use crate::config::DaemonConfig;
    use crate::skeleton::public_v1_http::v1_router;
    use tokio::net::TcpListener;

    fn test_cfg(dir: &Path, device_id: &str, token: &str, port: u16) -> DaemonConfig {
        DaemonConfig {
            host: "127.0.0.1".to_string(),
            port,
            auth_token: token.to_string(),
            daemon_host_id: device_id.to_string(),
            device_id: device_id.to_string(),
            zterm_dir: dir.to_path_buf(),
            config_path: dir.join("config.json"),
            relay: None,
            storage: None,
        }
    }

    #[tokio::test]
    async fn capabilities_hub_clipboard_phrases_and_exec_work_end_to_end() {
        let tmp = std::env::temp_dir().join(format!("zterm-infra-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let hub_dir = tmp.join("hub");
        std::env::set_var("ZTERM_HUB_DIR", &hub_dir);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let rt = PublicV1Runtime::new(&test_cfg(&tmp, "dev-infra", "tok-infra", port), port);
        let app = v1_router(Arc::clone(&rt));
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{port}");

        // 1. Capabilities
        let caps: Value = client
            .get(format!("{base}/v1/capabilities"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(caps["ok"], true);
        assert!(caps["capabilities"]["fileHub"].is_array());

        // 2. Hub put -> list -> delete
        let put_res: Value = client
            .post(format!("{base}/v1/hub/items"))
            .bearer_auth("tok-infra")
            .json(&json!({
                "fileName": "hello.txt",
                "contentBase64": base64::engine::general_purpose::STANDARD.encode(b"hello-infra"),
                "message": "from test"
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(put_res["ok"], true);
        let item_id = put_res["item"]["itemId"].as_str().unwrap().to_string();

        let list_res: Value = client
            .get(format!("{base}/v1/hub/items"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(list_res["manifest"]["items"].as_array().unwrap().len(), 1);

        let del_res: Value = client
            .delete(format!("{base}/v1/hub/items/{item_id}"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(del_res["ok"], true);

        // 3. Clipboard share & filter
        let _ = client
            .post(format!("{base}/v1/clipboard/share"))
            .bearer_auth("tok-infra")
            .json(&json!({ "kind": "text", "text": "git status" }))
            .send()
            .await
            .unwrap();
        let _ = client
            .post(format!("{base}/v1/clipboard/share"))
            .bearer_auth("tok-infra")
            .json(&json!({ "kind": "image", "imagePngBase64": "iVBORw0KGgo=" }))
            .send()
            .await
            .unwrap();
        let text_only: Value = client
            .get(format!("{base}/v1/clipboard?scope=shared&filter=text-only"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(text_only["items"].as_array().unwrap().len(), 1);
        assert_eq!(text_only["items"][0]["kind"], "text");

        // 4. Quick phrases CRUD
        let saved: Value = client
            .post(format!("{base}/v1/phrases"))
            .bearer_auth("tok-infra")
            .json(&json!({ "title": "Git 状态", "content": "git status -sb" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let phrase_id = saved["phrase"]["phraseId"].as_str().unwrap().to_string();
        let phrases: Value = client
            .get(format!("{base}/v1/phrases"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(phrases["phrases"].as_array().unwrap().len(), 1);
        let _ = client
            .delete(format!("{base}/v1/phrases/{phrase_id}"))
            .bearer_auth("tok-infra")
            .send()
            .await
            .unwrap();

        // 5. Terminal exec
        let exec_res: Value = client
            .post(format!("{base}/v1/terminal/exec"))
            .bearer_auth("tok-infra")
            .json(&json!({ "command": "echo infra-ok" }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(exec_res["ok"], true);
        assert!(exec_res["stdout"].as_str().unwrap().contains("infra-ok"));

        server.abort();
        std::env::remove_var("ZTERM_HUB_DIR");
        let _ = fs::remove_dir_all(&tmp);
    }

