import type { ValueExports } from "@voyd-lang/lib/wasm-exports.js";
import { byteTransfer } from "./byte-transfer.generated.js";

// JS can't index a WasmGC array directly. For larger values, copy one page
// per call through an import-free module. The scratch page never escapes
// these synchronous functions, even when multiple Voyd instances share it.
type Transfer = {
  memory: WebAssembly.Memory;
  read(array: unknown, start: number, length: number): void;
  write(array: unknown, start: number, length: number): void;
};

function createTransfer() {
  const module = new WebAssembly.Module(byteTransfer);
  const api = new WebAssembly.Instance(module).exports as unknown as Transfer;
  return { api, page: new Uint8Array(api.memory.buffer) };
}

let transfer: ReturnType<typeof createTransfer> | undefined;

export function readBytes(w: ValueExports, value: unknown) {
  const bytes = new Uint8Array(w.$byteLen(value));
  if (bytes.length < 64 || !w.$byteSnapshot) {
    for (let i = 0; i < bytes.length; i++) bytes[i] = w.$byte(value, i);
    return bytes;
  }
  const { api, page } = (transfer ??= createTransfer());
  // Older modules return a whole snapshot. With range copies we only
  // need one page of temporary WasmGC storage, even for large binaries.
  const copy = bytes.length > page.length ? w.$byteCopy : undefined;
  const array = copy ? w.$bytes(page.length) : w.$byteSnapshot(value);
  for (let i = 0; i < bytes.length; i += page.length) {
    const n = Math.min(bytes.length - i, page.length);
    if (copy) copy(value, array, i, n);
    api.read(array, copy ? 0 : i, n);
    bytes.set(n === page.length ? page : page.subarray(0, n), i);
  }
  return bytes;
}

export function writeBytes(w: ValueExports, bytes: Uint8Array) {
  const array = w.$bytes(bytes.length);
  if (bytes.length < 64 || !w.$byteSnapshot) {
    for (let i = 0; i < bytes.length; i++) w.$storeByte(array, i, bytes[i]);
    return array;
  }
  const { api, page } = (transfer ??= createTransfer());
  for (let i = 0; i < bytes.length; i += page.length) {
    const n = Math.min(bytes.length - i, page.length);
    page.set(n === bytes.length ? bytes : bytes.subarray(i, i + n));
    api.write(array, i, n);
  }
  return array;
}
