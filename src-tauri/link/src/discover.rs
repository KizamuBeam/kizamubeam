//! Finding laser controllers on the local network ("Find lasers on the network").
//!
//! The probes here only report a controller that really answers as one: a GRBL/grblHAL/FluidNC
//! Telnet port must send a status report, greeting or version line, a Ruida must answer its card-ID
//! query on UDP 50200. An open port alone is never a hit.
//!
//! Ideas taken from EtchRay (https://github.com/waltersenekal/EtchRay, GPL-3.0-or-later,
//! `crates/etchray/src/device_wizard.rs`, `crates/er-grbl/src/probe.rs`): the real netmask of the
//! interface instead of assuming a /24, port lists like `23,8080-8090`, and recognising firmware only
//! from real replies. Unlike EtchRay, the Telnet probe never sends a soft reset (Ctrl-X) and asks
//! nothing but `?` while a controller reports that it is running a job, and all Ruida controllers of a
//! network are asked at once from one socket instead of one thread per address.

use crate::driver::manifest::{parse_hex, to_hex, Discover};
use kizamubeam_core::ruida::{self, checked_payload, mem, mem_read_cmd, packet, parse_mem_reply, u35, unswizzle, validate_target_ip};
use serde::Serialize;
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// Most addresses one scan accepts (a /20 network); larger networks need an IP range.
pub const MAX_HOSTS: usize = 4096;
/// The own network is scanned whole up to this many addresses (a /22); larger ones start with the own /24.
pub const AUTO_HOSTS: usize = 1022;

/// The IPv4 network this computer is on, with the netmask the operating system reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalNet {
    pub ip: Ipv4Addr,
    pub prefix: u8,
    /// First and last usable address
    pub first: Ipv4Addr,
    pub last: Ipv4Addr,
}

impl LocalNet {
    pub fn from_ip_mask(ip: Ipv4Addr, netmask: Ipv4Addr) -> Option<Self> {
        let mask = u32::from(netmask);
        let ones = mask.leading_ones();
        if ones == 0 || ones >= 32 || ones + mask.trailing_zeros() != 32 {
            return None;
        }
        let net = u32::from(ip) & mask;
        let bcast = net | !mask;
        let (a, b) = if ones >= 31 { (net, bcast) } else { (net + 1, bcast - 1) };
        Some(Self { ip, prefix: ones as u8, first: Ipv4Addr::from(a), last: Ipv4Addr::from(b) })
    }

    /// Usable addresses without this computer
    pub fn count(&self) -> usize {
        (u32::from(self.last) - u32::from(self.first)) as usize
    }

    /// The own /24 inside a larger network (or the network itself when it is smaller)
    pub fn narrowed(&self) -> Self {
        if self.prefix >= 24 {
            return *self;
        }
        let net = u32::from(self.ip) & 0xFFFF_FF00;
        Self { ip: self.ip, prefix: 24, first: Ipv4Addr::from(net + 1), last: Ipv4Addr::from(net + 254) }
    }
}

/// Own IPv4 address on the route to the outside world (no packet is sent: "connecting" UDP only picks the route)
fn route_ipv4() -> Option<Ipv4Addr> {
    let s = UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:80").ok()?;
    match s.local_addr().ok()?.ip() {
        IpAddr::V4(ip) => Some(ip),
        _ => None,
    }
}

/// The local network of the interface used for the default route, otherwise the first private IPv4 network
pub fn local_network() -> Option<LocalNet> {
    let nets: Vec<LocalNet> = if_addrs::get_if_addrs()
        .ok()?
        .into_iter()
        .filter(|i| i.is_oper_up() && !i.is_loopback())
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(v4) if !v4.ip.is_link_local() => LocalNet::from_ip_mask(v4.ip, v4.netmask),
            _ => None,
        })
        .collect();
    if let Some(ip) = route_ipv4() {
        if let Some(n) = nets.iter().find(|n| n.ip == ip) {
            return Some(*n);
        }
    }
    nets.iter().find(|n| n.ip.is_private()).or(nets.first()).copied()
}

/// All addresses from `start` to `end` (inclusive), without `skip`
pub fn ip_range(start: &str, end: &str, skip: Option<Ipv4Addr>) -> Result<Vec<Ipv4Addr>, String> {
    let s: Ipv4Addr = start.trim().parse().map_err(|_| format!("„{}“ ist keine IPv4-Adresse.", start.trim()))?;
    let e: Ipv4Addr = end.trim().parse().map_err(|_| format!("„{}“ ist keine IPv4-Adresse.", end.trim()))?;
    let (a, b) = (u32::from(s), u32::from(e));
    if a > b {
        return Err("Die Start-Adresse muss vor der End-Adresse liegen.".into());
    }
    if (b - a) as usize >= MAX_HOSTS {
        return Err(format!("Der Bereich hat {} Adressen, höchstens {MAX_HOSTS} sind erlaubt.", b as u64 - a as u64 + 1));
    }
    Ok((a..=b).map(Ipv4Addr::from).filter(|ip| Some(*ip) != skip && !ip.is_broadcast() && !ip.is_unspecified()).collect())
}

/// Port list such as `23, 8080-8090`
pub fn parse_ports(text: &str) -> Result<Vec<u16>, String> {
    let mut out = Vec::new();
    let num = |s: &str| s.trim().parse::<u16>().ok().filter(|p| *p > 0);
    for part in text.split(|c: char| c == ',' || c == ';' || c.is_whitespace()).filter(|p| !p.is_empty()) {
        if let Some((a, b)) = part.split_once('-') {
            match (num(a), num(b)) {
                (Some(a), Some(b)) if a <= b && b - a < 256 => out.extend(a..=b),
                _ => return Err(format!("„{part}“ ist kein gültiger Portbereich (höchstens 256 Ports).")),
            }
        } else {
            out.push(num(part).ok_or_else(|| format!("„{part}“ ist kein gültiger Port (1–65535)."))?);
        }
    }
    out.sort_unstable();
    out.dedup();
    if out.len() > 64 {
        return Err("Höchstens 64 Ports pro Suche.".into());
    }
    Ok(out)
}

/// A controller that answered
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub host: String,
    pub port: u16,
    /// "telnet" (G-code over TCP), "http" (FluidNC web interface, `[ESP800]`) or "ruida" (UDP)
    pub kind: &'static str,
    /// What the controller said (Telnet: greeting, status, `$I` and `$$`; HTTP: the `[ESP800]` reply)
    pub reply: String,
    /// Ruida: card ID, its name, the scrambling magic it answered to and the bed size it reports (mm)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub magic: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bed: Option<[f64; 2]>,
    /// Driver plugin whose discovery probe matched (kind "driver"; `reply` then holds the reply in hex)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub driver: Option<String>,
}

impl Hit {
    pub fn telnet(host: String, port: u16, reply: String) -> Self {
        Self { host, port, kind: "telnet", reply, card: None, card_name: None, magic: None, bed: None, driver: None }
    }
}

/// Whether a reply comes from a G-code controller (and not from any other Telnet service)
pub fn looks_like_controller(text: &str) -> bool {
    text.lines().map(str::trim).any(|l| {
        let low = l.to_ascii_lowercase();
        grbl_state(l).is_some()
            || low.starts_with("grbl")
            || low.contains("grblhal")
            || low.contains("fluidnc")
            || l.starts_with("[VER:")
            || l.starts_with("[XTool")
            || l.contains("FIRMWARE_NAME:")
            || low.contains("smoothie")
    })
}

/// State word of a GRBL status report (`<Idle|MPos:…>` → "Idle")
pub fn grbl_state(line: &str) -> Option<&str> {
    let body = line.trim().strip_prefix('<')?.strip_suffix('>')?;
    let (state, rest) = body.split_once('|')?;
    (rest.contains("Pos:")).then(|| state.split(':').next().unwrap_or(state))
}

fn ok_lines(t: &str) -> usize {
    t.lines().filter(|l| l.trim() == "ok").count()
}

/// Reads whatever arrives within `wait`, stops early once `done` says the reply is complete
fn listen(s: &mut TcpStream, heard: &mut Vec<u8>, wait: Duration, done: impl Fn(&str) -> bool) {
    let until = Instant::now() + wait;
    let mut buf = [0u8; 1024];
    while Instant::now() < until && heard.len() < 8192 {
        match s.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => {
                heard.extend_from_slice(&buf[..n]);
                if done(&String::from_utf8_lossy(heard)) {
                    return;
                }
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => return,
        }
    }
}

/// Asks a TCP port whether a G-code controller is behind it; returns everything it said.
///
/// First only `?` (a real-time status request that changes nothing). A controller that reports a state
/// other than Idle or Alarm (running, holding, jogging, homing) is asked nothing more. An idle one is
/// asked for `$I` (version) and `$$` (settings, for the work area). Only when nothing GRBL-like
/// answered at all is `M115` sent, which Marlin and Smoothieware answer with their name.
pub fn probe_telnet(addr: SocketAddr, connect: Duration) -> Option<String> {
    let mut s = TcpStream::connect_timeout(&addr, connect).ok()?;
    let _ = s.set_nodelay(true);
    let _ = s.set_read_timeout(Some(Duration::from_millis(40)));
    let _ = s.set_write_timeout(Some(Duration::from_millis(500)));
    let mut heard = Vec::new();
    // Greeting (FluidNC and grblHAL greet new Telnet clients)
    listen(&mut s, &mut heard, Duration::from_millis(150), |_| false);
    s.write_all(b"?").ok()?;
    listen(&mut s, &mut heard, Duration::from_millis(700), |t| t.lines().any(|l| grbl_state(l).is_some()));
    let text = String::from_utf8_lossy(&heard).into_owned();
    let state = text.lines().find_map(grbl_state).map(str::to_owned);
    match state.as_deref() {
        Some("Idle") | Some("Alarm") => {
            let _ = s.write_all(b"$I\n");
            listen(&mut s, &mut heard, Duration::from_millis(700), |t| t.contains("[VER:") && t.trim_end().ends_with("ok"));
            let oks = ok_lines(&String::from_utf8_lossy(&heard));
            let _ = s.write_all(b"$$\n");
            listen(&mut s, &mut heard, Duration::from_millis(900), |t| ok_lines(t) > oks);
        }
        Some(_) => {}
        None if !looks_like_controller(&text) => {
            let _ = s.write_all(b"\nM115\n");
            listen(&mut s, &mut heard, Duration::from_millis(700), |t| t.contains("FIRMWARE_NAME:"));
        }
        None => {}
    }
    let text: String = String::from_utf8_lossy(&heard).chars().take(6000).collect();
    looks_like_controller(&text).then_some(text)
}

/// Result of the Ruida part of a scan
#[derive(Debug, Default)]
pub struct RuidaScan {
    pub hits: Vec<Hit>,
    /// The fixed reply port 40200 was taken (another laser program or an open Ruida connection):
    /// real controllers send their answers there, so they may be missing from `hits`.
    pub reply_port_busy: bool,
}

const MAGICS: [u8; 3] = [0x88, 0x11, 0x38];

/// Card ID or other memory value in a reply packet, for any of the known magics
fn mem_value(pkt: &[u8], addr: u32) -> Option<(u8, Vec<u8>)> {
    let raw = checked_payload(pkt).unwrap_or(pkt);
    MAGICS.into_iter().find_map(|m| {
        let plain = unswizzle(raw, m);
        let (a, payload) = parse_mem_reply(&plain)?;
        (a == addr && payload.len() >= 5).then(|| (m, payload.to_vec()))
    })
}

fn recv_until(sock: &UdpSocket, until: Instant, mut each: impl FnMut(Ipv4Addr, &[u8]) -> bool) {
    let mut buf = [0u8; 512];
    while Instant::now() < until {
        let _ = sock.set_read_timeout(Some(until.saturating_duration_since(Instant::now()).max(Duration::from_millis(5))));
        match sock.recv_from(&mut buf) {
            Ok((n, SocketAddr::V4(from))) => {
                if each(*from.ip(), &buf[..n]) {
                    return;
                }
            }
            Ok(_) => {}
            // Windows reports an ICMP "port unreachable" of an earlier datagram on the next receive
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::ConnectionReset) => {}
            Err(_) => return,
        }
    }
}

/// Socket for a UDP scan: on `reply_port` when given and free (controllers that answer a fixed port), otherwise any
/// port. The flag says the wanted port was taken.
fn scan_socket(hosts: &[Ipv4Addr], reply_port: u16) -> Result<(UdpSocket, bool), String> {
    let any = if hosts.iter().all(|h| h.is_loopback()) { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
    match UdpSocket::bind((any, reply_port)) {
        Ok(s) => Ok((s, false)),
        // Taken: controllers that answer the sender's port (the Virtual Machine) are still found
        Err(e) if e.kind() == ErrorKind::AddrInUse && reply_port != 0 => Ok((UdpSocket::bind((any, 0)).map_err(|e| format!("UDP-Socket: {e}"))?, true)),
        Err(e) => Err(format!("UDP-Socket: {e}")),
    }
}

/// Sends every query to every address on `port`, picking up early answers on the way so the socket buffer never
/// overflows, then waits `wait` for the rest. `take` gets each datagram with its sender.
fn udp_sweep(sock: &UdpSocket, hosts: &[Ipv4Addr], port: u16, queries: &[Vec<u8>], wait: Duration, stop: &AtomicBool, take: &mut dyn FnMut(Ipv4Addr, &[u8]) -> bool) {
    for (i, h) in hosts.iter().enumerate() {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        if validate_target_ip(IpAddr::V4(*h)).is_err() {
            continue;
        }
        for q in queries {
            // Unreachable hosts may make single sends fail (no ARP answer yet); that is no reason to stop
            let _ = sock.send_to(q, (*h, port));
        }
        if i % 32 == 31 {
            recv_until(sock, Instant::now() + Duration::from_millis(2), &mut *take);
        }
    }
    recv_until(sock, Instant::now() + wait, take);
}

/// Asks every address for its Ruida card ID on `port` (50200) at once, from one socket on the reply
/// port 40200, then reads the bed size of each controller that answered.
pub fn scan_ruida(hosts: &[Ipv4Addr], port: u16, reply_port: u16, wait: Duration, stop: &AtomicBool) -> Result<RuidaScan, String> {
    let (sock, reply_port_busy) = scan_socket(hosts, reply_port)?;
    let queries: Vec<Vec<u8>> = MAGICS.iter().map(|&m| packet(&mem_read_cmd(mem::CARD_ID), m)).collect();
    let mut found: Vec<(Ipv4Addr, u32, u8)> = Vec::new();
    let mut take = |from: Ipv4Addr, pkt: &[u8]| {
        if found.iter().any(|f| f.0 == from) {
            return false;
        }
        if let Some((m, v)) = mem_value(pkt, mem::CARD_ID) {
            if let Some(id) = u35(&v) {
                found.push((from, id as u32, m));
            }
        }
        false
    };
    udp_sweep(&sock, hosts, port, &queries, wait, stop, &mut take);
    let mut hits = Vec::new();
    for (ip, id, magic) in found {
        let read = |addr: u32| -> Option<f64> {
            let q = packet(&mem_read_cmd(addr), magic);
            let mut val = None;
            for _ in 0..2 {
                let _ = sock.send_to(&q, (ip, port));
                recv_until(&sock, Instant::now() + Duration::from_millis(400), |from, pkt| {
                    if from == ip {
                        val = mem_value(pkt, addr).and_then(|(_, v)| ruida::mm(&v));
                    }
                    val.is_some()
                });
                if val.is_some() {
                    break;
                }
            }
            val
        };
        let bed = match (read(mem::BED_X), read(mem::BED_Y)) {
            (Some(w), Some(h)) if w > 0.0 && h > 0.0 => Some([w, h]),
            _ => None,
        };
        hits.push(Hit {
            host: ip.to_string(),
            port,
            kind: "ruida",
            reply: String::new(),
            card: Some(id),
            card_name: Some(ruida::card_name(id).to_string()),
            magic: Some(magic),
            bed,
            driver: None,
        });
    }
    Ok(RuidaScan { hits, reply_port_busy })
}

/// Discovery probe of a driver plugin, as the app passes it to the scan (ports already resolved)
pub struct DriverProbe {
    pub id: String,
    pub discover: Discover,
}

impl DriverProbe {
    fn port(&self) -> u16 {
        self.discover.port.unwrap_or(0)
    }
    fn wait(&self) -> Duration {
        Duration::from_millis(self.discover.wait_ms.unwrap_or(400))
    }
    fn hit(&self, host: String, reply: &[u8]) -> Hit {
        let r: Vec<u8> = reply.iter().copied().take(64).collect();
        Hit { kind: "driver", driver: Some(self.id.clone()), ..Hit::telnet(host, self.port(), to_hex(&r)) }
    }
}

/// UDP probe of a driver to every address at once (like the Ruida scan); the flag says its reply port was taken
pub fn scan_driver_udp(hosts: &[Ipv4Addr], p: &DriverProbe, stop: &AtomicBool) -> Result<(Vec<Hit>, bool), String> {
    p.discover.validate(None)?;
    let query = parse_hex(&p.discover.send).unwrap_or_default();
    let (sock, busy) = scan_socket(hosts, p.discover.local_port.unwrap_or(0))?;
    let mut hits: Vec<Hit> = Vec::new();
    udp_sweep(&sock, hosts, p.port(), &[query], p.wait(), stop, &mut |from, pkt| {
        if p.discover.matches(pkt) && !hits.iter().any(|h| h.host == from.to_string()) {
            hits.push(p.hit(from.to_string(), pkt));
        }
        false
    });
    Ok((hits, busy))
}

/// TCP probe of a driver at one address: connect, send the query (if any), and wait for a matching reply
pub fn probe_driver_tcp(ip: Ipv4Addr, p: &DriverProbe, connect: Duration) -> Option<Hit> {
    p.discover.validate(None).ok()?;
    let mut s = TcpStream::connect_timeout(&SocketAddr::new(IpAddr::V4(ip), p.port()), connect).ok()?;
    let _ = s.set_nodelay(true);
    let _ = s.set_read_timeout(Some(Duration::from_millis(40)));
    let _ = s.set_write_timeout(Some(Duration::from_millis(500)));
    let query = parse_hex(&p.discover.send).unwrap_or_default();
    if !query.is_empty() {
        s.write_all(&query).ok()?;
    }
    let until = Instant::now() + p.wait();
    let mut heard = Vec::new();
    let mut buf = [0u8; 512];
    while Instant::now() < until && heard.len() < 4096 {
        match s.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                heard.extend_from_slice(&buf[..n]);
                if p.discover.matches(&heard) {
                    return Some(p.hit(ip.to_string(), &heard));
                }
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => break,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use kizamubeam_core::ruida::swizzle;
    use std::net::TcpListener;

    #[test]
    fn netmask_gives_real_range() {
        let n = LocalNet::from_ip_mask(Ipv4Addr::new(10, 1, 2, 3), Ipv4Addr::new(255, 255, 252, 0)).unwrap();
        assert_eq!((n.prefix, n.first, n.last), (22, Ipv4Addr::new(10, 1, 0, 1), Ipv4Addr::new(10, 1, 3, 254)));
        assert_eq!(n.count(), 1021);
        let s = n.narrowed();
        assert_eq!((s.first, s.last), (Ipv4Addr::new(10, 1, 2, 1), Ipv4Addr::new(10, 1, 2, 254)));
        let c = LocalNet::from_ip_mask(Ipv4Addr::new(192, 168, 178, 20), Ipv4Addr::new(255, 255, 255, 0)).unwrap();
        assert_eq!((c.first, c.last, c.count()), (Ipv4Addr::new(192, 168, 178, 1), Ipv4Addr::new(192, 168, 178, 254), 253));
        assert!(LocalNet::from_ip_mask(Ipv4Addr::new(10, 0, 0, 1), Ipv4Addr::new(255, 0, 255, 0)).is_none());
    }

    #[test]
    fn ranges_and_ports() {
        let r = ip_range("192.168.1.250", "192.168.2.2", Some(Ipv4Addr::new(192, 168, 2, 1))).unwrap();
        assert_eq!(r.len(), 8);
        assert!(!r.contains(&Ipv4Addr::new(192, 168, 2, 1)));
        assert!(ip_range("10.0.0.9", "10.0.0.1", None).is_err());
        assert!(ip_range("10.0.0.0", "10.0.255.255", None).is_err());
        assert!(ip_range("10.0.0.x", "10.0.0.1", None).is_err());
        assert_eq!(parse_ports("23, 8080-8082;23").unwrap(), vec![23, 8080, 8081, 8082]);
        assert!(parse_ports("0").is_err());
        assert!(parse_ports("1-1000").is_err());
        assert!(parse_ports("9-3").is_err());
        assert_eq!(parse_ports("").unwrap(), Vec::<u16>::new());
    }

    #[test]
    fn recognises_controllers_only() {
        assert!(looks_like_controller("<Idle|MPos:0.000,0.000,0.000|FS:0,0>\r\nok"));
        assert!(looks_like_controller("Grbl 3.7 [FluidNC v3.7.8 (wifi) '$' for help]"));
        assert!(looks_like_controller("FIRMWARE_NAME:Marlin 2.1"));
        assert!(!looks_like_controller("SSH-2.0-OpenSSH_9.6"));
        assert!(!looks_like_controller("login: "));
        assert!(!looks_like_controller("<html>ok</html>"));
        assert_eq!(grbl_state("<Run|WPos:1,2,3|FS:100,0>"), Some("Run"));
        assert_eq!(grbl_state("<Hold:0|MPos:1,2,3>"), Some("Hold"));
    }

    /// Telnet server that answers like GRBL in the given state and records what it received
    fn fake_grbl(state: &'static str, greeting: &'static str) -> (SocketAddr, std::thread::JoinHandle<String>) {
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = srv.local_addr().unwrap();
        let h = std::thread::spawn(move || {
            let (mut c, _) = srv.accept().unwrap();
            c.set_read_timeout(Some(Duration::from_millis(50))).unwrap();
            let _ = c.write_all(greeting.as_bytes());
            let mut got = String::new();
            let mut buf = [0u8; 256];
            let until = Instant::now() + Duration::from_secs(4);
            while Instant::now() < until {
                match c.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let s = String::from_utf8_lossy(&buf[..n]).into_owned();
                        got.push_str(&s);
                        if s.contains('?') {
                            let _ = c.write_all(format!("<{state}|MPos:0.000,0.000,0.000|FS:0,0>\r\n").as_bytes());
                        }
                        if s.contains("$I") {
                            let _ = c.write_all(b"[VER:1.1h.20190825:]\r\n[OPT:V,15,128]\r\nok\r\n");
                        }
                        if s.contains("$$") {
                            let _ = c.write_all(b"$30=1000\r\n$130=410.000\r\n$131=400.000\r\nok\r\n");
                        }
                    }
                    Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                    Err(_) => break,
                }
            }
            got
        });
        (addr, h)
    }

    #[test]
    fn telnet_probe_reads_version_and_settings_when_idle() {
        let (addr, srv) = fake_grbl("Idle", "");
        let reply = probe_telnet(addr, Duration::from_millis(500)).expect("controller");
        assert!(reply.contains("[VER:1.1h"));
        assert!(reply.contains("$130=410.000"));
        let got = srv.join().unwrap();
        assert!(!got.contains('\u{18}'), "never a soft reset");
        assert!(!got.contains("M115"));
    }

    #[test]
    fn telnet_probe_only_asks_status_while_running() {
        let (addr, srv) = fake_grbl("Run", "Grbl 3.7 [FluidNC v3.7.8 (wifi) '$' for help]\r\n");
        let reply = probe_telnet(addr, Duration::from_millis(500)).expect("controller");
        assert!(reply.contains("FluidNC v3.7.8"));
        srv.join().map(|got| assert_eq!(got, "?")).unwrap();
    }

    #[test]
    fn telnet_probe_ignores_other_services() {
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = srv.local_addr().unwrap();
        let h = std::thread::spawn(move || {
            let (mut c, _) = srv.accept().unwrap();
            let _ = c.write_all(b"SSH-2.0-OpenSSH_9.6\r\n");
            std::thread::sleep(Duration::from_millis(1800));
        });
        assert_eq!(probe_telnet(addr, Duration::from_millis(500)), None);
        // Closed port
        let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        assert_eq!(probe_telnet(closed, Duration::from_millis(300)), None);
        h.join().unwrap();
    }

    /// Answers card-ID and bed-size queries like a Ruida with magic 0x11, replying to the sender
    fn fake_ruida() -> (u16, std::thread::JoinHandle<()>) {
        let s = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = s.local_addr().unwrap().port();
        s.set_read_timeout(Some(Duration::from_millis(100))).unwrap();
        let h = std::thread::spawn(move || {
            let magic = 0x11;
            let until = Instant::now() + Duration::from_secs(3);
            let mut buf = [0u8; 512];
            while Instant::now() < until {
                let Ok((n, from)) = s.recv_from(&mut buf) else { continue };
                let Some(raw) = checked_payload(&buf[..n]) else { continue };
                let plain = unswizzle(raw, magic);
                if plain.len() != 4 || plain[0] != 0xDA || plain[1] != 0x00 {
                    continue; // another magic: garbage for this controller
                }
                let addr = ((plain[2] as u32) << 7) | plain[3] as u32;
                let val: u64 = match addr {
                    a if a == mem::CARD_ID => 0x6545_6545,
                    a if a == mem::BED_X => 900_000,
                    a if a == mem::BED_Y => 600_000,
                    _ => continue,
                };
                let mut reply = vec![0xDA, 0x01, plain[2], plain[3]];
                reply.extend((0..5).rev().map(|i| ((val >> (7 * i)) & 0x7F) as u8));
                let _ = s.send_to(&[kizamubeam_core::ruida::swizzle_byte(kizamubeam_core::ruida::ACK, magic)], from);
                let data = swizzle(&reply, magic);
                let sum = data.iter().fold(0u16, |a, &b| a.wrapping_add(b as u16));
                let mut pkt = sum.to_be_bytes().to_vec();
                pkt.extend(data);
                let _ = s.send_to(&pkt, from);
            }
        });
        (port, h)
    }

    #[test]
    fn ruida_scan_finds_card_magic_and_bed() {
        let (port, srv) = fake_ruida();
        let stop = AtomicBool::new(false);
        // Reply port 0: the test must not depend on 40200 being free
        let r = scan_ruida(&[Ipv4Addr::LOCALHOST], port, 0, Duration::from_millis(500), &stop).unwrap();
        assert_eq!(r.hits.len(), 1);
        let hit = &r.hits[0];
        assert_eq!((hit.card, hit.magic, hit.bed), (Some(0x6545_6545), Some(0x11), Some([900.0, 600.0])));
        assert_eq!(hit.card_name.as_deref(), Some("RDC6445G"));
        srv.join().unwrap();
        // Nobody answers
        let r = scan_ruida(&[Ipv4Addr::LOCALHOST], port, 0, Duration::from_millis(200), &stop).unwrap();
        assert!(r.hits.is_empty());
    }

    fn probe(json: &str) -> DriverProbe {
        DriverProbe { id: "org.example.driver".into(), discover: serde_json::from_str(json).unwrap() }
    }

    #[test]
    fn driver_udp_probe_matches_reply_prefix() {
        let ctrl = UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = ctrl.local_addr().unwrap().port();
        ctrl.set_read_timeout(Some(Duration::from_millis(1000))).unwrap();
        let srv = std::thread::spawn(move || {
            let mut buf = [0u8; 64];
            let (n, from) = ctrl.recv_from(&mut buf).unwrap();
            assert_eq!(&buf[..n], &[0xa5, 0x01]);
            ctrl.send_to(&[0x5a, 0x01, 0x42], from).unwrap();
        });
        let p = probe(&format!(r#"{{"transport":"udp","port":{port},"send":"a5 01","expect":["5a01"],"waitMs":300}}"#));
        let (hits, busy) = scan_driver_udp(&[Ipv4Addr::LOCALHOST], &p, &AtomicBool::new(false)).unwrap();
        srv.join().unwrap();
        assert!(!busy);
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].kind, hits[0].driver.as_deref(), hits[0].reply.as_str(), hits[0].port), ("driver", Some("org.example.driver"), "5a0142", port));
    }

    #[test]
    fn driver_tcp_probe_needs_the_expected_answer() {
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = srv.local_addr().unwrap().port();
        let h = std::thread::spawn(move || {
            for reply in [&b"TOPWISDOM TL-410C ready\r\n"[..], &b"SSH-2.0-OpenSSH\r\n"[..]] {
                let (mut c, _) = srv.accept().unwrap();
                let mut buf = [0u8; 16];
                let _ = c.read(&mut buf);
                let _ = c.write_all(reply);
                std::thread::sleep(Duration::from_millis(300));
            }
        });
        let p = probe(&format!(r#"{{"transport":"tcp","port":{port},"send":"0d0a","expectText":["topwisdom"],"waitMs":200}}"#));
        assert!(probe_driver_tcp(Ipv4Addr::LOCALHOST, &p, Duration::from_millis(300)).is_some());
        assert!(probe_driver_tcp(Ipv4Addr::LOCALHOST, &p, Duration::from_millis(300)).is_none());
        h.join().unwrap();
    }

    #[test]
    fn discover_section_is_checked() {
        let ok = |j: &str| serde_json::from_str::<Discover>(j).map_err(|e| e.to_string()).and_then(|d| d.validate(None));
        assert!(ok(r#"{"transport":"udp","port":50200,"send":"01","expect":["02"]}"#).is_ok());
        assert!(ok(r#"{"transport":"tcp","port":23,"expectText":["Grbl"]}"#).is_ok(), "TCP may only listen");
        assert!(ok(r#"{"transport":"udp","port":50200,"expect":["02"]}"#).is_err(), "UDP needs a query");
        assert!(ok(r#"{"transport":"udp","send":"01","expect":["02"]}"#).is_err(), "port");
        assert!(ok(r#"{"transport":"udp","port":1,"send":"01"}"#).is_err(), "no expectation");
        assert!(ok(r#"{"transport":"serial","port":1,"send":"01","expect":["02"]}"#).is_err());
        assert!(ok(r#"{"transport":"tcp","port":1,"localPort":5,"expect":["02"]}"#).is_err());
        assert!(ok(r#"{"transport":"udp","port":1,"send":"01","expect":["02"],"waitMs":5000}"#).is_err());
        assert!(ok(r#"{"transport":"udp","port":1,"send":"01","expect":["02"],"extra":1}"#).is_err());
    }

    #[test]
    fn reference_ruida_driver_asks_for_the_card_id() {
        let pack: serde_json::Value = serde_json::from_str(include_str!("../../../plugins/ruida-driver/plugin.json")).unwrap();
        let d: Discover = serde_json::from_value(pack["plugins"][0]["driver"]["discover"].clone()).unwrap();
        assert_eq!(parse_hex(&d.send).unwrap(), packet(&mem_read_cmd(mem::CARD_ID), 0x88));
        assert!(d.matches(&[swizzle(&[ruida::ACK], 0x88)[0]]), "acknowledgement");
        let mut reply = vec![0xDA, 0x01];
        reply.extend_from_slice(&mem_read_cmd(mem::CARD_ID)[2..]);
        reply.extend_from_slice(&[0, 0, 0, 0, 1]);
        assert!(d.matches(&swizzle(&reply, 0x88)), "card ID reply");
        assert!(!d.matches(b"Grbl 1.1h"));
    }
}
