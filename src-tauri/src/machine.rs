//! Maschinenanbindung für die Oberfläche: Verbindung über USB-Seriell, Telnet (z. B. FluidNC, Port 23) oder WebSocket (ws.rs),
//! Ereignisse an das Fenster, Befehle aus dem Fenster an den Übertragungs-Thread (stream.rs).

use kizamubeam_link::driver;
use kizamubeam_link::keep_awake::{KeepAwake, KeepAwakeMode};
use crate::stream::{Cmd, Events, Protocol, Streamer};
use serde::{Deserialize, Serialize};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct Machine {
    tx: Mutex<Option<Sender<Cmd>>>,
    busy: Arc<AtomicBool>,
    keep_awake: Arc<KeepAwake>,
}

impl Machine {
    fn send(&self, c: Cmd) -> Result<(), String> {
        let tx = self.tx.lock().unwrap();
        let tx = tx.as_ref().ok_or("Nicht verbunden")?;
        tx.send(c).map_err(|_| "Verbindung getrennt".to_string())
    }
}

struct WindowEvents {
    app: AppHandle,
    keep_awake: Arc<KeepAwake>,
    conn_id: u64,
}

impl Drop for WindowEvents {
    fn drop(&mut self) {
        self.keep_awake.end_connection(self.conn_id);
    }
}

#[derive(Serialize, Clone)]
struct Progress {
    sent: usize,
    acked: usize,
    total: usize,
    errors: usize,
}

#[derive(Serialize, Clone)]
struct Done {
    ok: bool,
    message: String,
}

impl Events for WindowEvents {
    fn line(&self, line: &str) {
        self.keep_awake.on_line(self.conn_id, line);
        let _ = self.app.emit("machine-line", line);
        crate::remote::machine_event("line", serde_json::json!(line));
    }
    fn progress(&self, sent: usize, acked: usize, total: usize, errors: usize) {
        self.keep_awake.set_job_active(self.conn_id, true);
        let p = Progress { sent, acked, total, errors };
        crate::remote::machine_event("progress", serde_json::to_value(&p).unwrap_or_default());
        let _ = self.app.emit("machine-progress", p);
    }
    fn done(&self, ok: bool, message: &str) {
        self.keep_awake.set_job_active(self.conn_id, false);
        let d = Done { ok, message: message.into() };
        crate::remote::machine_event("done", serde_json::to_value(&d).unwrap_or_default());
        let _ = self.app.emit("machine-done", d);
    }
    fn closed(&self, reason: Option<String>) {
        self.keep_awake.end_connection(self.conn_id);
        let reason = reason.unwrap_or_default();
        crate::remote::machine_event("machine_closed", serde_json::json!(reason));
        let _ = self.app.emit("machine-closed", reason);
    }
}

#[derive(Serialize)]
pub struct PortInfo {
    name: String,
    description: String,
}

/// Serielle Schnittstellen des Rechners
#[tauri::command]
pub async fn machine_ports() -> Vec<PortInfo> {
    let mut out: Vec<PortInfo> = serialport::available_ports()
        .unwrap_or_default()
        .into_iter()
        .map(|p| {
            let description = match p.port_type {
                serialport::SerialPortType::UsbPort(u) => {
                    [u.manufacturer, u.product].into_iter().flatten().collect::<Vec<_>>().join(" ")
                }
                serialport::SerialPortType::BluetoothPort => "Bluetooth".into(),
                _ => String::new(),
            };
            PortInfo { name: p.port_name, description }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    // pseudo terminals are not in the system's port list
    if let Some(name) = crate::serial_transport::vm_port() {
        out.push(PortInfo {
            name,
            description: "KizamuBeam Virtual Machine".into(),
        });
    }
    out
}

/// USB devices a driver plugin supports that are connected now (`ids`: vendor and product id, 4 hex digits each)
#[tauri::command]
pub async fn usb_devices(ids: Vec<(String, String)>) -> Result<Vec<driver::usb::UsbDeviceInfo>, String> {
    let ids: Vec<(u16, u16)> = ids
        .iter()
        .filter_map(|(v, p)| Some((u16::from_str_radix(v, 16).ok()?, u16::from_str_radix(p, 16).ok()?)))
        .collect();
    tauri::async_runtime::spawn_blocking(move || driver::usb::list(&ids)).await.map_err(|e| e.to_string())?
}

/// A driver plugin as the window hands it over (#616): the `driver` section of its manifest, its code and the
/// laser lock of this device
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverArgs {
    /// JSON of the manifest's `driver` section
    manifest: String,
    /// "js" or "wasm"
    runtime: String,
    /// JavaScript source (UTF-8) or WebAssembly module
    code: Vec<u8>,
    /// Laser unlocked: the driver comes from the signed catalogue, or the user unlocked it for this device
    #[serde(default)]
    laser: bool,
    /// Device settings the driver gets (connect, encodeJob)
    #[serde(default)]
    device: serde_json::Value,
}

fn load_driver(d: &DriverArgs) -> Result<(driver::DriverManifest, driver::DriverRuntime), String> {
    let manifest = driver::DriverManifest::from_json(&d.manifest)?;
    let runtime = match d.runtime.as_str() {
        "js" => driver::Runtime::Js,
        "wasm" => driver::Runtime::Wasm,
        other => return Err(format!("Unbekannte Treiber-Laufzeit „{other}“")),
    };
    let rt = driver::DriverRuntime::load(runtime, &d.code, driver::Limits::default()).map_err(|e| format!("Treiber-Plugin lädt nicht: {e}"))?;
    Ok((manifest, rt))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn machine_connect(
    app: AppHandle,
    state: State<'_, Machine>,
    kind: String,
    port: String,
    baud: u32,
    host: String,
    tcp_port: u16,
    sync: bool,
    realtime: bool,
    poll: Option<String>,
    rx_buffer: Option<usize>,
    fw: Option<String>,
    bed_w: Option<f64>,
    bed_h: Option<f64>,
    ruida_port: Option<u16>,
    ruida_jog_port: Option<u16>,
    ruida_magic: Option<String>,
    ruida_origin: Option<String>,
    dtr: Option<bool>,
    driver: Option<DriverArgs>,
    usb_device: Option<String>,
) -> Result<(), String> {
    // Ältere Oberflächen schicken keinen Puffer; unter 64 und über 16 KiB ist sicher ein Tippfehler
    let rx_buffer = rx_buffer.unwrap_or(crate::stream::RX_BUFFER).clamp(64, 16384);
    if let Some(tx) = state.tx.lock().unwrap().take() {
        let _ = tx.send(Cmd::Close);
    }
    let (tx, rx) = channel();
    let busy = state.busy.clone();
    busy.store(false, Ordering::SeqCst);
    let conn_id = state.keep_awake.begin_connection();
    let events = WindowEvents { app, keep_awake: state.keep_awake.clone(), conn_id };

    if fw.as_deref() == Some("plugin") {
        let d = driver.ok_or("Kein Treiber-Plugin gewählt")?;
        let (manifest, rt) = load_driver(&d)?;
        let cfg = driver::DriverConfig {
            bed_w: bed_w.unwrap_or(600.0).max(10.0),
            bed_h: bed_h.unwrap_or(400.0).max(10.0),
            laser_enabled: d.laser,
            device: d.device,
        };
        let offers = |k: driver::TransportKind| manifest.transport.kinds.contains(&k);
        // The driver learns how it is reached (e.g. Ruida: packets with a checksum only over UDP)
        let via = match kind.as_str() {
            "serial" => "serial",
            "usb" => "usb",
            "tcp" if offers(driver::TransportKind::Tcp) => "tcp",
            _ => "udp",
        };
        let mut cfg = cfg;
        if let serde_json::Value::Object(m) = &mut cfg.device {
            m.insert("transport".into(), via.into());
        }
        match kind.as_str() {
            "serial" if offers(driver::TransportKind::Serial) => {
                if port.trim().is_empty() {
                    return Err("Keine Schnittstelle gewählt".into());
                }
                let p = crate::serial_transport::open(port.trim(), baud.max(1200), dtr).map_err(|e| format!("{}: {e}", port.trim()))?;
                let s = driver::DriverStreamer::connect(rt, manifest, driver::IoTransport(p), events, busy, cfg)?;
                std::thread::spawn(move || s.run(rx));
            }
            "usb" if offers(driver::TransportKind::Usb) => {
                let spec = manifest.transport.usb.clone().ok_or("transport.usb fehlt")?;
                let tr = driver::UsbTransport::open(&spec, usb_device.as_deref().unwrap_or(""))?;
                let s = driver::DriverStreamer::connect(rt, manifest, tr, events, busy, cfg)?;
                std::thread::spawn(move || s.run(rx));
            }
            // Network: TCP when the driver offers it, otherwise UDP
            "tcp" if offers(driver::TransportKind::Tcp) => {
                let addr = (host.trim(), tcp_port)
                    .to_socket_addrs()
                    .map_err(|e| format!("{}: {e}", host.trim()))?
                    .next()
                    .ok_or_else(|| format!("{}: Adresse nicht gefunden", host.trim()))?;
                let sock = TcpStream::connect_timeout(&addr, Duration::from_secs(5)).map_err(|e| format!("{addr}: {e}"))?;
                sock.set_read_timeout(Some(Duration::from_millis(20))).map_err(|e| e.to_string())?;
                sock.set_write_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
                let _ = sock.set_nodelay(true);
                let s = driver::DriverStreamer::connect(rt, manifest, driver::IoTransport(sock), events, busy, cfg)?;
                std::thread::spawn(move || s.run(rx));
            }
            "tcp" if offers(driver::TransportKind::Udp) => {
                let tr = driver::UdpTransport::connect(host.trim(), tcp_port, manifest.transport.local_port)?;
                let s = driver::DriverStreamer::connect(rt, manifest, tr, events, busy, cfg)?;
                std::thread::spawn(move || s.run(rx));
            }
            _ => return Err(format!("Das Treiber-Plugin unterstützt die Verbindungsart „{kind}“ nicht.")),
        }
        *state.tx.lock().unwrap() = Some(tx);
        return Ok(());
    }

    if fw.as_deref() == Some("ruida") {
        let magic = match ruida_magic.as_deref() {
            Some("88") => Some(0x88),
            Some("11") => Some(0x11),
            Some("38") => Some(0x38),
            _ => None,
        };
        let rcfg = crate::ruida_link::RuidaConfig {
            bed_w: bed_w.unwrap_or(600.0).max(10.0),
            bed_h: bed_h.unwrap_or(400.0).max(10.0),
            origin: ruida_origin.unwrap_or_else(|| "top-right".into()),
            magic,
        };
        match kind.as_str() {
            "serial" => {
                if port.trim().is_empty() {
                    return Err("Keine Schnittstelle gewählt".into());
                }
                let p = crate::serial_transport::open(port.trim(), baud.max(9600), dtr)
                    .map_err(|e| format!("{}: {e}", port.trim()))?;
                let tr = crate::ruida_link::SerialRuidaTransport::new(p);
                let streamer = crate::ruida_link::RuidaStreamer::connect(tr, events, busy, rcfg)?;
                std::thread::spawn(move || streamer.run(rx));
            }
            "tcp" | "udp" => {
                let dport = ruida_port.unwrap_or(50200);
                let jport = ruida_jog_port.unwrap_or(50207);
                let tr = crate::ruida_link::UdpTransport::connect(host.trim(), dport, jport)?;
                let streamer = crate::ruida_link::RuidaStreamer::connect(tr, events, busy, rcfg)?;
                std::thread::spawn(move || streamer.run(rx));
            }
            _ => return Err(format!("Verbindungsart „{kind}“ wird für Ruida nicht unterstützt.")),
        }
        *state.tx.lock().unwrap() = Some(tx);
        return Ok(());
    }

    match kind.as_str() {
        "serial" => {
            if port.trim().is_empty() {
                return Err("Keine Schnittstelle gewählt".into());
            }
            let p = crate::serial_transport::open(port.trim(), baud, dtr)
                .map_err(|e| format!("{}: {e}", port.trim()))?;
            std::thread::spawn(move || Streamer::new(p, events, busy, Protocol { telnet: false, sync, realtime, poll, rx_buffer }).with_serial_retries().run(rx));
        }
        "tcp" => {
            let addr = (host.trim(), tcp_port)
                .to_socket_addrs()
                .map_err(|e| format!("{}: {e}", host.trim()))?
                .next()
                .ok_or_else(|| format!("{}: Adresse nicht gefunden", host.trim()))?;
            let s = TcpStream::connect_timeout(&addr, Duration::from_secs(5)).map_err(|e| format!("{addr}: {e}"))?;
            s.set_read_timeout(Some(Duration::from_millis(10))).map_err(|e| e.to_string())?;
            s.set_write_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
            let _ = s.set_nodelay(true);
            std::thread::spawn(move || Streamer::new(s, events, busy, Protocol { telnet: true, sync, realtime, poll, rx_buffer }).run(rx));
        }
        "ws" => {
            let ws = crate::ws::connect(&host, tcp_port)?;
            std::thread::spawn(move || Streamer::new(ws, events, busy, Protocol { telnet: false, sync, realtime, poll, rx_buffer }).run(rx));
        }
        _ => return Err(format!("Unbekannte Verbindungsart „{kind}“")),
    }
    *state.tx.lock().unwrap() = Some(tx);
    Ok(())
}

#[tauri::command]
pub async fn machine_disconnect(state: State<'_, Machine>, fire_session: Option<u64>, fire_smoothie: Option<bool>) -> Result<(), String> {
    let tx = state.tx.lock().map_err(|e| e.to_string())?.take();
    if let Some(tx) = tx {
        if let Some(session) = fire_session {
            let (reply, received) = channel();
            // Taking tx prevents late invocations from targeting the closing connection.
            if tx.send(Cmd::FireClose { session, smoothie: fire_smoothie == Some(true), reply }).is_err() { return Ok(()); }
            return fire_response(received).await;
        }
        let _ = tx.send(Cmd::Close);
    }
    Ok(())
}

#[tauri::command]
pub async fn machine_send(state: State<'_, Machine>, line: String, fire_session: Option<u64>) -> Result<(), String> {
    if state.busy.load(Ordering::SeqCst) {
        return Err("Während ein Job läuft, sind keine Befehle möglich.".into());
    }
    state.send(match fire_session {
        Some(session) => Cmd::FireLine { session, line },
        None => Cmd::Line(line),
    })
}

#[tauri::command]
pub async fn machine_realtime(state: State<'_, Machine>, byte: u8) -> Result<(), String> {
    state.send(Cmd::Realtime(byte))
}

#[tauri::command]
pub async fn machine_job(state: State<'_, Machine>, lines: Vec<String>, return_at: Option<usize>) -> Result<(), String> {
    if state.busy.load(Ordering::SeqCst) {
        return Err("Es läuft bereits ein Job.".into());
    }
    match return_at {
        Some(index) if lines.get(index).is_some_and(|line| line == "G0" || line.starts_with("G0 ")) => state.send(Cmd::Frame(lines, index)),
        Some(_) => Err("Ungültige Rückfahrt.".into()),
        None => state.send(Cmd::Job(lines)),
    }
}

#[tauri::command]
pub async fn machine_ruida_job(state: State<'_, Machine>, data: Vec<u8>) -> Result<(), String> {
    if state.busy.load(Ordering::SeqCst) {
        return Err("Es läuft bereits ein Job.".into());
    }
    state.send(Cmd::RuidaJob(data))
}

/// Laser job for a driver plugin: JSON input of its encodeJob (moves, layers); the machine thread checks it
#[tauri::command]
pub async fn machine_driver_job(state: State<'_, Machine>, input: String) -> Result<(), String> {
    if state.busy.load(Ordering::SeqCst) {
        return Err("Es läuft bereits ein Job.".into());
    }
    state.send(Cmd::DriverJob(input))
}

/// Encodes a job with a driver plugin without a connection, for "save job": the bytes of encodeJob
#[tauri::command]
pub async fn driver_encode(driver: DriverArgs, input: String, bed_w: f64, bed_h: f64) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (manifest, mut rt) = load_driver(&driver)?;
        if !manifest.can(driver::Capability::Job) {
            return Err("Der Treiber unterstützt keine Laser-Jobs".to_string());
        }
        let mut job: serde_json::Value = serde_json::from_str(&input).map_err(|_| "Job-Daten sind kein JSON".to_string())?;
        // A file never fires by itself, so the laser lock doesn't apply; the work area does
        let cfg = driver::DriverConfig { bed_w, bed_h, laser_enabled: true, device: driver.device.clone() };
        driver::check_job(&job, &cfg)?;
        if let serde_json::Value::Object(m) = &mut job {
            let mut device = driver.device.clone();
            if let serde_json::Value::Object(d) = &mut device {
                d.insert("transport".into(), "file".into());
            }
            m.insert("device".into(), device);
        }
        let out = rt.call("encodeJob", &job).map_err(|e| format!("Treiber-Fehler: {e}"))?;
        // The app passes device.transport "file": a driver answers with the file's bytes (packets are joined)
        let bytes: Vec<u8> = driver::job_parts(&out, usize::MAX).map_err(|e| format!("Treiber-Fehler: {e}"))?.concat();
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Job mit G-Code oder Ruida-Daten, die der Rust-Kern schon vorbereitet hat (native::gcode_prepare / ruida_prepare)
#[tauri::command]
pub async fn machine_job_prepared(state: State<'_, Machine>, native: State<'_, Arc<crate::native::Native>>, id: u32) -> Result<(), String> {
    if state.busy.load(Ordering::SeqCst) {
        return Err("Es läuft bereits ein Job.".into());
    }
    if let Some(rd) = native.ruida_opt(id) {
        return state.send(Cmd::RuidaJob(rd.as_ref().clone()));
    }
    let lines = native.gcode(id)?;
    state.send(Cmd::Job(lines.as_ref().clone()))
}

#[tauri::command]
pub async fn machine_pause(state: State<'_, Machine>) -> Result<(), String> {
    state.send(Cmd::Pause)
}

#[tauri::command]
pub async fn machine_resume(state: State<'_, Machine>) -> Result<(), String> {
    state.send(Cmd::Resume)
}

#[tauri::command]
pub async fn machine_stop(state: State<'_, Machine>, fire_session: Option<u64>, fire_smoothie: Option<bool>) -> Result<(), String> {
    if let Some(session) = fire_session {
        let (reply, received) = channel();
        state.send(Cmd::FireStop { session, smoothie: fire_smoothie == Some(true), reply })?;
        // A timeout would let confirmation race an activation still waiting in native code.
        // Smoothie replies only after the off ACK. Teardown drops the reply;
        // write errors also tear down its queue.
        fire_response(received).await
    } else {
        state.send(Cmd::Stop)
    }
}

#[tauri::command]
pub async fn machine_set_keep_awake(state: State<'_, Machine>, mode: String) -> Result<(), String> {
    state.keep_awake.set_mode(KeepAwakeMode::parse(&mode)?);
    Ok(())
}

async fn fire_response(received: std::sync::mpsc::Receiver<Result<(), String>>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || received.recv().map_err(|_| "Verbindung getrennt".to_string())?)
        .await.map_err(|e| e.to_string())?
}
