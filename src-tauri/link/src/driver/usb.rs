//! USB transport for driver plugins (`transport.kinds` contains `usb`): bulk OUT/IN endpoints of a device
//! without a serial port, such as BJJCZ galvo boards. Desktop only (feature `usb`, crate nusb, no libusb).
//!
//! The device is chosen by a string the device dialog stores: `vvvv:pppp`, optionally `vvvv:pppp:serial`;
//! empty means the first connected device the driver supports.

/// A USB device the driver could talk to, as the device dialog lists it
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct UsbDeviceInfo {
    /// What the device stores to find it again (`vvvv:pppp` or `vvvv:pppp:serial`)
    pub id: String,
    pub vid: u16,
    pub pid: u16,
    pub serial: Option<String>,
    pub product: Option<String>,
    pub manufacturer: Option<String>,
}

/// Id of a device as stored: with its serial number when it has one, so two identical boards stay apart
pub fn device_id(vid: u16, pid: u16, serial: Option<&str>) -> String {
    match serial.map(str::trim).filter(|s| !s.is_empty() && !s.contains(':')) {
        Some(s) => format!("{vid:04x}:{pid:04x}:{s}"),
        None => format!("{vid:04x}:{pid:04x}"),
    }
}

/// Parsed stored choice: vendor, product, serial (each optional)
type Choice<'a> = (Option<u16>, Option<u16>, Option<&'a str>);

fn parse_choice(want: &str) -> Result<Choice<'_>, String> {
    let want = want.trim();
    if want.is_empty() {
        return Ok((None, None, None));
    }
    let mut it = want.splitn(3, ':');
    let num = |s: Option<&str>| s.and_then(|s| u16::from_str_radix(s, 16).ok());
    let (v, p) = (it.next(), it.next());
    let (Some(vid), Some(pid)) = (num(v), num(p)) else {
        return Err(format!("USB-Gerät „{want}“: erwartet vvvv:pppp oder vvvv:pppp:Seriennummer"));
    };
    Ok((Some(vid), Some(pid), it.next().filter(|s| !s.is_empty())))
}

/// Index of the device to open among `found` (vid, pid, serial), for the stored choice `want`.
/// Only devices the driver names in `ids` count.
pub fn pick(found: &[(u16, u16, Option<String>)], ids: &[(u16, u16)], want: &str) -> Result<usize, String> {
    let (vid, pid, serial) = parse_choice(want)?;
    if let (Some(v), Some(p)) = (vid, pid) {
        if !ids.contains(&(v, p)) {
            return Err(format!("USB-Gerät {v:04x}:{p:04x} wird von diesem Treiber nicht unterstützt"));
        }
    }
    found
        .iter()
        .position(|(v, p, s)| {
            ids.contains(&(*v, *p))
                && vid.is_none_or(|x| x == *v)
                && pid.is_none_or(|x| x == *p)
                && serial.is_none_or(|x| s.as_deref() == Some(x))
        })
        .ok_or_else(|| match want.trim() {
            "" => "Kein passendes USB-Gerät gefunden. Ist der Laser eingeschaltet und angeschlossen?".to_string(),
            w => format!("USB-Gerät {w} nicht gefunden. Ist der Laser eingeschaltet und angeschlossen?"),
        })
}

#[cfg(feature = "usb")]
mod imp {
    use super::*;
    use crate::driver::manifest::UsbSpec;
    use crate::driver::streamer::DriverTransport;
    use std::time::{Duration, Instant};
    use nusb::transfer::{Buffer, Bulk, In, Out};
    use nusb::{Endpoint, Interface, MaybeFuture};

    /// How long one bulk write may take before the connection counts as lost
    const WRITE_TIMEOUT: Duration = Duration::from_secs(5);

    /// Connected devices the driver supports (all of `ids`)
    pub fn list(ids: &[(u16, u16)]) -> Result<Vec<UsbDeviceInfo>, String> {
        let devs = nusb::list_devices().wait().map_err(|e| e.to_string())?;
        Ok(devs
            .filter(|d| ids.contains(&(d.vendor_id(), d.product_id())))
            .map(|d| UsbDeviceInfo {
                id: device_id(d.vendor_id(), d.product_id(), d.serial_number()),
                vid: d.vendor_id(),
                pid: d.product_id(),
                serial: d.serial_number().map(str::to_string),
                product: d.product_string().map(str::to_string),
                manufacturer: d.manufacturer_string().map(str::to_string),
            })
            .collect())
    }

    /// Hint for the usual reasons a USB device can't be opened
    fn open_hint(e: &nusb::Error) -> String {
        let os = if cfg!(target_os = "windows") {
            " Unter Windows braucht das Gerät den WinUSB-Treiber (z. B. mit Zadig installieren); solange der Treiber des Herstellers (z. B. EZCAD) gebunden ist, kann KizamuBeam es nicht öffnen."
        } else if cfg!(target_os = "linux") {
            " Unter Linux fehlt oft die Berechtigung: eine udev-Regel für das Gerät anlegen (siehe Handbuch, Treiber-Plugins)."
        } else {
            " Läuft noch ein anderes Programm, das das Gerät benutzt?"
        };
        format!("{e}.{os}")
    }

    pub struct UsbTransport {
        out: Endpoint<Bulk, Out>,
        input: Endpoint<Bulk, In>,
        /// Size of one read request, a multiple of the IN endpoint's packet size
        read_len: usize,
        /// Bytes of a finished read that the caller didn't take yet
        spare: Vec<u8>,
        _iface: Interface,
    }

    impl UsbTransport {
        /// Opens the device chosen by `want` (see the module docs) and claims the driver's interface
        pub fn open(spec: &UsbSpec, want: &str) -> Result<Self, String> {
            let ids = spec.id_pairs();
            let devs: Vec<_> = nusb::list_devices().wait().map_err(|e| e.to_string())?.collect();
            let found: Vec<_> = devs.iter().map(|d| (d.vendor_id(), d.product_id(), d.serial_number().map(str::to_string))).collect();
            let info = &devs[pick(&found, &ids, want)?];
            let name = device_id(info.vendor_id(), info.product_id(), info.serial_number());
            let dev = info.open().wait().map_err(|e| format!("USB {name}: {}", open_hint(&e)))?;
            let iface = dev.detach_and_claim_interface(spec.interface).wait().map_err(|e| format!("USB {name}: {}", open_hint(&e)))?;
            let out = iface.endpoint::<Bulk, Out>(spec.out_endpoint()).map_err(|e| format!("USB {name}, Endpunkt {:02x}: {e}", spec.out_endpoint()))?;
            let input = iface.endpoint::<Bulk, In>(spec.in_endpoint()).map_err(|e| format!("USB {name}, Endpunkt {:02x}: {e}", spec.in_endpoint()))?;
            let mps = input.max_packet_size().max(1);
            let read_len = spec.read_bytes.div_ceil(mps) * mps;
            Ok(UsbTransport { out, input, read_len, spare: Vec::new(), _iface: iface })
        }
    }

    impl DriverTransport for UsbTransport {
        fn send(&mut self, data: &[u8]) -> Result<(), String> {
            let c = self.out.transfer_blocking(Buffer::from(data.to_vec()), WRITE_TIMEOUT);
            c.status.map_err(|e| format!("USB: {e}"))?;
            if c.actual_len != data.len() {
                return Err(format!("USB: nur {} von {} Bytes geschrieben", c.actual_len, data.len()));
            }
            Ok(())
        }

        fn recv(&mut self, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
            let end = Instant::now() + wait;
            let mut out = std::mem::take(&mut self.spare);
            while want == 0 || out.len() < want {
                let left = end.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break;
                }
                // One read stays submitted between calls, so a reply that comes late isn't lost
                if self.input.pending() == 0 {
                    let buf = self.input.allocate(self.read_len);
                    self.input.submit(buf);
                }
                let Some(c) = self.input.wait_next_complete(left) else { break };
                if let Err(e) = c.status {
                    return Err(format!("USB: {e}"));
                }
                out.extend_from_slice(&c.buffer);
            }
            if want > 0 && out.len() > want {
                self.spare = out.split_off(want);
            }
            Ok(out)
        }
    }

    impl Drop for UsbTransport {
        fn drop(&mut self) {
            self.input.cancel_all();
            self.out.cancel_all();
        }
    }
}

#[cfg(feature = "usb")]
pub use imp::{list, UsbTransport};

/// Without the feature `usb` (mobile) there are no USB devices
#[cfg(not(feature = "usb"))]
pub fn list(_ids: &[(u16, u16)]) -> Result<Vec<UsbDeviceInfo>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDS: &[(u16, u16)] = &[(0x9588, 0x9899), (0x9588, 0x9898)];

    fn found() -> Vec<(u16, u16, Option<String>)> {
        vec![(0x1a86, 0x7523, None), (0x9588, 0x9899, Some("A1".into())), (0x9588, 0x9899, Some("B2".into()))]
    }

    #[test]
    fn empty_choice_takes_the_first_supported_device() {
        assert_eq!(pick(&found(), IDS, ""), Ok(1));
    }

    #[test]
    fn serial_number_tells_two_boards_apart() {
        assert_eq!(pick(&found(), IDS, "9588:9899:B2"), Ok(2));
        assert_eq!(pick(&found(), IDS, "9588:9899"), Ok(1));
        assert!(pick(&found(), IDS, "9588:9899:C3").unwrap_err().contains("nicht gefunden"));
    }

    #[test]
    fn devices_the_driver_does_not_name_are_never_opened() {
        assert!(pick(&found(), IDS, "1a86:7523").unwrap_err().contains("nicht unterstützt"));
        assert!(pick(&found()[..1], IDS, "").unwrap_err().contains("Kein passendes"));
    }

    #[test]
    fn bad_choice_is_refused() {
        assert!(pick(&found(), IDS, "galvo").is_err());
        assert!(pick(&found(), IDS, "9588").is_err());
    }

    #[test]
    fn stored_id_keeps_the_serial_number() {
        assert_eq!(device_id(0x9588, 0x9899, Some("A1")), "9588:9899:A1");
        assert_eq!(device_id(0x9588, 0x9899, Some(" ")), "9588:9899");
        assert_eq!(device_id(0x9588, 0x9899, None), "9588:9899");
    }
}
