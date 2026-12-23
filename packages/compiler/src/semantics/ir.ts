import type { Signature } from "./catalog.js";
import type { Checked } from "./check.js";
import { segment } from "./access.js";
import type { Span } from "../source.js";
import type { IR, Site } from "./codegen-view/index.js";
import type { Ty } from "./types.js";

export type Value = {
  type: Ty;
  ir: IR;
  /** The value-producing expression in a multi-statement source block. */
  resultSpan?: Span;
  /** Only this value denotes the known declaration or operation set. These
   * facts cannot be interned with a public function type. */
  callable?: { implementation?: Checked; declaration?: Signature };
  /** Source parameter for a forwarded callback or a projection containing one. */
  input?: import("./callback-inputs.js").Source;
  /** A writable projection of storage. Expressions preparing it execute exactly once. */
  place?: IR;
  path?: string;
  /** A wider structural field of an existential can be read but not lent. */
  readonlyProjection?: string;
  /** Version supporting this projection, checked at the start of write access. */
  refinement?: { declaration: Span; version: number };
  /** The only independent owner of a fresh collection may move it. */
  fresh?: boolean;
};
export const unit = (span: Span): IR => ({
  kind: "literal",
  type: "void",
  value: null,
  span,
});
export const block = (
  items: IR[],
  span: Span,
  type = items.at(-1)?.type ?? "void",
): IR => ({ kind: "block", span, items, type });
export const runtime = (
  span: Span,
  op: string,
  type: string,
  args: IR[] = [],
  data?: Omit<Site, "op" | "span" | "type" | "inputs">,
): IR => ({ kind: "runtime", span, op, type, args, data });
export const get = (span: Span, slot: number, type: string): IR => ({
  kind: "get",
  span,
  slot,
  type,
});
export const set = (span: Span, slot: number, value: IR): IR => ({
  kind: "set",
  span,
  slot,
  value,
  type: "void",
});
export const read = (place: IR, t: Ty, span = place.span) =>
  runtime(span, "read", t.id, [place]);
export const snapshot = (v: Value): IR =>
  v.fresh || v.type.kind === "primitive" || v.type.kind === "fn"
    ? v.ir
    : runtime(v.ir.span, "copy", v.type.id, [v.ir]);
export const atPlace = (type: Ty, place: IR, path?: string): Value => ({
  type,
  place,
  ir: read(place, type),
  path: path === undefined ? undefined : segment(path),
});
export const select = (
  span: Span,
  type: string,
  condition: IR,
  yes: IR,
  no: IR,
): IR => ({ kind: "if", span, type, condition, yes, no });
