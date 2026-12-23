import { brand, copy, record, variant } from "../values.js";
import type { Plan, RecordPlan, Scalar } from "./plan.js";

type ShapeNode = ReturnType<typeof record>;
type Definition = { key: string; plan: Plan; used: boolean; body?: ShapeNode };

/**
 * Reify each specialization once in first-encounter order. Retain the first
 * occurrence inline and close subsequent uses through graph-local references.
 */
export function reify(root: Plan): ShapeNode {
  const entries = new Map<Plan, Definition>();

  function node(plan: Plan): ShapeNode {
    if (plan.kind === "custom") return node(plan.representation);
    if (plan.kind === "primitive") return variant(scalarShapes[plan.scalar]);
    const seen = entries.get(plan);
    if (seen) {
      seen.used = true;
      return variant("RefShape", { key: seen.key });
    }
    const entry: Definition = { key: `d${entries.size}`, plan, used: false };
    entries.set(plan, entry);
    entry.body = describe(plan);
    return entry.body;
  }

  function describe(
    plan: Exclude<Plan, { kind: "primitive" | "custom" }>,
  ): ShapeNode {
    if (plan.kind === "array")
      return variant("ArrayShape", { element: node(plan.element) });
    if (plan.kind === "tuple")
      return variant("TupleShape", {
        items: brand(plan.items.map(node), "Array<ShapeNode>"),
      });
    const metadata = {
      name: plan.name,
      documentation: documentation(plan.doc),
    };
    return plan.kind === "record"
      ? variant("RecordShape", { ...metadata, fields: fields(plan) })
      : variant("UnionShape", {
          ...metadata,
          variants: brand(
            plan.variants.map(({ tag, payload }) =>
              record("ShapeVariant", {
                name: tag,
                documentation: documentation(payload.doc),
                fields: fields(payload),
              }),
            ),
            "Array<ShapeVariant>",
          ),
        });
  }

  function fields(plan: RecordPlan) {
    return brand(
      plan.fields.map((field) =>
        record("ShapeField", {
          name: field.name,
          optional: field.optional,
          documentation: documentation(field.doc),
          shape: node(field.type),
        }),
      ),
      "Array<ShapeField>",
    );
  }

  const shape = node(root);
  const definitions = [...entries.values()]
    .filter((entry) => entry.used)
    .map(({ key, plan, body }) =>
      record("ShapeDefinition", {
        key,
        name: plan.name,
        shape: copy(body),
        documentation: documentation(plan.doc),
      }),
    );
  return record("Shape", {
    root: shape,
    definitions: brand(definitions, "Array<ShapeDefinition>"),
  });
}

const documentation = (value?: string) =>
  value === undefined ? variant("None") : record("Some<String>", { value });

const scalarShapes: Record<Scalar, string> = {
  void: "UnitShape",
  bool: "BoolShape",
  i32: "I32Shape",
  i64: "I64Shape",
  f32: "F32Shape",
  f64: "F64Shape",
  String: "StringShape",
  Bytes: "BytesShape",
};
