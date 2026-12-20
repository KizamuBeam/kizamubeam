//! The `driver` section of a driver plugin's manifest (issue #616), as far as the machine link needs it.
//! Everything here is data the host acts on without calling the plugin: how to reach the port, how chunks are
//! acknowledged, how often status is polled and, above all, the bytes that stop the machine.

use serde::Deserialize;

/// Largest stop sequence (bytes)
pub const MAX_STOP_BYTES: usize = 256;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TransportKind {
    Serial,
    Tcp,
    Udp,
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
    /// Bytes the host writes to stop the machine, without calling the plugin (hex)
    pub stop_sequence: String,
    pub capabilities: Vec<Capability>,
    /// File type for "save job" (the bytes of encodeJob); none = .bin
    #[serde(default)]
    pub file: Option<FileType>,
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
        if let Some(f) = &self.file {
            if f.ext.is_empty() || f.ext.len() > 8 || !f.ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                return Err("file.ext: 1 … 8 letters or digits".into());
            }
            if f.label.is_empty() || f.label.chars().count() > 60 {
                return Err("file.label: 1 … 60 characters".into());
            }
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
