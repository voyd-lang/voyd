import type { Artifact } from "@voyd-lang/lib/abi.js";
import {
  planFor,
  type Plan,
  type RecordPlan,
  type Scalar,
  VoydDataError,
} from "@voyd-lang/lib/data-plan.js";
import type { Names } from "./contract.js";

/** Shape requests are closed at compile time. The precise layout token keeps
 * the spelling, docs and field order of aliases of the same runtime type. */
export function shapes(r: Names, artifact: Artifact): string {
  const requests = new Map<string, "required" | "probe">();
  for (const site of artifact.sites) {
    if (site.op !== "shape_of" && site.op !== "try_shape_of") continue;
    const id = site.types?.[0];
    if (!id) throw new Error("Shape site is missing its type argument");
    if (requests.get(id) === "required") continue;
    requests.set(id, site.op === "shape_of" ? "required" : "probe");
  }
  if (!requests.size) return "";

  const builders = new Map<number, string>();
  for (const [id, request] of requests) {
    try {
      const plan = planFor(artifact.types, id);
      const token = r.id(id);
      builders.set(token, new ShapeGraph(r, artifact.types).emit(plan, token));
    } catch (error) {
      // Only a probe may request an unsupported data shape. The source checker
      // already rejects unsupported concrete requests to shape_of.
      if (
        request === "required" ||
        !(error instanceof VoydDataError) ||
        error.category !== "InvalidShapeReference"
      )
        throw error;
    }
  }

  const dispatch = [...builders.keys()].map(
    (token) =>
      `(if (i32.eq (local.get $type) (i32.const ${token}))
      (then (return (call $shape.make.${token}))))`,
  );
  return `
    ${[...builders.values()].join("\n")}
    (func $shape.load (param $type i32) (result eqref)
      ${dispatch.join("\n")}
      (ref.null eq))
    (func $op.shape_of (param $s i32) (param $a eqref) (result eqref)
      (call $shape.load (call $siteArg (local.get $s) (i32.const 0))))
    (func $op.try_shape_of (param $s i32) (param $a eqref) (result eqref)
      (local $value eqref)
      (local.set $value (call $op.shape_of (local.get $s) (local.get $a)))
      (if (result eqref) (ref.is_null (local.get $value))
        (then (call $none))
        (else (call $some (local.get $s) (local.get $value)))))`;
}

type Definition = { key: string; used: boolean; value: string };

/** The first occurrence stays inline. A second visit emits a graph-local
 * key, even for a back edge to a node whose construction is still pending.
 * Build in postorder so each body is available once for both the inline
 * tree and any required entry in Shape.definitions. */
class ShapeGraph {
  private readonly definitions = new Map<Plan, Definition>();
  private readonly statements: string[] = [];
  private locals = 0;

  constructor(
    private readonly r: Names,
    private readonly types: Artifact["types"],
  ) {}

  emit(plan: Plan, token: number): string {
    const root = this.node(plan);
    const entries = [...this.definitions]
      .filter(([, entry]) => entry.used)
      .map(([type, entry]) =>
        this.record("ShapeDefinition", {
          key: this.text(entry.key),
          name: this.text(type.name),
          shape: `(call $copy ${entry.value})`,
          documentation: this.documentation(type.doc),
        }),
      );
    const graph = this.record("Shape", {
      root,
      definitions: this.array("Shape", "definitions", entries),
    });
    return `(func $shape.make.${token} (result eqref)
      ${"(local eqref)".repeat(this.locals)}
      ${this.statements.join("\n")}
      ${graph})`;
  }

  private node(plan: Plan): string {
    if (plan.kind === "primitive")
      return `(call $unit ${this.token(scalarShapes[plan.scalar])})`;
    if (plan.kind === "custom") return this.node(plan.representation);
    const seen = this.definitions.get(plan);
    if (seen) {
      seen.used = true;
      return this.record("RefShape", { key: this.text(seen.key) });
    }
    const entry = { key: "d" + this.definitions.size, used: false, value: "" };
    this.definitions.set(plan, entry);
    entry.value = this.stash(this.body(plan));
    return entry.value;
  }

  private body(plan: Exclude<Plan, { kind: "custom" | "primitive" }>) {
    if (plan.kind === "array")
      return this.record("ArrayShape", { element: this.node(plan.element) });
    if (plan.kind === "tuple")
      return this.record("TupleShape", {
        items: this.array(
          "TupleShape",
          "items",
          plan.items.map((item) => this.node(item)),
        ),
      });

    const metadata = {
      name: this.text(plan.name),
      documentation: this.documentation(plan.doc),
    };
    if (plan.kind === "record")
      return this.record("RecordShape", {
        ...metadata,
        fields: this.fields("RecordShape", plan),
      });
    const variants = plan.variants.map(({ tag, payload }) =>
      this.record("ShapeVariant", {
        name: this.text(tag),
        documentation: this.documentation(payload.doc),
        fields: this.fields("ShapeVariant", payload),
      }),
    );
    return this.record("UnionShape", {
      ...metadata,
      variants: this.array("UnionShape", "variants", variants),
    });
  }

  private fields(
    owner: "RecordShape" | "ShapeVariant",
    plan: RecordPlan,
  ): string {
    const fields = plan.fields.map((field) =>
      this.record("ShapeField", {
        name: this.text(field.name),
        shape: this.node(field.type),
        optional: `(call $box.bool (i32.const ${Number(field.optional)}))`,
        documentation: this.documentation(field.doc),
      }),
    );
    return this.array(owner, "fields", fields);
  }

  private documentation(doc?: string): string {
    return doc === undefined
      ? "(call $none)"
      : this.record("Some<String>", { value: this.text(doc) });
  }

  private token(key: string): string {
    return `(i32.const ${this.r.id(key)})`;
  }

  private text(value: string): string {
    return `(call $literal ${this.token(value)})`;
  }

  private record(type: string, fields: Record<string, string>): string {
    const keys = Object.keys(fields).map(
      (key) => `(call $box.i32 ${this.token(key)})`,
    );
    return `(call $record ${this.token(type)} ${this.vector(keys)}
      ${this.vector(Object.values(fields))})`;
  }

  private array(owner: string, field: string, items: string[]): string {
    // Arrays of a union, such as TupleShape.items, carry the canonical
    // element set in their runtime type even when spelled through an alias.
    const type = this.types[owner]?.fields?.find((f) => f.name === field)?.type;
    if (!type) throw new Error(`Missing shape layout for ${owner}.${field}`);
    return `(call $array ${this.token(type)} ${this.vector(items)})`;
  }

  private vector(items: string[]): string {
    // WebAssembly limits array.new_fixed to 10,000 initializers.
    if (items.length <= 10_000)
      return `(array.new_fixed $Vec ${items.length} ${items.join(" ")})`;
    const vector = this.stash(`(call $vec (i32.const ${items.length}))`);
    items.forEach((item, i) =>
      this.statements.push(`(call $put ${vector} (i32.const ${i}) ${item})`),
    );
    return vector;
  }

  private stash(value: string): string {
    const index = this.locals++;
    this.statements.push(`(local.set ${index} ${value})`);
    return `(local.get ${index})`;
  }
}

const scalarShapes: Record<Scalar, string> = {
  void: "UnitShape",
  bool: "BoolShape",
  i32: "I32Shape",
  i64: "I64Shape",
  u32: "U32Shape",
  u64: "U64Shape",
  f32: "F32Shape",
  f64: "F64Shape",
  String: "StringShape",
  Bytes: "BytesShape",
};
