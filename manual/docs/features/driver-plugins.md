---
sidebar_position: 19
title: Driver plugins
description: Connect a laser controller that KizamuBeam does not support out of the box, with a driver plugin from an extension.
---

# Driver plugins

KizamuBeam talks to FluidNC, GRBL, grblHAL, Marlin, Smoothieware, xTool over USB and Ruida controllers by itself (see [Machine compatibility](../reference/machine-compatibility.md)). A **driver plugin** adds another controller without a new version of the app. It comes as an [extension](../extensions/index.md) (`.kzp` file), either from the catalogue or from the person who wrote it.

The driver only translates: it turns KizamuBeam's commands and jobs into the bytes the controller understands, and the controller's replies back into status and position. Everything that keeps you and the machine safe stays in KizamuBeam itself: the connection, **Stop**, the work-area check and the laser lock.

## Setting up a device with a driver

1. Install the extension that contains the driver: **File → Extensions …**, then **Install** in the catalogue, or **Install …** with a `.kzp` file.
2. Open **Laser → Device → Device Settings …** (or create a new device first).
3. Set **Firmware** to **Driver plugin**.
4. Pick the driver under **Driver**. The list shows every installed driver with the name of its extension. Choosing a driver fills in its usual **Baud rate** and **Network port**.
5. Choose the connection: a serial port (USB), **USB (direct, driver plugin)** for controllers without a serial port (see below) or **Network** with the controller's address. Over the network the driver decides whether TCP or UDP is used.
6. If the driver has settings of its own (for example the corner where the machine origin is), they appear below the port. They are stored with this device.
7. Check the work area, then connect in the Laser window.

For a controller on the network you can skip these steps when its driver brings a detection query: **Find lasers on the network** (see [Connecting a laser](../getting-started/connect-laser.md)) also asks with installed drivers and with drivers from the catalogue, and creates the device with the driver, address and port filled in. A driver that isn't installed yet is installed first, after the usual confirmation.

The note at the bottom of the driver section tells you where the driver comes from and whether the laser may fire.

If the device says that the driver is not installed or is switched off, install or switch on its extension again under **File → Extensions …**. The device keeps its settings in the meantime.

## USB devices without a serial port

Some controllers, for example the boards in many galvo markers, don't show up as a serial port. A driver for them talks to the USB device directly. For such a driver, **Connection** offers **USB (direct, driver plugin)**, and the Laser window lists the connected devices the driver supports by name.

- **USB device** in the device settings stays empty to use the first connected device the driver supports. With several identical devices, pick one with **Search …**: it is stored with its serial number.
- **Windows:** the device needs the WinUSB driver. Install it once with [Zadig](https://zadig.akeo.ie/) (choose the device, then *WinUSB*). While the manufacturer's driver is installed for it (for example the one from EZCAD), KizamuBeam can't open the device, and after switching to WinUSB the manufacturer's software can't either, until you put its driver back.
- **Linux:** normal users often may not open USB devices. Add a udev rule with the device's vendor and product id (shown in the device settings), for example `/etc/udev/rules.d/70-kizamubeam.rules` with `SUBSYSTEM=="usb", ATTR{idVendor}=="9588", ATTR{idProduct}=="9899", MODE="0666"`, then run `sudo udevadm control --reload` and plug the device in again.
- **macOS** needs no setup. Close any other program that uses the device.
- Direct USB is available in the desktop app only, not in KizamuBeam Mobile.

## The laser lock

A driver from the signed catalogue can fire the laser right away; the device dialog says **From the signed catalog: the laser is unlocked**. Exception: drivers marked **experimental** have not been tested on a real machine yet. They start with the laser off like a driver from a file, even from the catalogue.

Any other driver, for example one installed from a file, starts **with the laser off**. You can connect, read the status, jog, move, home and frame (frames always run with the laser off), but every job with laser power is refused. That way you can check that the driver moves the head to the right places before it can burn anything.

When you trust the driver:

1. Tick **Unlock laser** in the device settings.
2. Read the warning and confirm it.

The unlock applies to this one device. It is reset when you choose a different driver, and it is never taken from a device preset or an extension, so a downloaded file cannot unlock a laser for you.

## What works with a driver

What a driver can do depends on the controller and on the driver. KizamuBeam only offers what the driver says it supports:

- **Connect** and **status** with position (the head on the workspace), **jog**, **move to a position**, **home**, **pause** and **resume**.
- **Frame** and **Contour Frame**, run corner by corner with the laser off. Some drivers let the controller trace the frame itself, for example with a galvo's red pointer or a LaserPecker's preview.
- **Start** a job. KizamuBeam checks the job against the work area first, then hands it to the driver and watches the status until the controller is done. A few controllers report no status at all (for example NewlyDraw boards): then the job counts as done after the time the driver estimates for it. **Stop** works all the same.
- **Save job as a file**: if the driver can encode jobs, the **Save** button in the Laser window shows the controller's file type instead of “G-Code”, and writes a file you can copy to the controller's USB stick or load in its own software.

Not available with drivers:

- **Test fire**: there is no fire command for drivers.
- **Macros**, custom G-code in the laser workflow and G-code typed in the console: the controller doesn't speak G-code. KizamuBeam skips them with a note.
- **Start From → User Origin** currently behaves like **Current Position**: the head is not moved to the user origin before the job.

The driver runs inside KizamuBeam's machine connection, so it also works when you control the laser [through another computer](remote-control.md); install it on the computer the laser is connected to.

## Stop

**Stop** never goes through the driver. KizamuBeam sends a fixed byte sequence that the driver declared in advance straight to the controller. That works even when the driver hangs, crashed or took too long. If a driver reports an error during a job, or the controller stops answering, KizamuBeam sends the stop sequence and ends the job.

Stop is sent once. As with every laser, keep the machine's emergency stop within reach.

## Before the first job

A driver written by someone else has usually been tested on their machine only. Before you unlock the laser:

1. Connect and check that the status and the head position in KizamuBeam match the machine.
2. Jog in all four directions and check the directions.
3. Run **Frame** on a small design in each corner of the work area and check that the head stays inside the bed.
4. If the driver can save job files, save a small job and, if possible, open it in the controller's own software.

Then unlock the laser and run a small test at low power, with the lid closed, eye protection and the exhaust on, and stay at the machine.

You can also try a driver without a laser: the [Virtual Machine](virtual-machine.md) emulates some controllers, for example Ruida.

## Troubleshooting

| Problem | What to do |
|---|---|
| **Driver plugin** offers no driver | No driver is installed, or its extension is switched off. Check **File → Extensions …**. |
| **USB: no matching device found** | The device is off, not plugged in, or it isn't one the driver supports. On Windows also check that it uses the WinUSB driver (see above). |
| A USB device can't be opened | Windows: install WinUSB with Zadig. Linux: add the udev rule. All systems: close the manufacturer's software. |
| The connection is refused right away | Wrong port, baud rate or address, or another program holds the port. Close the manufacturer's software and check the values the driver suggested. |
| Connected, but no position is shown | The driver doesn't read the status, or the controller doesn't answer. Without status, KizamuBeam cannot tell when a job ends. Ask the driver's author. |
| A job is refused because the laser is locked | The driver isn't from the signed catalogue. Unlock the laser in the device settings (see above). |
| A job is refused because it is outside the work area | Move the design onto the bed, or check the work area and the driver's origin setting. |
| A driver error in the console | The driver failed or took too long. Note what you did and report it to the driver's author together with the console text. |
| The job stops because the controller sent no acknowledgement | The controller didn't confirm the data in time: check the cable or network and try again. |

Problems with a driver belong to the driver's author first; the extension's details in **File → Extensions …** show where it comes from.

## Writing a driver

Drivers are written in JavaScript/TypeScript or Rust (WebAssembly). The [driver plugin guide](https://github.com/KizamuBeam/kizamubeam-plugins/blob/main/docs/driver-development.md) explains how to write, test and publish one, and the [developer notes](https://github.com/KizamuBeam/kizamubeam/blob/main/docs/driver-plugins.md) describe the exact contract.
