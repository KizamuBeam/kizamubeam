//! Machine thread for a driver plugin (issue #616). Takes the same `stream::Cmd` as the G-code and Ruida
//! streamers and reports through `stream::Events`, so the app treats a plugin driver like any firmware.
//!
//! The host keeps everything that makes a laser safe; the plugin only translates:
//! - Stop writes the stop sequence straight to the port and never calls the plugin, so it works when the
//!   driver hangs, crashed or ran out of fuel. The sequence comes from the manifest, or from the driver's
//!   answer to `connect` (kept for the whole connection).
//! - Every job is checked against the work area before the plugin sees it, and refused while the device is
//!   in laser-off mode (unsigned drivers until the user unlocks them per device).
//! - Live lines that would fire the laser (S > 0) and test fire are refused outright.
//! - A driver error during a job sends the stop sequence and ends the job.

use super::manifest::{parse_hex, to_hex, Capability, DriverManifest, Session};
use super::program::{self, Op, Until};
use super::runtime::{DriverError, DriverRuntime};
use crate::stream::{Cmd, Events};
use kizamubeam_core::ruida::{parse_feed, parse_jog_or_move};
use serde_json::{json, Value};
use std::io::{ErrorKind, Read, Write};
use std::net::UdpSocket;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Default wait for a command's reply when the driver names none
const REPLY_WAIT: Duration = Duration::from_millis(500);
/// Longest reply wait a driver may ask for
const MAX_REPLY_WAIT: Duration = Duration::from_secs(10);
/// Largest reply a driver may ask to read for one command
const MAX_REPLY_BYTES: usize = 64 * 1024;
/// Default feed for live moves without F (mm/min)
const DEFAULT_FEED: f64 = 6000.0;
/// Tolerance of the work-area check (mm)
const BOUNDS_EPS: f64 = 1e-3;
/// Driver errors in a row while polling before the console hears about it (and a running job ends)
const POLL_ERRORS_REPORTED: u32 = 3;
/// Status replies in a row without a state before a running job ends (the state would never leave "Run")
const STATELESS_POLLS_FATAL: u32 = 20;
/// Distance (mm) within which a frame corner counts as reached
const REACHED_MM: f64 = 0.1;
/// After the stop sequence: how long replies still arriving are read and dropped, so the next command's
/// reply isn't one meant for the stop or for the job it ended
const STOP_DRAIN: Duration = Duration::from_millis(60);
/// Slice of a long wait in a job program between two checks for Stop
const WAIT_SLICE: Duration = Duration::from_millis(50);
/// Longest a driver-encoded frame may take (it is traced by the controller, the host only waits for Idle)
const FRAME_LIMIT: Duration = Duration::from_secs(600);

/// The port, owned by the host. Implementations read with a short timeout of their own.
pub trait DriverTransport: Send {
    fn send(&mut self, data: &[u8]) -> Result<(), String>;
    /// Reads what arrives within `wait`; returns early once `want` bytes are there (`want` 0: wait the whole time)
    fn recv(&mut self, want: usize, wait: Duration) -> Result<Vec<u8>, String>;
    /// Writes on another endpoint of the device (USB `transport.usb.endpoints`); `None` is `send`
    fn send_on(&mut self, ep: Option<u8>, data: &[u8]) -> Result<(), String> {
        match ep {
            None => self.send(data),
            Some(e) => Err(format!("Endpunkt {e:02x} gibt es nur über USB")),
        }
    }
    /// Reads from another endpoint of the device; `None` is `recv`
    fn recv_on(&mut self, ep: Option<u8>, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
        match ep {
            None => self.recv(want, wait),
            Some(e) => Err(format!("Endpunkt {e:02x} gibt es nur über USB")),
        }
    }
}

/// Serial port or TCP stream; the caller sets a short read timeout on it (e.g. 20 ms)
pub struct IoTransport<P: Read + Write + Send>(pub P);

impl<P: Read + Write + Send> DriverTransport for IoTransport<P> {
    fn send(&mut self, data: &[u8]) -> Result<(), String> {
        self.0.write_all(data).and_then(|_| self.0.flush()).map_err(|e| e.to_string())
    }

    fn recv(&mut self, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
        let end = Instant::now() + wait;
        let mut out = Vec::new();
        let mut buf = [0u8; 4096];
        while Instant::now() < end && (want == 0 || out.len() < want) {
            match self.0.read(&mut buf) {
                Ok(0) => return Err("Verbindung geschlossen".into()),
                Ok(n) => out.extend_from_slice(&buf[..n]),
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(out)
    }
}

/// UDP: one datagram per send, replies from the connected peer only
pub struct UdpTransport(pub UdpSocket);

impl UdpTransport {
    /// `local_port`: receive on this port (falls back to any port when it is taken)
    pub fn connect(host: &str, port: u16, local_port: Option<u16>) -> Result<Self, String> {
        let sock = match local_port.map(|p| UdpSocket::bind(("0.0.0.0", p))) {
            Some(Ok(s)) => s,
            _ => UdpSocket::bind("0.0.0.0:0").map_err(|e| e.to_string())?,
        };
        sock.connect((host, port)).map_err(|e| e.to_string())?;
        sock.set_read_timeout(Some(Duration::from_millis(20))).map_err(|e| e.to_string())?;
        Ok(UdpTransport(sock))
    }
}

impl DriverTransport for UdpTransport {
    fn send(&mut self, data: &[u8]) -> Result<(), String> {
        self.0.send(data).map(|_| ()).map_err(|e| e.to_string())
    }

    fn recv(&mut self, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
        let end = Instant::now() + wait;
        let mut out = Vec::new();
        let mut buf = [0u8; 65536];
        while Instant::now() < end && (want == 0 || out.len() < want) {
            match self.0.recv(&mut buf) {
                Ok(n) => out.extend_from_slice(&buf[..n]),
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok(out)
    }
}

#[derive(Clone, Debug)]
pub struct DriverConfig {
    pub bed_w: f64,
    pub bed_h: f64,
    /// Off: jobs (and anything that fires) are refused. Unsigned drivers start off until the user unlocks them
    pub laser_enabled: bool,
    /// Device settings passed to the driver (`connect`, `encodeJob`)
    pub device: Value,
}

/// One write of an encoded command and how to read its reply
struct Step {
    send: Vec<u8>,
    /// Endpoint to write on (USB), None: the transport's own
    ep: Option<u8>,
    reply_bytes: usize,
    reply_wait: Duration,
    reply_ep: Option<u8>,
    /// Pause after the step, before the next one (e.g. a chip that needs time per command)
    delay: Duration,
}

/// Longest pause after one step
const MAX_STEP_DELAY: Duration = Duration::from_secs(2);

/// A command the driver encoded: one step (`send`) or several (`steps`), e.g. three memory reads for a status
struct Encoded {
    steps: Vec<Step>,
    multi: bool,
    session: Option<Value>,
    /// A program instead of steps (jog, move, home, pause, resume, jobEnd), e.g. packets the controller confirms
    program: Option<Vec<Op>>,
}

/// Live commands that may answer with a `program` (frame has its own path)
const PROGRAM_COMMANDS: [&str; 6] = ["jog", "move", "home", "pause", "resume", "jobEnd"];

/// Most steps one command may have
const MAX_STEPS: usize = 16;
/// Most steps of `connect` and `jobEnd` (a galvo board takes its 65 × 65 correction table line by line)
const MAX_CONNECT_STEPS: usize = 8192;

enum End {
    Stopped,
    Closed,
    Failed(String),
}

pub struct DriverStreamer<T: DriverTransport, E: Events> {
    rt: DriverRuntime,
    manifest: DriverManifest,
    port: T,
    events: E,
    busy: Arc<AtomicBool>,
    cfg: DriverConfig,
    state: String,
    mpos: Option<[f64; 2]>,
    poll_errors: u32,
    stateless_polls: u32,
    /// Commands that arrived while a job was being uploaded, acted on once the upload is through
    deferred: Vec<Cmd>,
    /// Stop sequence and acknowledgement bytes of this connection (manifest, or the driver's `session`)
    stop_bytes: Vec<u8>,
    ack: Option<u8>,
    nak: Option<u8>,
}

fn hex_field(v: &Value, key: &str) -> Result<Vec<u8>, String> {
    match v.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::String(s)) => parse_hex(s).ok_or_else(|| format!("{key}: hex expected")),
        Some(_) => Err(format!("{key}: hex expected")),
    }
}

/// The states a driver may report
fn is_state(s: &str) -> bool {
    matches!(s, "Idle" | "Run" | "Hold" | "Alarm" | "Home")
}

/// G-code lines the host answers itself as harmless (units, modes, comments)
fn is_noop_line(line: &str) -> bool {
    let t = line.trim();
    t.is_empty()
        || t.starts_with(';')
        || t.starts_with('(')
        || matches!(t, "G21" | "G90" | "G91" | "G17" | "G94" | "M5" | "M9" | "M2" | "M30")
}

fn fires_laser(line: &str) -> bool {
    let up = line.to_ascii_uppercase();
    up.split_whitespace().any(|t| t == "M3" || t == "M4" || t == "M03" || t == "M04")
        || up.split_whitespace().filter_map(|t| t.strip_prefix('S').and_then(|v| v.parse::<f64>().ok())).any(|s| s > 0.0)
}

/// Checks the job input before the driver sees it: every point inside the work area, nothing that fires
/// while the laser is locked. Returns the number of moves.
pub fn check_job(input: &Value, cfg: &DriverConfig) -> Result<usize, String> {
    let moves = input.get("moves").ok_or("Job ohne Bewegungen")?;
    let nums = |k: &str| -> Result<Vec<f64>, String> {
        moves
            .get(k)
            .and_then(|a| a.as_array())
            .ok_or_else(|| format!("Bewegungsliste ohne {k}"))?
            .iter()
            .map(|v| v.as_f64().filter(|f| f.is_finite()).ok_or_else(|| format!("Ungültiger Wert in {k}")))
            .collect()
    };
    let (x, y, s) = (nums("x")?, nums("y")?, nums("s")?);
    if x.len() != y.len() || x.len() != s.len() {
        return Err("Bewegungsliste: x, y und s sind verschieden lang".into());
    }
    for i in 0..x.len() {
        if x[i] < -BOUNDS_EPS || y[i] < -BOUNDS_EPS || x[i] > cfg.bed_w + BOUNDS_EPS || y[i] > cfg.bed_h + BOUNDS_EPS {
            return Err(format!("Job liegt außerhalb der Arbeitsfläche ({:.1}, {:.1} mm)", x[i], y[i]));
        }
    }
    if !cfg.laser_enabled && s.iter().any(|&p| p > 0.0) {
        return Err("Laser für diesen Treiber gesperrt: erst in den Geräteeinstellungen freigeben".into());
    }
    Ok(x.len())
}

impl<T: DriverTransport, E: Events> DriverStreamer<T, E> {
    /// Opens the session: the driver may send a handshake (`encodeCommand({cmd: "connect"})`) and must
    /// accept the reply in `decode`.
    pub fn connect(rt: DriverRuntime, manifest: DriverManifest, port: T, events: E, busy: Arc<AtomicBool>, cfg: DriverConfig) -> Result<Self, String> {
        manifest.validate()?;
        let (stop_bytes, ack, nak) = (manifest.stop_bytes(), manifest.ack_byte(), manifest.nak_byte());
        let mut s = DriverStreamer { rt, manifest, port, events, busy, cfg, state: "Idle".into(), mpos: None, poll_errors: 0, stateless_polls: 0, deferred: Vec::new(), stop_bytes, ack, nak };
        let device = s.cfg.device.clone();
        match s.command(json!({ "cmd": "connect", "device": device })) {
            Ok(Some(reply)) if reply.get("ok") == Some(&Value::Bool(false)) => {
                let msg = reply.get("message").and_then(|m| m.as_str()).unwrap_or("Steuerung antwortet nicht wie erwartet");
                Err(msg.chars().take(200).collect())
            }
            Ok(_) => Ok(s),
            Err(e) => Err(e),
        }
    }

    pub fn run(mut self, rx: Receiver<Cmd>) {
        let _ = self.poll();
        let interval = Duration::from_millis(self.manifest.poll_ms);
        let mut last_poll = Instant::now();
        loop {
            let wait = interval.saturating_sub(last_poll.elapsed());
            match rx.recv_timeout(wait) {
                Ok(Cmd::Close) | Err(RecvTimeoutError::Disconnected) => return self.close(),
                Ok(cmd) => {
                    if !self.handle_cmd(cmd, &rx) {
                        return self.close();
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            if last_poll.elapsed() >= interval {
                let _ = self.poll();
                last_poll = Instant::now();
            }
        }
    }

    fn close(&mut self) {
        if self.busy.load(Ordering::SeqCst) {
            self.stop();
        }
        self.busy.store(false, Ordering::SeqCst);
        self.events.closed(None);
    }

    /// Host-owned stop: manifest bytes, no plugin call
    fn stop(&mut self) {
        let bytes = self.stop_bytes.clone();
        if let Err(e) = self.port.send(&bytes) {
            self.events.line(&format!("[Treiber] Stopp konnte nicht gesendet werden: {e}"));
        }
        let _ = self.port.recv(0, STOP_DRAIN);
        self.busy.store(false, Ordering::SeqCst);
        self.state = "Idle".into();
        self.emit_status();
    }

    fn driver_err(e: DriverError) -> String {
        format!("Treiber-Fehler: {e}")
    }

    fn encode(&mut self, cmd: &Value) -> Result<Option<Encoded>, String> {
        let out = self.rt.call("encodeCommand", cmd).map_err(Self::driver_err)?;
        if out.is_null() {
            return Ok(None);
        }
        let step = |v: &Value| -> Result<Step, String> {
            let send = hex_field(v, "send").map_err(Self::driver_err_str)?;
            let reply_bytes = v.get("replyBytes").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            let reply_ms = v.get("replyMs").and_then(|v| v.as_u64());
            let delay = v.get("delayMs").and_then(|v| v.as_u64()).map(Duration::from_millis).unwrap_or_default();
            Ok(Step {
                send,
                ep: program::endpoint(v, "ep", false).map_err(Self::driver_err_str)?,
                reply_bytes: reply_bytes.min(MAX_REPLY_BYTES),
                reply_wait: reply_ms.map(Duration::from_millis).unwrap_or(REPLY_WAIT).min(MAX_REPLY_WAIT),
                reply_ep: program::endpoint(v, "replyEp", true).map_err(Self::driver_err_str)?,
                delay: delay.min(MAX_STEP_DELAY),
            })
        };
        if out.get("program").is_some() {
            let name = cmd.get("cmd").and_then(|c| c.as_str()).unwrap_or("");
            if !PROGRAM_COMMANDS.contains(&name) {
                return Err(Self::driver_err_str(format!("program is not allowed in the answer to {name}")));
            }
            let ops = program::parse(&out).map_err(Self::driver_err_str)?;
            return Ok(Some(Encoded { steps: Vec::new(), multi: true, session: None, program: ops }));
        }
        let max = match cmd.get("cmd").and_then(|c| c.as_str()) {
            Some("connect" | "jobEnd") => MAX_CONNECT_STEPS,
            _ => MAX_STEPS,
        };
        let (steps, multi) = match out.get("steps") {
            Some(Value::Array(list)) if !list.is_empty() && list.len() <= max => (list.iter().map(step).collect::<Result<Vec<_>, _>>()?, true),
            Some(_) => return Err(Self::driver_err_str(format!("steps: 1 … {max} entries expected"))),
            None => (vec![step(&out)?], false),
        };
        Ok(Some(Encoded { steps, multi, session: out.get("session").cloned(), program: None }))
    }

    fn driver_err_str(e: String) -> String {
        format!("Treiber-Fehler: {e}")
    }

    /// Encodes a live command, writes it, reads the reply and lets the driver decode it.
    /// `Ok(None)`: the driver doesn't support the command.
    fn command(&mut self, cmd: Value) -> Result<Option<Value>, String> {
        let Some(enc) = self.encode(&cmd)? else { return Ok(None) };
        let name = cmd.get("cmd").and_then(|c| c.as_str());
        if let Some(ops) = &enc.program {
            // Runs to its end: Stop arrives through the command queue and is acted on afterwards (live commands are
            // short; a job's own program is the one that checks for Stop)
            let (_keep, none) = std::sync::mpsc::channel();
            return match self.run_program(ops, &none, false) {
                Ok(()) => Ok(Some(Value::Null)),
                Err(End::Failed(e)) => Err(e),
                Err(End::Stopped | End::Closed) => Err("abgebrochen".into()),
            };
        }
        if let Some(v) = &enc.session {
            if name != Some("connect") {
                return Err(Self::driver_err_str("session only in the answer to connect".into()));
            }
            let s = Session::from_value(v).map_err(Self::driver_err_str)?;
            if let Some(stop) = s.stop {
                self.stop_bytes = stop;
            }
            if let Some(a) = s.ack {
                self.ack = a;
            }
            if let Some(n) = s.nak {
                self.nak = n;
            }
        }
        let mut rxs = Vec::with_capacity(enc.steps.len());
        let mut any_reply = false;
        for st in &enc.steps {
            if !st.send.is_empty() {
                self.port.send_on(st.ep, &st.send)?;
            }
            // A single-step status always reads (the driver may leave replyBytes out); steps say what they want
            if st.reply_bytes > 0 || (!enc.multi && name == Some("status")) {
                any_reply = true;
                rxs.push(to_hex(&self.port.recv_on(st.reply_ep, st.reply_bytes, st.reply_wait)?));
            } else {
                rxs.push(String::new());
            }
            if !st.delay.is_zero() {
                std::thread::sleep(st.delay);
            }
        }
        if !any_reply {
            return Ok(Some(Value::Null));
        }
        let rx: String = rxs.concat();
        let decoded = self.rt.call("decode", &json!({ "cmd": name, "rx": rx, "rxs": rxs })).map_err(Self::driver_err)?;
        self.apply(&decoded);
        Ok(Some(decoded))
    }

    /// State, position and messages from a decoded reply
    fn apply(&mut self, d: &Value) {
        if let Some(st) = d.get("state").and_then(|s| s.as_str()) {
            if is_state(st) {
                self.state = st.to_string();
            }
        }
        if let Some(p) = d.get("pos").and_then(|p| p.as_array()) {
            if let (Some(x), Some(y)) = (p.first().and_then(|v| v.as_f64()), p.get(1).and_then(|v| v.as_f64())) {
                if x.is_finite() && y.is_finite() {
                    self.mpos = Some([x, y]);
                }
            }
        }
        if let Some(m) = d.get("message").and_then(|m| m.as_str()) {
            let m: String = m.chars().take(200).collect();
            self.events.line(&format!("[Treiber] {m}"));
        }
    }

    /// Asks for status and reports it; the last error when the poll failed
    fn poll(&mut self) -> Option<String> {
        if !self.manifest.can(Capability::Status) {
            return None;
        }
        let err = match self.command(json!({ "cmd": "status" })) {
            Ok(reply) => {
                self.poll_errors = 0;
                // Replies without a state (a lost packet, or a driver that never reports one) are counted apart
                // from errors: a few in a row are normal, an endless run means the host is blind
                let has_state = reply.as_ref().and_then(|r| r.get("state")).and_then(|s| s.as_str()).is_some_and(is_state);
                self.stateless_polls = if has_state { 0 } else { self.stateless_polls + 1 };
                None
            }
            Err(e) => {
                self.poll_errors += 1;
                if self.poll_errors == POLL_ERRORS_REPORTED {
                    self.events.line(&format!("[Treiber] Statusabfrage: {e}"));
                }
                Some(e)
            }
        };
        self.emit_status();
        err
    }

    fn emit_status(&self) {
        match self.mpos {
            Some([x, y]) => self.events.line(&format!("<{}|MPos:{x:.3},{y:.3},0.000|WPos:{x:.3},{y:.3},0.000>", self.state)),
            None => self.events.line(&format!("<{}>", self.state)),
        }
    }

    fn handle_cmd(&mut self, cmd: Cmd, rx: &Receiver<Cmd>) -> bool {
        match cmd {
            Cmd::Close => return false,
            Cmd::Stop | Cmd::Realtime(0x18) => self.stop(),
            Cmd::Pause | Cmd::Realtime(b'!') => self.simple("pause", Capability::Pause, Some("Hold")),
            Cmd::Resume | Cmd::Realtime(b'~') => self.simple("resume", Capability::Pause, Some("Run")),
            Cmd::Realtime(b'?') => {
                let _ = self.poll();
            }
            Cmd::Realtime(_) => {}
            Cmd::Line(line) => self.handle_line(line.trim(), rx),
            Cmd::FireLine { .. } => self.events.line("error: Testfeuer wird von Treiber-Plugins nicht unterstützt"),
            Cmd::FireStop { reply, .. } => {
                let _ = reply.send(Err("Testfeuer nicht unterstützt".into()));
            }
            Cmd::FireClose { reply, .. } => {
                let _ = reply.send(Err("Testfeuer nicht unterstützt".into()));
                return false;
            }
            Cmd::Frame(lines, return_at) => {
                let lines = lines[..return_at.min(lines.len())].to_vec();
                if self.manifest.can(Capability::Frame) {
                    return self.run_frame(&lines, rx);
                }
                return self.run_lines(&lines, rx);
            }
            Cmd::Job(lines) => return self.run_lines(&lines, rx),
            Cmd::RuidaJob(_) => self.events.done(false, "Ruida-Daten passen nicht zu diesem Treiber"),
            Cmd::DriverJob(input) => return self.run_job(&input, rx),
        }
        true
    }

    fn simple(&mut self, name: &str, cap: Capability, state: Option<&str>) {
        if !self.manifest.can(cap) {
            self.events.line(&format!("error: Der Treiber unterstützt „{name}“ nicht"));
            return;
        }
        match self.command(json!({ "cmd": name })) {
            Ok(Some(_)) => {
                if let Some(s) = state {
                    self.state = s.into();
                }
                self.emit_status();
            }
            Ok(None) => self.events.line(&format!("error: Der Treiber unterstützt „{name}“ nicht")),
            Err(e) => self.events.line(&format!("error: {e}")),
        }
    }

    fn handle_line(&mut self, line: &str, rx: &Receiver<Cmd>) {
        if line == "$H" {
            if !self.manifest.can(Capability::Home) {
                self.events.line("error: Der Treiber unterstützt Referenzfahrt nicht");
                return;
            }
            match self.command(json!({ "cmd": "home" })) {
                Ok(Some(_)) => self.events.line("ok"),
                Ok(None) => self.events.line("error: Der Treiber unterstützt Referenzfahrt nicht"),
                Err(e) => self.events.line(&format!("error: {e}")),
            }
            return;
        }
        if is_noop_line(line) {
            self.events.line("ok");
            return;
        }
        if fires_laser(line) {
            self.events.line(&format!("error: Treiber-Plugins schalten den Laser nur im Job ein: {line}"));
            return;
        }
        if let Some((rel, x, y)) = parse_jog_or_move(line) {
            let feed = parse_feed(line).unwrap_or(DEFAULT_FEED);
            let cmd = if rel || line.starts_with("$J=") && line.contains("G91") {
                if !self.manifest.can(Capability::Jog) {
                    self.events.line("error: Der Treiber unterstützt Joggen nicht");
                    return;
                }
                json!({ "cmd": "jog", "dx": x.unwrap_or(0.0), "dy": y.unwrap_or(0.0), "feed": feed })
            } else {
                if !self.manifest.can(Capability::Move) {
                    self.events.line("error: Der Treiber unterstützt Fahren zu einer Position nicht");
                    return;
                }
                let [cx, cy] = self.mpos.unwrap_or([0.0, 0.0]);
                let (tx, ty) = (x.unwrap_or(cx), y.unwrap_or(cy));
                if tx < -BOUNDS_EPS || ty < -BOUNDS_EPS || tx > self.cfg.bed_w + BOUNDS_EPS || ty > self.cfg.bed_h + BOUNDS_EPS {
                    self.events.line("error: Ziel liegt außerhalb der Arbeitsfläche");
                    return;
                }
                json!({ "cmd": "move", "x": tx, "y": ty, "feed": feed })
            };
            let _ = rx;
            match self.command(cmd) {
                Ok(Some(_)) => self.events.line("ok"),
                Ok(None) => self.events.line("error: Der Treiber unterstützt diese Bewegung nicht"),
                Err(e) => self.events.line(&format!("error: {e}")),
            }
            return;
        }
        self.events.line(&format!("error: Der Treiber unterstützt diesen Befehl nicht: {line}"));
    }

    /// The absolute targets (x, y, feed) of a frame's laser-off G-code; an error for anything else or a target
    /// outside the work area
    fn frame_targets(&self, lines: &[String]) -> Result<Vec<(f64, f64, f64)>, String> {
        let mut targets = Vec::new();
        let [mut x, mut y] = self.mpos.unwrap_or([0.0, 0.0]);
        let mut rel = false;
        for l in lines.iter().map(|l| l.trim()) {
            if l == "G91" {
                rel = true;
                continue;
            }
            if l == "G90" {
                rel = false;
                continue;
            }
            if is_noop_line(l) {
                continue;
            }
            if fires_laser(l) {
                return Err("Treiber-Plugins fahren Rahmen nur mit ausgeschaltetem Laser".into());
            }
            let Some((r, tx, ty)) = parse_jog_or_move(l) else {
                return Err(format!("Der Treiber unterstützt diesen Befehl nicht: {l}"));
            };
            let r = r || rel;
            x = if r { x + tx.unwrap_or(0.0) } else { tx.unwrap_or(x) };
            y = if r { y + ty.unwrap_or(0.0) } else { ty.unwrap_or(y) };
            if x < -BOUNDS_EPS || y < -BOUNDS_EPS || x > self.cfg.bed_w + BOUNDS_EPS || y > self.cfg.bed_h + BOUNDS_EPS {
                return Err("Rahmen liegt außerhalb der Arbeitsfläche".into());
            }
            targets.push((x, y, parse_feed(l).unwrap_or(DEFAULT_FEED)));
        }
        Ok(targets)
    }

    /// Frames and other laser-off G-code (G0/G1 without power): one absolute move at a time, each waited for
    fn run_lines(&mut self, lines: &[String], rx: &Receiver<Cmd>) -> bool {
        if !self.manifest.can(Capability::Move) {
            self.events.done(false, "Der Treiber unterstützt Fahren zu einer Position nicht");
            return true;
        }
        let targets = match self.frame_targets(lines) {
            Ok(t) => t,
            Err(e) => {
                self.events.done(false, &e);
                return true;
            }
        };
        self.busy.store(true, Ordering::SeqCst);
        let total = targets.len();
        for (i, (tx, ty, feed)) in targets.into_iter().enumerate() {
            let from = self.mpos.unwrap_or([tx, ty]);
            match self.command(json!({ "cmd": "move", "x": tx, "y": ty, "feed": feed })) {
                Ok(Some(_)) => {}
                Ok(None) => return self.end(End::Failed("Der Treiber unterstützt Fahren zu einer Position nicht".into())),
                Err(e) => return self.end(End::Failed(e)),
            }
            let dist = ((tx - from[0]).powi(2) + (ty - from[1]).powi(2)).sqrt();
            let limit = Duration::from_secs_f64(dist / (feed / 60.0).max(1.0) * 2.0 + 5.0);
            if let Err(e) = self.wait_idle(rx, limit, Some([tx, ty])) {
                return self.end(e);
            }
            self.events.progress(i + 1, i + 1, total, 0);
        }
        self.busy.store(false, Ordering::SeqCst);
        self.events.done(true, "");
        true
    }

    /// A frame the driver encodes itself (capability `frame`): the path of corners as one command, e.g. a
    /// red-light preview traced by the controller. Answered like a job: with `send`/`steps` or a `program`,
    /// then the host waits for Idle. A driver that answers null gets the frame as one move per corner.
    fn run_frame(&mut self, lines: &[String], rx: &Receiver<Cmd>) -> bool {
        let targets = match self.frame_targets(lines) {
            Ok(t) => t,
            Err(e) => {
                self.events.done(false, &e);
                return true;
            }
        };
        if targets.is_empty() {
            self.events.done(true, "");
            return true;
        }
        let path: Vec<[f64; 2]> = targets.iter().map(|t| [t.0, t.1]).collect();
        let feed = targets.iter().map(|t| t.2).fold(0.0, f64::max);
        let cmd = json!({ "cmd": "frame", "path": path, "feed": feed, "device": self.cfg.device.clone() });
        let ops = match self.rt.call("encodeCommand", &cmd) {
            Ok(Value::Null) => return self.run_lines(lines, rx),
            Ok(out) => match command_ops(&out) {
                Ok(ops) => ops,
                Err(e) => {
                    self.events.done(false, &Self::driver_err_str(e));
                    return true;
                }
            },
            Err(e) => {
                self.events.done(false, &Self::driver_err(e));
                return true;
            }
        };
        self.busy.store(true, Ordering::SeqCst);
        self.state = "Run".into();
        if let Err(e) = self.run_program(&ops, rx, false) {
            return self.end(e);
        }
        match self.wait_idle(rx, FRAME_LIMIT, None) {
            Ok(()) => self.finish(true),
            Err(e) => self.end(e),
        }
    }

    /// Runs a job program (see `program`): Stop or Close end it between any two operations and inside every
    /// wait; other commands wait until it is through (they would land in the middle of the upload)
    fn run_program(&mut self, ops: &[Op], rx: &Receiver<Cmd>, report: bool) -> Result<(), End> {
        let total = ops.iter().filter(|o| o.sends()).count();
        let mut sent = 0;
        let mut shown = 0;
        // The last packet a packet operation wrote, for a late refusal
        let mut last_packet: Option<(Vec<u8>, Option<u8>)> = None;
        for op in ops {
            if let Some(e) = self.interrupted(rx, false) {
                return Err(e);
            }
            if op.sends() {
                sent += 1;
            }
            match op {
                Op::Send(b, ep) => self.port.send_on(*ep, b).map_err(End::Failed)?,
                Op::Packet { data, ep, req, at, ready, resend, fail, retries, every, wait, error } => {
                    self.send_packet(data, *ep, req, *at, (ready, resend, fail), *retries, *every, *wait, error.as_deref(), &mut last_packet, rx)?;
                }
                Op::Read { bytes, wait, ep } => {
                    self.port.recv_on(*ep, *bytes, *wait).map_err(End::Failed)?;
                }
                Op::Delay(d) => self.pause_for(*d, rx)?,
                Op::Expect { want, reject, wait, error, ep } => {
                    let deadline = Instant::now() + *wait;
                    let mut got: Vec<u8> = Vec::new();
                    loop {
                        if let Some(e) = self.interrupted(rx, false) {
                            return Err(e);
                        }
                        let left = deadline.saturating_duration_since(Instant::now());
                        got.extend(self.port.recv_on(*ep, 1, left.min(WAIT_SLICE)).map_err(End::Failed)?);
                        if program::contains(&got, want) {
                            break;
                        }
                        if reject.iter().any(|r| program::contains(&got, r)) {
                            return Err(End::Failed(error.clone().unwrap_or_else(|| format!("Steuerung lehnt ab: {}", to_hex(&got[got.len().saturating_sub(32)..])))));
                        }
                        if left.is_zero() {
                            return Err(End::Failed(error.clone().unwrap_or_else(|| "Steuerung antwortet nicht wie erwartet".into())));
                        }
                        if got.len() > 64 * 1024 {
                            got.drain(..got.len() - 1024);
                        }
                    }
                }
                Op::Poll { req, until, not, fail, live, every, wait, error } => {
                    let deadline = Instant::now() + *wait;
                    loop {
                        if *live {
                            // Between two parts of a job nothing is half written: pause and resume may go out
                            if let Some(e) = self.interrupted(rx, true) {
                                return Err(e);
                            }
                        }
                        let r = self.ask(req).map_err(End::Failed)?;
                        // A live poll, or one that waits for a state, is a status request: decoded and shown
                        let mut decoded: Option<String> = None;
                        if *live || matches!(until, Until::State(_)) {
                            let rx_hex = to_hex(&r);
                            match self.rt.call("decode", &json!({ "cmd": "status", "rx": rx_hex, "rxs": [rx_hex] })) {
                                Ok(d) => {
                                    decoded = d.get("state").and_then(|s| s.as_str()).filter(|s| is_state(s)).map(String::from);
                                    self.apply(&d);
                                }
                                Err(e) => return Err(End::Failed(Self::driver_err(e))),
                            }
                            self.emit_status();
                        }
                        let hit = match until {
                            Until::Byte { at, mask, value } => r.get(*at).map(|b| b & mask == *value),
                            // A reply without a state (garbled, none) is neither
                            Until::State(st) => decoded.as_ref().map(|d| d == st),
                        };
                        if hit.is_some_and(|h| h != *not) {
                            break;
                        }
                        if decoded.as_deref() == Some("Alarm") {
                            return Err(End::Failed("Steuerung meldet Alarm".into()));
                        }
                        if let (Until::Byte { at, .. }, false) = (until, fail.is_empty()) {
                            if let Some(c) = r.get(*at).filter(|c| fail.contains(c)) {
                                return Err(End::Failed(error.clone().unwrap_or_else(|| format!("Steuerung meldet Fehler (Status {c})"))));
                            }
                        }
                        if Instant::now() >= deadline {
                            return Err(End::Failed(error.clone().unwrap_or_else(|| "Steuerung wird nicht bereit".into())));
                        }
                        if *live {
                            std::thread::sleep(*every);
                        } else {
                            self.pause_for(*every, rx)?;
                        }
                    }
                }
            }
            // At most ~200 progress events per job
            if report && op.sends() && (sent == total || sent * 200 / total.max(1) > shown) {
                shown = sent * 200 / total.max(1);
                self.events.progress(sent, sent, total, 0);
            }
        }
        Ok(())
    }

    /// One status request of a poll or packet operation: write it, read the reply
    fn ask(&mut self, req: &program::Request) -> Result<Vec<u8>, String> {
        self.port.send_on(req.ep, &req.send)?;
        self.port.recv_on(req.reply_ep, req.reply_bytes, req.reply_wait)
    }

    /// Asks until reply[at] is one of `want`, a fail code, or the time is up; returns the code
    #[allow(clippy::too_many_arguments)]
    fn await_code(&mut self, req: &program::Request, at: usize, want: &[&[u8]], fail: &[u8], every: Duration, wait: Duration, error: Option<&str>, rx: &Receiver<Cmd>) -> Result<u8, End> {
        let deadline = Instant::now() + wait;
        loop {
            let r = self.ask(req).map_err(End::Failed)?;
            if let Some(&c) = r.get(at) {
                if want.iter().any(|w| w.contains(&c)) {
                    return Ok(c);
                }
                if fail.contains(&c) {
                    return Err(End::Failed(error.map(String::from).unwrap_or_else(|| format!("Steuerung meldet Fehler (Status {c})"))));
                }
            }
            if Instant::now() >= deadline {
                return Err(End::Failed(error.map(String::from).unwrap_or_else(|| "Steuerung wird nicht bereit".into())));
            }
            self.pause_for(every, rx)?;
        }
    }

    /// A packet the controller confirms through its status (see `program`): wait for ready, write, wait for the
    /// confirmation; a resend code writes it again, up to `retries` times. A resend code before the write refers to
    /// the previous packet, which is written again first.
    #[allow(clippy::too_many_arguments)]
    fn send_packet(
        &mut self,
        data: &[u8],
        ep: Option<u8>,
        req: &program::Request,
        at: usize,
        (ready, resend, fail): (&[u8], &[u8], &[u8]),
        retries: u32,
        every: Duration,
        wait: Duration,
        error: Option<&str>,
        last: &mut Option<(Vec<u8>, Option<u8>)>,
        rx: &Receiver<Cmd>,
    ) -> Result<(), End> {
        let mut fails = 0u32;
        let refused = |fails: u32| End::Failed(format!("Steuerung lehnt das Paket {fails}× ab (Prüfsumme)"));
        let mut late = self.await_code(req, at, &[ready, resend], fail, every, wait, error, rx)?;
        while resend.contains(&late) {
            let Some((prev, prev_ep)) = last.clone() else { break };
            fails += 1;
            if fails > retries {
                return Err(refused(fails));
            }
            self.port.send_on(prev_ep, &prev).map_err(End::Failed)?;
            late = self.await_code(req, at, &[ready, resend], fail, every, wait, error, rx)?;
        }
        loop {
            self.port.send_on(ep, data).map_err(End::Failed)?;
            let c = self.await_code(req, at, &[ready, resend], fail, every, wait, error, rx)?;
            if !resend.contains(&c) {
                *last = Some((data.to_vec(), ep));
                return Ok(());
            }
            fails += 1;
            if fails > retries {
                return Err(refused(fails));
            }
        }
    }

    /// Sleeps, checking for Stop every few milliseconds
    fn pause_for(&mut self, d: Duration, rx: &Receiver<Cmd>) -> Result<(), End> {
        let end = Instant::now() + d;
        loop {
            if let Some(e) = self.interrupted(rx, false) {
                return Err(e);
            }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(());
            }
            std::thread::sleep(left.min(WAIT_SLICE));
        }
    }

    /// After a job or a driver-encoded frame, however it ended: the driver's `jobEnd` (e.g. turn the source and
    /// the pointer off). Errors only reach the console: the job's own result stands.
    fn job_end(&mut self, ok: bool) {
        match self.command(json!({ "cmd": "jobEnd", "ok": ok })) {
            Ok(_) => {}
            Err(e) => self.events.line(&format!("[Treiber] jobEnd: {e}")),
        }
    }

    /// A job or frame that went through: `jobEnd`, then done
    fn finish(&mut self, ok: bool) -> bool {
        self.job_end(ok);
        self.busy.store(false, Ordering::SeqCst);
        self.events.done(true, "");
        true
    }

    /// Reports the end of a job; false when the connection should close
    fn end(&mut self, e: End) -> bool {
        for cmd in std::mem::take(&mut self.deferred) {
            self.refuse_during_job(cmd);
        }
        self.stop();
        self.job_end(false);
        match e {
            End::Closed => false,
            End::Stopped => {
                self.events.done(false, "Abgebrochen");
                true
            }
            End::Failed(msg) => {
                self.events.done(false, &msg);
                true
            }
        }
    }

    /// Handles what queued up while a job runs. A Stop or Close anywhere in the queue ends the job now,
    /// before anything ahead of it is acted on (it must not wait behind status requests or a slow driver
    /// reply). Pause and Resume reach the driver like they do for Ruida; everything else is answered
    /// or refused, never silently dropped.
    ///
    /// With `act` false (while the job is being uploaded) the other commands are only kept: a pause written
    /// between two parts of the job would land inside the job's byte stream (chunks are cut by size, not at
    /// command boundaries). They are acted on by the next call with `act` true, once the upload is through.
    fn interrupted(&mut self, rx: &Receiver<Cmd>, act: bool) -> Option<End> {
        loop {
            match rx.try_recv() {
                Ok(Cmd::Stop) | Ok(Cmd::Realtime(0x18)) => return Some(End::Stopped),
                Ok(Cmd::Close) | Err(TryRecvError::Disconnected) => return Some(End::Closed),
                Ok(cmd) => self.deferred.push(cmd),
                Err(TryRecvError::Empty) => break,
            }
        }
        if !act {
            return None;
        }
        for cmd in std::mem::take(&mut self.deferred) {
            match cmd {
                Cmd::Pause | Cmd::Realtime(b'!') => self.simple("pause", Capability::Pause, Some("Hold")),
                Cmd::Resume | Cmd::Realtime(b'~') => self.simple("resume", Capability::Pause, Some("Run")),
                // Status is polled by the wait loop anyway
                Cmd::Realtime(_) => {}
                cmd => self.refuse_during_job(cmd),
            }
        }
        None
    }

    /// Answers a command that can't run while a job does
    fn refuse_during_job(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::FireStop { reply, .. } | Cmd::FireClose { reply, .. } => {
                let _ = reply.send(Err("Testfeuer nicht unterstützt".into()));
            }
            Cmd::FireLine { .. } => self.events.line("error: Testfeuer wird von Treiber-Plugins nicht unterstützt"),
            Cmd::Line(_) | Cmd::Job(_) | Cmd::Frame(..) | Cmd::RuidaJob(_) | Cmd::DriverJob(_) => {
                self.events.line("error: Es läuft bereits ein Auftrag.");
            }
            Cmd::Pause | Cmd::Resume | Cmd::Realtime(_) | Cmd::Stop | Cmd::Close => {}
        }
    }

    /// Polls until the controller reports Idle: at `target` when one is given, otherwise after it was busy or
    /// after a short grace when it never was. Repeated driver errors while polling end the wait (and the job).
    /// Time spent paused (state Hold) doesn't count towards `limit` or the start grace: the limit is an
    /// estimate of how long the work takes, and a pause can last as long as the user likes.
    fn wait_idle(&mut self, rx: &Receiver<Cmd>, limit: Duration, target: Option<[f64; 2]>) -> Result<(), End> {
        let start = Instant::now();
        let interval = Duration::from_millis(self.manifest.poll_ms);
        let grace = Duration::from_millis(self.manifest.start_grace_ms);
        let mut seen_busy = false;
        let (mut paused, mut last) = (Duration::ZERO, start);
        loop {
            if let Some(e) = self.interrupted(rx, true) {
                return Err(e);
            }
            let now = Instant::now();
            if self.state == "Hold" {
                paused += now - last;
            }
            last = now;
            let active = (now - start).saturating_sub(paused);
            if !self.manifest.can(Capability::Status) {
                // Without status: trust the time estimate
                if active >= limit {
                    return Ok(());
                }
                std::thread::sleep(interval);
                continue;
            }
            if let Some(e) = self.poll() {
                if self.poll_errors >= POLL_ERRORS_REPORTED {
                    return Err(End::Failed(format!("Statusabfrage gescheitert: {e}")));
                }
            }
            if self.stateless_polls >= STATELESS_POLLS_FATAL {
                return Err(End::Failed("Der Treiber meldet keinen Zustand der Steuerung".into()));
            }
            let arrived = match (target, self.mpos) {
                (Some([tx, ty]), Some([x, y])) => (tx - x).abs() <= REACHED_MM && (ty - y).abs() <= REACHED_MM,
                _ => false,
            };
            match self.state.as_str() {
                "Alarm" => return Err(End::Failed("Steuerung meldet Alarm".into())),
                "Idle" if arrived => return Ok(()),
                "Idle" if seen_busy || active >= grace.min(limit) => return Ok(()),
                "Idle" => {}
                _ => seen_busy = true,
            }
            if active >= limit {
                return Err(End::Failed("Zeitüberschreitung: Steuerung wird nicht fertig".into()));
            }
            std::thread::sleep(interval);
        }
    }

    /// A laser job: checked by the host, encoded by the driver, written in acknowledged chunks
    fn run_job(&mut self, input: &str, rx: &Receiver<Cmd>) -> bool {
        if !self.manifest.can(Capability::Job) {
            self.events.done(false, "Der Treiber unterstützt keine Laser-Jobs");
            return true;
        }
        let mut input: Value = match serde_json::from_str(input) {
            Ok(v) => v,
            Err(_) => {
                self.events.done(false, "Job-Daten sind kein JSON");
                return true;
            }
        };
        if let Err(msg) = check_job(&input, &self.cfg) {
            self.events.done(false, &msg);
            return true;
        }
        if let Value::Object(m) = &mut input {
            m.insert("device".into(), self.cfg.device.clone());
        }
        let out = match self.rt.call("encodeJob", &input) {
            Ok(out) => out,
            Err(e) => {
                self.events.done(false, &Self::driver_err(e));
                return true;
            }
        };
        let estimate = job_estimate(&out);
        let upload = match program::parse(&out) {
            Ok(Some(ops)) => Upload::Program(ops),
            Ok(None) => match job_parts(&out, self.manifest.framing.chunk_bytes) {
                Ok(p) => Upload::Parts(p),
                Err(e) => {
                    self.events.done(false, &Self::driver_err_str(e));
                    return true;
                }
            },
            Err(e) => {
                self.events.done(false, &Self::driver_err_str(e));
                return true;
            }
        };
        self.busy.store(true, Ordering::SeqCst);
        self.state = "Run".into();
        let sent = match &upload {
            Upload::Parts(parts) => self.send_parts(parts, rx),
            Upload::Program(ops) => self.run_program(ops, rx, true),
        };
        if let Err(e) = sent {
            return self.end(e);
        }
        // The controller runs the job on its own; wait for it like the Ruida streamer does. A controller without
        // status can't say when it is done: the driver's estimate stands in (none: done once written)
        let limit = if self.manifest.can(Capability::Status) { Duration::from_secs(24 * 3600) } else { estimate };
        match self.wait_idle(rx, limit, None) {
            Ok(()) => self.finish(true),
            Err(e) => self.end(e),
        }
    }

    /// Writes the job part by part; with an acknowledgement byte, each part waits for it (NAK: again, up to
    /// `retries`). Other bytes that arrive meanwhile (late status replies) are skipped.
    fn send_parts(&mut self, parts: &[Vec<u8>], rx: &Receiver<Cmd>) -> Result<(), End> {
        let (ack, nak) = (self.ack, self.nak);
        let wait = Duration::from_millis(self.manifest.framing.ack_timeout_ms);
        let total = parts.len();
        for (i, part) in parts.iter().enumerate() {
            if let Some(e) = self.interrupted(rx, false) {
                return Err(e);
            }
            let mut tries = 0;
            'part: loop {
                self.port.send(part).map_err(End::Failed)?;
                let Some(ack) = ack else { break };
                let deadline = Instant::now() + wait;
                while Instant::now() < deadline {
                    let reply = self.port.recv(1, deadline.saturating_duration_since(Instant::now())).map_err(End::Failed)?;
                    if reply.contains(&ack) {
                        break 'part;
                    }
                    if nak.is_some_and(|n| reply.contains(&n)) {
                        if tries < self.manifest.framing.retries {
                            tries += 1;
                            continue 'part;
                        }
                        return Err(End::Failed("Steuerung lehnt die Daten ab (NAK)".into()));
                    }
                }
                return Err(End::Failed("Keine Bestätigung von der Steuerung".into()));
            }
            self.events.progress(i + 1, i + 1, total, 0);
        }
        Ok(())
    }
}

/// Longest a job of a controller without status is waited for after the upload (the driver's `estimatedMs`)
const MAX_ESTIMATE: Duration = Duration::from_secs(24 * 3600);

/// The driver's estimate of how long the job runs after it was written (`estimatedMs`), for controllers that
/// report no status
fn job_estimate(out: &Value) -> Duration {
    out.get("estimatedMs").and_then(|v| v.as_f64()).filter(|v| v.is_finite() && *v > 0.0).map(|v| Duration::from_millis(v as u64).min(MAX_ESTIMATE)).unwrap_or_default()
}

/// What a job writes: chunks or packets, or a program that talks with the controller
enum Upload {
    Parts(Vec<Vec<u8>>),
    Program(Vec<Op>),
}

/// The operations of a live command's answer (a driver-encoded frame): its `program`, or its `send`/`steps`
/// with their replies read and dropped
fn command_ops(out: &Value) -> Result<Vec<Op>, String> {
    if let Some(ops) = program::parse(out)? {
        return Ok(ops);
    }
    let one = |v: &Value| -> Result<Vec<Op>, String> {
        let send = hex_field(v, "send")?;
        let mut ops = Vec::new();
        if !send.is_empty() {
            ops.push(Op::Send(send, program::endpoint(v, "ep", false)?));
        }
        let n = v.get("replyBytes").and_then(|n| n.as_u64()).unwrap_or(0) as usize;
        if n > 0 {
            let ms = v.get("replyMs").and_then(|m| m.as_u64()).map(Duration::from_millis).unwrap_or(REPLY_WAIT);
            ops.push(Op::Read { bytes: n.min(MAX_REPLY_BYTES), wait: ms.min(MAX_REPLY_WAIT), ep: program::endpoint(v, "replyEp", true)? });
        }
        if let Some(d) = v.get("delayMs").and_then(|d| d.as_u64()) {
            ops.push(Op::Delay(Duration::from_millis(d).min(MAX_STEP_DELAY)));
        }
        Ok(ops)
    };
    let ops: Vec<Op> = match out.get("steps") {
        Some(Value::Array(l)) if !l.is_empty() && l.len() <= MAX_STEPS => l.iter().map(one).collect::<Result<Vec<_>, _>>()?.into_iter().flatten().collect(),
        Some(_) => return Err(format!("steps: 1 … {MAX_STEPS} entries expected")),
        None => one(out)?,
    };
    if !ops.iter().any(|o| o.sends()) {
        return Err("frame: writes nothing".into());
    }
    Ok(ops)
}

/// The job as written: `packets` (each written whole, e.g. one UDP datagram with its own checksum) or
/// `data` cut into chunks of `framing.chunkBytes`
pub fn job_parts(out: &Value, chunk: usize) -> Result<Vec<Vec<u8>>, String> {
    if let Some(list) = out.get("packets") {
        let Some(list) = list.as_array().filter(|l| !l.is_empty()) else { return Err("packets: list of hex expected".into()) };
        return list
            .iter()
            .map(|p| match p.as_str().and_then(parse_hex) {
                Some(b) if !b.is_empty() && b.len() <= 65536 => Ok(b),
                _ => Err("packets: 1 … 65536 bytes in hex each".into()),
            })
            .collect();
    }
    let data = hex_field(out, "data")?;
    if data.is_empty() {
        return Err("leerer Job".into());
    }
    Ok(data.chunks(chunk.max(1)).map(|c| c.to_vec()).collect())
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
