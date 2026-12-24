# Driver plugins (developer notes, issue #616)

A driver plugin adds a controller the app doesn't know, without new Rust code in the app. The app keeps the
port, the stop, the bounds checks and the laser lock; the plugin only translates between the app's commands and
the controller's bytes.

**Status: #616 stages 1–4 done.** User manual: [Driver plugins](../manual/docs/features/driver-plugins.md). Step-by-step guide for driver authors (templates, testing, publishing): [driver-development.md](https://github.com/KizamuBeam/kizamubeam-plugins/blob/main/docs/driver-development.md) in kizamubeam-plugins. This page is the exact contract.

The runtime, the manifest and the machine thread live in
`src-tauri/link/src/driver/`. Installed driver plugins (type `driver` in a `.kzp`, see [plugins.md](plugins.md))
appear in the device dialog under the firmware **Driver plugin**; the app builds the job input, starts jobs, sends
live commands and can save a job as the controller's file. The reference driver
[`plugins/ruida-driver`](../plugins/ruida-driver) speaks Ruida over USB and UDP and writes the same job bytes as
the built-in Ruida output. Types and helpers for TypeScript drivers: `defineDriver`, `hex`, `fromHex` in
`plugins/sdk/ts`.

## In the app

- **Device dialog:** firmware *Driver plugin*, then the driver (all installed `driver` plugins), the baud rate for
  serial and the network port. Choosing a driver fills in the manifest's `transport.baud` and `transport.port`.
  Over the network the app uses TCP when the driver offers `tcp`, otherwise UDP. A driver with the transport `usb`
  adds the connection *USB (direct, driver plugin)* and a *USB device* field (`Device.usbDevice`, see below); the
  Laser window lists the connected devices it supports. Below them come the driver's own
  settings (`driver.settings`, e.g. Ruida's origin and magic byte), stored per device in `driverSettings`.
- **Laser lock:** a driver from the signed catalog may fire. Any other driver runs laser-off (frames, jog, moves,
  status) until the user ticks *Unlock laser* for that device and confirms a warning. The unlock is stored per
  device (`driverLaser`) and never read from a device preset or pack.
- **G-code features** don't apply: macros, custom G-code nodes in the laser workflow and the console's G-code
  lines are skipped with a note, as for Ruida.
- **Save job as file:** with the capability `job`, *Save* runs `encodeJob` in Rust (work area checked) and writes
  the bytes with the manifest's `file.ext` (default `.bin`).
- **Device presets** (`.kzp`, device files) may name a driver by plugin id in `driver`, and its settings in
  `driverSettings`.
- `npm run plugin:check` runs a driver in the editor's engines, once per declared transport: `connect` (and its
  `session`), every declared capability, `decode` of a status without any reply (must not crash), and a two-point
  job for every transport and for `file`, as `data` or `packets`. Warnings for a driver without `status` (the app
  can't see when a job ends) and for a job driver without `file`.

## Where the code runs

Unlike the other plugin types, which run in a Web Worker of the editor (see [plugins.md](plugins.md)), a driver
runs next to the port, inside the machine thread of `kizamubeam-link`. That crate is shared by the desktop app,
KizamuBeam Mobile and the remote-control host, so all of them can use the same driver.

The interpreter is [wasmi](https://github.com/wasmi-labs/wasmi): pure Rust, no JIT (so it also runs on mobile
and headless), with fuel metering.

| Language | How it runs |
| --- | --- |
| WebAssembly (e.g. Rust) | The module is instantiated directly. It must use the plugin ABI version 1 (below) and import **nothing**: drivers get no host functions in API 1. |
| JavaScript | The source runs in QuickJS (quickjs-ng), compiled to WebAssembly and bundled as `src-tauri/link/src/driver/quickjs-driver.wasm`. It only has the language: no `require`, modules, `fetch`, files or timers. |

`quickjs-driver.wasm` is built by `src-tauri/link/driver-js/build.sh` from a pinned quickjs-ng tag, the pinned
WASI SDK and `driver-js/shim.c`. The file is committed, so building the app needs no WASI SDK; CI rebuilds it
and fails when the committed file differs (`build.sh --check`). QuickJS links against five WASI functions
(`clock_time_get`, `fd_write`, `fd_close`, `fd_fdstat_get`, `fd_seek`; `random_get` is answered too, should a later build need it); the host answers them
itself without any file descriptor (`runtime.rs`, `link_wasi`).

### Limits

Every call gets fuel: `callFuel` plus `fuelPerByte` per input byte, at most `maxFuel` (`runtime.rs`, `Limits`).
Out of fuel is `plugin-timeout`. Linear memory is capped at 256 MB, QuickJS's heap at 64 MB, an answer at 64 MB.
Rough cost on a desktop (release build): loading a JavaScript driver 10 ms, a live command under 1 ms. A job costs
a few ms plus about 0.1 ms per move in JavaScript, mostly reading the JSON input (the Ruida driver: 5 000 moves
in 0.5 s). A WebAssembly driver is much faster.

## Calls

Same envelope as every plugin: input is JSON, the answer is `{"ok": result}` or `{"error": "code"}`.
A JavaScript driver sets `globalThis.plugin = { encodeCommand, decode, encodeJob }`; a thrown `Error` becomes
`{"error": message}`. Bytes are lower-case hex strings.

### `encodeCommand(cmd)`

Encodes one live command. Returns `null` when the driver doesn't support it, otherwise
`{ send: "hex", replyBytes?: n, replyMs?: ms }`. The host writes `send`, then (for `status`, or when
`replyBytes` > 0) reads up to `replyBytes` bytes for at most `replyMs` (default 500, max 10000) and passes them
to `decode`.

A command that needs several exchanges (Ruida reads status, X and Y from three memory addresses) answers
`{ steps: [{ send, replyBytes?, replyMs? }, …] }` (1 … 16 steps; `connect` and `jobEnd` up to 8192, for boards that
take a whole correction table at connect): the host writes and reads them in turn and calls `decode` once with
every reply.

The answer to `connect` may carry `session: { stop?: "hex", ack?: "hex" | null, nak?: "hex" | null }`: stop and
acknowledgement bytes for this connection, for protocols where they depend on the device settings or the
transport (Ruida: scrambled with the magic byte; a checksum and an acknowledgement only over UDP). The host keeps
them for the whole connection and uses them without calling the driver again; `session` in any other answer is an
error.

`jog`, `move`, `home`, `pause`, `resume` and `jobEnd` may also answer with a `program` (see `encodeJob`), for
controllers that take even a single move only as a packet they confirm through their status (K40). The host runs it
to its end and answers `ok`, or the program's error; no reply is decoded. `connect` and `status` keep to `send`/`steps`.

| `cmd` | Fields | Capability |
| --- | --- | --- |
| `connect` | `device`: `{ name, bedW, bedH, baud, laser, transport, settings }`; `transport` is `serial`, `tcp`, `udp` or `usb` (`file` when encoding a job for saving), `settings` the values of `driver.settings` | always asked once on connect; `null` = no handshake |
| `status` | | `status` |
| `jog` | `dx`, `dy` (mm, relative), `feed` (mm/min) | `jog` |
| `move` | `x`, `y` (mm, absolute, work area: front left = 0,0), `feed` | `move` |
| `home` | | `home` |
| `pause`, `resume` | | `pause` |
| `frame` | `path`: the frame's corners `[[x, y], …]` (mm, absolute, checked against the work area), `feed` (mm/min), `device` | `frame`; `null` = one `move` per corner |
| `jobEnd` | `ok`: whether the job (or driver-encoded frame) went through; also asked after a stop or error, after the stop sequence | asked when the driver has `job` or `frame`; `null` = nothing to do |

`frame` is for controllers that trace a frame themselves, for example a galvo's red-light preview or a LaserPecker's
preview box. Its answer may be `send`/`steps` or a `program` (see `encodeJob`); then the host waits for Idle as after
a job. `jobEnd` turns off what the job switched on (a fiber's master oscillator, the pointer); its replies are read
and dropped.

There is no `stop` and no `fire` command: stop is the manifest's `stopSequence` (or the session's), test fire
isn't offered. The driver may keep state between calls (the Ruida driver keeps the settings from `connect`).

### `decode({ cmd, rx, rxs })`

Reads a reply to command `cmd`: `rx` all bytes read (hex), `rxs` the bytes of each step. Returns `null` or any of
`{ state: "Idle" | "Run" | "Hold" | "Alarm" | "Home", pos: [x, y], message: "text", ok: bool }`.
A reply to `status` should carry `state`. A few without one in a row (a lost packet) are tolerated; 20 in a row end
a running job with the stop sequence, because the host can no longer tell whether it is still running.
State and position become the GRBL-style status line the app already shows; `message` goes to the console;
`ok: false` to `connect` refuses the connection.

### `encodeJob(job)`

Encodes a whole laser job. Input (built by `driverJobInput` in `src/gcode.ts`):

```json
{ "api": 1,
  "name": "file name",
  "moves": { "x": [], "y": [], "s": [], "f": [], "layer": [], "z": [], "dwell": [], "dwellS": [] },
  "layers": [{ "index": 0, "name": "C00", "color": "#000000", "speed": 1200, "power": 0.5, "minPower": 0.1, "passes": 1, "air": true }],
  "bed": { "w": 400, "h": 300 },
  "start": { "x": 0, "y": 0 },
  "startFrom": "absolute",
  "returnHome": true,
  "device": {} }
```

One entry per move, as in the app's `Moves`: `x`, `y` in mm (work area, front left = 0,0, rotary already applied),
`s` power 0 … 1, `f` feed mm/min (0 = rapid), `layer` the index into `layers`, `z` the focus offset in mm, `dwell`
a pause in s before the move with power `dwellS`. The numbers are not rounded: they are the ones the built-in
encoders use. Passes are already in the moves; `layers` lists the settings of the layers used, for controllers
that store them per layer (power 0 … 1, speed mm/min, the layer's colour in the app). `start` is where the head
was when the job was planned, the reference for the device settings `startFrom` (`absolute`, `user`, `current`)
and `returnHome`. With `user` the built-in Ruida output first moves the head to the user origin; the driver host
doesn't (yet), so a driver should treat `user` like `current`. `device` as for `connect`, added by the host.

Returns `{ data: "hex" }`, which the host writes in chunks of `framing.chunkBytes`, or
`{ packets: ["hex", …] }`, each written whole (one UDP datagram, e.g. with its own checksum). With an
acknowledgement byte (manifest or session) each chunk or packet waits for it. Then the host polls status until
the controller is idle again. The host checks `x`, `y` and `s` itself (work area, laser lock) before the driver
sees the job.

#### Job programs

Controllers that take a job only through a conversation (announce the file and wait for the go-ahead, write a block
once the board has room, wait for "file received") answer `{ program: [op, …] }` instead (`program.rs`). The host runs
the operations in order, without calling the driver again:

| Operation | Does |
| --- | --- |
| `{ send: "hex" }` | write |
| `{ read: n, ms?: 500 }` | read up to `n` bytes (a command's reply) and drop them |
| `{ expect: "hex", ms, reject?: ["hex", …], error?: "text" }` | read until the bytes arrive; fail on a `reject` sequence or after `ms` |
| `{ poll: { send, replyBytes, replyMs? }, at, mask?: 255, value, not?, fail?, live?, everyMs?: 10, ms, error? }` | write and read until `reply[at] & mask == value` (`not`: until it differs); fail after `ms`, or at once when `reply[at]` is one of the `fail` codes |
| `{ poll: { … }, state: "Idle", not?, live?, everyMs?, ms, error? }` | the same, until the driver's `decode` of the reply (as a `status` reply) reports this state; safer than a byte position when replies can arrive in pieces |
| `{ packet: "hex", poll: { … }, at, ready: [n, …], resend?: [n, …], fail?: [n, …], retries?: 3, everyMs?: 5, ms, error? }` | a packet the controller confirms through its status (a K40's CH341 board): ask until `reply[at]` is a `ready` or `resend` code, write the packet, ask again; a `resend` code (bad checksum) writes it again up to `retries` times, a `fail` code ends the job. A `resend` code before the write is a late refusal of the previous packet, which is written again first |
| `{ delayMs: n }` | wait (at most 60 s) |

Over USB, `send`, `read`, `expect`, `packet` and a poll's request may name another endpoint with `ep: "06"` (listed
in `transport.usb.endpoints`), a poll's reply with `replyEp: "88"`. Steps of live commands take `ep`, `replyEp` and
`delayMs` (a pause after the step, at most 2 s; e.g. a chip that needs time per command).

A `live` poll is for waiting on one part of a job before the next is uploaded (a controller that runs one file at a
time): each reply is also decoded as a `status` reply and shown, pause and resume reach the driver while it waits,
`Alarm` ends the job, and `ms` may be up to 86400000 (24 h). Other waits are at most 600000 ms, a program at most 1000000 operations and 64 MiB written. Stop and Close are checked
before every operation and every 50 ms inside a wait; pause and other commands wait until the program is through
(they would land in the middle of the upload). A failed `expect` or `poll` ends the job like a driver error: stop
sequence, `jobEnd`, the `error` text (or a default) in the app. Progress follows the `send` and `packet` operations.
Saving a job as a file (`transport: "file"`) still wants `data`.

A controller that reports no status (no capability `status`) can't say when a job is done. The answer of
`encodeJob` may carry `estimatedMs`, how long the job runs after it was written; the host waits that long (paused
time doesn't count, at most 24 h). Without it the job counts as done once written.

## Manifest: `driver` section

```json
"driver": {
  "api": 1,
  "transport": { "kinds": ["serial", "tcp", "udp"], "baud": 19200, "port": 50200, "localPort": 40200 },
  "framing": { "chunkBytes": 1024, "ack": "cc", "nak": "cf", "ackTimeoutMs": 4000, "retries": 3 },
  "pollMs": 250,
  "stopSequence": "d801",
  "capabilities": ["status", "jog", "move", "home", "pause", "job", "upload"],
  "file": { "ext": "out", "label": "AutoLaser" },
  "settings": [{ "key": "origin", "type": "enum", "options": ["top-right", "bottom-left"], "def": "top-right" }]
}
```

A driver plugin has no `params`, host functions or `network`.

- `transport.usb` (required with the kind `usb`, refused without it): `{ "ids": [{ "vid": "9588", "pid": "9899" }],
  "interface": 0, "out": "02", "in": "88", "readBytes": 512 }`. `ids` are the devices the driver supports (1 … 16,
  4 hex digits each); the app lists and opens only these. `interface` is claimed (0 … 31, default 0; on Linux a
  kernel driver bound to it is detached). `out` and `in` are the bulk endpoint addresses (hex, OUT 01 … 0f,
  IN 81 … 8f). Every `send`, chunk and packet is one bulk OUT transfer (5 s timeout). Replies are read in bulk IN
  transfers of `readBytes`, rounded up to the endpoint's packet size (1 … 65536, default 512); one read stays
  submitted between commands, so a late reply isn't lost, and bytes beyond `replyBytes` are kept for the next read.
  The device is chosen by `Device.usbDevice`: `vvvv:pppp` or `vvvv:pppp:serial`, empty = the first connected device
  the driver supports. Rust: `driver/usb.rs` with [nusb](https://github.com/kevinmehall/nusb) (pure Rust, no
  libusb), behind the crate feature `usb` (on by default, off in KizamuBeam Mobile). The window lists devices with
  the command `usb_devices`. Windows needs the WinUSB driver on the device (Zadig), Linux a udev rule; see the manual.
  Optional:
  - `endpoints: ["06", "84"]`: further bulk endpoints (up to 8) that steps and program operations may name with
    `ep` / `replyEp`, for boards with a command pipe and a data pipe (BSL/SeaCAD galvo).
  - `init: [{ "request": "b1", "value": 258, "index": 0, "data": "" }]`: vendor OUT control requests
    (`bmRequestType` 0x40, up to 8, data at most 64 bytes) the host sends after claiming the interface, on every
    connect, e.g. a CH341 switched to EPP mode (K40 M2/M3 Nano, Moshiboard). The plugin can't send control
    requests itself.
  - `clearHalt: true`: clear a halt on every endpoint after claiming, so nothing is inherited from the program that
    had the device before.
  - `announce: { "out": "01", "in": "81", "bytes": 2, "ok": "01", "retries": 10 }`: before every write on `out`
    (commands, chunks, packets and the stop sequence) the host writes its length (`bytes` 1, 2 or 4, big-endian) on
    the interrupt endpoint `announce.out` and reads one byte from `announce.in`; `ok` lets the write go, anything
    else announces again after 100 ms, up to `retries` times (Newly boards).
  Every endpoint may be named only once.
- `transport.localPort`: UDP port to receive replies on, for controllers that answer a fixed port rather than the
  sender (Ruida: 40200). When another program holds it, the host takes any port.
- `framing.ack`: when set, every chunk must be answered with this byte; `nak` sends the chunk again (up to
  `retries`); other bytes are skipped, and no acknowledgement within `ackTimeoutMs` ends the job with the stop
  sequence.
- `pollMs`: status poll interval, 50 … 10000 ms (default 250).
- `startGraceMs`: 100 … 60000 ms (default 1500). A job counts as finished when the controller reports Idle after
  it was busy, or when it never became busy within this time. Raise it for a controller that is slow to start
  after the upload; otherwise the app reports the job as done (and lets the user jog) while it is about to run.
- `stopSequence`: 1 … 256 bytes. Required.
- `file`: extension (1 … 8 letters or digits) and label for *Save job as file*. Optional.
- `settings`: up to 20 device settings, written like plugin parameters (`number`, `int`, `length`, `enum`, `bool`;
  labels from `texts`). The device dialog shows them; the driver gets the values in `device.settings`.
- `experimental`: `true` for a driver not yet tested on real hardware. The laser then stays locked until the
  per-device unlock even when the driver comes from the signed catalog, and the device dialog says why.
- `discover`: an optional detection probe for *Find lasers on the network* (see below).
- Unknown fields are refused, so a typo doesn't silently change behaviour.

### `discover`: found by the network search

```json
"discover": { "transport": "udp", "send": "0261d4890df7", "expect": ["c6", "d4090df7"], "waitMs": 600 }
```

The network search sends `send` to every address it scans and lists each address whose reply matches. It never
runs plugin code: the probe is data, checked by the host (`Discover` in `driver/manifest.rs`, `parseDriverDiscover`
in `src/plugins/manifest.ts`, same rules).

- `transport`: `udp` or `tcp`, and one of `transport.kinds`.
- `port`: the controller's port; defaults to `transport.port`. `localPort` (UDP only) defaults to
  `transport.localPort`: all addresses are asked from one socket on that port, as the built-in Ruida search does.
  When another program holds it, the search takes any port and warns that the driver's controllers may be missed.
- `send`: hex, at most 64 bytes. UDP needs at least one byte; with TCP it may be empty, to wait for a greeting.
- `expect`: up to 8 hex prefixes (1 … 32 bytes) the reply may start with; `expectText`: up to 8 texts
  (1 … 64 printable ASCII characters) it may contain, any case. At least one of them is required.
- `waitMs`: 50 … 2000 ms (default 400), how long to wait for replies: for UDP after the last address was asked,
  for TCP per address.
- Ask only. The probe must not change anything on the controller: no settings, no motion, no laser. The catalogue
  review checks this.

The search also asks the catalogue for driver plugins with a probe that aren't installed (the catalogue copies
`discover` into each entry's `drivers`); a controller found that way is offered with *Install driver …*. A hit
becomes a device with firmware `plugin`, the driver and `tcpPort` = the probe port. Up to 32 drivers take part in
one search. `discover` came after the first driver release: an older app refuses the field, so a driver that uses
it needs `minApp` of the release that added it. The reference Ruida driver (`plugins/ruida-driver`) has an example;
the Rust test `reference_ruida_driver_asks_for_the_card_id` checks its bytes.

## Safety

The host does all of this itself, before or without asking the driver (`streamer.rs`):

- **Stop** writes the stop sequence (manifest, or the session from `connect`) straight to the port, once, then
  reads and drops what still arrives for 60 ms (replies meant for the stop or the job). It works when the driver
  hangs, crashed or ran out of fuel. `jobEnd` comes after it, never instead of it.
- **Work area:** every point of a job and every `move` target is checked against the bed before the driver sees it.
- **Laser lock:** a device whose driver isn't from the signed catalog starts with the laser locked until the
  per-device unlock (see above). While locked, any job with power > 0 is refused.
- Live lines that would switch the laser on (`M3`, `M4`, `S` > 0) are refused; frames run laser-off, one corner at a
  time, each waited for, or as the driver's `frame` command after the same work-area check.
- A driver error during a job (encoding, or three failed status polls in a row) sends the stop sequence and ends
  the job.

## Tests

`cd src-tauri && cargo test -p kizamubeam-link driver` (in CI). USB is covered by the manifest rules and the device
choice (`driver::usb::tests`); the bulk transfers themselves need hardware. The tests use a made-up byte protocol with a
JavaScript driver and WebAssembly drivers written as WAT, against a scripted controller (`driver/tests.rs`).
The editor side (manifest, `plugin:check`, job input, presets) is `scripts/plugin-driver-test.ts`, part of
`npm run test:plugins`; it also builds the Ruida reference driver and checks that its job bytes equal the built-in
Ruida output for four device setups, as a file, over USB and over UDP (packets with checksums), and its live
commands, session and status replies.

Against the virtual machine (kizamubeam-vm in Ruida mode, not in CI): start the VM headless, then

```sh
node scripts/plugin-pack.mjs --build plugins/ruida-driver
cd src-tauri
KZB_VM_RUIDA=127.0.0.1:50200 KZB_RUIDA_DRIVER=../plugins/ruida-driver/dist/driver.js \
  cargo test -p kizamubeam-link driver::streamer::tests::ruida_driver_against_the_vm -- --ignored --nocapture
```

It connects over UDP, reads status, moves, frames corner by corner and runs a small job.

## Stages

1. Runtime, manifest, machine thread, tests.
2. Device dialog (installed drivers as firmware profiles), laser lock and unlock, job input from the app,
   save job as file, `.kzp` delivery; catalog-signed drivers fire without the unlock.
3. Ruida as a reference driver plugin, tested against kizamubeam-vm with byte-identical jobs; contract
   additions it needed (steps, session, packets, settings, localPort); `plugin:check` rules; SDK templates (TS and
   Rust) in kizamubeam-plugins.
4. Manual page (`manual/docs/features/driver-plugins.md`, en/de/it) and the driver guide in kizamubeam-plugins.
5. Transport `usb` (bulk endpoints, desktop only) for controllers without a serial port, e.g. BJJCZ galvo boards.
6. Job programs (`expect`, `poll`, `read`, `delayMs`), capability `frame`, `jobEnd`, up to 8192 steps at connect: what
   the LaserPecker 2 and BJJCZ galvo drivers in kizamubeam-plugins need.
7. USB `endpoints`, `init`, `clearHalt` and `announce`, `ep`/`replyEp`/`delayMs` in steps and programs, the
   `packet` operation, `fail` codes in a `poll`, programs as answers to live commands and `estimatedMs`: what the
   K40 M2/M3 Nano, Moshiboard, NewlyDraw and BSL/SeaCAD drivers in kizamubeam-plugins need (ported from EtchRay).
   `plugin:check` homes before jog, move and the sample job, for boards that count the position from home.

Drivers for further controllers come from their authors as plugins, not as stages of #616 (for example TopWisdom,
see #642).

Known limits: the stop sequence is sent once; USB only in the desktop app and not yet tested on hardware; `startFrom: "user"` gets no move to the user origin; no test fire.
