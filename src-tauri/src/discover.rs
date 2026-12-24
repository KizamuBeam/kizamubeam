//! "Find lasers on the network": scans the local network (real netmask) or an IP range for
//! GRBL/grblHAL/FluidNC over Telnet, the FluidNC web interface (`[ESP800]`) and Ruida over UDP 50200.
//! The probes live in the link crate (link/src/discover.rs) so KizamuBeam Mobile can use them too;
//! this module runs them in parallel, reports progress and hits as events and can be cancelled.

use kizamubeam_link::discover::{self as disc, Hit, LocalNet};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

/// Parallel TCP probes (an absent address costs one connect timeout)
const WORKERS: usize = 128;
const CONNECT: Duration = Duration::from_millis(350);
const RUIDA_PORT: u16 = 50200;

#[derive(Default)]
pub struct Discovery {
    stop: Arc<AtomicBool>,
    running: AtomicBool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    /// IP range; both empty = the own network
    #[serde(default)]
    start: String,
    #[serde(default)]
    end: String,
    /// Telnet ports for GRBL/grblHAL/FluidNC (usually 23), as typed by the user
    #[serde(default)]
    telnet_ports: String,
    /// Port of the FluidNC web interface, 0 = don't ask
    #[serde(default)]
    http_port: u16,
    #[serde(default)]
    ruida: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    hits: Vec<Hit>,
    /// Number of addresses asked
    hosts: usize,
    first: String,
    last: String,
    ruida_reply_port_busy: bool,
    cancelled: bool,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: usize,
    total: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetInfo {
    #[serde(flatten)]
    net: LocalNet,
    /// What "own network" scans: the whole network up to a /22, otherwise the own /24
    auto_first: Ipv4Addr,
    auto_last: Ipv4Addr,
    narrowed: bool,
}

fn auto_range(n: &LocalNet) -> (LocalNet, bool) {
    if n.count() <= disc::AUTO_HOSTS {
        (*n, false)
    } else {
        (n.narrowed(), true)
    }
}

/// The local IPv4 network (address, prefix, range) for the search dialog
#[tauri::command]
pub fn net_local_network() -> Option<NetInfo> {
    let net = disc::local_network()?;
    let (a, narrowed) = auto_range(&net);
    Some(NetInfo { net, auto_first: a.first, auto_last: a.last, narrowed })
}

#[tauri::command]
pub fn net_discover_cancel(state: State<'_, Discovery>) {
    state.stop.store(true, Ordering::SeqCst);
}

enum Probe {
    Telnet(SocketAddr),
    Http(SocketAddr, String),
}

#[tauri::command]
pub async fn net_discover(app: AppHandle, state: State<'_, Discovery>, opts: Options) -> Result<Outcome, String> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("Es läuft schon eine Suche.".into());
    }
    state.stop.store(false, Ordering::SeqCst);
    let stop = state.stop.clone();
    let r = tauri::async_runtime::spawn_blocking(move || scan(&app, &opts, &stop)).await.map_err(|e| e.to_string()).and_then(|r| r);
    state.running.store(false, Ordering::SeqCst);
    r
}

fn scan(app: &AppHandle, o: &Options, stop: &AtomicBool) -> Result<Outcome, String> {
    let own = disc::local_network();
    let auto = o.start.trim().is_empty() && o.end.trim().is_empty();
    let (first, last) = if auto {
        let n = own.ok_or("Das eigene IPv4-Netz wurde nicht erkannt. Bitte einen IP-Bereich eingeben.")?;
        let (a, _) = auto_range(&n);
        (a.first.to_string(), a.last.to_string())
    } else {
        (o.start.trim().to_string(), o.end.trim().to_string())
    };
    let hosts = disc::ip_range(&first, &last, own.map(|n| n.ip))?;
    let ports = disc::parse_ports(&o.telnet_ports)?;

    let mut probes: Vec<Probe> = Vec::new();
    if auto && o.http_port > 0 {
        if let Some(a) = ("fluidnc.local", o.http_port).to_socket_addrs().ok().and_then(|mut i| i.find(|a| a.is_ipv4())) {
            probes.push(Probe::Http(a, "fluidnc.local".into()));
        }
    }
    for h in &hosts {
        for &p in &ports {
            probes.push(Probe::Telnet(SocketAddr::new(IpAddr::V4(*h), p)));
        }
        if o.http_port > 0 {
            probes.push(Probe::Http(SocketAddr::new(IpAddr::V4(*h), o.http_port), h.to_string()));
        }
    }
    let total = probes.len() + usize::from(o.ruida);
    let done = AtomicUsize::new(0);
    let hits: Mutex<Vec<Hit>> = Mutex::new(Vec::new());
    let last_emit = Mutex::new(Instant::now());
    let tick = || {
        let d = done.fetch_add(1, Ordering::Relaxed) + 1;
        let mut t = last_emit.lock().unwrap();
        if t.elapsed() > Duration::from_millis(100) || d == total {
            *t = Instant::now();
            let _ = app.emit("net-discover-progress", Progress { done: d, total });
        }
    };
    let found = |h: Hit| {
        let _ = app.emit("net-discover-hit", &h);
        hits.lock().unwrap().push(h);
    };
    let next = AtomicUsize::new(0);
    let mut ruida_busy = false;
    std::thread::scope(|sc| {
        let ruida = o.ruida.then(|| sc.spawn(|| disc::scan_ruida(&hosts, RUIDA_PORT, kizamubeam_link::ruida_link::REPLY_PORT, Duration::from_millis(1200), stop)));
        for _ in 0..WORKERS.min(probes.len()) {
            sc.spawn(|| loop {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(p) = probes.get(i) else { break };
                let hit = match p {
                    Probe::Telnet(a) => disc::probe_telnet(*a, CONNECT).map(|r| Hit::telnet(a.ip().to_string(), a.port(), r)),
                    Probe::Http(a, host) => crate::fluid::probe(*a, host).map(|r| Hit { kind: "http", ..Hit::telnet(host.clone(), a.port(), r) }),
                };
                if let Some(h) = hit {
                    found(h);
                }
                tick();
            });
        }
        if let Some(r) = ruida {
            match r.join() {
                Ok(Ok(rs)) => {
                    ruida_busy = rs.reply_port_busy;
                    rs.hits.into_iter().for_each(&found);
                }
                Ok(Err(e)) => eprintln!("Ruida-Suche: {e}"),
                Err(_) => {}
            }
            tick();
        }
    });
    let mut hits = hits.into_inner().unwrap();
    // fluidnc.local and the same controller under its IP: keep the IP
    let ips: Vec<String> = hits.iter().filter(|h| h.kind == "http" && h.host != "fluidnc.local").map(|h| h.reply.clone()).collect();
    hits.retain(|h| !(h.host == "fluidnc.local" && ips.contains(&h.reply)));
    Ok(Outcome { hits, hosts: hosts.len(), first, last, ruida_reply_port_busy: ruida_busy, cancelled: stop.load(Ordering::Relaxed) })
}
