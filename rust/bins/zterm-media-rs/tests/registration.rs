use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct Instance(std::path::PathBuf, Option<Child>);
impl Drop for Instance {
    fn drop(&mut self) {
        if let Some(child) = self.1.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn startup_keeps_registered_cells_without_open_windows() {
    let root = std::env::temp_dir().join(format!("zterm-registration-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    let mut instance = Instance(root, None);
    let dir = instance.0.join(".zterm");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(
        dir.join("stage-slot-history.json"),
        br#"{"app:Editor":3,"app:Mail":1,"app:Old":0,"app:DevEco":0,"17:201":0}"#,
    )
    .unwrap();
    let addr = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    instance.1 = Some(
        Command::new(env!("CARGO_BIN_EXE_zterm-media-rs"))
            .env("HOME", &instance.0)
            .env("ZTERM_MEDIA_RS_PORT", addr.port().to_string())
            .arg("--allow-unauthenticated-dev")
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut socket = loop {
        if let Ok(socket) = TcpStream::connect(addr) {
            break socket;
        }
        let exited = instance.1.as_mut().unwrap().try_wait().unwrap();
        assert!(
            Instant::now() < deadline && exited.is_none(),
            "media service did not start (exit={exited:?})"
        );
        std::thread::sleep(Duration::from_millis(30));
    };
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    socket
        .write_all(b"GET /api/status HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .unwrap();
    let mut response = String::new();
    socket.read_to_string(&mut response).unwrap();
    let status: serde_json::Value =
        serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
    let stage = &status["desktopStage"];
    let mut slots: Vec<usize> = serde_json::from_value(stage["registeredSlots"].clone()).unwrap();
    slots.sort();
    assert_eq!(slots, [1, 3]);
    assert!(stage["apps"].as_array().unwrap().is_empty());
}
