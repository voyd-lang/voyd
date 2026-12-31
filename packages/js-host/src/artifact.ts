import { ABI_SECTION } from "@voyd-lang/lib/abi.js";
import { sameBytes } from "@voyd-lang/lib/bytes.js";
import type { Artifact } from "./contract.js";

export function readArtifact(module: WebAssembly.Module): Artifact {
  return read(module);
}

/** Share compiled instructions and their validated, frozen metadata.
 * Each SDK result still gets a new JS object. Hosts that cannot clone
 * a module can compile the bytes again. */
export function cloneModule(module: WebAssembly.Module) {
  let copy: WebAssembly.Module;
  try {
    copy = structuredClone(module);
  } catch {
    return;
  }
  const artifact = artifacts.get(module);
  if (artifact) artifacts.set(copy, artifact);
  return copy;
}

/** Local edits can change the code without changing a single byte of the
 * ABI. Compare only inside one compiler session. Do not keep old compiled
 * code, its custom sections or a decoded object graph alive between edits. */
export function createArtifactReader() {
  const session: ReaderSession = {};
  return (module: WebAssembly.Module) => {
    const artifact = read(module, session);
    session.previous = new WeakRef(module);
    return artifact;
  };
}

type Part = { text: string; value: unknown };
type ReaderSession = {
  previous?: WeakRef<WebAssembly.Module>;
  parts?: WeakRef<Part[]>;
};

// A module can run many times. Only its immutable metadata is reusable.
const artifacts = new WeakMap<WebAssembly.Module, Artifact>();

function read(module: WebAssembly.Module, session?: ReaderSession): Artifact {
  const cached = artifacts.get(module);
  if (cached) return cached;
  const section = metadata(module);
  const previous = session?.previous?.deref();
  const last = previous && artifacts.get(previous);
  const artifact =
    previous &&
    last &&
    sameBytes(new Uint8Array(section), new Uint8Array(metadata(previous)))
      ? last
      : decodeArtifact(section, previous ? session : undefined);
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

function decodeArtifact(
  section: ArrayBuffer,
  session?: ReaderSession,
): Artifact {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(section);
    if (text.length >= 4 * blockSize) {
      const shared = repeatedTargets(text);
      if (session || shared) {
        const artifact = readParts(text, session, shared);
        if (artifact) return artifact;
      }
    }
    const data: unknown = JSON.parse(text);
    if (!hasHeader(data)) throw new TypeError("Invalid Voyd artifact header");
    return freeze(data);
  } catch (cause) {
    const error = new WebAssembly.LinkError(
      `Malformed ${ABI_SECTION} metadata`,
    );
    error.cause = cause;
    throw error;
  }
}

// Moving one span changes a large module's metadata. In the compiler's
// usual field order each value can be decoded independently. The delimiters
// are only hints. Every fragment must be a complete JSON value, or match
// one already parsed and frozen. Other layouts use the ordinary decoder.
const fields = [
  "instrument",
  "strings",
  "sites",
  "types",
  "functions",
  "exports",
  "requirements",
  "tests",
] as const satisfies readonly (keyof Artifact)[];
const blockSize = 16 * 1024;

const dispatch = '{"op":"dispatch",';
const targetKey = ',"targets":';

// Scanning even an ordinary module can cost more than a small map.
// Only look for repeats in multi-megabyte sections. This is a hint.
// Every reused value below must match exactly.
function repeatedTargets(text: string) {
  if (text.length < 2 * 1024 * 1024) return false;
  const site = text.indexOf(dispatch);
  if (site < 0) return false;
  const start = text.indexOf(targetKey, site);
  if (start < 0) return false;
  const end = text.indexOf("}}", start);
  return (
    end - start >= 2048 && text.includes(text.slice(start, end + 1), end + 1)
  );
}

function readParts(
  text: string,
  session: ReaderSession | undefined,
  shared: boolean,
): Artifact | undefined {
  if (!text.startsWith("{") || !text.endsWith("}")) return;
  const previous = session?.parts?.deref();
  const parts: Part[] = [];
  const parse = (source: string): unknown => {
    const old = previous?.[parts.length];
    const value = old?.text === source ? old.value : freeze(JSON.parse(source));
    // Keep slices of only the latest text, even for a hit.
    if (session) parts.push({ text: source, value });
    return value;
  };
  const data: Record<string, unknown> = {};
  let offset = 1;
  try {
    for (const [index, key] of fields.entries()) {
      const label = `"${key}":`;
      if (!text.startsWith(label, offset)) return;
      offset += label.length;
      // Sites can themselves contain a "types" array.
      const end =
        index === fields.length - 1
          ? text.length - 1
          : key === "sites"
            ? text.indexOf('],"types":{', offset) + 1
            : text.indexOf(`,"${fields[index + 1]}":`, offset);
      if (end <= offset) return;
      const source = text.slice(offset, end);
      if (key === "sites") data[key] = readSites(source, parse, shared);
      else if (session && key === "functions")
        data[key] = readFunctions(source, parse);
      else data[key] = parse(source);
      offset = end + 1;
    }
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
  if (!hasHeader(data)) return;
  if (session) session.parts = new WeakRef(parts);
  return Object.freeze(data);
}

// An edit can shift just one function's span in a large signature table.
// As with sites, split only at a comma between complete JSON members.
// Parsing each group also checks that a nested key didn't fool the split.
function readFunctions(source: string, parse: (text: string) => unknown) {
  if (
    source.length < 2 * blockSize ||
    !source.startsWith('{"$fn.') ||
    !source.endsWith("}")
  )
    return parse(source);

  const functions = {};
  let start = 1;
  while (start < source.length - 1) {
    const next = source.indexOf('},"$fn.', start + blockSize);
    const end = next < 0 ? source.length - 1 : next + 1;
    const group = parse("{" + source.slice(start, end) + "}");
    // JSON.parse defines an own property for this key. Object.assign
    // would invoke the inherited setter, so use the ordinary decoder.
    if (!record(group) || Object.hasOwn(group, "__proto__"))
      return parse(source);
    Object.assign(functions, group);
    start = end + 1;
  }
  return Object.freeze(functions);
}

function readSites(
  source: string,
  parse: (text: string) => unknown,
  shared: boolean,
) {
  if (
    source.length <= blockSize ||
    !source.startsWith("[") ||
    !source.endsWith("]")
  )
    return parse(source);
  const sites: unknown[] = [];
  const targets = shared ? new Map<string, unknown>() : undefined;
  let start = 1;
  while (start < source.length - 1) {
    const next = source.indexOf(
      '},{"op":',
      targets ? start : start + blockSize,
    );
    const end = next < 0 ? source.length - 1 : next + 1;
    const part = source.slice(start, end);
    if (targets) sites.push(readSite(part, parse, targets));
    else {
      const block = parse("[" + part + "]");
      if (!Array.isArray(block)) return;
      for (const site of block) sites.push(site);
    }
    start = end + 1;
  }
  return Object.freeze(sites);
}

// The compiler emits targets last. Validate the enclosing site and
// its map as complete JSON values before joining them. A misleading
// delimiter inside a nested value falls back to ordinary JSON parsing.
function readSite(
  text: string,
  parse: (text: string) => unknown,
  targets: Map<string, unknown>,
) {
  if (!text.startsWith(dispatch) || !text.endsWith("}}")) return parse(text);
  const cut = text.lastIndexOf(targetKey);
  if (cut < 0) return parse(text);
  const site = parse(text.slice(0, cut) + "}");
  if (!record(site)) return;
  const map = text.slice(cut + targetKey.length, -1);
  if (!targets.has(map)) targets.set(map, parse(map));
  return Object.freeze({ ...site, targets: targets.get(map) });
}

function freeze<T>(data: T): T {
  if (!data || typeof data !== "object") return data;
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
