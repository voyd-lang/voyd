import type { Answer, FromWorker } from "./protocol.js";
import { unwrap } from "./errors.js";

// A synchronous Wasm import cannot yield to the worker's event loop. Only
// the guest worker waits. The browser main thread and Node owner never block.
// Most DTOs need one exchange. Larger replies request one exact-size buffer.
export function synchronous(
  send: (message: FromWorker) => void,
  key: string,
  args: unknown[],
) {
  if (typeof SharedArrayBuffer !== "function")
    throw new TypeError(
      "Synchronous adapters in workers require SharedArrayBuffer. Enable cross-origin isolation in the browser.",
    );
  const initial = new SharedArrayBuffer(65536);
  send({ type: "sync", key, args, buffer: initial });
  const length = wait(initial);
  const buffer =
    length <= initial.byteLength - 4
      ? initial
      : new SharedArrayBuffer(4 + length);
  if (buffer !== initial) {
    send({ type: "read", buffer });
    if (wait(buffer) !== length)
      throw new Error("Invalid synchronous adapter response");
  }
  // Browser decoders require an unshared view. Copy the completed response
  // once, after the owner's atomic publication.
  const reply = new Uint8Array(buffer, 4, length).slice();
  const text = new TextDecoder().decode(reply);
  return unwrap(decode(JSON.parse(text)) as Answer);
}

function wait(buffer: SharedArrayBuffer) {
  const state = new Int32Array(buffer, 0, 1);
  Atomics.wait(state, 0, 0);
  return Atomics.load(state, 0);
}

export function write(buffer: SharedArrayBuffer, bytes: Uint8Array) {
  if (bytes.length > 0x7fff_ffff)
    throw new RangeError("Oversized synchronous response");
  const state = new Int32Array(buffer, 0, 1);
  const fits = bytes.length <= buffer.byteLength - 4;
  if (fits) new Uint8Array(buffer, 4).set(bytes);
  Atomics.store(state, 0, bytes.length);
  Atomics.notify(state, 0);
  return fits ? undefined : bytes;
}

// Escape strings rather than reserving property names in user records.
// The normal Wasm boundary still validates the decoded DTO against its schema.
export function encode(answer: Answer) {
  const text = JSON.stringify(answer, (_key, value: unknown) => {
    if (value === undefined) return "~u";
    if (typeof value === "string" && value.startsWith("~")) return "~" + value;
    if (typeof value === "bigint") return "~i" + value;
    if (typeof value === "number" && !Number.isFinite(value))
      return "~n" + value;
    if (Object.is(value, -0)) return "~n-0";
    if (value instanceof Uint8Array) {
      const chunks: string[] = [];
      for (let i = 0; i < value.length; i += 16384)
        chunks.push(String.fromCharCode(...value.subarray(i, i + 16384)));
      return "~b" + btoa(chunks.join(""));
    }
    if (typeof value === "function" || typeof value === "symbol")
      throw new TypeError("An adapter must return data");
    return value;
  });
  return new TextEncoder().encode(text);
}

function decode(value: unknown): unknown {
  if (typeof value === "string" && value.startsWith("~")) {
    switch (value[1]) {
      case "~":
        return value.slice(1);
      case "u":
        return undefined;
      case "i":
        return BigInt(value.slice(2));
      case "n":
        return Number(value.slice(2));
      case "b":
        return Uint8Array.from(atob(value.slice(2)), (char) =>
          char.charCodeAt(0),
        );
    }
  }
  if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value))
      Reflect.set(value, key, decode(child));
  return value;
}
