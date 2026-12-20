# Driver plugins (developer notes, issue #616)

A driver plugin adds a controller the app doesn't know, without new Rust code in the app. The app keeps the
port, the stop, the bounds checks and the laser lock; the plugin only translates between the app's commands and
the controller's bytes.

**Status: stage 1 of #616.** The runtime, the manifest and the machine thread exist in `src-tauri/link/src/driver/`
with tests. The device dialog, packs and the catalog don't offer driver plugins yet (stage 2), so nothing in the
app can start one so far.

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
Rough cost on a desktop: loading a JavaScript driver 10 ms, a live command 2 ms, encoding a 20 000-point job
in JavaScript under 0.1 s.

## Calls

Same envelope as every plugin: input is JSON, the answer is `{"ok": result}` or `{"error": "code"}`.
A JavaScript driver sets `globalThis.plugin = { encodeCommand, decode, encodeJob }`; a thrown `Error` becomes
`{"error": message}`. Bytes are lower-case hex strings.

### `encodeCommand(cmd)`

Encodes one live command. Returns `null` when the driver doesn't support it, otherwise
`{ send: "hex", replyBytes?: n, replyMs?: ms }`. The host writes `send`, then (for `status`, or when
`replyBytes` > 0) reads up to `replyBytes` bytes for at most `replyMs` (default 500, max 10000) and passes them
to `decode`.

| `cmd` | Fields | Capability |
| --- | --- | --- |
| `connect` | `device` (device settings) | always asked once on connect; `null` = no handshake |
| `status` | | `status` |
| `jog` | `dx`, `dy` (mm, relative), `feed` (mm/min) | `jog` |
| `move` | `x`, `y` (mm, absolute, work area: front left = 0,0), `feed` | `move` |
| `home` | | `home` |
| `pause`, `resume` | | `pause` |

There is no `stop` and no `fire` command: stop is the manifest's `stopSequence`, test fire isn't offered.

### `decode({ cmd, rx })`

Reads a reply (`rx`, hex) to command `cmd`. Returns any of
`{ state: "Idle" | "Run" | "Hold" | "Alarm" | "Home", pos: [x, y], message: "text", ok: bool }`.
State and position become the GRBL-style status line the app already shows; `message` goes to the console;
`ok: false` to `connect` refuses the connection.

### `encodeJob(job)`

Encodes a whole laser job. Input:

```json
{ "api": 1,
  "moves": { "x": [], "y": [], "s": [], "f": [], "layer": [] },
  "layers": [],
  "device": {} }
```

`x`, `y` in mm (work area, front left = 0,0), `s` power 0 … 1, `f` feed mm/min (0 = rapid), one entry per move as
in the app's `Moves` (`src/gcode.ts`). Returns `{ data: "hex" }`. The host writes it in chunks (see `framing`)
and then polls status until the controller is idle again. The exact `moves` and `layers` fields the app sends
are fixed in stage 2, together with the code that builds them; the host only relies on `x`, `y` and `s`.

## Manifest: `driver` section

```json
"driver": {
  "api": 1,
  "transport": { "kinds": ["serial", "tcp", "udp"], "baud": 19200, "port": 50200 },
  "framing": { "chunkBytes": 1024, "ack": "cc", "nak": "cf", "ackTimeoutMs": 4000, "retries": 3 },
  "pollMs": 250,
  "stopSequence": "d801",
  "capabilities": ["status", "jog", "move", "home", "pause", "job", "upload"]
}
```

- `framing.ack`: when set, every chunk must be answered with this byte; `nak` sends the chunk again (up to
  `retries`), anything else or silence ends the job with the stop sequence.
- `stopSequence`: 1 … 256 bytes. Required.
- Unknown fields are refused, so a typo doesn't silently change behaviour.

## Safety

The host does all of this itself, before or without asking the driver (`streamer.rs`):

- **Stop** writes `stopSequence` straight to the port. It works when the driver hangs, crashed or ran out of fuel.
- **Work area:** every point of a job and every `move` target is checked against the bed before the driver sees it.
- **Laser lock:** a device whose driver isn't from the signed catalog starts with the laser locked (stage 2 adds
  the per-device unlock after a warning). While locked, any job with power > 0 is refused.
- Live lines that would switch the laser on (`M3`, `M4`, `S` > 0) are refused; frames run laser-off, one corner at a
  time, each waited for.
- A driver error during a job (encoding, or three failed status polls in a row) sends the stop sequence and ends
  the job.

## Tests

`cd src-tauri && cargo test -p kizamubeam-link driver` (in CI). The tests use a made-up byte protocol with a
JavaScript driver and WebAssembly drivers written as WAT, against a scripted controller (`driver/tests.rs`).

## Stages

1. Runtime, manifest, machine thread, tests (this).
2. Device dialog (installed drivers as firmware profiles), laser lock and unlock, job input from the app,
   save job as file, `.kzp` delivery, catalog badge.
3. Ruida as a reference driver plugin, tested against kizamubeam-vm with byte-identical jobs; SDK templates
   (TS and Rust) in kizamubeam-plugins, `plugin:check` rules.
4. Manual and developer guide.
