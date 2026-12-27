/** Portable metadata shared between the Wasm producer and its JS host.
 * No AST nodes or typechecker state cross this boundary. */
export const ABI_SECTION = "voyd.2";
export type Span = { file: string; start: number; end: number };
export type TypeId = string;
export type FieldInfo = {
  name: string;
  type: TypeId;
  optional?: boolean;
  doc?: string;
  private?: boolean;
};
export type TypeInfo = {
  /** Shape-only metadata can retain the source order of one declaration
   * while sharing a canonical runtime type with equivalent declarations. */
  canonical?: TypeId;
  kind:
    | "primitive"
    | "object"
    | "record"
    | "tuple"
    | "union"
    | "trait"
    | "fn"
    | "builtin";
  name: string;
  doc?: string;
  args?: TypeId[];
  fields?: FieldInfo[];
  variants?: TypeId[];
  custom?: { representation: TypeId; read: string; write: string };
  equality?: string;
  hash?: string;
};
export type Operation = {
  /** Canonical key for this specialized operation. */
  id: string;
  effect: string;
  label: string;
  mode: "tail" | "resume";
  params: TypeId[];
  result: TypeId;
  mutable?: boolean;
  external?: string;
  /** Complete, sorted set of capability IDs for an external declaration. */
  effects?: string[];
  /** Concrete host operations for a portable implementation of this external. */
  ports?: Operation[];
};
/** Optional accelerator for a closed callback with at most one argument.
 * Paths use public field names, independently of object storage or DTO order.
 * The first Wasm argument is the closure's existing vector of captures.
 * A boolean occupies one i32 lane, with values restricted to zero or one. */
export type ScalarSlot = {
  path: readonly string[];
  type: "i32" | "bool" | "f32" | "f64";
};
/** One array of fixed-width rows. Each field path starts at the element. */
export type ArraySlot = {
  path: readonly string[];
  fields: readonly ScalarSlot[];
};
/** An optimized closure whose body is known to run in one host turn.
 * Some signatures additionally admit a flat, multi-value Wasm entry. */
export type CallbackEntry = {
  version: 1;
  captures: number;
  scalar?: string;
};
/** A prepared request starts with native inputs but still returns an
 * ordinary outcome. Project only the final value, after all resumptions. */
export type RequestEntry = {
  version: 1;
  captures: number;
  start: string;
  project: string;
  /** Each writer initializes one element of a fresh $vec from native lanes. */
  writers?: string[];
};
export type Signature = {
  /** A quoted public name can collide with an ABI export. */
  wasmName?: string;
  /** Suspending calls return a boxed answer or a one-shot request. */
  suspending?: boolean;
  /** The normal closure ABI remains available on every optimized module. */
  callback?: CallbackEntry;
  /** Independent of the closed callback certificate. Requires a fresh scope. */
  request?: RequestEntry;
  params: TypeId[];
  result: TypeId;
  effects: string[];
  span: Span;
};
export type Site = {
  /** For a request, identifies the capability or platform service. */
  op: string;
  span: Span;
  type: TypeId;
  inputs: TypeId[];
  /** Intrinsic-specific literals only. */
  name?: string;
  names?: string[];
  types?: TypeId[];
  targets?: Record<string, string>;
  operation?: Operation;
};
export type Artifact = {
  /** Strings addressed by instance-local numeric tokens. Slot zero is empty. */
  strings: readonly string[];
  types: Record<TypeId, TypeInfo>;
  sites: Site[];
  /** Signatures indexed by the module-local function ids in the token table. */
  functions: Record<string, Signature>;
  exports: Record<string, Signature>;
  /** Advisory, entry-specific host requests. Absent in older voyd.2 artifacts.
   * Runtime authorization always checks the actual request. */
  requirements?: Record<string, EntryRequirements>;
  tests: { title: string; entryName: string; span: Span }[];
  instrument: boolean;
};
export type EntryRequirements = {
  /** HTTP callbacks run with a separate per-request policy. */
  request?: RequestRequirements;
  capabilities: string[];
  operations: string[];
  externals: string[];
  services: string[];
};
export type RequestRequirements = {
  capabilities: string[];
  operations: string[];
  externals: string[];
  services: string[];
};
export type Metrics = {
  peakLiveFrames: number;
  fullTableCopies: number;
  allocatedBytes: number;
  copiedEntries: number;
  growthEvents: number;
  peakLiveBytes: number;
};

/** All references inside the runtime use eqref. A null reference is void.
 * Type-specific payloads are private to their owning module. */
export const Kind = {
  Void: 0,
  Scalar: 1,
  Record: 2,
  Tuple: 3,
  Array: 4,
  Deque: 5,
  Table: 6,
  Text: 7,
  Closure: 8,
  Trait: 9,
  Place: 10,
  Ref: 11,
  Opaque: 12,
  Cursor: 13,
  Hasher: 14,
  Continuation: 15,
  Escape: 16,
} as const;

/** Stable discriminants used by any embedder driving the outcome ABI. */
export const OutcomeStatus = { Done: 0, Request: 1, Consumed: 2 } as const;
export const TaskStatus = { Ok: 0, Error: 1, Cancelled: 2 } as const;
