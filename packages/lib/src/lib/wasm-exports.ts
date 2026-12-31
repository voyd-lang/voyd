/** The embedding API is independent of activation storage. Each signature
 * lists its parameters followed by its result. Both GC references and
 * external references are opaque to callers. */
export const outcomeExports = {
  $status: ["eqref", "i32"],
  $site: ["eqref", "i32"],
  $args: ["eqref", "eqref"],
  $pending: ["eqref", "i32"],
  $resume: ["eqref", "eqref", "eqref"],
  $cancel: ["eqref", "void"],
  $fork: ["eqref", "eqref"],
  $taskResult: ["i32", "i32", "eqref", "eqref"],
} as const;

export const callbackExports = {
  $apply: ["i32", "eqref", "eqref"],
  $sync: ["i32", "eqref", "eqref"],
} as const;

/** Record projections for synchronous external calls. These operate on
 * concrete data without invoking a user-defined trait or exposing layout. */
export const adapterExports = {
  $recordField: ["eqref", "i32", "eqref"],
  $unit: ["i32", "eqref"],
  $record1: ["i32", "i32", "eqref", "eqref"],
} as const;

export const panicExports = {
  $panicSite: ["i32"],
  $panicMessage: ["eqref"],
  $resetPanic: ["void"],
  $kind: ["eqref", "i32"],
  $type: ["eqref", "i32"],
  $byteLen: ["eqref", "i32"],
  $byte: ["eqref", "i32", "i32"],
} as const;

/** Additional boxes used by the Voyd compiler. Both signednesses use
 * the same bit-preserving Wasm unbox operation at each width. */
export const unsignedExports = {
  "$box.u32": ["i32", "eqref"],
  "$box.u64": ["i64", "eqref"],
} as const;

/** Suspendable unwinding is optional. Old modules keep their void cancel
 * and resetPanic accessors. New modules expose these as one group. */
export const cleanupExports = {
  $detach: ["eqref"],
  $unwindPanic: ["eqref", "eqref"],
  $abandon: ["eqref", "eqref"],
  $cleaning: ["eqref", "i32"],
  $cancelAfter: ["eqref", "void"],
} as const;

export const valueExports = {
  "$box.bool": ["i32", "eqref"],
  "$box.i32": ["i32", "eqref"],
  "$box.i64": ["i64", "eqref"],
  "$box.f32": ["f32", "eqref"],
  "$box.f64": ["f64", "eqref"],
  "$unbox.bool": ["eqref", "i32"],
  "$unbox.i32": ["eqref", "i32"],
  "$unbox.i64": ["eqref", "i64"],
  "$unbox.f32": ["eqref", "f32"],
  "$unbox.f64": ["eqref", "f64"],
  $vec: ["i32", "eqref"],
  $len: ["eqref", "i32"],
  $put: ["eqref", "i32", "eqref", "void"],
  $at: ["eqref", "i32", "eqref"],
  $array: ["i32", "eqref", "eqref"],
  $size: ["eqref", "i32"],
  $item: ["eqref", "i32", "eqref"],
  $tuple: ["i32", "eqref", "eqref"],
  $record: ["i32", "eqref", "eqref", "eqref"],
  $keys: ["eqref", "eqref"],
  $values: ["eqref", "eqref"],
  $bytes: ["i32", "eqref"],
  // Like $bytes, the result is an owned, mutable WasmGC i8 array. It
  // includes only this view's bytes and can never alias a program value.
  $byteSnapshot: ["eqref", "eqref"],
  // Optional on older modules. Copy a range of the visible view into
  // the beginning of an array allocated by the caller with $bytes.
  $byteCopy: ["eqref", "eqref", "i32", "i32", "void"],
  $storeByte: ["eqref", "i32", "i32", "void"],
  $text: ["i32", "eqref", "i32", "i32", "eqref"],
  $opaque: ["i32", "externref", "eqref"],
  $host: ["eqref", "externref"],
  $target: ["eqref", "i32"],
  $captures: ["eqref", "eqref"],
  $closure: ["i32", "eqref", "eqref"],
  $cell: ["eqref", "eqref"],
  $read: ["eqref", "eqref"],
  $write: ["eqref", "eqref", "void"],
  $copy: ["eqref", "eqref"],
} as const;

export const runtimeExports = {
  ...adapterExports,
  ...panicExports,
  ...valueExports,
  ...callbackExports,
  ...outcomeExports,
} as const;

export const hostExports = {
  ...runtimeExports,
  ...unsignedExports,
  ...cleanupExports,
} as const;

type Native = {
  i32: number;
  i64: bigint;
  f32: number;
  f64: number;
  eqref: unknown;
  externref: unknown;
  void: void;
};
type Callable<Signature> = Signature extends readonly [
  ...infer Args extends (keyof Native)[],
  infer Result extends keyof Native,
]
  ? (...args: { [I in keyof Args]: Native[Args[I]] }) => Native[Result]
  : never;
export type RuntimeExports = {
  [Name in keyof typeof hostExports]: Callable<(typeof hostExports)[Name]>;
};
export type ValueExports = Pick<
  RuntimeExports,
  | Exclude<keyof typeof valueExports, "$byteCopy">
  | keyof typeof panicExports
  | keyof typeof unsignedExports
> &
  Partial<Pick<RuntimeExports, "$byteCopy" | keyof typeof adapterExports>>;
