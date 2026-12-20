//! Runs a driver plugin in wasmi (issue #616): a WebAssembly module with the plugin ABI version 1, or a
//! JavaScript driver inside the bundled QuickJS module (`quickjs-driver.wasm`, built by `driver-js/build.sh`).
//!
//! Both are called the same way as the plugins in the editor (src/plugins/engine.ts): a function name and
//! JSON in, an envelope `{"ok": result}` or `{"error": "code"}` out. A driver can't reach files, the network
//! or the port: its only imports are refused (WebAssembly) or answered by stubs here (the six WASI functions
//! QuickJS links against). Every call runs with a fuel budget, so a driver that loops forever ends with
//! `DriverError::Timeout` instead of blocking the machine thread, and memory is capped by a store limiter.

use serde_json::Value;
use std::fmt;
use wasmi::{Caller, Config, Engine, Instance, Linker, Memory, Module, Store, StoreLimits, StoreLimitsBuilder, TrapCode, TypedFunc};

/// QuickJS for JavaScript drivers: quickjs-ng with `driver-js/shim.c`, wasm32-wasip1 reactor
static QUICKJS: &[u8] = include_bytes!("quickjs-driver.wasm");

/// Plugin ABI version this host speaks (same as `PLUGIN_API` in src/plugins/contract.ts)
pub const PLUGIN_API: i32 = 1;

/// Bounds for one driver instance
#[derive(Clone, Debug)]
pub struct Limits {
    /// Size of the driver code (JavaScript source or WebAssembly module)
    pub code_bytes: usize,
    /// Linear memory of the instance (QuickJS also has its own, smaller heap limit)
    pub memory_bytes: usize,
    /// Largest answer of one call
    pub output_bytes: usize,
    /// Fuel for loading the driver
    pub load_fuel: u64,
    /// Fuel of a call: this much plus `fuel_per_byte` for every byte of input
    pub call_fuel: u64,
    pub fuel_per_byte: u64,
    /// No call gets more than this
    pub max_fuel: u64,
}

impl Default for Limits {
    fn default() -> Self {
        // wasmi spends roughly 3·10⁹ fuel per second here; QuickJS parsing JSON needs about 5·10⁴ per byte
        Limits {
            code_bytes: 8 * 1024 * 1024,
            memory_bytes: 256 * 1024 * 1024,
            output_bytes: 64 * 1024 * 1024,
            load_fuel: 5_000_000_000,
            // A job's setup (header, layer table, packets) costs a few hundred million in a JavaScript driver
            call_fuel: 2_000_000_000,
            fuel_per_byte: 200_000,
            max_fuel: 600_000_000_000,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum DriverError {
    /// The code is not a valid module, lacks an export, or the script failed to load
    BadCode(String),
    /// The module imports something other than nothing (drivers get no host functions in API 1)
    Imports(String),
    /// Newer plugin ABI than this host
    NewerApi,
    /// Out of fuel: the call took too long
    Timeout,
    /// Out of memory
    Memory,
    /// A trap or a QuickJS exception
    Crash(String),
    /// Answer not an envelope, too large or out of bounds
    BadOutput(String),
    /// The driver answered with `{"error": code}`
    Plugin(String),
}

impl fmt::Display for DriverError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            DriverError::BadCode(d) => write!(f, "plugin-bad-code: {d}"),
            DriverError::Imports(d) => write!(f, "plugin-imports: {d}"),
            DriverError::NewerApi => write!(f, "plugin-newer-api"),
            DriverError::Timeout => write!(f, "plugin-timeout"),
            DriverError::Memory => write!(f, "plugin-memory"),
            DriverError::Crash(d) => write!(f, "plugin-crash: {d}"),
            DriverError::BadOutput(d) => write!(f, "plugin-bad-output: {d}"),
            DriverError::Plugin(code) => write!(f, "{code}"),
        }
    }
}

impl std::error::Error for DriverError {}

/// Language of a driver
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Runtime {
    Js,
    Wasm,
}

struct HostState {
    limits: StoreLimits,
    /// xorshift state for the random_get stub (QuickJS seeds Math.random from it)
    rng: u64,
}

pub struct DriverRuntime {
    store: Store<HostState>,
    memory: Memory,
    alloc: TypedFunc<i32, i32>,
    call: TypedFunc<(i32, i32, i32, i32), i64>,
    limits: Limits,
}

fn is_name(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 41 && b[0].is_ascii_alphabetic() && b.iter().all(|c| c.is_ascii_alphanumeric())
}

fn map_trap(e: wasmi::Error) -> DriverError {
    match e.as_trap_code() {
        Some(TrapCode::OutOfFuel) => DriverError::Timeout,
        Some(TrapCode::GrowthOperationLimited) => DriverError::Memory,
        _ => DriverError::Crash(e.to_string()),
    }
}

fn seed() -> u64 {
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    (t ^ 0x9E37_79B9_7F4A_7C15) | 1
}

/// The WASI functions QuickJS links against. No file descriptor exists: writes are swallowed (QuickJS only
/// writes to stderr on fatal errors), everything else reports EBADF. The clock is real, so Date works.
fn link_wasi(linker: &mut Linker<HostState>) -> Result<(), wasmi::Error> {
    const W: &str = "wasi_snapshot_preview1";
    const EBADF: i32 = 8;
    fn mem(c: &Caller<'_, HostState>) -> Option<Memory> {
        c.get_export("memory").and_then(|e| e.into_memory())
    }
    linker.func_wrap(W, "clock_time_get", |mut c: Caller<'_, HostState>, _id: i32, _precision: i64, out: i32| -> i32 {
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
        match mem(&c) {
            Some(m) if m.write(&mut c, out as u32 as usize, &t.to_le_bytes()).is_ok() => 0,
            _ => 21, // EFAULT
        }
    })?;
    linker.func_wrap(W, "random_get", |mut c: Caller<'_, HostState>, ptr: i32, len: i32| -> i32 {
        let mut bytes = vec![0u8; len.max(0) as usize];
        let mut x = c.data().rng;
        for b in bytes.iter_mut() {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            *b = x as u8;
        }
        c.data_mut().rng = x;
        match mem(&c) {
            Some(m) if m.write(&mut c, ptr as u32 as usize, &bytes).is_ok() => 0,
            _ => 21,
        }
    })?;
    linker.func_wrap(W, "fd_write", |mut c: Caller<'_, HostState>, _fd: i32, iovs: i32, n: i32, out: i32| -> i32 {
        let Some(m) = mem(&c) else { return 21 };
        let mut total: u32 = 0;
        let mut iov = [0u8; 8];
        for k in 0..n.max(0) {
            if m.read(&c, (iovs as u32 as usize) + (k as usize) * 8, &mut iov).is_err() {
                return 21;
            }
            total = total.wrapping_add(u32::from_le_bytes([iov[4], iov[5], iov[6], iov[7]]));
        }
        if m.write(&mut c, out as u32 as usize, &total.to_le_bytes()).is_err() {
            return 21;
        }
        0
    })?;
    linker.func_wrap(W, "fd_close", |_fd: i32| -> i32 { EBADF })?;
    linker.func_wrap(W, "fd_fdstat_get", |_fd: i32, _out: i32| -> i32 { EBADF })?;
    linker.func_wrap(W, "fd_seek", |_fd: i32, _off: i64, _whence: i32, _out: i32| -> i32 { EBADF })?;
    linker.func_wrap(W, "proc_exit", |_code: i32| -> Result<(), wasmi::Error> { Err(wasmi::Error::new("proc_exit")) })?;
    Ok(())
}

impl DriverRuntime {
    /// Loads a driver: JavaScript source (UTF-8) or a WebAssembly module
    pub fn load(runtime: Runtime, code: &[u8], limits: Limits) -> Result<Self, DriverError> {
        if code.len() > limits.code_bytes {
            return Err(DriverError::BadCode("too large".into()));
        }
        match runtime {
            Runtime::Js => {
                let src = std::str::from_utf8(code).map_err(|_| DriverError::BadCode("source is not UTF-8".into()))?;
                Self::load_js(src, limits)
            }
            Runtime::Wasm => Self::load_wasm(code, limits),
        }
    }

    fn new_store(engine: &Engine, limits: &Limits) -> Store<HostState> {
        let state = HostState {
            limits: StoreLimitsBuilder::new().memory_size(limits.memory_bytes).instances(1).memories(1).tables(4).build(),
            rng: seed(),
        };
        let mut store = Store::new(engine, state);
        store.limiter(|s| &mut s.limits);
        store
    }

    fn engine() -> Engine {
        let mut cfg = Config::default();
        cfg.consume_fuel(true);
        Engine::new(&cfg)
    }

    fn from_instance(mut store: Store<HostState>, inst: Instance, limits: Limits) -> Result<Self, DriverError> {
        let memory = inst.get_memory(&store, "memory").ok_or_else(|| DriverError::BadCode("missing export memory".into()))?;
        let alloc = inst.get_typed_func::<i32, i32>(&store, "kzb_alloc").map_err(|_| DriverError::BadCode("missing export kzb_alloc".into()))?;
        let call = inst
            .get_typed_func::<(i32, i32, i32, i32), i64>(&store, "kzb_call")
            .map_err(|_| DriverError::BadCode("missing export kzb_call".into()))?;
        let api = match inst.get_typed_func::<(), i32>(&store, "kzb_api") {
            Ok(f) => {
                store.set_fuel(limits.load_fuel).map_err(|e| DriverError::Crash(e.to_string()))?;
                f.call(&mut store, ()).map_err(map_trap)?
            }
            Err(_) => 0,
        };
        if api > PLUGIN_API {
            return Err(DriverError::NewerApi);
        }
        if api < 1 {
            return Err(DriverError::BadCode(format!("api {api}")));
        }
        Ok(DriverRuntime { store, memory, alloc, call, limits })
    }

    fn load_wasm(code: &[u8], limits: Limits) -> Result<Self, DriverError> {
        let engine = Self::engine();
        let module = Module::new(&engine, code).map_err(|e| DriverError::BadCode(e.to_string()))?;
        // API 1 gives drivers no host functions at all: a module that wants anything from outside is refused
        let foreign: Vec<String> = module.imports().map(|i| format!("{}.{}", i.module(), i.name())).collect();
        if !foreign.is_empty() {
            return Err(DriverError::Imports(foreign.join(", ")));
        }
        let mut store = Self::new_store(&engine, &limits);
        store.set_fuel(limits.load_fuel).map_err(|e| DriverError::Crash(e.to_string()))?;
        let inst = Linker::<HostState>::new(&engine).instantiate_and_start(&mut store, &module).map_err(map_trap)?;
        Self::from_instance(store, inst, limits)
    }

    fn load_js(src: &str, limits: Limits) -> Result<Self, DriverError> {
        let engine = Self::engine();
        let module = Module::new(&engine, QUICKJS).map_err(|e| DriverError::BadCode(format!("quickjs: {e}")))?;
        let mut linker = Linker::<HostState>::new(&engine);
        link_wasi(&mut linker).map_err(|e| DriverError::BadCode(format!("quickjs: {e}")))?;
        let mut store = Self::new_store(&engine, &limits);
        store.set_fuel(limits.load_fuel).map_err(|e| DriverError::Crash(e.to_string()))?;
        let inst = linker.instantiate_and_start(&mut store, &module).map_err(map_trap)?;
        if let Ok(init) = inst.get_typed_func::<(), ()>(&store, "_initialize") {
            init.call(&mut store, ()).map_err(map_trap)?;
        }
        let load = inst
            .get_typed_func::<(i32, i32), i64>(&store, "kzb_load")
            .map_err(|_| DriverError::BadCode("quickjs: missing kzb_load".into()))?;
        let mut rt = Self::from_instance(store, inst, limits)?;
        rt.store.set_fuel(rt.limits.load_fuel).map_err(|e| DriverError::Crash(e.to_string()))?;
        // QuickJS's JS_Eval reads the source as a C string: it needs a NUL after the last byte, which len leaves out
        let mut z = Vec::with_capacity(src.len() + 1);
        z.extend_from_slice(src.as_bytes());
        z.push(0);
        let (p, n) = rt.put(&z)?;
        let packed = load.call(&mut rt.store, (p, n - 1)).map_err(map_trap)?;
        let out = rt.take(packed)?;
        match unwrap(&out) {
            Ok(_) => Ok(rt),
            Err(DriverError::Plugin(code)) => Err(DriverError::BadCode(code)),
            Err(DriverError::Crash(d)) => Err(DriverError::BadCode(d)),
            Err(e) => Err(e),
        }
    }

    fn put(&mut self, bytes: &[u8]) -> Result<(i32, i32), DriverError> {
        let n = i32::try_from(bytes.len()).map_err(|_| DriverError::BadOutput("input too large".into()))?;
        let p = self.alloc.call(&mut self.store, n).map_err(map_trap)?;
        if p == 0 {
            return Err(DriverError::Memory);
        }
        self.memory.write(&mut self.store, p as u32 as usize, bytes).map_err(|_| DriverError::Crash("alloc out of bounds".into()))?;
        Ok((p, n))
    }

    fn take(&mut self, packed: i64) -> Result<String, DriverError> {
        let packed = packed as u64;
        let ptr = (packed >> 32) as usize;
        let len = (packed & 0xffff_ffff) as usize;
        if len > self.limits.output_bytes {
            return Err(DriverError::BadOutput("too large".into()));
        }
        let mut buf = vec![0u8; len];
        self.memory.read(&self.store, ptr, &mut buf).map_err(|_| DriverError::BadOutput("result out of bounds".into()))?;
        String::from_utf8(buf).map_err(|_| DriverError::BadOutput("not UTF-8".into()))
    }

    /// Fuel a call with this much input gets
    pub fn fuel_for(&self, input_len: usize) -> u64 {
        self.limits.call_fuel.saturating_add(self.limits.fuel_per_byte.saturating_mul(input_len as u64)).min(self.limits.max_fuel)
    }

    /// Calls a driver function with JSON input and returns the raw envelope
    pub fn call_raw(&mut self, func: &str, input: &str) -> Result<String, DriverError> {
        if !is_name(func) {
            return Err(DriverError::Plugin("plugin-no-function".into()));
        }
        let fuel = self.fuel_for(input.len());
        self.store.set_fuel(fuel).map_err(|e| DriverError::Crash(e.to_string()))?;
        let (fp, fl) = self.put(func.as_bytes())?;
        let (ip, il) = self.put(input.as_bytes())?;
        let packed = self.call.call(&mut self.store, (fp, fl, ip, il)).map_err(map_trap)?;
        self.take(packed)
    }

    /// Calls a driver function and unwraps the envelope
    pub fn call(&mut self, func: &str, input: &Value) -> Result<Value, DriverError> {
        let out = self.call_raw(func, &input.to_string())?;
        unwrap(&out)
    }
}

/// Parses an envelope: `{"ok": v}` gives v, `{"error": code}` gives `DriverError::Plugin(code)`
pub fn unwrap(json: &str) -> Result<Value, DriverError> {
    let v: Value = serde_json::from_str(json).map_err(|_| DriverError::BadOutput("not JSON".into()))?;
    let Value::Object(mut map) = v else {
        return Err(DriverError::BadOutput("no envelope".into()));
    };
    if let Some(e) = map.remove("error") {
        let code = match e {
            Value::String(s) => s.chars().take(80).collect(),
            _ => "plugin-error".to_string(),
        };
        return Err(match code.as_str() {
            "plugin-memory" => DriverError::Memory,
            "plugin-crash" => DriverError::Crash("exception".into()),
            _ => DriverError::Plugin(code),
        });
    }
    map.remove("ok").ok_or_else(|| DriverError::BadOutput("no envelope".into()))
}
