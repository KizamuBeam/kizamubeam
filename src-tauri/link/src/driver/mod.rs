//! Driver plugins (issue #616): controllers the app doesn't know, added as plugins instead of new Rust code.
//!
//! The app keeps the port, stop, bounds checks and laser lock (`streamer`); the plugin only translates
//! between the host's commands and the controller's bytes. It runs in wasmi (`runtime`), as a WebAssembly
//! module or as JavaScript inside the bundled QuickJS module. What the host needs from the manifest without
//! calling the plugin lives in `manifest`. The contract is described in docs/driver-plugins.md.

pub mod manifest;
pub mod program;
pub mod runtime;
pub mod streamer;
pub mod usb;

pub use manifest::{Capability, DriverManifest, TransportKind, UsbSpec};
pub use runtime::{DriverError, DriverRuntime, Limits, Runtime};
pub use streamer::{check_job, job_parts, DriverConfig, DriverStreamer, DriverTransport, IoTransport, UdpTransport};
#[cfg(feature = "usb")]
pub use usb::UsbTransport;
