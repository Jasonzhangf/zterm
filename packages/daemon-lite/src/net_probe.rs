use std::net::IpAddr;

const TAILSCALE_MAGIC_DNS_PROBE: &str = "100.100.100.100:80";
const PUBLIC_LAN_ROUTE_PROBE: &str = "1.1.1.1:80";

pub fn detect_tailscale_ip() -> Option<String> {
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if sock.connect(TAILSCALE_MAGIC_DNS_PROBE).is_ok() {
            if let Ok(local) = sock.local_addr() {
                let ip = local.ip().to_string();
                if ip.starts_with("100.") {
                    return Some(ip);
                }
            }
        }
    }
    None
}

pub fn detect_lan_ip() -> Option<String> {
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if sock.connect(PUBLIC_LAN_ROUTE_PROBE).is_ok() {
            if let Ok(local) = sock.local_addr() {
                if let IpAddr::V4(v4) = local.ip() {
                    if v4.is_private() {
                        return Some(v4.to_string());
                    }
                }
            }
        }
    }
    None
}

pub fn detect_local_ips() -> Vec<IpAddr> {
    let mut ips = Vec::new();
    if let Some(ts) = detect_tailscale_ip().and_then(|s| s.parse::<IpAddr>().ok()) {
        ips.push(ts);
    }
    if let Some(lan) = detect_lan_ip().and_then(|s| s.parse::<IpAddr>().ok()) {
        if !ips.contains(&lan) {
            ips.push(lan);
        }
    }
    ips
}
