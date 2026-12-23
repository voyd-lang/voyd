# Engineering decisions

- Keep the six design inputs together under `voyd-rewrite/`. They are the original specification and acceptance assets. Use the base revision for the old implementation and all historical tests.
- Use a single typed lowering boundary and Binaryen WasmGC. Use WebAssembly Promise Integration (JSPI) to suspend real Wasm activations without replay. Require a JSPI-capable engine for suspended work. Keep ordinary numeric calls and control flow in Wasm.
- Resolve the two provisional policies conservatively. No public linear memory by default. Treat both zero signs as one dictionary key and all NaNs as one key, using the same policy in hashes and key comparison.
