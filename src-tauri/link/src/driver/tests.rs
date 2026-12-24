//! Driver plugin tests (issue #616): the runtime with JavaScript and WebAssembly drivers, the manifest, and the
//! streamer against a scripted controller. The test protocol is made up: a 0xA5 handshake answered with 0x5A,
//! status 0xB1 answered with state + x + y (i32 LE, µm), jog 0x10 / move 0x11 with i32 µm, home 0x12, job
//! records 0x20 + x + y + power, stop "00ff".

use super::*;
use crate::driver::manifest::{to_hex, DriverManifest};
use crate::driver::program;
use crate::driver::runtime::{DriverError, DriverRuntime, Limits, Runtime};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};

const JS_DRIVER: &str = r#"
const hex = (b) => b.map((x) => (x & 255).toString(16).padStart(2, '0')).join('');
const i32 = (v) => { const n = Math.round(v * 1000) | 0; return [n, n >> 8, n >> 16, n >> 24]; };
const rd = (h, o) => { let n = 0; for (let i = 3; i >= 0; i--) n = (n << 8) | parseInt(h.substr((o + i) * 2, 2), 16); return n / 1000; };
globalThis.plugin = {
  encodeCommand(c) {
    switch (c.cmd) {
      case 'connect': return { send: 'a5', replyBytes: 1 };
      case 'status': return { send: 'b1', replyBytes: 9 };
      case 'jog': return { send: hex([0x10, ...i32(c.dx), ...i32(c.dy)]) };
      case 'move': return { send: hex([0x11, ...i32(c.x), ...i32(c.y)]) };
      case 'home': return { send: '12' };
      case 'pause': return { send: '13' };
      case 'resume': return { send: '14' };
      default: return null;
    }
  },
  decode(d) {
    if (d.cmd === 'connect') return { ok: d.rx === '5a' };
    if (d.cmd === 'status') {
      if (d.rx.length < 18) return {};
      const st = parseInt(d.rx.substr(0, 2), 16);
      return { state: ['Idle', 'Run', 'Hold', 'Alarm'][st] || 'Idle', pos: [rd(d.rx, 1), rd(d.rx, 5)] };
    }
    return {};
  },
  encodeJob(j) {
    const m = j.moves, out = [];
    for (let i = 0; i < m.x.length; i++) out.push(0x20, ...i32(m.x[i]), ...i32(m.y[i]), Math.round(m.s[i] * 100));
    return { data: hex(out) };
  },
};
"#;

fn manifest(ack: bool) -> DriverManifest {
    manifest_with(ack, "")
}

fn manifest_with(ack: bool, extra: &str) -> DriverManifest {
    let framing = if ack { r#","framing":{"chunkBytes":8,"ack":"cc","nak":"cf","ackTimeoutMs":200}"# } else { r#","framing":{"chunkBytes":8}"# };
    DriverManifest::from_json(&format!(
        r#"{{"api":1,"transport":{{"kinds":["serial","tcp"],"baud":19200}}{framing},"pollMs":50,"stopSequence":"00ff"{extra},
            "capabilities":["status","jog","move","home","pause","job"]}}"#
    ))
    .unwrap()
}

fn js(src: &str) -> DriverRuntime {
    DriverRuntime::load(Runtime::Js, src.as_bytes(), Limits::default()).unwrap()
}

// ---------- runtime ----------

#[test]
fn js_driver_encodes_commands() {
    let mut rt = js(JS_DRIVER);
    let out = rt.call("encodeCommand", &json!({ "cmd": "jog", "dx": 1.5, "dy": -2 })).unwrap();
    assert_eq!(out["send"], "10dc05000030f8ffff");
    assert_eq!(rt.call("encodeCommand", &json!({ "cmd": "fly" })).unwrap(), Value::Null);
}

#[test]
fn js_driver_errors_become_codes() {
    let mut rt = js("globalThis.plugin = { encodeCommand() { throw new Error('no-such-thing'); } };");
    assert_eq!(rt.call("encodeCommand", &json!({})), Err(DriverError::Plugin("no-such-thing".into())));
    assert_eq!(rt.call("decode", &json!({})), Err(DriverError::Plugin("plugin-no-function".into())));
    assert_eq!(rt.call("bad name", &json!({})), Err(DriverError::Plugin("plugin-no-function".into())));
}

#[test]
fn js_syntax_error_is_bad_code() {
    assert!(matches!(DriverRuntime::load(Runtime::Js, b"globalThis.plugin = {", Limits::default()), Err(DriverError::BadCode(_))));
}

#[test]
fn endless_js_loop_runs_out_of_fuel() {
    let limits = Limits { call_fuel: 50_000_000, fuel_per_byte: 0, ..Limits::default() };
    let mut rt = DriverRuntime::load(Runtime::Js, b"globalThis.plugin = { encodeCommand() { for (;;) {} } };", limits).unwrap();
    assert_eq!(rt.call("encodeCommand", &json!({})), Err(DriverError::Timeout));
}

#[test]
fn js_memory_is_capped() {
    let mut rt = js("globalThis.plugin = { encodeJob() { const a = []; for (;;) a.push(new Array(100000).fill(1)); } };");
    assert!(rt.call("encodeJob", &json!({})).is_err());
}

#[test]
fn js_has_no_io() {
    // No require, no std/os modules, no fetch: only the language
    let mut rt = js("globalThis.plugin = { probe() { return [typeof require, typeof fetch, typeof std, typeof os, typeof XMLHttpRequest]; } };");
    assert_eq!(rt.call("probe", &json!(null)).unwrap(), json!(["undefined", "undefined", "undefined", "undefined", "undefined"]));
}

/// A WebAssembly driver with ABI 1 that answers every call with a fixed envelope
fn wat_driver(api: i32, body: &str, imports: &str) -> Vec<u8> {
    let reply = r#"{"ok":{"send":"ff"}}"#;
    wat::parse_str(format!(
        r#"(module {imports}
          (memory (export "memory") 2)
          (data (i32.const 16) "{}")
          (global $next (mut i32) (i32.const 1024))
          (func (export "kzb_api") (result i32) (i32.const {api}))
          (func (export "kzb_alloc") (param $n i32) (result i32) (local $p i32)
            (local.set $p (global.get $next))
            (global.set $next (i32.add (global.get $next) (local.get $n)))
            (local.get $p))
          (func (export "kzb_call") (param i32 i32 i32 i32) (result i64) {body}
            (i64.or (i64.shl (i64.const 16) (i64.const 32)) (i64.const {})))
        )"#,
        reply.replace('"', "\\\""),
        reply.len()
    ))
    .unwrap()
}

#[test]
fn wasm_driver_answers() {
    let mut rt = DriverRuntime::load(Runtime::Wasm, &wat_driver(1, "", ""), Limits::default()).unwrap();
    assert_eq!(rt.call("encodeCommand", &json!({ "cmd": "home" })).unwrap(), json!({ "send": "ff" }));
}

#[test]
fn wasm_driver_with_imports_is_refused() {
    let code = wat_driver(1, "", r#"(import "env" "open" (func (param i32)))"#);
    assert!(matches!(DriverRuntime::load(Runtime::Wasm, &code, Limits::default()), Err(DriverError::Imports(_))));
}

#[test]
fn newer_wasm_api_is_refused() {
    assert!(matches!(DriverRuntime::load(Runtime::Wasm, &wat_driver(2, "", ""), Limits::default()), Err(DriverError::NewerApi)));
}

#[test]
fn endless_wasm_loop_runs_out_of_fuel() {
    let limits = Limits { call_fuel: 10_000_000, fuel_per_byte: 0, ..Limits::default() };
    let mut rt = DriverRuntime::load(Runtime::Wasm, &wat_driver(1, "(loop $l (br $l))", ""), limits).unwrap();
    assert_eq!(rt.call("encodeCommand", &json!({})), Err(DriverError::Timeout));
}

// ---------- manifest ----------

#[test]
fn manifest_needs_a_stop_sequence() {
    let base = r#"{"api":1,"transport":{"kinds":["udp"],"port":50200},"capabilities":["status"],"stopSequence":"#;
    assert!(DriverManifest::from_json(&format!("{base}\"\"}}")).is_err());
    assert!(DriverManifest::from_json(&format!("{base}\"0\"}}")).is_err());
    assert!(DriverManifest::from_json(&format!("{base}\"d801\"}}")).is_ok());
    assert!(DriverManifest::from_json(r#"{"api":1,"transport":{"kinds":["udp"]},"capabilities":[]}"#).is_err());
}

#[test]
fn manifest_discover_uses_the_transport_section() {
    let m = |d: &str| DriverManifest::from_json(&format!(r#"{{"api":1,"transport":{{"kinds":["udp","serial"],"port":50200,"localPort":40200}},"capabilities":[],"stopSequence":"18","discover":{d}}}"#));
    // Port from transport.port
    assert!(m(r#"{"transport":"udp","send":"0102","expect":["c6"]}"#).is_ok());
    // TCP is not one of the driver's transports
    assert!(m(r#"{"transport":"tcp","port":23,"expectText":["x"]}"#).is_err());
    assert!(m(r#"{"transport":"udp","send":"zz","expect":["c6"]}"#).is_err());
    assert!(m(r#"{"transport":"udp","send":"01","expect":[]}"#).is_err());
}

#[test]
fn manifest_rejects_newer_api_and_bad_framing() {
    let m = |extra: &str| DriverManifest::from_json(&format!(r#"{{"api":1,"transport":{{"kinds":["serial"]}},"capabilities":[],"stopSequence":"18"{extra}}}"#));
    assert!(m("").is_ok());
    assert!(m(r#","framing":{"ack":"cccc"}"#).is_err());
    assert!(m(r#","pollMs":1"#).is_err());
    assert!(m(r#","startGraceMs":50"#).is_err());
    assert!(m(r#","startGraceMs":60001"#).is_err());
    assert!(m(r#","startGraceMs":4000"#).is_ok());
    assert!(m(r#","unknown":1"#).is_err());
    assert!(m(r#","file":{"ext":"out","label":"AutoLaser"}"#).is_ok());
    assert!(m(r#","file":{"ext":"../x","label":"x"}"#).is_err());
    assert!(DriverManifest::from_json(r#"{"api":2,"transport":{"kinds":["serial"]},"capabilities":[],"stopSequence":"18"}"#).is_err());
}

#[test]
fn manifest_usb_needs_ids_and_bulk_endpoints() {
    let m = |kinds: &str, usb: &str| DriverManifest::from_json(&format!(r#"{{"api":1,"transport":{{"kinds":[{kinds}]{usb}}},"capabilities":["status"],"stopSequence":"18"}}"#));
    let ok = r#","usb":{"ids":[{"vid":"9588","pid":"9899"}],"out":"02","in":"88"}"#;
    let man = m(r#""usb""#, ok).unwrap();
    let u = man.transport.usb.as_ref().unwrap();
    assert_eq!(u.id_pairs(), vec![(0x9588, 0x9899)]);
    assert_eq!((u.out_endpoint(), u.in_endpoint(), u.interface, u.read_bytes), (0x02, 0x88, 0, 512));
    assert!(m(r#""usb""#, "").is_err(), "kind usb without transport.usb");
    assert!(m(r#""serial""#, ok).is_err(), "transport.usb without the kind");
    assert!(m(r#""usb""#, r#","usb":{"ids":[],"out":"02","in":"88"}"#).is_err());
    assert!(m(r#""usb""#, r#","usb":{"ids":[{"vid":"95","pid":"9899"}],"out":"02","in":"88"}"#).is_err());
    assert!(m(r#""usb""#, r#","usb":{"ids":[{"vid":"9588","pid":"9899"}],"out":"88","in":"02"}"#).is_err(), "directions swapped");
    assert!(m(r#""usb""#, r#","usb":{"ids":[{"vid":"9588","pid":"9899"}],"out":"00","in":"88"}"#).is_err(), "control endpoint");
    assert!(m(r#""usb""#, r#","usb":{"ids":[{"vid":"9588","pid":"9899"}],"out":"02","in":"88","readBytes":0}"#).is_err());
    assert!(m(r#""usb""#, r#","usb":{"ids":[{"vid":"9588","pid":"9899"}],"out":"02","in":"88","alt":1}"#).is_err(), "unknown field");
    assert!(m(r#""usb","serial""#, r#","baud":115200,"usb":{"ids":[{"vid":"9588","pid":"9899"}],"interface":1,"out":"01","in":"81","readBytes":64}"#).is_ok());
}

#[test]
fn manifest_usb_extras_are_checked() {
    let m = |usb: &str| DriverManifest::from_json(&format!(r#"{{"api":1,"transport":{{"kinds":["usb"],"usb":{{"ids":[{{"vid":"1a86","pid":"5512"}}],"out":"02","in":"82"{usb}}}}},"capabilities":["status"],"stopSequence":"18"}}"#));
    let man = m(r#","endpoints":["06","88"],"clearHalt":true,"init":[{"request":"b1","value":258}],"announce":{"out":"01","in":"81","ok":"01"}"#).unwrap();
    let u = man.transport.usb.as_ref().unwrap();
    assert_eq!(u.extra_endpoints(), vec![0x06, 0x88]);
    assert!(u.clear_halt);
    assert_eq!((u.init[0].request_byte(), u.init[0].value, u.init[0].index), (0xb1, 0x0102, 0));
    let a = u.announce.as_ref().unwrap();
    assert_eq!((a.out_endpoint(), a.in_endpoint(), a.ok_byte(), a.retries), (0x01, 0x81, 0x01, 10));
    assert_eq!(a.length(0x123), Some(vec![0x01, 0x23]));
    assert_eq!(a.length(0x10000), None, "two bytes hold at most 65535");
    for bad in [
        r#","endpoints":["00"]"#,
        r#","endpoints":["02"]"#,
        r#","endpoints":["06","06"]"#,
        r#","endpoints":["01","02","03","04","05","06","07","08","09"]"#,
        r#","init":[{"request":"b1b2"}]"#,
        r#","init":[{"request":"b1","type":64}]"#,
        r#","announce":{"out":"81","in":"01","ok":"01"}"#,
        r#","announce":{"out":"01","in":"81","ok":"01","bytes":3}"#,
        r#","announce":{"out":"02","in":"81","ok":"01"}"#,
    ] {
        assert!(m(bad).is_err(), "{bad}");
    }
}

// ---------- streamer ----------

#[derive(Default)]
struct Ctl {
    sent: Vec<Vec<u8>>,
    job: Vec<u8>,
    /// Status polls left that report Run after a job arrived
    running: usize,
    pos: (i32, i32),
    ack: bool,
    reply: Vec<u8>,
    /// Status polls that still report Idle after a job arrived, before it starts (a slow controller)
    idle_left: usize,
    start_delay: usize,
    /// Status polls that report Hold (paused by the user)
    hold_left: usize,
}

#[derive(Clone, Default)]
struct FakeCtl(Arc<Mutex<Ctl>>);

impl DriverTransport for FakeCtl {
    fn send(&mut self, data: &[u8]) -> Result<(), String> {
        let mut c = self.0.lock().unwrap();
        c.sent.push(data.to_vec());
        match data.first() {
            Some(0xa5) if data.len() == 1 => c.reply = vec![0x5a],
            Some(0xb1) if data.len() == 1 => {
                let st = if c.idle_left > 0 {
                    c.idle_left -= 1;
                    0
                } else if c.hold_left > 0 {
                    c.hold_left -= 1;
                    2
                } else if c.running > 0 {
                    c.running -= 1;
                    1
                } else {
                    0
                };
                let (x, y) = c.pos;
                let mut r = vec![st];
                r.extend_from_slice(&x.to_le_bytes());
                r.extend_from_slice(&y.to_le_bytes());
                c.reply = r;
            }
            Some(0x11) if data.len() == 9 => {
                c.pos = (i32::from_le_bytes(data[1..5].try_into().unwrap()), i32::from_le_bytes(data[5..9].try_into().unwrap()));
            }
            Some(0x10 | 0x12 | 0x13 | 0x14) => {}
            Some(0x00) if data == [0x00, 0xff] => c.running = 0,
            _ => {
                c.job.extend_from_slice(data);
                c.running = 2;
                c.idle_left = c.start_delay;
                if c.ack {
                    c.reply = vec![0xcc];
                }
            }
        }
        Ok(())
    }

    fn recv(&mut self, want: usize, _wait: Duration) -> Result<Vec<u8>, String> {
        let mut c = self.0.lock().unwrap();
        let n = if want == 0 { c.reply.len() } else { want.min(c.reply.len()) };
        Ok(c.reply.drain(..n).collect())
    }
}

#[derive(Clone, Default)]
struct Log(Arc<Mutex<Vec<String>>>);

impl Events for Log {
    fn line(&self, l: &str) {
        self.0.lock().unwrap().push(l.to_string());
    }
    fn progress(&self, _: usize, _: usize, _: usize, _: usize) {}
    fn done(&self, ok: bool, m: &str) {
        self.0.lock().unwrap().push(format!("done {ok} {m}"));
    }
    fn closed(&self, _: Option<String>) {
        self.0.lock().unwrap().push("closed".into());
    }
}

impl Log {
    fn has(&self, s: &str) -> bool {
        self.0.lock().unwrap().iter().any(|l| l.contains(s))
    }
    fn last(&self) -> String {
        self.0.lock().unwrap().last().cloned().unwrap_or_default()
    }
}

fn cfg(laser: bool) -> DriverConfig {
    DriverConfig { bed_w: 400.0, bed_h: 300.0, laser_enabled: laser, device: json!({ "name": "test" }) }
}

fn streamer(src: &str, ack: bool, laser: bool) -> (DriverStreamer<FakeCtl, Log>, FakeCtl, Log) {
    let ctl = FakeCtl::default();
    ctl.0.lock().unwrap().ack = ack;
    let log = Log::default();
    let s = DriverStreamer::connect(js(src), manifest(ack), ctl.clone(), log.clone(), Arc::new(AtomicBool::new(false)), cfg(laser)).unwrap();
    (s, ctl, log)
}

fn sent_hex(ctl: &FakeCtl) -> Vec<String> {
    ctl.0.lock().unwrap().sent.iter().map(|b| to_hex(b)).collect()
}

fn job(points: &[(f64, f64, f64)]) -> String {
    json!({ "api": 1, "moves": {
        "x": points.iter().map(|p| p.0).collect::<Vec<_>>(),
        "y": points.iter().map(|p| p.1).collect::<Vec<_>>(),
        "s": points.iter().map(|p| p.2).collect::<Vec<_>>(),
    }, "layers": [] })
    .to_string()
}

#[test]
fn connect_runs_the_handshake() {
    let (_, ctl, _) = streamer(JS_DRIVER, false, false);
    assert_eq!(sent_hex(&ctl), vec!["a5"]);
}

#[test]
fn connect_fails_on_a_wrong_reply() {
    let bad = JS_DRIVER.replace("d.rx === '5a'", "d.rx === '77'");
    let r = DriverStreamer::connect(js(&bad), manifest(false), FakeCtl::default(), Log::default(), Arc::new(AtomicBool::new(false)), cfg(false));
    assert!(r.is_err());
}

#[test]
fn status_is_reported_like_grbl() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, false);
    ctl.0.lock().unwrap().pos = (12_500, 3_000);
    s.poll();
    assert_eq!(log.last(), "<Idle|MPos:12.500,3.000,0.000|WPos:12.500,3.000,0.000>");
}

#[test]
fn jog_and_move_lines_are_translated() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, false);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("$J=G91 X1.5 Y-2 F3000".into()), &rx);
    assert_eq!(log.last(), "ok");
    s.handle_cmd(Cmd::Line("G0 X10 Y20".into()), &rx);
    assert_eq!(sent_hex(&ctl)[1..], ["10dc05000030f8ffff", "1110270000204e0000"]);
    s.handle_cmd(Cmd::Line("$H".into()), &rx);
    assert_eq!(sent_hex(&ctl).last().unwrap(), "12");
}

#[test]
fn lines_that_fire_are_refused() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, true);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("G1 X10 Y10 S500 F1000".into()), &rx);
    s.handle_cmd(Cmd::Line("M3 S10".into()), &rx);
    assert!(log.last().starts_with("error:"));
    assert_eq!(sent_hex(&ctl).len(), 1, "only the handshake went out");
}

#[test]
fn moves_outside_the_work_area_are_refused() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, false);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("G0 X500 Y10".into()), &rx);
    assert!(log.last().starts_with("error:"));
    assert_eq!(sent_hex(&ctl).len(), 1);
}

#[test]
fn locked_laser_refuses_jobs() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, false);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5)])), &rx);
    assert!(log.last().starts_with("done false Laser für diesen Treiber gesperrt"));
    assert!(ctl.0.lock().unwrap().job.is_empty());
}

#[test]
fn jobs_outside_the_work_area_never_reach_the_driver() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, true);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (420.0, 10.0, 0.5)])), &rx);
    assert!(log.last().starts_with("done false Job liegt außerhalb"));
    assert!(ctl.0.lock().unwrap().job.is_empty());
}

#[test]
fn job_is_sent_in_acknowledged_chunks_and_waits_for_the_controller() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, true, true);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    let c = ctl.0.lock().unwrap();
    // two records of 10 bytes, written in chunks of 8
    assert_eq!(to_hex(&c.job), "2010270000102700000020204e00001027000032");
    assert!(c.sent.iter().filter(|b| b.len() <= 8 && b.first() != Some(&0xb1) && b.first() != Some(&0xa5)).count() >= 3);
}

#[test]
fn stop_needs_no_working_driver() {
    // Every call after the handshake fails; Stop still reaches the controller
    let src = r#"let n = 0; globalThis.plugin = {
        encodeCommand(c) { if (c.cmd === 'connect') return null; for (;;) {} },
        decode() { return {}; } };"#;
    let ctl = FakeCtl::default();
    let log = Log::default();
    let limits = Limits { call_fuel: 20_000_000, fuel_per_byte: 0, ..Limits::default() };
    let rt = DriverRuntime::load(Runtime::Js, src.as_bytes(), limits).unwrap();
    let mut s = DriverStreamer::connect(rt, manifest(false), ctl.clone(), log.clone(), Arc::new(AtomicBool::new(true)), cfg(true)).unwrap();
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("G0 X1 Y1".into()), &rx);
    assert!(log.last().contains("plugin-timeout"));
    s.handle_cmd(Cmd::Stop, &rx);
    assert_eq!(sent_hex(&ctl).last().unwrap(), "00ff");
    assert!(!s.busy.load(Ordering::SeqCst));
}

#[test]
fn driver_failure_during_a_job_sends_stop() {
    let broken = JS_DRIVER.replace("case 'status': return { send: 'b1', replyBytes: 9 };", "case 'status': if (globalThis.sent) throw new Error('lost-sync'); return { send: 'b1', replyBytes: 9 };")
        .replace("return { data: hex(out) };", "globalThis.sent = true; return { data: hex(out) };");
    let (mut s, ctl, log) = streamer(&broken, false, true);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert!(log.last().starts_with("done false Statusabfrage gescheitert"), "{}", log.last());
    assert!(log.last().contains("lost-sync"));
    assert_eq!(sent_hex(&ctl).last().unwrap(), "00ff");
    assert!(!s.busy.load(Ordering::SeqCst));
}

#[test]
fn queued_stop_ends_a_job_with_the_stop_sequence() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, true);
    let (tx, rx) = channel();
    tx.send(Cmd::Stop).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5), (20.0, 20.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done false Abgebrochen");
    assert_eq!(sent_hex(&ctl).last().unwrap(), "00ff");
}

#[test]
fn pause_and_resume_during_a_job_reach_the_driver() {
    // Regression: the job loop used to discard every queued command except Stop and Close
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, true);
    let (tx, rx) = channel();
    tx.send(Cmd::Pause).unwrap();
    tx.send(Cmd::Resume).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5)])), &rx);
    let sent = sent_hex(&ctl);
    let at = |h: &str| sent.iter().position(|s| s == h);
    assert!(at("13").is_some(), "pause was never sent: {sent:?}");
    assert!(at("14") > at("13"), "resume must follow pause: {sent:?}");
    assert_eq!(log.last(), "done true ");
}

#[test]
fn pause_during_the_upload_waits_until_the_job_is_written() {
    // A pause written between two parts would land inside the job's byte stream (parts are cut by size)
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, true);
    let (tx, rx) = channel();
    tx.send(Cmd::Pause).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5), (20.0, 20.0, 0.5)])), &rx);
    let sent = sent_hex(&ctl);
    let is_job = |h: &String| !matches!(h.as_str(), "a5" | "b1" | "13" | "14" | "00ff");
    let parts = sent.iter().filter(|h| is_job(h)).count();
    assert!(parts > 1, "the job must take several parts for this test: {sent:?}");
    let last_part = sent.iter().rposition(is_job).unwrap();
    let pause = sent.iter().position(|h| h == "13").expect("the pause was dropped");
    assert!(pause > last_part, "pause was written inside the job: {sent:?}");
    assert_eq!(log.last(), "done true ");
}

#[test]
fn requests_kept_during_a_failed_upload_are_still_answered() {
    // With an acknowledgement that never comes, the upload fails; a fire request kept meanwhile must get its answer
    let (mut s, ctl, log) = streamer(JS_DRIVER, true, true);
    ctl.0.lock().unwrap().ack = false;
    let (tx, rx) = channel();
    let (reply, answer) = channel();
    tx.send(Cmd::FireStop { session: 1, smoothie: false, reply }).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert!(log.last().starts_with("done false"), "{}", log.last());
    assert!(matches!(answer.try_recv(), Ok(Err(_))), "the caller must not be left waiting");
}

#[test]
fn stop_queued_behind_other_commands_still_ends_the_job_first() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, true);
    let (tx, rx) = channel();
    tx.send(Cmd::Realtime(b'?')).unwrap();
    tx.send(Cmd::Pause).unwrap();
    tx.send(Cmd::Stop).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5), (20.0, 20.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done false Abgebrochen");
    let sent = sent_hex(&ctl);
    assert_eq!(sent.last().unwrap(), "00ff");
    assert!(!sent.contains(&"13".to_string()), "a pause ahead of the stop must not be acted on: {sent:?}");
}

#[test]
fn fire_requests_during_a_job_are_answered() {
    let (mut s, _ctl, log) = streamer(JS_DRIVER, false, true);
    let (tx, rx) = channel();
    let (reply, answer) = channel();
    tx.send(Cmd::FireStop { session: 1, smoothie: false, reply }).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert!(matches!(answer.try_recv(), Ok(Err(_))), "the caller must not be left waiting");
    assert_eq!(log.last(), "done true ");
}

#[test]
fn slow_controller_counts_as_running_within_start_grace() {
    // The controller stays Idle for ~2 s after the upload. With the default grace (1.5 s) the job used to be
    // reported done before it ran; the manifest can allow longer.
    let ctl = FakeCtl::default();
    ctl.0.lock().unwrap().start_delay = 40;
    let log = Log::default();
    let m = manifest_with(false, r#","startGraceMs":4000"#);
    let mut s = DriverStreamer::connect(js(JS_DRIVER), m, ctl.clone(), log.clone(), Arc::new(AtomicBool::new(false)), cfg(true)).unwrap();
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    let c = ctl.0.lock().unwrap();
    assert_eq!((c.running, c.idle_left), (0, 0), "done was reported before the controller had run the job");
}

#[test]
fn driver_that_reports_no_state_ends_the_job_instead_of_hanging() {
    let silent = JS_DRIVER.replace("return { state: ['Idle', 'Run', 'Hold', 'Alarm'][st] || 'Idle', pos: [rd(d.rx, 1), rd(d.rx, 5)] };", "return { pos: [rd(d.rx, 1), rd(d.rx, 5)] };");
    assert_ne!(silent, JS_DRIVER, "the test driver was not changed");
    let (mut s, ctl, log) = streamer(&silent, false, true);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done false Der Treiber meldet keinen Zustand der Steuerung");
    assert_eq!(sent_hex(&ctl).last().unwrap(), "00ff");
    assert!(!s.busy.load(Ordering::SeqCst));
}

#[test]
fn a_few_lost_status_replies_do_not_end_a_job() {
    // The Ruida driver decodes a missing reply as null: normal on UDP, and not worth ruining a burn for
    let flaky = JS_DRIVER.replace("if (d.rx.length < 18) return {};", "if (globalThis.n === undefined) globalThis.n = 0; if (d.rx.length < 18 || (++globalThis.n % 4 === 0)) return null;");
    assert_ne!(flaky, JS_DRIVER, "the test driver was not changed");
    let (mut s, ctl, log) = streamer(&flaky, false, true);
    ctl.0.lock().unwrap().start_delay = 6;
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
}

#[test]
fn time_spent_paused_does_not_count_towards_the_limit() {
    // The limit (0.4 s) is shorter than the pause (~0.8 s): the wait must not time out while on hold
    let (mut s, ctl, _log) = streamer(JS_DRIVER, false, true);
    ctl.0.lock().unwrap().hold_left = 16;
    let (_tx, rx) = channel();
    assert!(s.wait_idle(&rx, Duration::from_millis(400), None).is_ok());
}

#[test]
fn a_stuck_busy_controller_still_times_out() {
    // The pause allowance must not turn the limit off: Run forever still ends the wait
    let (mut s, ctl, _log) = streamer(JS_DRIVER, false, true);
    ctl.0.lock().unwrap().running = usize::MAX;
    let (_tx, rx) = channel();
    assert!(matches!(s.wait_idle(&rx, Duration::from_millis(300), None), Err(End::Failed(m)) if m.starts_with("Zeitüberschreitung")));
}

#[test]
fn frame_moves_one_corner_at_a_time() {
    let (mut s, ctl, log) = streamer(JS_DRIVER, false, false);
    let (_tx, rx) = channel();
    let lines: Vec<String> = ["G90", "G0 X10 Y10 F6000", "G0 X50 Y10", "G0 X50 Y30", "G0 X10 Y10"].iter().map(|s| s.to_string()).collect();
    s.handle_cmd(Cmd::Frame(lines.clone(), lines.len()), &rx);
    assert_eq!(log.last(), "done true ");
    let moves: Vec<String> = sent_hex(&ctl).into_iter().filter(|h| h.starts_with("11")).collect();
    assert_eq!(moves.len(), 4);
    assert!(log.has("MPos:10.000,10.000"));
}

// ---------- contract additions for real protocols (stage 3) ----------

#[test]
fn connect_session_sets_stop_and_acknowledgement() {
    // The manifest names no acknowledgement and stop 00ff; the driver's session asks for both
    let src = JS_DRIVER.replace("case 'connect': return { send: 'a5', replyBytes: 1 };", "case 'connect': return { send: 'a5', replyBytes: 1, session: { stop: 'dead', ack: 'cc' } };");
    let ctl = FakeCtl::default();
    ctl.0.lock().unwrap().ack = true;
    let log = Log::default();
    let mut s = DriverStreamer::connect(js(&src), manifest(false), ctl.clone(), log.clone(), Arc::new(AtomicBool::new(false)), cfg(true)).unwrap();
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    // Every chunk was answered with cc and that answer was read (none left over)
    assert!(ctl.0.lock().unwrap().reply.is_empty());
    s.handle_cmd(Cmd::Stop, &rx);
    assert_eq!(sent_hex(&ctl).last().unwrap(), "dead");
}

#[test]
fn bad_or_misplaced_sessions_are_refused() {
    let empty = JS_DRIVER.replace("case 'connect': return { send: 'a5', replyBytes: 1 };", "case 'connect': return { send: 'a5', replyBytes: 1, session: { stop: '' } };");
    assert!(DriverStreamer::connect(js(&empty), manifest(false), FakeCtl::default(), Log::default(), Arc::new(AtomicBool::new(false)), cfg(false)).is_err());
    let unknown = JS_DRIVER.replace("case 'connect': return { send: 'a5', replyBytes: 1 };", "case 'connect': return { send: 'a5', replyBytes: 1, session: { laser: true } };");
    assert!(DriverStreamer::connect(js(&unknown), manifest(false), FakeCtl::default(), Log::default(), Arc::new(AtomicBool::new(false)), cfg(false)).is_err());
    // A session after connect would change the stop in the middle of a job
    let late = JS_DRIVER.replace("case 'home': return { send: '12' };", "case 'home': return { send: '12', session: { stop: 'beef' } };");
    let (mut s, ctl, log) = streamer(&late, false, false);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("$H".into()), &rx);
    assert!(log.last().contains("session only in the answer to connect"), "{}", log.last());
    s.handle_cmd(Cmd::Stop, &rx);
    assert_eq!(sent_hex(&ctl).last().unwrap(), "00ff");
}

#[test]
fn status_in_steps_reads_each_reply() {
    // Two reads; the driver takes the position from the second reply
    let src = JS_DRIVER
        .replace("case 'status': return { send: 'b1', replyBytes: 9 };", "case 'status': return { steps: [{ send: 'b1', replyBytes: 9 }, { send: 'b1', replyBytes: 9 }] };")
        .replace("if (d.rx.length < 18) return {};", "if (d.rxs.length !== 2 || d.rx !== d.rxs.join('')) return { message: 'bad rxs' }; d = { rx: d.rxs[1] };");
    let (mut s, ctl, log) = streamer(&src, false, false);
    ctl.0.lock().unwrap().pos = (1_000, 2_000);
    s.poll();
    assert_eq!(log.last(), "<Idle|MPos:1.000,2.000,0.000|WPos:1.000,2.000,0.000>");
    assert_eq!(sent_hex(&ctl).iter().filter(|h| *h == "b1").count(), 2);
}

#[test]
fn packets_are_written_whole_and_acknowledged() {
    let src = JS_DRIVER.replace("return { data: hex(out) };", "return { packets: [hex(out.slice(0, 10)), hex(out.slice(10))] };");
    let (mut s, ctl, log) = streamer(&src, true, true);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    let c = ctl.0.lock().unwrap();
    // Not cut into chunkBytes (8): two writes of 10 bytes
    let parts: Vec<usize> = c.sent.iter().filter(|b| b.first() == Some(&0x20)).map(|b| b.len()).collect();
    assert_eq!(parts, vec![10, 10]);
}

#[test]
fn job_parts_reads_data_or_packets() {
    assert_eq!(job_parts(&json!({ "data": "0102030405" }), 2).unwrap(), vec![vec![1, 2], vec![3, 4], vec![5]]);
    assert_eq!(job_parts(&json!({ "packets": ["0102", "03"] }), 1).unwrap(), vec![vec![1, 2], vec![3]]);
    assert!(job_parts(&json!({ "packets": [] }), 1).is_err());
    assert!(job_parts(&json!({ "packets": ["zz"] }), 1).is_err());
    assert!(job_parts(&json!({ "data": "" }), 1).is_err());
}

#[test]
fn manifest_accepts_local_port_and_settings() {
    let m = DriverManifest::from_json(
        r#"{"api":1,"transport":{"kinds":["udp"],"port":50200,"localPort":40200},"stopSequence":"d209","capabilities":[],
            "settings":[{"key":"origin","type":"enum","options":["a","b"],"def":"a"}]}"#,
    )
    .unwrap();
    assert_eq!(m.transport.local_port, Some(40200));
    assert_eq!(m.settings.len(), 1);
    let many = format!(r#"{{"api":1,"transport":{{"kinds":["udp"]}},"stopSequence":"00","capabilities":[],"settings":[{}]}}"#, vec!["{}"; 21].join(","));
    assert!(DriverManifest::from_json(&many).is_err());
}

/// Against the virtual machine (kizamubeam-vm, Ruida mode): runs the Ruida reference driver from
/// plugins/ruida-driver over UDP. Not in CI; run by hand:
///   (vm) cargo run -- --headless            # Ruida on UDP 50200
///   node scripts/plugin-pack.mjs --build plugins/ruida-driver
///   KZB_VM_RUIDA=127.0.0.1:50200 KZB_RUIDA_DRIVER=plugins/ruida-driver/dist/driver.js \
///     cargo test -p kizamubeam-link driver::tests::ruida_driver_against_the_vm -- --ignored --nocapture
#[test]
#[ignore]
fn ruida_driver_against_the_vm() {
    let addr = std::env::var("KZB_VM_RUIDA").expect("KZB_VM_RUIDA=host:port");
    let path = std::env::var("KZB_RUIDA_DRIVER").expect("KZB_RUIDA_DRIVER=path to driver.js");
    let code = std::fs::read(&path).unwrap();
    let (host, port) = addr.rsplit_once(':').unwrap();
    let manifest = DriverManifest::from_json(
        r#"{"api":1,"transport":{"kinds":["udp","serial"],"port":50200,"localPort":40200},"framing":{"ackTimeoutMs":4000},
            "pollMs":250,"stopSequence":"d209","capabilities":["status","jog","move","home","pause","job"]}"#,
    )
    .unwrap();
    let tr = UdpTransport::connect(host, port.parse().unwrap(), None).unwrap();
    let rt = DriverRuntime::load(Runtime::Js, &code, Limits::default()).unwrap();
    let log = Log::default();
    let device = json!({ "name": "VM", "bedW": 600, "bedH": 400, "baud": 0, "transport": "udp",
        "settings": { "origin": "top-right", "magic": "88", "laser": "1" } });
    let cfg = DriverConfig { bed_w: 600.0, bed_h: 400.0, laser_enabled: true, device: device.clone() };
    let mut s = DriverStreamer::connect(rt, manifest, tr, log.clone(), Arc::new(AtomicBool::new(false)), cfg).expect("connect");
    let (_tx, rx) = channel();
    assert!(log.has("[Treiber] Ruida"), "card name: {:?}", log.0.lock().unwrap());
    s.poll();
    println!("status: {}", log.last());
    s.handle_cmd(Cmd::Line("G0 X100 Y80 F6000".into()), &rx);
    s.handle_cmd(Cmd::Frame(["G90", "G0 X50 Y50 F6000", "G0 X150 Y50", "G0 X150 Y120", "G0 X50 Y120"].iter().map(|l| l.to_string()).collect(), 5), &rx);
    assert_eq!(log.last(), "done true ", "frame: {:?}", log.0.lock().unwrap());
    assert!(log.has("MPos:50.000,120.000"), "frame corners reached");
    // A square at 30 % on one layer
    let j = json!({ "api": 1, "name": "vm", "moves": {
        "x": [50.0, 90.0, 90.0, 50.0, 50.0], "y": [50.0, 50.0, 90.0, 90.0, 50.0], "s": [0.0, 0.3, 0.3, 0.3, 0.3],
        "f": [0.0, 1200.0, 1200.0, 1200.0, 1200.0], "layer": [0, 0, 0, 0, 0], "z": [0, 0, 0, 0, 0], "dwell": [0, 0, 0, 0, 0], "dwellS": [0, 0, 0, 0, 0] },
        "layers": [{ "index": 0, "name": "C00", "color": "#000000", "speed": 1200, "power": 0.3, "minPower": 0.1, "passes": 1, "air": false }],
        "bed": { "w": 600, "h": 400 }, "start": { "x": 50.0, "y": 120.0 }, "startFrom": "absolute", "returnHome": true });
    s.handle_cmd(Cmd::DriverJob(j.to_string()), &rx);
    let lines = log.0.lock().unwrap().clone();
    assert_eq!(log.last(), "done true ", "job: {lines:?}");
    assert!(lines.iter().any(|l| l.starts_with("<Run")), "the VM ran the job");
    println!("{}", lines.join("\n"));
}
#[test]
fn js_source_needs_no_terminator_of_its_own() {
    // The last byte of the source used to be followed by whatever was in memory; QuickJS reads up to a NUL
    for src in ["globalThis.plugin = { a() { return { s: '' }; } };", &JS_DRIVER.replace("replyBytes: 1 };", "replyBytes: 1, session: { stop: '' } };")] {
        assert!(DriverRuntime::load(Runtime::Js, src.as_bytes(), Limits::default()).is_ok());
    }
}

// ---------- job programs, driver frames, jobEnd (stage 6) ----------

fn streamer_caps(src: &str, caps: &str) -> (DriverStreamer<FakeCtl, Log>, FakeCtl, Log) {
    let m = DriverManifest::from_json(&format!(
        r#"{{"api":1,"transport":{{"kinds":["serial"]}},"framing":{{"chunkBytes":8}},"pollMs":50,"stopSequence":"00ff","capabilities":[{caps}]}}"#
    ))
    .unwrap();
    let ctl = FakeCtl::default();
    let log = Log::default();
    let s = DriverStreamer::connect(js(src), m, ctl.clone(), log.clone(), Arc::new(AtomicBool::new(false)), cfg(true)).unwrap();
    (s, ctl, log)
}

const CAPS: &str = r#""status","move","pause","job""#;

#[test]
fn program_ops_are_parsed_and_checked() {
    let ops = program::parse(&json!({ "program": [
        { "send": "a5" }, { "read": 8, "ms": 100 }, { "expect": "5a", "ms": 1000, "reject": ["ee"], "error": "no" },
        { "poll": { "send": "b1", "replyBytes": 9 }, "at": 0, "value": 0, "ms": 2000 }, { "delayMs": 5 },
    ] }))
    .unwrap()
    .unwrap();
    assert_eq!(ops.len(), 5);
    assert_eq!(ops[0], program::Op::Send(vec![0xa5], None));
    assert!(matches!(&ops[3], program::Op::Poll { until: program::Until::Byte { mask: 255, at: 0, .. }, req: program::Request { reply_bytes: 9, .. }, .. }));
    assert_eq!(program::parse(&json!({ "data": "00" })).unwrap(), None);
    let ops = program::parse(&json!({ "program": [
        { "send": "0102", "ep": "06" }, { "read": 12, "ep": "88" },
        { "packet": "a6", "ep": "02", "poll": { "send": "a0", "replyBytes": 6, "replyEp": "82" }, "at": 1, "ready": [206, 236], "resend": [207], "fail": [239], "ms": 1000 },
    ] }))
    .unwrap()
    .unwrap();
    assert_eq!(ops[0], program::Op::Send(vec![1, 2], Some(0x06)));
    assert!(matches!(&ops[1], program::Op::Read { bytes: 12, ep: Some(0x88), .. }));
    assert!(matches!(&ops[2], program::Op::Packet { at: 1, retries: 3, ep: Some(0x02), req: program::Request { reply_ep: Some(0x82), .. }, .. }));
    for bad in [
        json!({ "program": [] }),
        json!({ "program": [{ "read": 1 }] }),
        json!({ "program": [{ "send": "" }] }),
        json!({ "program": [{ "send": "00", "x": 1 }] }),
        json!({ "program": [{ "send": "00" }, { "expect": "5a" }] }),
        json!({ "program": [{ "send": "00" }, { "expect": "5a", "ms": 600001 }] }),
        json!({ "program": [{ "send": "00" }, { "poll": { "send": "b1", "replyBytes": 4 }, "at": 4, "value": 0, "ms": 10 }] }),
        json!({ "program": [{ "send": "00" }, { "fly": 1 }] }),
        json!({ "program": [{ "send": "00" }, { "poll": { "send": "b1", "replyBytes": 4 }, "state": "Busy", "ms": 10 }] }),
        json!({ "program": [{ "send": "00" }, { "poll": { "send": "b1", "replyBytes": 4 }, "state": "Idle", "at": 0, "value": 0, "ms": 10 }] }),
        json!({ "program": [{ "send": "00" }, { "poll": { "send": "b1", "replyBytes": 4 }, "at": 0, "value": 0, "ms": 3600000 }] }),
        json!({ "program": [{ "send": "00" }, { "poll": { "send": "b1", "replyBytes": 4 }, "at": 0, "value": 0, "not": 1, "ms": 10 }] }),
        json!({ "program": [{ "send": "00", "ep": "86" }] }),
        json!({ "program": [{ "send": "00" }, { "read": 1, "ep": "06" }] }),
        json!({ "program": [{ "packet": "00", "poll": { "send": "a0", "replyBytes": 6 }, "at": 6, "ready": [206], "ms": 10 }] }),
        json!({ "program": [{ "packet": "00", "poll": { "send": "a0", "replyBytes": 6 }, "at": 1, "ready": [], "ms": 10 }] }),
        json!({ "program": [{ "packet": "00", "poll": { "send": "a0", "replyBytes": 6 }, "at": 1, "ready": [206], "resend": [206], "ms": 10 }] }),
        json!({ "program": [{ "packet": "00", "poll": { "send": "a0", "replyBytes": 6 }, "at": 1, "ready": [300], "ms": 10 }] }),
        json!({ "program": [{ "poll": { "send": "a0", "replyBytes": 6 }, "state": "Idle", "fail": [237], "ms": 10 }] }),
        json!({ "program": [{ "poll": { "send": "a0", "replyBytes": 6 }, "at": 1, "value": 205, "fail": 237, "ms": 10 }] }),
    ] {
        assert!(program::parse(&bad).is_err(), "{bad}");
    }
}

#[test]
fn job_program_talks_with_the_controller() {
    // Handshake, wait until ready, then the job records
    let src = JS_DRIVER.replace(
        "return { data: hex(out) };",
        "return { program: [{ send: 'a5' }, { expect: '5a', ms: 500 }, { poll: { send: 'b1', replyBytes: 9 }, at: 0, value: 0, ms: 500 }, { send: hex(out) }, { delayMs: 1 }] };",
    );
    let (mut s, ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ", "{:?}", log.0.lock().unwrap());
    let sent = sent_hex(&ctl);
    let i = sent.iter().rposition(|h| h == "a5").unwrap();
    assert_eq!(&sent[i + 1], "b1");
    assert_eq!(&sent[i + 2], "2010270000102700000020204e00001027000032");
}

#[test]
fn job_program_fails_when_the_controller_does_not_answer() {
    let src = JS_DRIVER.replace("return { data: hex(out) };", "return { program: [{ send: '13' }, { expect: '5a', ms: 80, error: 'Datei nicht angenommen' }, { send: hex(out) }] };");
    let (mut s, ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done false Datei nicht angenommen");
    let sent = sent_hex(&ctl);
    assert_eq!(sent.last().unwrap(), "00ff");
    assert!(!sent.iter().any(|h| h.starts_with("20")), "the job was never written");
}

#[test]
fn job_program_fails_on_a_rejected_answer() {
    // The controller answers 5a, which this program treats as a refusal
    let src = JS_DRIVER.replace("return { data: hex(out) };", "return { program: [{ send: 'a5' }, { expect: 'cc', reject: ['5a'], ms: 500 }, { send: hex(out) }] };");
    let (mut s, _ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done false Steuerung lehnt ab: 5a");
}

#[test]
fn stop_ends_a_job_program_inside_a_long_wait() {
    let src = JS_DRIVER.replace("return { data: hex(out) };", "return { program: [{ send: '13' }, { delayMs: 60000 }, { send: hex(out) }] };");
    let (mut s, ctl, log) = streamer_caps(&src, CAPS);
    let (tx, rx) = channel();
    let t = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        tx.send(Cmd::Stop).unwrap();
        tx
    });
    let start = Instant::now();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    let _tx = t.join().unwrap();
    assert!(start.elapsed() < Duration::from_secs(5));
    assert_eq!(log.last(), "done false Abgebrochen");
    assert_eq!(sent_hex(&ctl).last().unwrap(), "00ff");
}

#[test]
fn poll_that_never_matches_times_out() {
    let src = JS_DRIVER.replace("return { data: hex(out) };", "return { program: [{ poll: { send: 'b1', replyBytes: 9 }, at: 0, value: 7, everyMs: 5, ms: 60 }, { send: hex(out) }] };");
    let (mut s, _ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done false Steuerung wird nicht bereit");
}

#[test]
fn job_end_runs_after_every_job() {
    let src = JS_DRIVER.replace("case 'home': return { send: '12' };", "case 'home': return { send: '12' }; case 'jobEnd': return { send: c.ok ? '1401' : '1400' };");
    let (mut s, ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    assert!(sent_hex(&ctl).contains(&"1401".to_string()));
    let (tx, rx) = channel();
    tx.send(Cmd::Stop).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    let sent = sent_hex(&ctl);
    // Stop first, then the driver's clean-up
    assert_eq!(&sent[sent.len() - 2..], ["00ff", "1400"]);
}

#[test]
fn driver_encoded_frame_gets_the_whole_path() {
    let src = JS_DRIVER.replace(
        "case 'home': return { send: '12' };",
        "case 'home': return { send: '12' }; case 'frame': return { program: [{ send: hex([0x30, c.path.length, Math.round(c.path[1][0]), Math.round(c.feed / 100)]) }, { read: 1, ms: 10 }] };",
    );
    let (mut s, ctl, log) = streamer_caps(&src, r#""status","frame""#);
    let (_tx, rx) = channel();
    let lines: Vec<String> = ["G90", "G0 X10 Y10 F6000", "G0 X50 Y10", "G0 X50 Y30", "G0 X10 Y10"].iter().map(|s| s.to_string()).collect();
    s.handle_cmd(Cmd::Frame(lines.clone(), lines.len()), &rx);
    assert_eq!(log.last(), "done true ", "{:?}", log.0.lock().unwrap());
    let sent = sent_hex(&ctl);
    assert!(sent.contains(&"3004323c".to_string()), "{sent:?}");
    assert!(!sent.iter().any(|h| h.starts_with("11")), "no corner moves");
    // Outside the work area: refused before the driver sees it
    s.handle_cmd(Cmd::Frame(vec!["G0 X500 Y10".into()], 1), &rx);
    assert_eq!(log.last(), "done false Rahmen liegt außerhalb der Arbeitsfläche");
}

#[test]
fn frame_falls_back_to_corner_moves_when_the_driver_answers_null() {
    let (mut s, ctl, log) = streamer_caps(JS_DRIVER, r#""status","move","frame""#);
    let (_tx, rx) = channel();
    let lines: Vec<String> = ["G0 X10 Y10", "G0 X50 Y10"].iter().map(|s| s.to_string()).collect();
    s.handle_cmd(Cmd::Frame(lines.clone(), lines.len()), &rx);
    assert_eq!(log.last(), "done true ");
    assert_eq!(sent_hex(&ctl).iter().filter(|h| h.starts_with("11")).count(), 2);
}

#[test]
fn connect_may_take_many_steps() {
    // A galvo board takes thousands of commands at connect; any other command keeps the limit of 16
    let src = JS_DRIVER
        .replace("case 'connect': return { send: 'a5', replyBytes: 1 };", "case 'connect': return { steps: Array.from({ length: 5000 }, (_, i) => i === 4999 ? { send: 'a5', replyBytes: 1 } : { send: '12' }) };")
        .replace("if (d.cmd === 'connect') return { ok: d.rx === '5a' };", "if (d.cmd === 'connect') return { ok: d.rxs.length === 5000 && d.rx === '5a' };")
        .replace("case 'home': return { send: '12' };", "case 'home': return { steps: Array.from({ length: 17 }, () => ({ send: '12' })) };");
    let (mut s, ctl, log) = streamer_caps(&src, r#""status","home""#);
    assert_eq!(sent_hex(&ctl).len(), 5000);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("$H".into()), &rx);
    assert!(log.last().contains("steps: 1 … 16"), "{}", log.last());
}

#[test]
fn live_poll_reports_status_and_lets_pause_through() {
    // Wait until the controller runs (state byte not 0), then until it is idle again, as between two parts of a job
    let src = JS_DRIVER.replace(
        "return { data: hex(out) };",
        "return { program: [{ send: hex(out) }, { poll: { send: 'b1', replyBytes: 9 }, at: 0, value: 0, not: true, ms: 500 }, \
          { poll: { send: 'b1', replyBytes: 9 }, at: 0, value: 0, live: true, everyMs: 1, ms: 86400000 }, { send: '20' }] };",
    );
    let (mut s, ctl, log) = streamer_caps(&src, CAPS);
    ctl.0.lock().unwrap().pos = (5_000, 6_000);
    let (tx, rx) = channel();
    tx.send(Cmd::Pause).unwrap();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ", "{:?}", log.0.lock().unwrap());
    assert!(log.has("<Run|MPos:5.000,6.000"), "status shown while waiting");
    let sent = sent_hex(&ctl);
    // The pause went out during the live wait, before the last part of the job
    let pause = sent.iter().position(|h| h == "13").expect("pause sent");
    let last = sent.iter().rposition(|h| h == "20").unwrap();
    assert!(pause < last, "{sent:?}");
}

#[test]
fn manifest_accepts_experimental() {
    let m = DriverManifest::from_json(r#"{"api":1,"transport":{"kinds":["serial"]},"stopSequence":"00","capabilities":["frame"],"experimental":true}"#).unwrap();
    assert!(m.experimental && m.can(Capability::Frame));
}

#[test]
fn poll_can_wait_for_the_decoded_state() {
    // Run first (the job arrived), then Idle; the state comes from the driver's decode, not from a byte position
    let src = JS_DRIVER.replace(
        "return { data: hex(out) };",
        "return { program: [{ send: hex(out) }, { poll: { send: 'b1', replyBytes: 9 }, state: 'Idle', not: true, ms: 500 }, \
          { poll: { send: 'b1', replyBytes: 9 }, state: 'Idle', everyMs: 1, ms: 500 }, { send: '20' }] };",
    );
    let (mut s, ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ", "{:?}", log.0.lock().unwrap());
    assert!(log.has("<Run>") || log.has("<Run|"), "the poll showed the state");
    assert_eq!(sent_hex(&ctl).iter().filter(|h| *h == "b1").count() >= 3, true);
}


// ---------- endpoints, packets with status confirmation, controllers without status ----------

/// A board that confirms packets through its status (like a K40's CH341): `a0` asks, the reply's byte 1 is 206
/// (ready), 207 (bad checksum: the packet before is refused) or 238 (busy, for `busy_left` asks). Packets that
/// start with `ee` arrive damaged `bad_left` times. Writes on endpoint 06 are recorded apart.
#[derive(Default)]
struct PacketBoard {
    sent: Vec<Vec<u8>>,
    on_ep: Vec<(u8, Vec<u8>)>,
    status: u8,
    busy_left: usize,
    bad_left: usize,
    /// Once this many packets were written, the next ask reports a bad checksum (a late refusal)
    late_after: Option<usize>,
    reply: Vec<u8>,
}

#[derive(Clone, Default)]
struct FakeBoard(Arc<Mutex<PacketBoard>>);

impl DriverTransport for FakeBoard {
    fn send(&mut self, data: &[u8]) -> Result<(), String> {
        let mut b = self.0.lock().unwrap();
        if data == [0xa0] {
            let late = b.late_after == Some(b.sent.len()) && b.status == 206;
            if late {
                b.late_after = None;
            }
            let st = if late {
                207
            } else if b.busy_left > 0 {
                b.busy_left -= 1;
                238
            } else if b.status == 0 {
                206
            } else {
                b.status
            };
            b.reply = vec![0xff, st, 0, 0, 0, 0];
            return Ok(());
        }
        b.sent.push(data.to_vec());
        if data.first() == Some(&0xee) && b.bad_left > 0 {
            b.bad_left -= 1;
            b.status = 207;
        } else {
            b.status = 206;
        }
        Ok(())
    }

    fn recv(&mut self, want: usize, _wait: Duration) -> Result<Vec<u8>, String> {
        let mut b = self.0.lock().unwrap();
        let n = if want == 0 { b.reply.len() } else { want.min(b.reply.len()) };
        Ok(b.reply.drain(..n).collect())
    }

    fn send_on(&mut self, ep: Option<u8>, data: &[u8]) -> Result<(), String> {
        match ep {
            None => self.send(data),
            Some(0x06) => {
                let mut b = self.0.lock().unwrap();
                b.on_ep.push((0x06, data.to_vec()));
                b.reply = vec![0x88, data[0]];
                Ok(())
            }
            Some(e) => Err(format!("no endpoint {e:02x}")),
        }
    }

    fn recv_on(&mut self, ep: Option<u8>, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
        match ep {
            None | Some(0x88) => self.recv(want, wait),
            Some(e) => Err(format!("no endpoint {e:02x}")),
        }
    }
}

const PACKET_DRIVER: &str = r#"
const poll = { send: 'a0', replyBytes: 6 };
const pk = (h) => ({ packet: h, poll, at: 1, ready: [206, 236], resend: [207], fail: [239], retries: 2, everyMs: 1, ms: 300 });
globalThis.plugin = {
  encodeCommand(c) {
    if (c.cmd === 'connect') return { steps: [{ send: '0b', ep: '06', replyBytes: 2, replyEp: '88', delayMs: 1 }] };
    if (c.cmd === 'status') return { send: 'a0', replyBytes: 6 };
    if (c.cmd === 'move') return { program: [pk('ee' + Math.round(c.x).toString(16).padStart(2, '0'))] };
    if (c.cmd === 'home') return { program: [{ send: '12' }, { expect: '99', ms: 50, error: 'no home' }] };
    return null;
  },
  decode(d) {
    if (d.cmd === 'connect') return { ok: d.rx === '880b' };
    if (d.cmd === 'status') return { state: d.rx.substr(2, 2) === 'ce' ? 'Idle' : 'Run' };
    return {};
  },
  encodeJob(j) {
    return { program: j.moves.x.map((x, i) => pk((i === 1 ? 'ee' : '11') + Math.round(x).toString(16).padStart(2, '0'))) };
  },
};
"#;

fn board_streamer(board: &FakeBoard) -> (DriverStreamer<FakeBoard, Log>, Log) {
    let m = DriverManifest::from_json(r#"{"api":1,"transport":{"kinds":["serial"]},"pollMs":50,"stopSequence":"00ff","capabilities":["status","job","move","home"]}"#).unwrap();
    let log = Log::default();
    let s = DriverStreamer::connect(js(PACKET_DRIVER), m, board.clone(), log.clone(), Arc::new(AtomicBool::new(false)), cfg(true)).unwrap();
    (s, log)
}

#[test]
fn steps_may_name_other_endpoints() {
    let board = FakeBoard::default();
    let (_s, _log) = board_streamer(&board);
    assert_eq!(board.0.lock().unwrap().on_ep, vec![(0x06, vec![0x0b])]);
}

#[test]
fn packets_wait_for_ready_and_are_written_again_after_a_bad_checksum() {
    let board = FakeBoard::default();
    board.0.lock().unwrap().busy_left = 3;
    board.0.lock().unwrap().bad_left = 1;
    let (mut s, log) = board_streamer(&board);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5), (30.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ", "{:?}", log.0.lock().unwrap());
    let sent: Vec<String> = board.0.lock().unwrap().sent.iter().map(|b| to_hex(b)).collect();
    // The damaged packet went out twice, the others once, in order
    assert_eq!(sent, ["110a", "ee14", "ee14", "111e"]);
}

#[test]
fn packets_refused_too_often_end_the_job_with_stop() {
    let board = FakeBoard::default();
    board.0.lock().unwrap().bad_left = 10;
    let (mut s, log) = board_streamer(&board);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (20.0, 10.0, 0.5), (30.0, 10.0, 0.5)])), &rx);
    assert!(log.last().starts_with("done false Steuerung lehnt das Paket"), "{}", log.last());
    let sent: Vec<String> = board.0.lock().unwrap().sent.iter().map(|b| to_hex(b)).collect();
    assert_eq!(sent.iter().filter(|h| *h == "ee14").count(), 3, "first write and two retries");
    assert_eq!(sent.last().unwrap(), "00ff");
    assert!(!sent.contains(&"111e".to_string()));
}

#[test]
fn a_fail_code_ends_the_job() {
    let board = FakeBoard::default();
    board.0.lock().unwrap().status = 239;
    let (mut s, log) = board_streamer(&board);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0)])), &rx);
    assert_eq!(log.last(), "done false Steuerung meldet Fehler (Status 239)");
}

#[test]
fn a_poll_ends_at_a_fail_code_instead_of_waiting_on() {
    // The board answers 207 after a write starting with ee
    let board = FakeBoard::default();
    board.0.lock().unwrap().bad_left = 2;
    let src = PACKET_DRIVER.replace(
        "return { program: j.moves.x.map",
        "if (j.name === 'p') return { program: [{ send: 'ee' }, { poll, at: 1, value: 205, fail: j.fail, everyMs: 1, ms: 300 }] };\n    return { program: j.moves.x.map",
    );
    let m = DriverManifest::from_json(r#"{"api":1,"transport":{"kinds":["serial"]},"pollMs":50,"stopSequence":"00ff","capabilities":["status","job"]}"#).unwrap();
    let log = Log::default();
    let mut s = DriverStreamer::connect(js(&src), m, board.clone(), log.clone(), Arc::new(AtomicBool::new(false)), cfg(true)).unwrap();
    let (_tx, rx) = channel();
    let mut j: serde_json::Value = serde_json::from_str(&job(&[(10.0, 10.0, 0.0)])).unwrap();
    j["name"] = json!("p");
    j["fail"] = json!([237, 207]);
    let start = Instant::now();
    s.handle_cmd(Cmd::DriverJob(j.to_string()), &rx);
    assert_eq!(log.last(), "done false Steuerung meldet Fehler (Status 207)");
    assert!(start.elapsed() < Duration::from_millis(250));
    // Without fail codes the poll waits until its time is up
    j["fail"] = json!([]);
    s.handle_cmd(Cmd::DriverJob(j.to_string()), &rx);
    assert_eq!(log.last(), "done false Steuerung wird nicht bereit");
}

#[test]
fn a_late_refusal_writes_the_previous_packet_again() {
    // The board confirms the first packet, then reports a bad checksum for it at the next ready check
    let board = FakeBoard::default();
    board.0.lock().unwrap().late_after = Some(1);
    let (mut s, log) = board_streamer(&board);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.0), (30.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ", "{:?}", log.0.lock().unwrap());
    let sent: Vec<String> = board.0.lock().unwrap().sent.iter().map(|b| to_hex(b)).collect();
    assert_eq!(sent, ["110a", "110a", "ee1e"]);
}

#[test]
fn a_job_without_status_waits_for_the_drivers_estimate() {
    let src = JS_DRIVER.replace("return { data: hex(out) };", "return { data: hex(out), estimatedMs: 300 };");
    let (mut s, _ctl, log) = streamer_caps(&src, r#""job""#);
    let (_tx, rx) = channel();
    let start = Instant::now();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    assert!(start.elapsed() >= Duration::from_millis(300));
    // Without an estimate the job is done once written
    let (mut s, _ctl, log) = streamer_caps(JS_DRIVER, r#""job""#);
    let start = Instant::now();
    s.handle_cmd(Cmd::DriverJob(job(&[(10.0, 10.0, 0.5)])), &rx);
    assert_eq!(log.last(), "done true ");
    assert!(start.elapsed() < Duration::from_secs(2));
}

#[test]
fn live_commands_may_answer_with_a_program() {
    let board = FakeBoard::default();
    board.0.lock().unwrap().bad_left = 1;
    let (mut s, log) = board_streamer(&board);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Line("G0 X20 Y10".into()), &rx);
    assert_eq!(log.last(), "ok");
    let sent: Vec<String> = board.0.lock().unwrap().sent.iter().map(|b| to_hex(b)).collect();
    assert_eq!(sent, ["ee14", "ee14"], "a damaged move packet is written again");
    // A failed program reaches the console as an error
    s.handle_cmd(Cmd::Line("$H".into()), &rx);
    assert_eq!(log.last(), "error: no home");
}

#[test]
fn status_may_not_answer_with_a_program() {
    let src = JS_DRIVER.replace("case 'status': return { send: 'b1', replyBytes: 9 };", "case 'status': return { program: [{ send: 'b1' }] };");
    let (mut s, _ctl, log) = streamer_caps(&src, CAPS);
    let (_tx, rx) = channel();
    s.handle_cmd(Cmd::Realtime(b'?'), &rx);
    for _ in 0..3 {
        let _ = s.poll();
    }
    assert!(log.has("program is not allowed in the answer to status"), "{:?}", log.0.lock().unwrap());
}
