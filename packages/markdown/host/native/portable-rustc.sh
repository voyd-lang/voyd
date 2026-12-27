#!/bin/sh
# Cargo's crate disambiguators include host dependencies (build scripts and
# procedural macros). Rust uses them for symbol names and function ordering.
# Only the Wasm graph needs stable IDs. Leave host builds and Cargo's artifact
# filenames alone so Cargo can still locate the right compiler inputs.
case " $* " in
  *" --target wasm32-unknown-unknown "*)
    for arg do
      shift
      case "$arg" in
        metadata=*) arg="metadata=$CARGO_PKG_NAME@$CARGO_PKG_VERSION" ;;
      esac
      set -- "$@" "$arg"
    done
    ;;
esac
exec "$@"
