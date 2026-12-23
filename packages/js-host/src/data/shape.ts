import { record, variant } from "../values.js";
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
    switch (plan.kind) {
      case "custom":
        return node(plan.representation);
      case "primitive":
        return variant(scalarShapes[plan.scalar]);
      case "array":
        return variant("ArrayShape", { element: node(plan.element) });
      case "tuple":
        return variant("TupleShape", { items: plan.items.map(node) });
    }
    const seen = entries.get(plan);
    if (seen) {
      seen.used = true;
      return variant("RefShape", { key: seen.key });
    }
    const entry: Definition = { key: `d${entries.size}`, plan, used: false };
    entries.set(plan, entry);
    const metadata = {
      name: plan.name,
      documentation: documentation(plan.doc),
    };
    const body =
      plan.kind === "record"
        ? variant("RecordShape", { ...metadata, fields: fields(plan) })
        : variant("UnionShape", {
            ...metadata,
            variants: plan.variants.map(({ tag, payload }) =>
              record("ShapeVariant", {
                name: tag,
                documentation: documentation(payload.doc),
                fields: fields(payload),
              }),
            ),
          });
    entry.body = body;
    return body;
  }

  function fields(plan: RecordPlan) {
    return plan.fields.map((field) =>
      record("ShapeField", {
        name: field.name,
        optional: field.optional,
        documentation: documentation(field.doc),
        shape: node(field.type),
      }),
    );
  }

  const shape = node(root);
  const definitions = [...entries.values()]
    .filter((entry) => entry.used)
    .map(({ key, plan, body }) =>
      record("ShapeDefinition", {
        key,
        name: plan.name,
        shape: body,
        documentation: documentation(plan.doc),
      }),
    );
  return record("Shape", { root: shape, definitions });
}

const documentation = (value?: string) =>
  value === undefined ? variant("None") : variant("Some", { value });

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
