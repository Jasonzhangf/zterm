use crate::operators::delivery::DeliveryManager;
use crate::operators::media_bridge::{is_media_message, is_target_lane_media_reply, MediaBridge};
use crate::skeleton::protocol::{MuxConnectionState, OutboundFrame};
use crate::skeleton::relay::RelaySignalPayload;
use crate::operators::pty::PtyManager;
use crate::operators::remote_window_catalog::RemoteWindowCatalog;
use crate::operators::transfer::TransferManager;
use anyhow::Result;
use bytes::{Bytes, BytesMut};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use str0m::change::SdpOffer;
use str0m::channel::ChannelId;
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, Input, Output, Rtc};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

pub enum PeerSignalCmd {
    Signal(Value),
    Close,
}

pub struct WebRtcPeerManager {
    peers: HashMap<String, (mpsc::Sender<PeerSignalCmd>, Instant)>,
    daemon_host_id: String,
    relay_stun_host: Option<String>,
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
    signal_out_tx: mpsc::Sender<(String, RelaySignalPayload)>,
}

impl WebRtcPeerManager {
    pub fn new(
        daemon_host_id: String,
        relay_stun_host: Option<String>,
        pty: Arc<PtyManager>,
        media: Arc<MediaBridge>,
        catalog: Arc<RemoteWindowCatalog>,
        transfer: Arc<TransferManager>,
        delivery: Arc<DeliveryManager>,
        signal_out_tx: mpsc::Sender<(String, RelaySignalPayload)>,
    ) -> Self {
        Self {
            peers: HashMap::new(),
            daemon_host_id,
            relay_stun_host,
            pty,
            media,
            catalog,
            transfer,
            delivery,
            signal_out_tx,
        }
    }

    pub async fn handle_signal(&mut self, peer_id: &str, msg: Value) {
        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if msg_type == "rtc-close" {
            self.force_close_peer(peer_id).await;
            return;
        }
        if msg_type == "rtc-init" {
            self.force_close_peer(peer_id).await;
            let tx = self.spawn_peer(peer_id.to_string());
            let _ = tx.send(PeerSignalCmd::Signal(msg)).await;
            return;
        }
        let tx = match self.peers.get(peer_id) {
            Some((existing, _)) if !existing.is_closed() => existing.clone(),
            _ => {
                self.peers.remove(peer_id);
                self.spawn_peer(peer_id.to_string())
            }
        };
        if tx.send(PeerSignalCmd::Signal(msg)).await.is_err() {
            self.peers.remove(peer_id);
        }
    }

    pub async fn close_peer(&mut self, peer_id: &str) {
        // Guard against stale relay-peer-close arriving from a previous rtc-direct
        // signaling socket that closed moments after rtc-relay opened with the same peer_id.
        if let Some((_, created_at)) = self.peers.get(peer_id) {
            if created_at.elapsed() < Duration::from_millis(1500) {
                eprintln!("[webrtc {peer_id}] ignoring stale relay-peer-close ({}ms after spawn)", created_at.elapsed().as_millis());
                return;
            }
        }
        self.force_close_peer(peer_id).await;
    }

    async fn force_close_peer(&mut self, peer_id: &str) {
        if let Some((tx, _)) = self.peers.remove(peer_id) {
            let _ = tx.send(PeerSignalCmd::Close).await;
        }
    }

    fn spawn_peer(&mut self, peer_id: String) -> mpsc::Sender<PeerSignalCmd> {
        let (tx, rx) = mpsc::channel(64);
        self.peers.insert(peer_id.clone(), (tx.clone(), Instant::now()));
        let daemon_host_id = self.daemon_host_id.clone();
        let relay_stun_host = self.relay_stun_host.clone();
        let pty = Arc::clone(&self.pty);
        let media = Arc::clone(&self.media);
        let catalog = Arc::clone(&self.catalog);
        let transfer = Arc::clone(&self.transfer);
        let delivery = Arc::clone(&self.delivery);
        let signal_out_tx = self.signal_out_tx.clone();
        tokio::spawn(async move {
            if let Err(err) =
                run_peer_loop(peer_id.clone(), daemon_host_id, relay_stun_host, pty, media, catalog, transfer, delivery, rx, signal_out_tx.clone()).await
            {
                let _ = signal_out_tx
                    .send((
                        peer_id,
                        RelaySignalPayload::Value(json!({ "type": "rtc-error", "payload": { "message": err.to_string() } })),
                    ))
                    .await;
            }
        });
        tx
    }
}

impl Drop for WebRtcPeerManager {
    fn drop(&mut self) {
        for (_, (tx, _)) in self.peers.drain() {
            let _ = tx.try_send(PeerSignalCmd::Close);
        }
    }
}

struct AbortTasksOnDrop(Vec<tokio::task::JoinHandle<()>>);

impl Drop for AbortTasksOnDrop {
    fn drop(&mut self) {
        for handle in self.0.drain(..) {
            handle.abort();
        }
    }
}

fn discover_local_ipv4s() -> Vec<IpAddr> {
    let mut addrs = Vec::new();
    if let Ok(output) = std::process::Command::new("ip")
        .args(["-4", "-o", "addr", "show"])
        .output()
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            for token in line.split_whitespace() {
                if let Some((ip_part, _prefix)) = token.split_once('/') {
                    if let Ok(ip) = ip_part.parse::<Ipv4Addr>() {
                        if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() {
                            let addr = IpAddr::V4(ip);
                            if !addrs.contains(&addr) {
                                addrs.push(addr);
                            }
                        }
                    }
                }
            }
        }
    }
    for ip in crate::operators::net_probe::detect_local_ips() {
        if !ip.is_loopback() && !ip.is_unspecified() && !addrs.contains(&ip) {
            addrs.push(ip);
        }
    }
    if addrs.is_empty() {
        addrs.push(IpAddr::V4(Ipv4Addr::LOCALHOST));
    }
    addrs
}

fn parse_stun_xor_mapped_ipv4(packet: &[u8], txn_id: &[u8; 12]) -> Option<SocketAddr> {
    if packet.len() < 20 {
        return None;
    }
    // STUN Binding Success Response (0x0101) + Magic Cookie (0x2112A442)
    if packet[0] != 0x01 || packet[1] != 0x01 {
        return None;
    }
    if packet[4..8] != [0x21, 0x12, 0xA4, 0x42] || &packet[8..20] != txn_id {
        return None;
    }
    let msg_len = u16::from_be_bytes([packet[2], packet[3]]) as usize;
    let end = (20 + msg_len).min(packet.len());
    let mut pos = 20;
    while pos + 4 <= end {
        let attr_type = u16::from_be_bytes([packet[pos], packet[pos + 1]]);
        let attr_len = u16::from_be_bytes([packet[pos + 2], packet[pos + 3]]) as usize;
        pos += 4;
        if pos + attr_len > end {
            break;
        }
        // XOR-MAPPED-ADDRESS (0x0020), IPv4 family (0x01)
        if attr_type == 0x0020 && attr_len >= 8 && packet[pos + 1] == 0x01 {
            let port = u16::from_be_bytes([packet[pos + 2], packet[pos + 3]]) ^ 0x2112;
            let ip = Ipv4Addr::new(
                packet[pos + 4] ^ 0x21,
                packet[pos + 5] ^ 0x12,
                packet[pos + 6] ^ 0xA4,
                packet[pos + 7] ^ 0x42,
            );
            return Some(SocketAddr::new(IpAddr::V4(ip), port));
        }
        // MAPPED-ADDRESS (0x0001), IPv4 family (0x01)
        if attr_type == 0x0001 && attr_len >= 8 && packet[pos + 1] == 0x01 {
            let port = u16::from_be_bytes([packet[pos + 2], packet[pos + 3]]);
            let ip = Ipv4Addr::new(packet[pos + 4], packet[pos + 5], packet[pos + 6], packet[pos + 7]);
            return Some(SocketAddr::new(IpAddr::V4(ip), port));
        }
        pos += (attr_len + 3) & !3;
    }
    None
}

async fn probe_stun_srflx(sock: &UdpSocket, host: &str, idx: u8) -> Option<SocketAddr> {
    let mut txn_id: [u8; 12] = rand_txn_id();
    txn_id[0] = txn_id[0].wrapping_add(idx);
    let mut req = [0u8; 20];
    req[0] = 0x00;
    req[1] = 0x01; // Binding Request
    req[4..8].copy_from_slice(&[0x21, 0x12, 0xA4, 0x42]);
    req[8..20].copy_from_slice(&txn_id);

    if let Ok(mut addrs) = tokio::net::lookup_host(host).await {
        if let Some(target) = addrs.find(|a| a.is_ipv4()) {
            let _ = sock.send_to(&req, target).await;
            let mut buf = [0u8; 512];
            if let Ok(Ok((n, _))) =
                tokio::time::timeout(Duration::from_millis(450), sock.recv_from(&mut buf)).await
            {
                return parse_stun_xor_mapped_ipv4(&buf[..n], &txn_id);
            }
        }
    }
    None
}

async fn gather_stun_srflx_addrs(
    sock: &UdpSocket,
    relay_stun_host: Option<&str>,
) -> Vec<SocketAddr> {
    let mut mapped_addrs: Vec<SocketAddr> = Vec::new();
    if let Some(h) = relay_stun_host.filter(|s| !s.trim().is_empty()) {
        if let Some(mapped) = probe_stun_srflx(sock, h, 0).await {
            mapped_addrs.push(mapped);
        }
    }
    for (i, host) in ["stun.chat.bilibili.com:3478", "stun.hitv.com:3478"].iter().enumerate() {
        if let Some(mapped) = probe_stun_srflx(sock, host, (i + 1) as u8).await {
            if !mapped_addrs.contains(&mapped) {
                mapped_addrs.push(mapped);
            }
            break;
        }
    }
    mapped_addrs
}

fn rand_txn_id() -> [u8; 12] {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut id = [0u8; 12];
    id[..8].copy_from_slice(&nanos.to_le_bytes()[..8]);
    id[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    id
}

async fn run_peer_loop(
    peer_id: String,
    daemon_host_id: String,
    relay_stun_host: Option<String>,
    pty: Arc<PtyManager>,
    media: Arc<MediaBridge>,
    catalog: Arc<RemoteWindowCatalog>,
    transfer: Arc<TransferManager>,
    delivery: Arc<DeliveryManager>,
    mut cmd_rx: mpsc::Receiver<PeerSignalCmd>,
    signal_out_tx: mpsc::Sender<(String, RelaySignalPayload)>,
) -> Result<()> {
    let local_ips = discover_local_ipv4s();
    let mut sockets = Vec::new();
    let mut rtc = Rtc::new(Instant::now());

    for ip in &local_ips {
        if let Ok(sock) = UdpSocket::bind(SocketAddr::new(*ip, 0)).await {
            if let Ok(local_addr) = sock.local_addr() {
                if let Ok(cand) = Candidate::host(local_addr, Protocol::Udp) {
                    rtc.add_local_candidate(cand);
                    sockets.push((local_addr, Arc::new(sock)));
                }
            }
        }
    }
    let mut srflx_addrs: Vec<SocketAddr> = Vec::new();
    // Bind one wildcard UDP socket for STUN srflx discovery and outbound TURN/NAT traffic.
    if let Ok(wan_sock) = UdpSocket::bind("0.0.0.0:0").await {
        if let Ok(wan_local) = wan_sock.local_addr() {
            let base_ip = local_ips
                .iter()
                .find(|ip| {
                    if let IpAddr::V4(v4) = ip {
                        let o = v4.octets();
                        !(o[0] == 100 && o[1] >= 64 && o[1] <= 127)
                    } else {
                        false
                    }
                })
                .copied()
                .unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED));
            let base_addr = SocketAddr::new(base_ip, wan_local.port());
            srflx_addrs = gather_stun_srflx_addrs(&wan_sock, relay_stun_host.as_deref()).await;
            for srflx_addr in &srflx_addrs {
                if let Ok(cand) = Candidate::server_reflexive(*srflx_addr, base_addr, Protocol::Udp) {
                    rtc.add_local_candidate(cand);
                }
            }
            sockets.push((base_addr, Arc::new(wan_sock)));
        }
    }
    if sockets.is_empty() {
        let sock = UdpSocket::bind("0.0.0.0:0").await?;
        let local_addr = sock.local_addr()?;
        if let Ok(cand) = Candidate::host(local_addr, Protocol::Udp) {
            rtc.add_local_candidate(cand);
        }
        sockets.push((local_addr, Arc::new(sock)));
    }

    let (pkt_tx, mut pkt_rx) = mpsc::channel::<(SocketAddr, SocketAddr, Bytes)>(256);
    let mut recv_tasks = Vec::with_capacity(sockets.len());
    for (local_addr, sock) in &sockets {
        recv_tasks.push(spawn_udp_recv_task(
            *local_addr,
            Arc::clone(sock),
            pkt_tx.clone(),
        ));
    }
    let _recv_tasks_guard = AbortTasksOnDrop(recv_tasks);

    let mut mux = MuxConnectionState::new(daemon_host_id, Arc::clone(&pty));
    let mut pty_rx = pty.subscribe();
    let (media_tx, mut media_rx) = mpsc::channel::<Value>(128);
    let (transfer_tx, mut transfer_rx) = mpsc::channel::<OutboundFrame>(256);
    let mut delivery_push_rx = delivery.subscribe_push();
    let mut media_channel_id: Option<String> = None;
    let mut catalogs = crate::operators::remote_window_catalog::CatalogRequests::default();
    let mut last_channel_id: Option<String> = None;
    let mut client_device_id: Option<String> = None;
    let mut control_cid: Option<ChannelId> = None;
    let mut bulk_cid: Option<ChannelId> = None;

    loop {
        let timeout = match rtc.poll_output() {
            Ok(Output::Timeout(t)) => t,
            Ok(Output::Transmit(transmit)) => {
                if let Some((_, sock)) = sockets
                    .iter()
                    .find(|(addr, _)| *addr == transmit.source)
                    .or_else(|| sockets.first())
                {
                    let _ = sock.send_to(&transmit.contents, transmit.destination).await;
                }
                continue;
            }
            Ok(Output::Event(event)) => {
                match event {
                    Event::ChannelOpen(cid, label) => {
                        eprintln!("[webrtc {peer_id}] channel open: {label}");
                        if label == "zterm-bulk" {
                            bulk_cid = Some(cid);
                        } else if label == "zterm" {
                            control_cid = Some(cid);
                        }
                    }
                    Event::ChannelData(data) => {
                        if let Ok(text) = std::str::from_utf8(&data.data) {
                            let mut handled_by_media = false;
                            let parsed_opt = serde_json::from_str::<Value>(text).ok();
                            if let Some(ref parsed) = parsed_opt {
                                let outer_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                if outer_type == "mux-channel-message" || outer_type == "mux-target-message" {
                                    let ch_id = parsed
                                        .get("payload")
                                        .and_then(|p| p.get("channelId"))
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string());
                                    if let Some(inner) = parsed.get("payload").and_then(|p| p.get("message")) {
                                        let inner_type = inner.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                        if inner_type == "remote-window-targets-request" {
                                            let req_id = inner
                                                .get("payload")
                                                .and_then(|p| p.get("requestId"))
                                                .and_then(|v| v.as_str())
                                                .unwrap_or("")
                                                .to_string();
                                            if let Err(wrapped) = catalogs.submit(&mux, &catalog, &req_id, ch_id.clone()) {
                                                send_mux_frames(&mut rtc, control_cid, bulk_cid, vec![OutboundFrame::new(false, wrapped.to_string())]);
                                            }
                                            handled_by_media = true;
                                        } else if DeliveryManager::is_delivery_message(inner_type) {
                                            let inner_payload = inner.get("payload").cloned().unwrap_or(Value::Null);
                                            let replies = delivery.handle_ws_delivery_message(
                                                inner_type,
                                                &inner_payload,
                                                &mut client_device_id,
                                            );
                                            send_mux_frames(&mut rtc, control_cid, bulk_cid, replies);
                                            handled_by_media = true;
                                        } else if TransferManager::is_transfer_message(inner_type) {
                                            if ch_id.is_some() {
                                                last_channel_id = ch_id.clone();
                                            }
                                            let sess_name = ch_id
                                                .as_deref()
                                                .and_then(|cid| mux.channels.get(cid))
                                                .map(|att| att.session_name.as_str());
                                            let inner_payload = inner.get("payload").cloned().unwrap_or(Value::Null);
                                            let replies = transfer.handle_ws_transfer_message(
                                                &mux.transport_id,
                                                ch_id.as_deref(),
                                                sess_name,
                                                inner_type,
                                                &inner_payload,
                                                &pty,
                                                &media,
                                                &transfer_tx,
                                            );
                                            send_mux_frames(&mut rtc, control_cid, bulk_cid, replies);
                                            handled_by_media = true;
                                        } else if is_media_message(inner_type) {
                                            media_channel_id = ch_id.clone();
                                            handled_by_media = media.forward(&mux.transport_id, inner, media_tx.clone());
                                        }
                                    }
                                }
                            }
                            if !handled_by_media {
                                if let Some(ref parsed) = parsed_opt {
                                    let replies = mux.handle_value(parsed);
                                    send_mux_frames(&mut rtc, control_cid, bulk_cid, replies);
                                }
                            }
                        } else if !data.data.is_empty() {
                            let replies = transfer.handle_ws_binary_chunk(
                                &mux.transport_id,
                                last_channel_id.as_deref(),
                                &data.data,
                                &pty,
                                &media,
                                &transfer_tx,
                            );
                            send_mux_frames(&mut rtc, control_cid, bulk_cid, replies);
                        }
                    }
                    Event::IceConnectionStateChange(state) => {
                        eprintln!("[webrtc {peer_id}] ice state: {state:?}");
                        if format!("{state:?}") == "Disconnected" {
                            break;
                        }
                    }
                    _ => {}
                }
                continue;
            }
            Err(_) => break,
        };

        let now = Instant::now();
        let sleep_dur = timeout
            .saturating_duration_since(now)
            .min(Duration::from_millis(250));

        tokio::select! {
            wrapped = catalogs.reply() => {
                send_mux_frames(&mut rtc, control_cid, bulk_cid, vec![OutboundFrame::new(false, wrapped.to_string())]);
            }
            _ = tokio::time::sleep(sleep_dur) => {
                let _ = rtc.handle_input(Input::Timeout(Instant::now()));
            }
            Ok(_) = delivery_push_rx.recv() => {
                if let Some(ref dev_id) = client_device_id {
                    if let Some(frame) = delivery.build_pending_frame_for_device(dev_id) {
                        send_mux_frames(&mut rtc, control_cid, bulk_cid, vec![frame]);
                    }
                }
            }
            Some(transfer_frame) = transfer_rx.recv() => {
                send_mux_frames(&mut rtc, control_cid, bulk_cid, vec![transfer_frame]);
            }
            Some(media_reply) = media_rx.recv() => {
                let reply_type = media_reply.get("type").and_then(|v| v.as_str()).unwrap_or("");
                let wrapped = if !is_target_lane_media_reply(reply_type) {
                    if let Some(ref cid) = media_channel_id {
                        json!({
                            "type": "mux-channel-message",
                            "payload": { "channelId": cid, "message": media_reply }
                        })
                    } else {
                        json!({
                            "type": "mux-target-message",
                            "payload": { "message": media_reply }
                        })
                    }
                } else {
                    json!({
                        "type": "mux-target-message",
                        "payload": { "message": media_reply }
                    })
                };
                send_mux_frames(&mut rtc, control_cid, bulk_cid, vec![OutboundFrame::new(false, wrapped.to_string())]);
            }
            Some((destination, source, packet)) = pkt_rx.recv() => {
                if let Ok(contents) = packet.as_ref().try_into() {
                    let _ = rtc.handle_input(Input::Receive(
                        Instant::now(),
                        Receive {
                            proto: Protocol::Udp,
                            source,
                            destination,
                            contents,
                        },
                    ));
                }
            }
            evt = pty_rx.recv() => {
                if let Ok(update) = evt {
                    if control_cid.is_some() {
                        let frames = mux.build_updates_for_session(&update.session_name);
                        send_mux_frames(&mut rtc, control_cid, bulk_cid, frames);
                    }
                }
            }
            cmd = cmd_rx.recv() => {
                match cmd {
                    Some(PeerSignalCmd::Close) | None => break,
                    Some(PeerSignalCmd::Signal(msg)) => {
                        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                        match msg_type {
                            "rtc-offer" => {
                                eprintln!("[webrtc {peer_id}] received rtc-offer (local_ips={local_ips:?}, srflx={srflx_addrs:?})");
                                if let Some(sdp) = payload.get("sdp").and_then(|v| v.as_str()) {
                                    match SdpOffer::from_sdp_string(sdp) {
                                        Ok(offer) => match rtc.sdp_api().accept_offer(offer) {
                                            Ok(answer) => {
                                                let _ = signal_out_tx.send((
                                                    peer_id.clone(),
                                                    RelaySignalPayload::Value(json!({
                                                        "type": "rtc-answer",
                                                        "payload": {
                                                            "type": "answer",
                                                            "sdp": answer.to_sdp_string()
                                                        }
                                                    })),
                                                )).await;
                                            }
                                            Err(e) => {
                                                let _ = signal_out_tx.send((
                                                    peer_id.clone(),
                                                    RelaySignalPayload::Value(json!({ "type": "rtc-error", "payload": { "message": e.to_string() } })),
                                                )).await;
                                            }
                                        },
                                        Err(e) => {
                                            let _ = signal_out_tx.send((
                                                peer_id.clone(),
                                                RelaySignalPayload::Value(json!({ "type": "rtc-error", "payload": { "message": e.to_string() } })),
                                            )).await;
                                        }
                                    }
                                }
                            }
                            "rtc-candidate" => {
                                if let Some(cand_str) = payload.get("candidate").and_then(|v| v.as_str()) {
                                    if !cand_str.trim().is_empty() {
                                        let normalized = cand_str.strip_prefix("a=").unwrap_or(cand_str);
                                        match Candidate::from_sdp_string(normalized) {
                                            Ok(cand) => {
                                                eprintln!("[webrtc {peer_id}] added remote candidate: {normalized}");
                                                rtc.add_remote_candidate(cand);
                                            }
                                            Err(e) => {
                                                eprintln!("[webrtc {peer_id}] bad remote candidate '{cand_str}': {e}");
                                            }
                                        }
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    media.close_transport(&mux.transport_id);
    Ok(())
}

const UDP_RECV_BUF_CAPACITY: usize = 65536;

fn spawn_udp_recv_task(
    local_addr: SocketAddr,
    sock: Arc<UdpSocket>,
    pkt_tx: mpsc::Sender<(SocketAddr, SocketAddr, Bytes)>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut buf = BytesMut::with_capacity(UDP_RECV_BUF_CAPACITY);
        loop {
            if buf.capacity() < UDP_RECV_BUF_CAPACITY {
                buf.reserve(UDP_RECV_BUF_CAPACITY);
            }
            match sock.recv_buf_from(&mut buf).await {
                Ok((_, source)) => {
                    let pkt = buf.split().freeze();
                    if pkt_tx.send((local_addr, source, pkt)).await.is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    })
}

fn send_mux_frames(
    rtc: &mut Rtc,
    control_cid: Option<ChannelId>,
    bulk_cid: Option<ChannelId>,
    frames: Vec<OutboundFrame>,
) {
    for frame in frames {
        let target_cid = if frame.bulk {
            bulk_cid.or(control_cid)
        } else {
            control_cid
        };
        if let Some(cid) = target_cid {
            if let Some(mut ch) = rtc.channel(cid) {
                let _ = ch.write(false, frame.text.as_bytes());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_stun_xor_mapped_ipv4_response() {
        let txn_id = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        // XOR port 45678 ^ 0x2112, IP 38.76.197.22 ^ [0x21, 0x12, 0xA4, 0x42]
        let xport = (45678u16 ^ 0x2112).to_be_bytes();
        let xip = [38 ^ 0x21, 76 ^ 0x12, 197 ^ 0xA4, 22 ^ 0x42];
        let mut pkt = vec![
            0x01, 0x01, 0x00, 12, // Binding Success Response, len 12
            0x21, 0x12, 0xA4, 0x42, // Magic Cookie
        ];
        pkt.extend_from_slice(&txn_id);
        pkt.extend_from_slice(&[0x00, 0x20, 0x00, 0x08, 0x00, 0x01]); // XOR-MAPPED-ADDRESS, len 8, IPv4
        pkt.extend_from_slice(&xport);
        pkt.extend_from_slice(&xip);

        assert_eq!(
            parse_stun_xor_mapped_ipv4(&pkt, &txn_id),
            Some(SocketAddr::new(IpAddr::V4(Ipv4Addr::new(38, 76, 197, 22)), 45678))
        );
    }

    #[test]
    fn rejects_mismatched_stun_txn_id() {
        let txn_id = [1u8; 12];
        let mut pkt = vec![0x01, 0x01, 0x00, 0x00, 0x21, 0x12, 0xA4, 0x42];
        pkt.extend_from_slice(&[2u8; 12]);
        assert_eq!(parse_stun_xor_mapped_ipv4(&pkt, &txn_id), None);
    }

    #[test]
    fn parses_wrtc_relay_candidate() {
        let s = "candidate:1255221804 1 udp 41885439 159.75.134.56 49219 typ relay raddr 0.0.0.0 rport 0 generation 0 ufrag JrUT network-id 1 network-cost 50";
        let res = Candidate::from_sdp_string(s);
        println!("PARSED: {res:?}");
        assert!(res.is_ok(), "failed: {res:?}");
    }

    #[tokio::test]
    async fn abort_tasks_on_drop_releases_udp_socket_without_packets() {
        let sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.expect("bind udp"));
        let weak = Arc::downgrade(&sock);
        {
            let task_sock = Arc::clone(&sock);
            let handle = tokio::spawn(async move {
                let mut buf = [0u8; 64];
                let _ = task_sock.recv_from(&mut buf).await;
            });
            let _guard = AbortTasksOnDrop(vec![handle]);
            tokio::task::yield_now().await;
        }
        drop(sock);
        for _ in 0..20 {
            if weak.strong_count() == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(weak.strong_count(), 0, "UDP recv task must release socket on drop");
    }

    #[tokio::test]
    async fn udp_recv_task_forwards_bytes_packets_over_loopback() {
        let recv_sock = Arc::new(UdpSocket::bind("127.0.0.1:0").await.expect("bind recv"));
        let local_addr = recv_sock.local_addr().expect("recv local addr");
        let send_sock = UdpSocket::bind("127.0.0.1:0").await.expect("bind send");
        let sender_addr = send_sock.local_addr().expect("send local addr");

        let (pkt_tx, mut pkt_rx) = mpsc::channel::<(SocketAddr, SocketAddr, Bytes)>(8);
        let _guard = AbortTasksOnDrop(vec![spawn_udp_recv_task(local_addr, recv_sock, pkt_tx)]);

        let payload1 = b"stun-probe-bytes";
        let payload2 = vec![0xABu8; 1400];
        send_sock.send_to(payload1, local_addr).await.expect("send 1");
        let (dst1, src1, pkt1) = tokio::time::timeout(Duration::from_secs(2), pkt_rx.recv())
            .await
            .expect("recv 1 timeout")
            .expect("recv 1 closed");
        assert_eq!(dst1, local_addr);
        assert_eq!(src1, sender_addr);
        assert_eq!(pkt1.as_ref(), payload1);
        drop(pkt1);

        send_sock.send_to(&payload2, local_addr).await.expect("send 2");
        let (dst2, src2, pkt2) = tokio::time::timeout(Duration::from_secs(2), pkt_rx.recv())
            .await
            .expect("recv 2 timeout")
            .expect("recv 2 closed");
        assert_eq!(dst2, local_addr);
        assert_eq!(src2, sender_addr);
        assert_eq!(pkt2.as_ref(), payload2.as_slice());
    }
}
