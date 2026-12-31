// Match every byte, including subarrays and incomplete final words.
// Compiler inputs and custom sections can each be several megabytes.
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  if (compare) return compare(a, b) === 0;
  let i = 0;
  if ((a.byteOffset | b.byteOffset) % 4 === 0) {
    const count = a.length >>> 2;
    const left = new Uint32Array(a.buffer, a.byteOffset, count);
    const right = new Uint32Array(b.buffer, b.byteOffset, count);
    for (let j = 0; j < count; j++) if (left[j] !== right[j]) return false;
    i = count * 4;
  }
  for (; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Node's native comparison accepts Uint8Array views directly. Keep the
// word loop for workers and browsers without importing a Node module.
const compare =
  globalThis.process?.getBuiltinModule?.("node:buffer")?.Buffer.compare;
