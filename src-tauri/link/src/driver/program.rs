//! Job programs (issue #616, stage 6): a list of operations a driver hands the host instead of plain job bytes,
//! for controllers that take a job only through a conversation (announce the file and wait for the go-ahead,
//! write a block once the controller has room, wait for "file received"). The host runs the list itself and
//! checks for Stop before every operation and while it waits, so no plugin code runs during the upload.
//!
//! ```text
//! { "send": "hex" }                                          write bytes
//! { "read": 8, "ms": 500 }                                   read up to 8 bytes (the reply of a command) and drop them
//! { "expect": "050101", "ms": 3000, "reject": ["050100"], "error": "…" }
//!                                                            read until the bytes arrive; fail on a rejected answer or after ms
//! { "poll": { "send": "hex", "replyBytes": 8, "replyMs": 200 }, "at": 6, "mask": 32, "value": 32,
//!   "everyMs": 5, "ms": 60000, "error": "…" }                ask until reply[at] & mask == value
//! { "poll": { … }, "state": "Idle", "everyMs": 200, "ms": 15000 }
//!                                                            ask until the driver's `decode` of the reply (as a
//!                                                            status reply) reports this state
//!   "not": true                                              … until it differs instead
//!   "live": true                                             each reply is also a status reply (decoded and
//!                                                            shown), pause and resume work while waiting, and
//!                                                            ms may be up to 24 h: waiting for one part of a
//!                                                            job to finish before the next is uploaded
//! { "delayMs": 100 }                                         pause between writes
//! { "packet": "hex", "poll": { … }, "at": 1, "ready": [206, 236], "resend": [207], "fail": [239],
//!   "retries": 3, "everyMs": 5, "ms": 30000, "error": "…" }
//!                                                            write a packet the controller confirms through its
//!                                                            status: ask until reply[at] is a ready (or resend)
//!                                                            code, write, ask again; a resend code writes the
//!                                                            same packet again (bad checksum), a fail code ends
//!                                                            the job. A resend code before the write is a late
//!                                                            refusal of the previous packet, written again first.
//! ```
//!
//! On USB, `send`, `read`, `expect`, `packet` and the poll's request may name another endpoint of the device with
//! `"ep": "06"` (it must be listed in `transport.usb.endpoints`), and the poll's reply with `"replyEp": "88"`.

use super::manifest::parse_hex;
use serde_json::Value;
use std::time::Duration;

/// Most operations in one program (a large galvo job writes one packet and one readiness poll per 3 KB)
pub const MAX_OPS: usize = 1_000_000;
/// Most bytes all `send` operations together may write
pub const MAX_BYTES: usize = 64 * 1024 * 1024;
/// Longest wait of one operation (a controller that checks the received file may take a minute)
pub const MAX_WAIT: Duration = Duration::from_secs(600);
/// Longest wait of a live poll (one part of a job running on the controller)
pub const MAX_LIVE_WAIT: Duration = Duration::from_secs(24 * 3600);
/// Largest reply one operation may read
const MAX_READ: usize = 64 * 1024;

#[derive(Debug, PartialEq)]
pub enum Op {
    /// Bytes, and the endpoint to write them on (None: the transport's own)
    Send(Vec<u8>, Option<u8>),
    Read { bytes: usize, wait: Duration, ep: Option<u8> },
    Expect { want: Vec<u8>, reject: Vec<Vec<u8>>, wait: Duration, error: Option<String>, ep: Option<u8> },
    Poll { req: Request, until: Until, not: bool, fail: Vec<u8>, live: bool, every: Duration, wait: Duration, error: Option<String> },
    Packet { data: Vec<u8>, ep: Option<u8>, req: Request, at: usize, ready: Vec<u8>, resend: Vec<u8>, fail: Vec<u8>, retries: u32, every: Duration, wait: Duration, error: Option<String> },
    Delay(Duration),
}

/// A status request inside a poll or packet operation: what to write and how to read the reply
#[derive(Debug, PartialEq)]
pub struct Request {
    pub send: Vec<u8>,
    pub ep: Option<u8>,
    pub reply_bytes: usize,
    pub reply_wait: Duration,
    pub reply_ep: Option<u8>,
}

/// What a poll waits for
#[derive(Debug, PartialEq)]
pub enum Until {
    /// `reply[at] & mask == value`
    Byte { at: usize, mask: u8, value: u8 },
    /// The state the driver decodes from the reply (Idle, Run, Hold, Alarm, Home)
    State(String),
}

impl Op {
    pub fn sends(&self) -> bool {
        matches!(self, Op::Send(..) | Op::Packet { .. })
    }
}

/// An endpoint address from `"ep"` / `"replyEp"`: OUT (01 … 0f) or IN (81 … 8f); None when the key is missing
pub fn endpoint(o: &Value, key: &str, input: bool) -> Result<Option<u8>, String> {
    match o.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => match v.as_str().and_then(parse_hex).as_deref() {
            Some([b]) if (b & 0x80 != 0) == input && b & 0x70 == 0 && b & 0x0f != 0 => Ok(Some(*b)),
            _ => Err(format!("{key}: {} endpoint address in hex expected", if input { "IN (81 … 8f)" } else { "OUT (01 … 0f)" })),
        },
    }
}

/// The request of a poll or packet: `{ send, replyBytes, replyMs, ep, replyEp }`
fn request(p: &Value) -> Result<Request, String> {
    if !p.is_object() {
        return Err("poll: { send, replyBytes, replyMs } expected".into());
    }
    only(p, &["send", "replyBytes", "replyMs", "ep", "replyEp"])?;
    let reply_bytes = int(p, "replyBytes", MAX_READ as u64, None)? as usize;
    if reply_bytes == 0 {
        return Err("poll: replyBytes must be at least 1".into());
    }
    Ok(Request {
        send: hex(p.get("send"), "poll.send", 1)?,
        ep: endpoint(p, "ep", false)?,
        reply_bytes,
        reply_wait: ms(p, "replyMs", Some(500))?.min(Duration::from_secs(10)),
        reply_ep: endpoint(p, "replyEp", true)?,
    })
}

/// Up to 16 status codes (0 … 255)
fn codes(o: &Value, key: &str, required: bool) -> Result<Vec<u8>, String> {
    match o.get(key) {
        None | Some(Value::Null) if !required => Ok(Vec::new()),
        Some(Value::Array(l)) if l.len() <= 16 && (!required || !l.is_empty()) => {
            l.iter().map(|v| v.as_u64().filter(|&n| n <= 255).map(|n| n as u8).ok_or_else(|| format!("{key}: numbers 0 … 255 expected"))).collect()
        }
        _ => Err(format!("{key}: list of up to 16 numbers 0 … 255 expected")),
    }
}

fn hex(v: Option<&Value>, what: &str, min: usize) -> Result<Vec<u8>, String> {
    match v.and_then(|v| v.as_str()).and_then(parse_hex) {
        Some(b) if b.len() >= min => Ok(b),
        _ => Err(format!("{what}: hex expected")),
    }
}

fn int(o: &Value, key: &str, max: u64, def: Option<u64>) -> Result<u64, String> {
    match o.get(key) {
        None | Some(Value::Null) => def.ok_or_else(|| format!("{key} missing")),
        Some(v) => v.as_u64().filter(|&n| n <= max).ok_or_else(|| format!("{key}: whole number 0 … {max} expected")),
    }
}

fn ms(o: &Value, key: &str, def: Option<u64>) -> Result<Duration, String> {
    int(o, key, MAX_WAIT.as_millis() as u64, def).map(Duration::from_millis)
}

fn error_text(o: &Value) -> Result<Option<String>, String> {
    match o.get("error") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.chars().take(200).collect())),
        Some(_) => Err("error: text expected".into()),
    }
}

fn only(o: &Value, keys: &[&str]) -> Result<(), String> {
    match o.as_object().and_then(|m| m.keys().find(|k| !keys.contains(&k.as_str()))) {
        Some(k) => Err(format!("unknown key {k}")),
        None => Ok(()),
    }
}

fn op(o: &Value) -> Result<Op, String> {
    if !o.is_object() {
        return Err("object expected".into());
    }
    if o.get("send").is_some() {
        only(o, &["send", "ep"])?;
        return Ok(Op::Send(hex(o.get("send"), "send", 1)?, endpoint(o, "ep", false)?));
    }
    if o.get("read").is_some() {
        only(o, &["read", "ms", "ep"])?;
        return Ok(Op::Read { bytes: int(o, "read", MAX_READ as u64, None)? as usize, wait: ms(o, "ms", Some(500))?, ep: endpoint(o, "ep", true)? });
    }
    if o.get("packet").is_some() {
        only(o, &["packet", "ep", "poll", "at", "ready", "resend", "fail", "retries", "everyMs", "ms", "error"])?;
        let req = request(o.get("poll").unwrap_or(&Value::Null))?;
        let at = int(o, "at", MAX_READ as u64, None)? as usize;
        if at >= req.reply_bytes {
            return Err("packet: at must lie inside replyBytes".into());
        }
        let (ready, resend, fail) = (codes(o, "ready", true)?, codes(o, "resend", false)?, codes(o, "fail", false)?);
        if resend.iter().chain(&fail).any(|c| ready.contains(c)) || resend.iter().any(|c| fail.contains(c)) {
            return Err("packet: ready, resend and fail codes must differ".into());
        }
        return Ok(Op::Packet {
            data: hex(o.get("packet"), "packet", 1)?,
            ep: endpoint(o, "ep", false)?,
            req,
            at,
            ready,
            resend,
            fail,
            retries: int(o, "retries", 10, Some(3))? as u32,
            every: ms(o, "everyMs", Some(5))?.min(Duration::from_secs(10)),
            wait: ms(o, "ms", None)?,
            error: error_text(o)?,
        });
    }
    if o.get("expect").is_some() {
        only(o, &["expect", "reject", "ms", "error", "ep"])?;
        let reject = match o.get("reject") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(l)) if l.len() <= 16 => l.iter().map(|r| hex(Some(r), "reject", 1)).collect::<Result<_, _>>()?,
            Some(_) => return Err("reject: up to 16 hex strings expected".into()),
        };
        return Ok(Op::Expect { want: hex(o.get("expect"), "expect", 1)?, reject, wait: ms(o, "ms", None)?, error: error_text(o)?, ep: endpoint(o, "ep", true)? });
    }
    if let Some(p) = o.get("poll") {
        only(o, &["poll", "at", "mask", "value", "state", "not", "fail", "live", "everyMs", "ms", "error"])?;
        let flag = |k: &str| match o.get(k) {
            None | Some(Value::Null) => Ok(false),
            Some(Value::Bool(b)) => Ok(*b),
            Some(_) => Err(format!("{k}: true or false expected")),
        };
        let (not, live) = (flag("not")?, flag("live")?);
        let req = request(p)?;
        let reply_bytes = req.reply_bytes;
        let until = match o.get("state") {
            Some(Value::String(st)) if matches!(st.as_str(), "Idle" | "Run" | "Hold" | "Alarm" | "Home") => {
                if ["at", "mask", "value"].iter().any(|k| o.get(*k).is_some()) {
                    return Err("poll: state or at/value, not both".into());
                }
                Until::State(st.clone())
            }
            Some(_) => return Err("state: Idle, Run, Hold, Alarm or Home expected".into()),
            None => {
                let at = int(o, "at", MAX_READ as u64, None)? as usize;
                if at >= reply_bytes {
                    return Err("poll: at must lie inside replyBytes".into());
                }
                Until::Byte { at, mask: int(o, "mask", 255, Some(255))? as u8, value: int(o, "value", 255, None)? as u8 }
            }
        };
        // Codes at `at` (unmasked) that end the job with an error at once instead of waiting on
        let fail = codes(o, "fail", false)?;
        if !fail.is_empty() && matches!(until, Until::State(_)) {
            return Err("poll: fail goes with at/value, not with state".into());
        }
        return Ok(Op::Poll {
            req,
            until,
            not,
            fail,
            live,
            every: ms(o, "everyMs", Some(10))?.min(Duration::from_secs(10)),
            wait: if live { Duration::from_millis(int(o, "ms", MAX_LIVE_WAIT.as_millis() as u64, None)?) } else { ms(o, "ms", None)? },
            error: error_text(o)?,
        });
    }
    if o.get("delayMs").is_some() {
        only(o, &["delayMs"])?;
        return Ok(Op::Delay(ms(o, "delayMs", None)?.min(Duration::from_secs(60))));
    }
    Err("one of send, read, expect, poll, packet, delayMs expected".into())
}

/// Reads `program` from a driver's answer; `Ok(None)` when it has none
pub fn parse(out: &Value) -> Result<Option<Vec<Op>>, String> {
    let Some(list) = out.get("program") else { return Ok(None) };
    let Some(list) = list.as_array().filter(|l| !l.is_empty() && l.len() <= MAX_OPS) else {
        return Err(format!("program: 1 … {MAX_OPS} operations expected"));
    };
    let ops = list.iter().enumerate().map(|(i, o)| op(o).map_err(|e| format!("program[{i}]: {e}"))).collect::<Result<Vec<_>, _>>()?;
    let bytes: usize = ops
        .iter()
        .map(|o| match o {
            Op::Send(b, _) | Op::Packet { data: b, .. } => b.len(),
            _ => 0,
        })
        .sum();
    if bytes == 0 {
        return Err("program: writes nothing".into());
    }
    if bytes > MAX_BYTES {
        return Err(format!("program: more than {} MiB", MAX_BYTES >> 20));
    }
    Ok(Some(ops))
}

/// Whether `hay` holds `needle` anywhere
pub fn contains(hay: &[u8], needle: &[u8]) -> bool {
    !needle.is_empty() && hay.windows(needle.len()).any(|w| w == needle)
}
