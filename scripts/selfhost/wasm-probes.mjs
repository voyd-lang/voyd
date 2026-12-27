import assert from "node:assert/strict";
import {
  WasmReader,
  wasmSections,
  u32,
  section,
  concat,
  blob,
} from "@voyd-lang/lib/wasm-sections.js";

// Trusted stage modules only. Add new definitions at the ends of existing
// sections so all original indices stay valid. Marks use byte offsets in
// the original module and must be stack-neutral at their insertion points.
export function probeModule(bytes) {
  const parts = wasmSections(bytes);
  const get = (id) => parts.find((s) => (s.name ?? s.id) === id);
  const read = (id) => new WasmReader(get(id).payload);
  assert(!get(2), "Expected an import-free compiler");

  function append(id, ...items) {
    const r = read(id);
    const n = r.u32();
    get(id).bytes = section(id, [
      u32(n + items.length),
      r.bytes.subarray(r.offset),
      ...items,
    ]);
    return n;
  }

  function encode(marks) {
    const code = get(10);
    const input = new WasmReader(
      bytes,
      code.payload.byteOffset - bytes.byteOffset,
    );
    const count = input.u32();
    const bodies = [u32(count)];
    let next = 0;
    for (let n = 0; n < count; n++) {
      const size = input.u32();
      const end = input.offset + size;
      const pieces = [];
      while (next < marks.length && marks[next].offset < end) {
        const { offset, instructions } = marks[next++];
        assert(offset >= input.offset);
        pieces.push(bytes.subarray(input.offset, offset), instructions);
        input.offset = offset;
      }
      pieces.push(bytes.subarray(input.offset, end));
      bodies.push(blob(concat(pieces)));
      input.offset = end;
    }
    assert.equal(next, marks.length);
    code.bytes = section(10, bodies);
    return concat([bytes.subarray(0, 8), ...parts.map((s) => s.bytes)]);
  }
  const build = (marks) => new WebAssembly.Module(encode(marks));
  return { get, read, append, encode, build };
}

// The public host creates the instance internally. Limit observation to
// the modified module in a dedicated benchmark process.
export function observeInstances(compiler, receive) {
  const Base = WebAssembly.Instance;
  WebAssembly.Instance = class extends Base {
    constructor(mod, imports) {
      super(mod, imports);
      if (mod === compiler) receive(this.exports);
    }
  };
  return () => {
    WebAssembly.Instance = Base;
  };
}
