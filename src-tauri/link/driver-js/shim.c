/*
 * QuickJS for driver plugins (issue #616), built for wasm32-wasip1 as a reactor and run by wasmi inside
 * kizamubeam-link (src/driver/runtime.rs). Exposes the plugin WebAssembly ABI version 1 that
 * src/plugins/engine.ts describes, plus kzb_load for the driver's JavaScript source:
 *
 *   kzb_api() -> i32                              1
 *   kzb_alloc(len) -> ptr                         buffer for the host to write into
 *   kzb_load(src_ptr, src_len) -> i64             evaluates the driver script; packed envelope
 *   kzb_call(fn_ptr, fn_len, in_ptr, in_len) -> i64
 *                                                 calls globalThis.plugin[fn](JSON.parse(input)); packed envelope
 *
 * A packed result is (ptr << 32) | len of a UTF-8 JSON envelope {"ok": result} or {"error": "code"}, valid
 * until the next call. The only imports are six WASI functions, which the host answers itself (no files,
 * no network, no clock the driver could wait on). Time and memory are bounded by the host (wasmi fuel and
 * memory limit) and by QuickJS's own memory limit below.
 */
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "quickjs.h"

#define JS_MEMORY_LIMIT (64 * 1024 * 1024)
#define JS_STACK_LIMIT (1024 * 1024)

static JSRuntime *rt;
static JSContext *ctx;
static char *last;

static uint64_t pack(const char *s, size_t n) {
  free(last);
  last = malloc(n ? n : 1);
  memcpy(last, s, n);
  return ((uint64_t)(uintptr_t)last << 32) | (uint64_t)n;
}

static uint64_t error_text(const char *code) {
  /* code is fixed app text without quotes or backslashes */
  char buf[160];
  size_t n = (size_t)snprintf(buf, sizeof buf, "{\"error\":\"%s\"}", code);
  return pack(buf, n < sizeof buf ? n : sizeof buf - 1);
}

/* Envelope from a pending exception: QuickJS errors are crashes, out of memory is its own code */
static uint64_t exception(void) {
  JSValue e = JS_GetException(ctx);
  const char *msg = JS_ToCString(ctx, e);
  uint64_t r = error_text(msg && strstr(msg, "out of memory") ? "plugin-memory" : "plugin-crash");
  JS_FreeCString(ctx, msg);
  JS_FreeValue(ctx, e);
  return r;
}

static uint64_t string_result(JSValue v) {
  if (JS_IsException(v)) return exception();
  size_t n = 0;
  const char *s = JS_ToCStringLen(ctx, &n, v);
  JS_FreeValue(ctx, v);
  if (!s) return exception();
  uint64_t r = pack(s, n);
  JS_FreeCString(ctx, s);
  return r;
}

/* Fixed app code around the driver: the envelope, like __kzbCall in src/plugins/engine.ts */
static const char WRAPPER[] =
  "globalThis.__kzbCall = (fn, input) => {\n"
  "  const p = globalThis.plugin;\n"
  "  if (!p || typeof p[fn] !== 'function') return JSON.stringify({ error: 'plugin-no-function' });\n"
  "  try { const r = p[fn](JSON.parse(input)); return JSON.stringify({ ok: r === undefined ? null : r }); }\n"
  "  catch (e) { if (typeof InternalError !== 'undefined' && e instanceof InternalError) throw e;\n"
  "    return JSON.stringify({ error: String(e && e.message !== undefined ? e.message : e) }); }\n"
  "};\n";

__attribute__((export_name("kzb_api"))) int kzb_api(void) { return 1; }

__attribute__((export_name("kzb_alloc"))) void *kzb_alloc(size_t len) { return malloc(len ? len : 1); }

__attribute__((export_name("kzb_load"))) uint64_t kzb_load(char *src, size_t len) {
  if (rt) { free(src); return error_text("plugin-loaded"); }
  rt = JS_NewRuntime();
  JS_SetMemoryLimit(rt, JS_MEMORY_LIMIT);
  JS_SetMaxStackSize(rt, JS_STACK_LIMIT);
  ctx = JS_NewContext(rt);
  JSValue v = JS_Eval(ctx, src, len, "driver.js", JS_EVAL_TYPE_GLOBAL);
  free(src);
  if (JS_IsException(v)) return exception();
  JS_FreeValue(ctx, v);
  v = JS_Eval(ctx, WRAPPER, sizeof WRAPPER - 1, "wrapper.js", JS_EVAL_TYPE_GLOBAL);
  if (JS_IsException(v)) return exception();
  JS_FreeValue(ctx, v);
  static const char OK[] = "{\"ok\":null}";
  return pack(OK, sizeof OK - 1);
}

__attribute__((export_name("kzb_call"))) uint64_t kzb_call(char *fn, size_t fn_len, char *in, size_t in_len) {
  if (!ctx) { free(fn); free(in); return error_text("plugin-not-loaded"); }
  JSValue global = JS_GetGlobalObject(ctx);
  JSValue call = JS_GetPropertyStr(ctx, global, "__kzbCall");
  JSValue args[2] = { JS_NewStringLen(ctx, fn, fn_len), JS_NewStringLen(ctx, in, in_len) };
  free(fn);
  free(in);
  JSValue r = JS_Call(ctx, call, global, 2, args);
  JS_FreeValue(ctx, args[0]);
  JS_FreeValue(ctx, args[1]);
  JS_FreeValue(ctx, call);
  JS_FreeValue(ctx, global);
  return string_result(r);
}
