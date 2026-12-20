#!/usr/bin/env bash
# Builds src/driver/quickjs-driver.wasm: QuickJS (quickjs-ng) with shim.c for wasm32-wasip1, run by wasmi in
# kizamubeam-link for JavaScript driver plugins (issue #616). The .wasm is committed so that building the app
# needs no WASI SDK; CI rebuilds it with this script and fails when the result differs.
#
#   ./build.sh            build into ../src/driver/quickjs-driver.wasm
#   ./build.sh --check    build into a temporary file and compare
set -euo pipefail

QUICKJS_TAG=v0.18.0
WASI_SDK_MAJOR=27
WASI_SDK_VERSION=27.0

here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../src/driver/quickjs-driver.wasm"
work="${KZB_DRIVER_JS_WORK:-$here/.work}"
mkdir -p "$work"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) host=x86_64-linux ;;
  Linux-aarch64) host=arm64-linux ;;
  Darwin-arm64) host=arm64-macos ;;
  Darwin-x86_64) host=x86_64-macos ;;
  *) echo "unsupported build host $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac

sdk="$work/wasi-sdk-$WASI_SDK_VERSION-$host"
if [ ! -x "$sdk/bin/clang" ]; then
  curl -fsSL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-$WASI_SDK_MAJOR/wasi-sdk-$WASI_SDK_VERSION-$host.tar.gz" | tar xz -C "$work"
fi
src="$work/quickjs-$QUICKJS_TAG"
if [ ! -f "$src/quickjs.c" ]; then
  rm -rf "$src"
  git -c advice.detachedHead=false clone -q --depth 1 --branch "$QUICKJS_TAG" https://github.com/quickjs-ng/quickjs.git "$src"
fi

target="$out"
if [ "${1:-}" = "--check" ]; then target="$work/check.wasm"; fi

# Paths in the binary would differ between machines: map them to fixed names
"$sdk/bin/clang" --target=wasm32-wasip1 -Oz -mexec-model=reactor \
  -ffile-prefix-map="$src"=quickjs -ffile-prefix-map="$here"=shim -fno-ident \
  -D_WASI_EMULATED_SIGNAL -lwasi-emulated-signal \
  -I"$src" "$src/quickjs.c" "$src/libregexp.c" "$src/libunicode.c" "$src/dtoa.c" "$here/shim.c" \
  -Wl,--strip-all -o "$target"

if [ "${1:-}" = "--check" ]; then
  if cmp -s "$target" "$out"; then echo "quickjs-driver.wasm is up to date"; else
    echo "quickjs-driver.wasm differs from a fresh build: run src-tauri/link/driver-js/build.sh and commit" >&2; exit 1
  fi
else
  echo "wrote $out ($(wc -c < "$out") bytes)"
fi
