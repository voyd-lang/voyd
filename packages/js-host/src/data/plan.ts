import type { Artifact } from "@voyd-lang/lib/abi.js";
import type { VoydDtoSchema } from "@voyd-lang/package-adapter";
import {
  planFor,
  unsupportedShape,
  type Plan,
  type RecordPlan,
} from "@voyd-lang/lib/data-plan.js";

export {
  planFor,
  type Plan,
  type Field,
  type RecordPlan,
  type Scalar,
} from "@voyd-lang/lib/data-plan.js";

/** The versioned external package format currently represents trees only. */
export function dtoSchema(
  types: Artifact["types"],
  root: string,
): VoydDtoSchema {
  const active = new Set<Plan>();
  const fieldsFor = ({ fields }: RecordPlan) =>
    fields.map((field) => ({
      name: field.name,
      schema: schema(field.type),
      ...(field.optional ? { optional: true } : {}),
    }));

  function schema(plan: Plan): VoydDtoSchema {
    if (active.has(plan))
      unsupportedShape(plan.id, "a nonrecursive adapter schema");
    active.add(plan);
    const result = describe(plan);
    active.delete(plan);
    return result;
  }

  function describe(plan: Plan): VoydDtoSchema {
    switch (plan.kind) {
      case "primitive":
        return {
          kind:
            plan.scalar === "String"
              ? "string"
              : plan.scalar === "Bytes"
                ? "bytes"
                : plan.scalar,
        };
      case "array":
        return { kind: "array", element: schema(plan.element) };
      case "tuple":
        return unsupportedShape(
          plan.id,
          "a named record for an external adapter",
        );
      case "record":
        return { kind: "record", fields: fieldsFor(plan) };
      case "union":
        return {
          kind: "union",
          variants: plan.variants.map(({ tag, payload }) => ({
            name: tag,
            fields: fieldsFor(payload),
          })),
        };
      case "custom":
        return schema(plan.representation);
    }
  }

  return schema(planFor(types, root));
}
