import type { Artifact } from "../../semantics/codegen-view/index.js";
import {
  planFor,
  type Plan,
  MAX_DATA_DEPTH,
} from "@voyd-lang/lib/data-plan.js";
import type { Names } from "./contract.js";
import { codecErrors } from "./codec-errors.js";
import { codecRecords, recordBody, unionBody } from "./codec-records.js";
import { codecScalars, scalarBody } from "./codec-scalars.js";
import { codecJson } from "./codec-json.js";

const operations = {
  encode: { decode: false, format: "msgpack" },
  decode: { decode: true, format: "msgpack" },
  encode_data: { decode: false, format: "data" },
  decode_data: { decode: true, format: "data" },
  encode_json_data: { decode: false, format: "json" },
  decode_json_data: { decode: true, format: "json" },
} as const;

type Operation = keyof typeof operations;
export const codecOps = Object.keys(operations);

/**
 * Specialize the same closed graph the SDK validates at a host boundary.
 * Every edge is an ordinary Wasm call. Assigning the target before walking
 * its children closes recursive records, including indirect custom edges.
 */
export function codec(r: Names, artifact: Artifact): string {
  const roots = new Map<Operation, Set<string>>();
  for (const { op, types } of artifact.sites) {
    if (!op || !Object.hasOwn(operations, op)) continue;
    const operation = op as Operation;
    const root = types?.[0];
    if (!root) throw new Error("Missing codec type argument");
    const ids = roots.get(operation) ?? new Set();
    ids.add(root);
    roots.set(operation, ids);
  }
  if (!roots.size) return "";
  const json = roots.has("decode_json_data");
  const write = new Graph(r, false);
  const read = new Graph(r, true);
  const entries = [...roots].map(([op, ids]) => {
    const { decode, format } = operations[op];
    const graph = decode ? read : write;
    const targets = [...ids].map((id) => ({
      id: r.id(id),
      target: graph.target(planFor(artifact.types, id)),
    }));
    return entry({ r, op, targets, decode, format });
  });
  // Even a scalar MessagePack decoder may encounter a malformed map key.
  const records = read.records || write.records;
  return [
    codecErrors(r, roots.has("decode") || records),
    records ? codecRecords(r) : "",
    codecScalars(r, json),
    json ? codecJson(r) : "",
    ...read.functions,
    ...write.functions,
    ...entries,
  ].join("\n");
}

type Entry = (typeof operations)[Operation] & {
  r: Names;
  op: Operation;
  targets: { id: number; target: string }[];
};

function entry({ r, op, targets, decode, format }: Entry): string {
  const message = format === "msgpack";
  const ignore = decode
    ? `(i32.eq (call $type (call $field (call $at (local.get $a) (i32.const 1))
          (i32.const ${r.id("unknown_fields")}))) (i32.const ${r.id("IgnoreUnknownFields")}))`
    : "(i32.const 0)";
  const convert = `
    (block $done
      ${targets
        .map(
          ({ id, target }) => `
      (if (i32.eq (local.get $root) (i32.const ${id}))
        (then
          (local.set $v (call ${target} (local.get $c) (local.get $v)
            (ref.null $CodecPath) (i32.const 0) (i32.const 0)))
          (br $done)))`,
        )
        .join("")}
      unreachable)
    (if (call $codec.failed (local.get $c))
      (then (return (call $err (local.get $s) (struct.get $Codec $error (local.get $c))))))
  `;
  const transport = message
    ? `
    (local.set $v (call ${decode ? "$mpDecode" : "$mpEncode"} (local.get $v)))
    (if (i32.eq (call $type (local.get $v)) (i32.const ${r.id("DecodeError")}))
      (then (return (call $err (local.get $s) (local.get $v)))))
  `
    : "";
  return `
  (func $op.${op} (param $s i32) (param $a eqref) (result eqref)
    (local $c (ref $Codec)) (local $v eqref) (local $root i32)
    (local.set $c (struct.new $Codec (i32.const ${r.id(format)}) ${ignore} (ref.null eq)))
    (local.set $root (call $siteArg (local.get $s) (i32.const 0)))
    (local.set $v (call $at (local.get $a) (i32.const 0)))
    ${decode ? transport + convert : convert + transport}
    (call $ok (local.get $s) (local.get $v)))
  `;
}

export type Projection = {
  r: Names;
  decode: boolean;
  target(plan: Plan, wrapped?: boolean): string;
};

class Graph implements Projection {
  readonly functions: string[] = [];
  records = false;
  private readonly names = new Map<Plan, string>();

  constructor(
    readonly r: Names,
    readonly decode: boolean,
  ) {}

  target(plan: Plan, wrapped = false): string {
    const previous = this.names.get(plan);
    if (previous) return previous;
    const name = `$codec.${this.decode ? "read" : "write"}.${this.names.size}`;
    this.names.set(plan, name);
    this.functions.push(`
      (func ${name} (param $c (ref $Codec)) (param $v eqref) (param $p (ref null $CodecPath))
        (param $depth i32) (param $tag i32) (result eqref)
        (local $out eqref) (local $value eqref) (local $items eqref)
        (local $path (ref null $CodecPath)) (local $i i32) (local $size i32)
        (if (i32.gt_u (local.get $depth) (i32.const ${MAX_DATA_DEPTH}))
          (then (return (call $codec.limit (local.get $c) (local.get $p) (local.get $depth)))))
        ${this.body(plan, wrapped)})
    `);
    return name;
  }

  private body(plan: Plan, wrapped: boolean): string {
    switch (plan.kind) {
      case "primitive":
        return scalarBody(this, plan.scalar);
      case "array":
      case "tuple":
        return sequenceBody(this, plan);
      case "record":
        this.records = true;
        return recordBody(this, plan, wrapped);
      case "union":
        return unionBody(this, plan);
      case "custom":
        return customBody(this, plan);
    }
  }
}

function sequenceBody(
  graph: Projection,
  plan: Extract<Plan, { kind: "array" | "tuple" }>,
): string {
  const { r, decode } = graph;
  const tuple = plan.kind === "tuple";
  const at = decode || !tuple ? "$item" : "$at";
  const length = decode || !tuple ? "$size" : "$len";
  const source = decode
    ? `(call $field (local.get $v) (i32.const ${r.id("values")}))`
    : tuple
      ? "(call $values (local.get $v))"
      : "(local.get $v)";
  const check = decode
    ? `
    (if (i32.ne (call $type (local.get $v)) (i32.const ${r.id("DataArray")}))
      (then (return (call $codec.mismatch (local.get $c) (local.get $p) (local.get $v)
        (i32.const ${r.id("DataArray")}) (i32.const ${r.id(plan.name)})))))
  `
    : "";
  const visit = (child: Plan) => `
    (struct.set $CodecPath $index (local.get $path) (local.get $i))
    (local.set $value (call ${graph.target(child)} (local.get $c)
      (call ${at} (local.get $items) (local.get $i))
      (local.get $path)
      (i32.add (local.get $depth) (i32.const 1)) (i32.const 0)))
    (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))
    (call $put (local.get $out) (local.get $i) (local.get $value))
    (local.set $i (i32.add (local.get $i) (i32.const 1)))
  `;
  const walk = tuple
    ? plan.items.map(visit).join("")
    : `
    (block $end (loop $next
      (br_if $end (i32.ge_u (local.get $i) (local.get $size)))
      ${visit(plan.element)}
      (br $next)))
  `;
  const exact =
    tuple && decode
      ? `
    (if (i32.ne (local.get $size) (i32.const ${plan.items.length}))
      (then (return (call $codec.problem (local.get $c) (i32.const ${r.id("TypeMismatch")})
        (local.get $p) (call $literal (i32.const ${r.id("tuple of length " + plan.items.length)}))
        (call $literal (i32.const ${r.id("array")}))))))
  `
      : "";
  const result = decode
    ? `(call ${tuple ? "$tuple" : "$array"} (i32.const ${r.id(plan.id)}) (local.get $out))`
    : `(call $record1 (i32.const ${r.id("DataArray")}) (i32.const ${r.id("values")})
          (call $array (call $fieldType (i32.const ${r.id("DataArray")}) (i32.const 0)) (local.get $out)))`;
  return `
    ${check}
    (local.set $items ${source})
    (local.set $size (call ${length} (local.get $items)))
    ${exact}
    (local.set $out (call $vec (local.get $size)))
    (local.set $path (struct.new $CodecPath (local.get $p) (ref.null eq) (i32.const 0)))
    ${walk}
    ${result}
  `;
}

function customBody(
  graph: Projection,
  plan: Extract<Plan, { kind: "custom" }>,
): string {
  const { r, decode } = graph;
  const target = graph.target(plan.representation);
  const invoke = (name: string) => `(call $sync (i32.const ${r.id(name)})
    (array.new_fixed $Vec 1 (local.get $v)))`;
  // A custom adapter has no wire container of its own. Only visiting its
  // representation's children increments the nesting limit.
  if (!decode)
    return `
    (return_call ${target} (local.get $c) ${invoke(plan.write)}
      (local.get $p) (local.get $depth) (i32.const 0))
  `;
  return `
    (local.set $v (call ${target} (local.get $c) (local.get $v)
      (local.get $p) (local.get $depth) (i32.const 0)))
    (if (call $codec.failed (local.get $c)) (then (return (ref.null eq))))
    (local.set $out ${invoke(plan.read)})
    (if (i32.eq (call $typeName (call $type (local.get $out))) (i32.const ${r.id("Ok")}))
      (then (return (call $field (local.get $out) (i32.const ${r.id("value")})))))
    (call $codec.custom (local.get $c) (local.get $p)
      (call $literal (i32.const ${r.id(plan.name)}))
      (call $literal (i32.const ${r.id(plan.representation.name)}))
      (call $field (local.get $out) (i32.const ${r.id("error")})))
  `;
}
