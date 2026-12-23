/** Portable metadata shared between the Wasm producer and its JS host.
 * No AST nodes or typechecker state cross this boundary. */
export const ABI_SECTION = "voyd.1";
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
};
export type Signature = {
  params: TypeId[];
  result: TypeId;
  effects: string[];
  span: Span;
};
export type Site = {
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
  types: Record<TypeId, TypeInfo>;
  sites: Site[];
  /** All callable Wasm functions. Internal functions take a leading context. */
  functions: Record<string, Signature>;
  exports: Record<string, Signature>;
  tests: { title: string; entryName: string; span: Span }[];
  instrument: boolean;
};
export type Metrics = {
  peakLiveFrames: number;
  fullTableCopies: number;
  allocatedBytes: number;
  copiedEntries: number;
  growthEvents: number;
  peakLiveBytes: number;
};

/** Statically resolved, synchronous library imports receive native operands
 * after context and site. Different Wasm signatures can share one JS import. */
export const NATIVE_PREFIX = "native.";
const suspendingImports = new Set([
  "perform",
  "prompt",
  "resume",
  "invoke",
  "dispatch",
  "with",
  "task_spawn",
  "task_detach",
  "task_await",
  "task_yield",
  "sleep",
  "external",
  "constant",
]);
export const maySuspend = (op: string): boolean =>
  suspendingImports.has(op) || op.startsWith("web_");
