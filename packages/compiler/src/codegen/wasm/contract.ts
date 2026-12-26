import type { RecordLayouts } from "./record-layouts.js";

/** Runtime modules are typed Wasm helpers linked by Binaryen. Only numeric
 * tokens are interpolated into the module, never source text or identifiers.
 * Zero is reserved for absent metadata. */
export interface Names {
  id(value: string): number;
  readonly layouts: RecordLayouts;
  /** Type tokens and concrete storage layouts are supplied by the Voyd linker. */
  readonly relocatable?: boolean;
  readonly instrument: boolean;
  readonly strings: readonly string[];
}

export { Kind } from "@voyd-lang/lib/abi.js";
