---
sidebar_position: 4
title: Connecting a laser
description: Connect a GRBL, grblHAL, FluidNC, Marlin, Smoothieware or Ruida laser over USB or network with the setup wizard.
---

# Connecting a laser

KizamuBeam works with lasers whose controller runs **FluidNC, GRBL, grblHAL, Marlin, Smoothieware or Ruida DSP**. That covers most diode lasers and Ruida CO₂ lasers. See [Machine compatibility](../reference/machine-compatibility.md) for details.

## The Laser Setup wizard

The easiest way is the setup wizard: **Laser → Laser Setup …**, or the button in the Laser window. On the very first start of the app it opens by itself. It guides you in five steps from the first connection to a first, safe test job.

```mermaid
flowchart LR
  A[1. Connect] --> B[2. Detect]
  B --> C[3. Check]
  C --> D[4. Move]
  D --> E[5. Test job]
```

1. **Connect**: pick a device template for your laser or a generic one for your controller, then choose USB or network and connect. KizamuBeam never homes the machine when connecting.
2. **Detect**: KizamuBeam asks the controller for its firmware and version and reads its settings, such as the work area, the power scale and the laser mode.
3. **Check**: problems are listed in plain language, for example a different work area, laser mode switched off or homing without limit switches. Settings in KizamuBeam can be applied with one click. Changes on the controller are only suggested, together with the command to undo them, and are sent only after you confirm.
4. **Move**: the head moves along X and Y with the laser off, and you say where it went. A reversed axis gets a suggested fix.
5. **Test job**: a small square with a circle at low power, with preview and frame. It starts only after you have confirmed that material and focus, frame, eye protection and exhaust are in order.

## USB

Connect the laser with a USB cable, choose **USB** in the wizard or in the Laser window and pick the port. The baud rate is set in the device settings (115200 for most controllers).

- **Windows**: some controllers need a USB driver (often CH340 or CP210x) from the laser’s manufacturer.
- **Linux**: your user needs access to serial ports, see [Installation](installation.md#linux).

## Wi-Fi / Network

Controllers with Wi-Fi or Ethernet, such as FluidNC or Ruida DSP, are reached over the network:

- **Telnet** on port 23,
- **WebSocket** on port 81 (FluidNC; port 80 is tried if 81 does not answer), or
- **UDP** on port 50200 (Ruida DSP; keypad port 50207). The controller answers on port 40200 of your computer, so close other laser software such as LightBurn or RDWorks before connecting.

Enter the address of the controller, for example `192.168.1.50` or `fluidnc.local`, or let KizamuBeam find it with **Search …** next to the address field.

### Find lasers on the network

**Laser → Device → Devices … → Find lasers on the network …** (also **Search the network …** in step 1 of the Laser Setup wizard, and **Search …** next to the address in Device Settings) looks for controllers on your local network:

- **GRBL, grblHAL and FluidNC over Telnet** (port 23 by default; you can enter more ports, such as `23, 8080-8082`),
- the **FluidNC web interface** (port 80, also under `fluidnc.local`),
- **Ruida** controllers over UDP port 50200,
- controllers of **driver plugins** that bring a detection query: the installed ones and those in the extension catalogue.

By default the whole network of your computer is searched, using its real netmask (up to 1,022 addresses; in a larger network only your own /24 at first). Choose **IP range** to search other addresses (up to 4,096). Only controllers that really answer are listed, with their firmware, version and, where the controller reports it, the work area (GRBL `$130`/`$131`, Ruida bed size). The search only asks for status and version: it never moves the head or turns the laser on, and a controller that is running a job is only asked for its status.

Click **Add as device** to create a device with controller, address, ports and work area filled in, or **Edit** / **Select** for an address you have already set up. A controller found by a driver plugin that isn’t installed yet shows **Install driver …**: it installs the extension from the catalogue after the usual confirmation and then creates the device with the driver. In Device Settings, **Take over** puts the address, ports and controller into the device you are editing.

:::note
macOS asks for access to the local network the first time. Ruida controllers answer on port 40200 of your computer; if another laser program or an open Ruida connection holds that port, the dialog says so and Ruida controllers may be missing.
:::

:::tip Unstable Wi-Fi
With FluidNC, a job can be uploaded to the controller’s SD card or flash and run from there (**Laser → FluidNC**). With Ruida, **Save to controller …** stores a named `.rd` job in the controller’s internal memory. A network dropout then no longer stops the job.
:::

## Several devices

Each laser is stored as a device with its own work area, connection and settings. Switch between them at the top of the Laser window or under **Laser → Device → Devices …**. Device templates exist for many common lasers (for example Swiitol, Ortur, Atomstack, Sculpfun, xTool, Creality Falcon, Two Trees, Longer, Comgrow, Snapmaker, OMTech and Ruida); the workspace always shows the bed of the selected device.

If your laser maker offers a LightBurn device file (`.lbdev`, or a `.lbzip` bundle), import it under **Laser → Device → Devices … → Import device file …**. KizamuBeam takes the name, work area, controller, connection, start and end G-code and macros from it; check the settings before the first job.

## Without a laser

The **KizamuBeam Virtual Machine** is a separate program that behaves like a FluidNC, GRBL or Ruida controller and shows the job in 3D, burning into virtual material. Download it from the [releases page](https://github.com/KizamuBeam/kizamubeam-vm/releases) and connect with the device template “KizamuBeam Virtual Machine”.
