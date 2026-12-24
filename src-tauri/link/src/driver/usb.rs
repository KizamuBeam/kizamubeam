//! USB transport for driver plugins (`transport.kinds` contains `usb`): bulk OUT/IN endpoints of a device
//! without a serial port, such as BJJCZ galvo boards. Desktop only (feature `usb`, crate nusb, no libusb).
//! A driver may also list further bulk endpoints (`endpoints`, addressed by `ep` in steps and programs), vendor
//! control requests the host sends after claiming (`init`, e.g. a CH341's EPP mode) and a length announcement on
//! interrupt endpoints before every write (`announce`, Newly boards).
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
    use crate::driver::manifest::{UsbAnnounce, UsbSpec};
    use crate::driver::streamer::DriverTransport;
    use std::time::{Duration, Instant};
    use nusb::transfer::{Buffer, Bulk, ControlOut, ControlType, In, Interrupt, Out, Recipient};
    use nusb::{Endpoint, Interface, MaybeFuture};

    /// How long one bulk write may take before the connection counts as lost
    const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
    /// How long an init control request may take
    const CONTROL_TIMEOUT: Duration = Duration::from_millis(1500);
    /// Wait for the go-ahead after a length announcement, and pause before announcing again
    const ANNOUNCE_WAIT: Duration = Duration::from_millis(500);
    const ANNOUNCE_RETRY: Duration = Duration::from_millis(100);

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

    /// An IN endpoint with the bytes of a finished read the caller didn't take yet
    struct Reader<T: nusb::transfer::BulkOrInterrupt> {
        ep: Endpoint<T, In>,
        /// Size of one read request, a multiple of the endpoint's packet size
        read_len: usize,
        spare: Vec<u8>,
    }

    impl<T: nusb::transfer::BulkOrInterrupt> Reader<T> {
        fn new(ep: Endpoint<T, In>, want: usize) -> Self {
            let mps = ep.max_packet_size().max(1);
            Reader { read_len: want.max(1).div_ceil(mps) * mps, ep, spare: Vec::new() }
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
                if self.ep.pending() == 0 {
                    let buf = self.ep.allocate(self.read_len);
                    self.ep.submit(buf);
                }
                let Some(c) = self.ep.wait_next_complete(left) else { break };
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

    impl<T: nusb::transfer::BulkOrInterrupt> Drop for Reader<T> {
        fn drop(&mut self) {
            self.ep.cancel_all();
        }
    }

    fn write<T: nusb::transfer::BulkOrInterrupt>(ep: &mut Endpoint<T, Out>, data: &[u8]) -> Result<(), String> {
        let c = ep.transfer_blocking(Buffer::from(data.to_vec()), WRITE_TIMEOUT);
        c.status.map_err(|e| format!("USB: {e}"))?;
        if c.actual_len != data.len() {
            return Err(format!("USB: nur {} von {} Bytes geschrieben", c.actual_len, data.len()));
        }
        Ok(())
    }

    /// Interrupt endpoints of a length announcement (`transport.usb.announce`)
    struct Announce {
        spec: UsbAnnounce,
        out: Endpoint<Interrupt, Out>,
        input: Reader<Interrupt>,
    }

    pub struct UsbTransport {
        out: Endpoint<Bulk, Out>,
        input: Reader<Bulk>,
        /// Further endpoints the driver listed, by address
        outs: Vec<(u8, Endpoint<Bulk, Out>)>,
        ins: Vec<(u8, Reader<Bulk>)>,
        announce: Option<Announce>,
        _iface: Interface,
    }

    impl UsbTransport {
        /// Opens the device chosen by `want` (see the module docs), claims the driver's interface and sends its
        /// init requests
        pub fn open(spec: &UsbSpec, want: &str) -> Result<Self, String> {
            let ids = spec.id_pairs();
            let devs: Vec<_> = nusb::list_devices().wait().map_err(|e| e.to_string())?.collect();
            let found: Vec<_> = devs.iter().map(|d| (d.vendor_id(), d.product_id(), d.serial_number().map(str::to_string))).collect();
            let info = &devs[pick(&found, &ids, want)?];
            let name = device_id(info.vendor_id(), info.product_id(), info.serial_number());
            let dev = info.open().wait().map_err(|e| format!("USB {name}: {}", open_hint(&e)))?;
            let iface = dev.detach_and_claim_interface(spec.interface).wait().map_err(|e| format!("USB {name}: {}", open_hint(&e)))?;
            let ep_err = |a: u8, e: nusb::Error| format!("USB {name}, Endpunkt {a:02x}: {e}");
            let clear = spec.clear_halt;
            macro_rules! open_ep {
                ($kind:ty, $dir:ty, $addr:expr) => {{
                    let a: u8 = $addr;
                    let mut ep = iface.endpoint::<$kind, $dir>(a).map_err(|e| ep_err(a, e))?;
                    if clear {
                        ep.clear_halt().wait().map_err(|e| ep_err(a, e))?;
                    }
                    ep
                }};
            }
            let out = open_ep!(Bulk, Out, spec.out_endpoint());
            let input = Reader::new(open_ep!(Bulk, In, spec.in_endpoint()), spec.read_bytes);
            let (mut outs, mut ins) = (Vec::new(), Vec::new());
            for a in spec.extra_endpoints() {
                if a & 0x80 == 0 {
                    outs.push((a, open_ep!(Bulk, Out, a)));
                } else {
                    ins.push((a, Reader::new(open_ep!(Bulk, In, a), spec.read_bytes)));
                }
            }
            let announce = match &spec.announce {
                Some(a) => Some(Announce { out: open_ep!(Interrupt, Out, a.out_endpoint()), input: Reader::new(open_ep!(Interrupt, In, a.in_endpoint()), 1), spec: a.clone() }),
                None => None,
            };
            for c in &spec.init {
                let req = ControlOut { control_type: ControlType::Vendor, recipient: Recipient::Device, request: c.request_byte(), value: c.value, index: c.index, data: &c.data_bytes() };
                iface.control_out(req, CONTROL_TIMEOUT).wait().map_err(|e| format!("USB {name}, Steueranfrage {:02x}: {e}", c.request_byte()))?;
            }
            Ok(UsbTransport { out, input, outs, ins, announce, _iface: iface })
        }

        /// Announces a write of `len` bytes and waits for the device's go-ahead
        fn announce(&mut self, len: usize) -> Result<(), String> {
            let Some(a) = &mut self.announce else { return Ok(()) };
            let Some(head) = a.spec.length(len) else { return Err(format!("USB: {len} Bytes sind zu viel für eine Ankündigung")) };
            for i in 0..=a.spec.retries {
                if i > 0 {
                    std::thread::sleep(ANNOUNCE_RETRY);
                }
                write(&mut a.out, &head)?;
                if a.input.recv(1, ANNOUNCE_WAIT)?.first() == Some(&a.spec.ok_byte()) {
                    return Ok(());
                }
            }
            Err("USB: das Gerät nimmt die Daten nicht an (keine Freigabe)".into())
        }
    }

    impl DriverTransport for UsbTransport {
        fn send(&mut self, data: &[u8]) -> Result<(), String> {
            self.announce(data.len())?;
            write(&mut self.out, data)
        }

        fn recv(&mut self, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
            self.input.recv(want, wait)
        }

        fn send_on(&mut self, ep: Option<u8>, data: &[u8]) -> Result<(), String> {
            match ep {
                None => self.send(data),
                Some(a) if a == self.out.endpoint_address() => self.send(data),
                Some(a) => match self.outs.iter_mut().find(|(x, _)| *x == a) {
                    Some((_, e)) => write(e, data),
                    None => Err(format!("USB: Endpunkt {a:02x} steht nicht in transport.usb.endpoints")),
                },
            }
        }

        fn recv_on(&mut self, ep: Option<u8>, want: usize, wait: Duration) -> Result<Vec<u8>, String> {
            match ep {
                None => self.recv(want, wait),
                Some(a) if a == self.input.ep.endpoint_address() => self.recv(want, wait),
                Some(a) => match self.ins.iter_mut().find(|(x, _)| *x == a) {
                    Some((_, r)) => r.recv(want, wait),
                    None => Err(format!("USB: Endpunkt {a:02x} steht nicht in transport.usb.endpoints")),
                },
            }
        }
    }

    impl Drop for UsbTransport {
        fn drop(&mut self) {
            self.out.cancel_all();
            for (_, e) in &mut self.outs {
                e.cancel_all();
            }
            if let Some(a) = &mut self.announce {
                a.out.cancel_all();
            }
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
