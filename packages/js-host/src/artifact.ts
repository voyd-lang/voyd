import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import type { Artifact } from "./contract.js";

export function readArtifact(module: WebAssembly.Module): Artifact {
  return read(module);
}

/** Local edits can change the code without changing a single byte of the
 * ABI. Compare only inside one compiler session. Do not keep old compiled
 * code, its custom sections or a decoded object graph alive between edits. */
export function createArtifactReader() {
  let previous: WeakRef<WebAssembly.Module> | undefined;
  return (module: WebAssembly.Module) => {
    const artifact = read(module, previous?.deref());
    previous = new WeakRef(module);
    return artifact;
  };
}

// A module can run many times. Only its immutable metadata is reusable.
const artifacts = new WeakMap<WebAssembly.Module, Artifact>();

function read(
  module: WebAssembly.Module,
  previous?: WebAssembly.Module,
): Artifact {
  const cached = artifacts.get(module);
  if (cached) return cached;
  const section = metadata(module);
  const last = previous && artifacts.get(previous);
  const artifact =
    previous && last && identical(section, metadata(previous))
      ? last
      : decodeArtifact(section);
  artifacts.set(module, artifact);
  return artifact;
}

function metadata(module: WebAssembly.Module): ArrayBuffer {
  const sections = WebAssembly.Module.customSections(module, ABI_SECTION);
  if (sections.length !== 1)
    throw new WebAssembly.LinkError(
      `Expected one ${ABI_SECTION} metadata section`,
    );
  return sections[0];
}

function identical(left: ArrayBuffer, right: ArrayBuffer) {
  if (left.byteLength !== right.byteLength) return false;
  // Large programs can have megabytes of metadata. Compare complete
  // words first, then the remaining zero to three bytes.
  const words = left.byteLength >>> 2;
  const a = new Uint32Array(left, 0, words);
  const b = new Uint32Array(right, 0, words);
  for (let i = 0; i < words; i++) if (a[i] !== b[i]) return false;
  const tail = new Uint8Array(left, words * 4);
  const other = new Uint8Array(right, words * 4);
  for (let i = 0; i < tail.length; i++) if (tail[i] !== other[i]) return false;
  return true;
}

function decodeArtifact(section: ArrayBuffer): Artifact {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(section);
    const data: unknown = JSON.parse(text);
    if (!hasHeader(data)) throw new TypeError("Invalid Voyd artifact header");
    // A reviver visits every number and string in the source map. JSON
    // cannot contain cycles, so a stack of just the containers suffices.
    const pending: object[] = [data];
    while (pending.length) {
      const item = pending.pop()!;
      for (const child of Array.isArray(item) ? item : Object.values(item)) {
        if (typeof child === "object" && child !== null) pending.push(child);
      }
      // Traverse ordinary arrays before switching to frozen elements.
      Object.freeze(item);
    }
    return data;
  } catch (cause) {
    const error = new WebAssembly.LinkError(
      `Malformed ${ABI_SECTION} metadata`,
    );
    error.cause = cause;
    throw error;
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function hasHeader(data: unknown): data is Artifact {
  if (!record(data)) return false;
  const { strings, sites, types, functions, exports, tests, instrument } = data;
  return (
    Array.isArray(strings) &&
    strings[0] === "" &&
    strings.every((token) => typeof token === "string") &&
    Array.isArray(sites) &&
    sites.every(
      (site) =>
        record(site) && typeof site.op === "string" && site.op.length > 0,
    ) &&
    record(types) &&
    record(functions) &&
    record(exports) &&
    Array.isArray(tests) &&
    typeof instrument === "boolean"
  );
}
