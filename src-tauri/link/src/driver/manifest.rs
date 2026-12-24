//! The `driver` section of a driver plugin's manifest (issue #616), as far as the machine link needs it.
//! Everything here is data the host acts on without calling the plugin: how to reach the port, how chunks are
//! acknowledged, how often status is polled and, above all, the bytes that stop the machine.

use serde::Deserialize;

/// Largest stop sequence (bytes)
pub const MAX_STOP_BYTES: usize = 256;
/// Most device settings a driver may declare
pub const MAX_SETTINGS: usize = 20;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransportKind {
    Serial,
    Tcp,
    Udp,
    /// USB bulk endpoints of a device without a serial port (e.g. galvo boards); needs `transport.usb`
    Usb,
}

/// Most vendor/product pairs a USB driver may name
pub const MAX_USB_IDS: usize = 16;

/// One USB device a driver can talk to: vendor and product id, 4 hex digits each (e.g. "9588", "9899")
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct UsbId {
    pub vid: String,
    pub pid: String,
}

/// How to reach a device over USB: which devices, which interface, which bulk endpoints
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UsbSpec {
    /// Devices the driver supports; the device dialog lists only these
    pub ids: Vec<UsbId>,
    /// Interface number to claim
    #[serde(default)]
    pub interface: u8,
    /// Bulk OUT endpoint address (hex, e.g. "02")
    pub out: String,
    /// Bulk IN endpoint address (hex, e.g. "88"; bit 7 set)
    #[serde(rename = "in")]
    pub input: String,
    /// Size of one read request, rounded up to the endpoint's packet size by the host
    #[serde(default = "default_usb_read")]
    pub read_bytes: usize,
}

fn default_usb_read() -> usize {
    512
}

fn hex_u16(s: &str) -> Option<u16> {
    (s.len() == 4 && s.chars().all(|c| c.is_ascii_hexdigit())).then(|| u16::from_str_radix(s, 16).ok()).flatten()
}

impl UsbSpec {
    /// Vendor and product ids, as numbers (validated)
    pub fn id_pairs(&self) -> Vec<(u16, u16)> {
        self.ids.iter().filter_map(|i| Some((hex_u16(&i.vid)?, hex_u16(&i.pid)?))).collect()
    }

    pub fn out_endpoint(&self) -> u8 {
        parse_hex(&self.out).and_then(|b| b.first().copied()).unwrap_or(0)
    }

    pub fn in_endpoint(&self) -> u8 {
        parse_hex(&self.input).and_then(|b| b.first().copied()).unwrap_or(0x80)
    }

    fn validate(&self) -> Result<(), String> {
        if self.ids.is_empty() || self.ids.len() > MAX_USB_IDS {
            return Err(format!("transport.usb.ids: 1 … {MAX_USB_IDS} entries"));
        }
        if self.ids.iter().any(|i| hex_u16(&i.vid).is_none() || hex_u16(&i.pid).is_none()) {
            return Err("transport.usb.ids: vid and pid as 4 hex digits expected".into());
        }
        if self.interface > 31 {
            return Err("transport.usb.interface must be 0 … 31".into());
        }
        match parse_hex(&self.out).as_deref() {
            Some([b]) if b & 0x80 == 0 && b & 0x0f != 0 => {}
            _ => return Err("transport.usb.out: one OUT endpoint address in hex expected (01 … 0f)".into()),
        }
        match parse_hex(&self.input).as_deref() {
            Some([b]) if b & 0x80 != 0 && b & 0x70 == 0 && b & 0x0f != 0 => {}
            _ => return Err("transport.usb.in: one IN endpoint address in hex expected (81 … 8f)".into()),
        }
        if !(1..=65536).contains(&self.read_bytes) {
            return Err("transport.usb.readBytes must be 1 … 65536".into());
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Transport {
    /// Ways the controller can be reached, in the order the device dialog offers them
    pub kinds: Vec<TransportKind>,
    /// Serial: default baud rate
    #[serde(default)]
    pub baud: Option<u32>,
    /// TCP or UDP: default port on the controller
    #[serde(default)]
    pub port: Option<u16>,
    /// UDP: local port to receive replies on, for controllers that answer a fixed port instead of the
    /// sender (e.g. Ruida 40200). Falls back to any port when another program holds it.
    #[serde(default)]
    pub local_port: Option<u16>,
    /// USB: devices, interface and endpoints (required with the kind `usb`)
    #[serde(default)]
    pub usb: Option<UsbSpec>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Framing {
    /// Job data is written in chunks of at most this many bytes
    #[serde(default = "default_chunk")]
    pub chunk_bytes: usize,
    /// Byte the controller answers each chunk with (hex, e.g. "cc"); none = write without waiting
    #[serde(default)]
    pub ack: Option<String>,
    /// Byte that asks for the chunk again (hex)
    #[serde(default)]
    pub nak: Option<String>,
    #[serde(default = "default_ack_timeout")]
    pub ack_timeout_ms: u64,
    /// Times a chunk is sent again after a NAK
    #[serde(default = "default_retries")]
    pub retries: u32,
}

fn default_chunk() -> usize {
    1024
}
fn default_ack_timeout() -> u64 {
    4000
}
fn default_retries() -> u32 {
    3
}
fn default_poll() -> u64 {
    250
}
fn default_start_grace() -> u64 {
    1500
}

impl Default for Framing {
    fn default() -> Self {
        Framing { chunk_bytes: default_chunk(), ack: None, nak: None, ack_timeout_ms: default_ack_timeout(), retries: default_retries() }
    }
}

/// What the controller can do; the host refuses everything else before asking the driver
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Capability {
    /// Status and position on request
    Status,
    /// Relative jog
    Jog,
    /// Absolute move (frame, "move laser here")
    Move,
    Home,
    Pause,
    /// Laser jobs; without it a driver is motion-only
    Job,
    /// Upload a job into the controller memory without starting it
    Upload,
    /// Frames the driver encodes itself (`encodeCommand({cmd: "frame"})`), e.g. a red-light preview, instead of
    /// one `move` per corner
    Frame,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DriverManifest {
    /// Driver contract version (1)
    pub api: u32,
    pub transport: Transport,
    #[serde(default)]
    pub framing: Framing,
    /// Status poll interval while connected
    #[serde(default = "default_poll")]
    pub poll_ms: u64,
    /// How long the controller may report Idle after a job was sent before the job counts as finished without
    /// having run. Raise it for controllers that take a while to start after the upload.
    #[serde(default = "default_start_grace")]
    pub start_grace_ms: u64,
    /// Bytes the host writes to stop the machine, without calling the plugin (hex)
    pub stop_sequence: String,
    pub capabilities: Vec<Capability>,
    /// File type for "save job" (the bytes of encodeJob); none = .bin
    #[serde(default)]
    pub file: Option<FileType>,
    /// Device settings the dialog shows for this driver (checked by the app; passed in `device.settings`)
    #[serde(default)]
    pub settings: Vec<serde_json::Value>,
    /// Not yet tested on hardware; the app keeps the laser locked until the per-device unlock even when the driver
    /// comes from the signed catalog (the host only gets `laser_enabled`)
    #[serde(default)]
    pub experimental: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileType {
    /// Extension without the dot, 1 … 8 letters or digits
    pub ext: String,
    /// Name of the file type in the save dialog
    pub label: String,
}

/// Driver contract version this host implements
pub const DRIVER_API: u32 = 1;

pub fn parse_hex(s: &str) -> Option<Vec<u8>> {
    let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    if !s.len().is_multiple_of(2) {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

pub fn to_hex(b: &[u8]) -> String {
    const D: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(b.len() * 2);
    for &x in b {
        s.push(D[(x >> 4) as usize] as char);
        s.push(D[(x & 15) as usize] as char);
    }
    s
}

fn one_byte(v: &Option<String>, what: &str) -> Result<Option<u8>, String> {
    match v {
        None => Ok(None),
        Some(h) => match parse_hex(h).as_deref() {
            Some([b]) => Ok(Some(*b)),
            _ => Err(format!("framing.{what}: one byte in hex expected")),
        },
    }
}

impl DriverManifest {
    pub fn from_json(json: &str) -> Result<Self, String> {
        let m: DriverManifest = serde_json::from_str(json).map_err(|e| format!("driver manifest: {e}"))?;
        m.validate()?;
        Ok(m)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.api > DRIVER_API {
            return Err(format!("driver api {} is newer than this app ({DRIVER_API})", self.api));
        }
        if self.api < 1 {
            return Err("driver api must be 1".into());
        }
        if self.transport.kinds.is_empty() {
            return Err("transport.kinds is empty".into());
        }
        match (&self.transport.usb, self.transport.kinds.contains(&TransportKind::Usb)) {
            (Some(u), true) => u.validate()?,
            (None, true) => return Err("transport.usb is required with the kind usb".into()),
            (Some(_), false) => return Err("transport.usb without the kind usb".into()),
            (None, false) => {}
        }
        if !(1..=65536).contains(&self.framing.chunk_bytes) {
            return Err("framing.chunkBytes must be 1 … 65536".into());
        }
        if !(50..=60_000).contains(&self.framing.ack_timeout_ms) {
            return Err("framing.ackTimeoutMs must be 50 … 60000".into());
        }
        if self.framing.retries > 10 {
            return Err("framing.retries must be at most 10".into());
        }
        one_byte(&self.framing.ack, "ack")?;
        one_byte(&self.framing.nak, "nak")?;
        if !(50..=10_000).contains(&self.poll_ms) {
            return Err("pollMs must be 50 … 10000".into());
        }
        if !(100..=60_000).contains(&self.start_grace_ms) {
            return Err("startGraceMs must be 100 … 60000".into());
        }
        if let Some(f) = &self.file {
            if f.ext.is_empty() || f.ext.len() > 8 || !f.ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err("file.ext: 1 … 8 letters or digits".into());
            }
            if f.label.is_empty() || f.label.chars().count() > 60 {
                return Err("file.label: 1 … 60 characters".into());
            }
        }
        if self.settings.len() > MAX_SETTINGS {
            return Err(format!("settings: at most {MAX_SETTINGS} entries"));
        }
        match parse_hex(&self.stop_sequence) {
            Some(b) if !b.is_empty() && b.len() <= MAX_STOP_BYTES => {}
            _ => return Err(format!("stopSequence: 1 … {MAX_STOP_BYTES} bytes in hex expected")),
        }
        Ok(())
    }

    pub fn stop_bytes(&self) -> Vec<u8> {
        parse_hex(&self.stop_sequence).unwrap_or_default()
    }

    pub fn ack_byte(&self) -> Option<u8> {
        one_byte(&self.framing.ack, "ack").ok().flatten()
    }

    pub fn nak_byte(&self) -> Option<u8> {
        one_byte(&self.framing.nak, "nak").ok().flatten()
    }

    pub fn can(&self, c: Capability) -> bool {
        self.capabilities.contains(&c)
    }
}

/// Values a driver may set for one connection in its answer to `encodeCommand({cmd: "connect"})`, for
/// protocols whose stop or acknowledgement bytes depend on the device settings or the transport (e.g. Ruida:
/// scrambled with the controller's magic byte, packets with a checksum only over UDP). The host keeps them and
/// uses them without calling the plugin again.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Session {
    pub stop: Option<Vec<u8>>,
    /// `Some(None)`: no acknowledgement on this connection, although the manifest names one
    pub ack: Option<Option<u8>>,
    pub nak: Option<Option<u8>>,
}

impl Session {
    pub fn from_value(v: &serde_json::Value) -> Result<Self, String> {
        let Some(m) = v.as_object() else { return Err("session: object expected".into()) };
        let mut s = Session::default();
        for (k, val) in m {
            match k.as_str() {
                "stop" => match val.as_str().and_then(parse_hex) {
                    Some(b) if !b.is_empty() && b.len() <= MAX_STOP_BYTES => s.stop = Some(b),
                    _ => return Err(format!("session.stop: 1 … {MAX_STOP_BYTES} bytes in hex expected")),
                },
                "ack" | "nak" => {
                    let byte = match val {
                        serde_json::Value::Null => None,
                        serde_json::Value::String(h) => match parse_hex(h).as_deref() {
                            Some([b]) => Some(*b),
                            _ => return Err(format!("session.{k}: one byte in hex expected")),
                        },
                        _ => return Err(format!("session.{k}: one byte in hex expected")),
                    };
                    if k == "ack" {
                        s.ack = Some(byte);
                    } else {
                        s.nak = Some(byte);
                    }
                }
                _ => return Err(format!("session.{k}: unknown field")),
            }
        }
        Ok(s)
    }
}
