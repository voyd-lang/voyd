import type { Artifact } from "@voyd-lang/lib/abi.js";
import type { VoydDtoSchema } from "@voyd-lang/package-adapter";
import { VoydDataError } from "./errors.js";

type Types = Artifact["types"];
type Metadata = { id: string; name: string; doc?: string };

export type Field = {
  name: string;
  doc?: string;
  optional: boolean;
  type: Plan;
};
export type RecordPlan = Metadata & {
  kind: "record";
  fields: Field[];
  nominal: boolean;
};
type Variant = {
  tag: string;
  payload: RecordPlan;
  /** A custom representation or user field named $variant needs a separate
   * value field to keep the discriminator independent of its wire shape. */
  wrapped?: boolean;
};
export type Plan = Metadata &
  (
    | { kind: "primitive"; scalar: Scalar }
    | { kind: "array"; element: Plan }
    | { kind: "tuple"; items: Plan[] }
    | RecordPlan
    | { kind: "union"; variants: Variant[] }
    | { kind: "custom"; representation: Plan; read: string; write: string }
  );

const scalars = [
  "void",
  "bool",
  "i32",
  "i64",
  "f32",
  "f64",
  "String",
  "Bytes",
] as const;
export type Scalar = (typeof scalars)[number];
const plans = new WeakMap<Types, Map<string, Plan>>();

/**
 * Close every edge before exposing the graph. An empty collection or an
 * unselected variant must not conceal a private or unsupported field.
 */
export function planFor(types: Types, root: string): Plan {
  const ready = plans.get(types) ?? new Map<string, Plan>();
  const cached = ready.get(root);
  if (cached) return cached;
  const building = new Map<string, Plan>();
  const active = new Set<string>();
  const pending: (() => void)[] = [];

  function resolve(id: string): Plan {
    const previous = ready.get(id) ?? building.get(id);
    if (previous) return previous;
    if (active.has(id)) unsupported(id, "a terminating representation");
    active.add(id);
    const built = build(id);
    active.delete(id);
    building.set(id, built);
    return built;
  }

  function build(id: string): Plan {
    const scalar = scalars.find((name) => id === name);
    if (scalar) return { kind: "primitive", scalar, id, name: id };
    const info = Object.hasOwn(types, id) ? types[id] : undefined;
    if (!info) unsupported(id);
    const metadata = {
      id: info.canonical ?? id,
      name: info.name,
      doc: info.doc,
    };
    if (info.custom) {
      const { representation, read, write } = info.custom;
      return {
        ...metadata,
        kind: "custom",
        representation: resolve(representation),
        read,
        write,
      };
    }
    if (metadata.id.startsWith("Array<") && info.args?.length === 1) {
      return { ...metadata, kind: "array", element: resolve(info.args[0]) };
    }
    if (info.kind === "tuple") {
      const items = info.args ?? info.fields?.map((field) => field.type);
      if (!items) unsupported(id);
      return { ...metadata, kind: "tuple", items: items.map(resolve) };
    }
    if (info.kind === "object" || info.kind === "record") {
      const plan: RecordPlan = {
        ...metadata,
        kind: "record",
        nominal: info.kind === "object",
        fields: [],
      };
      // Finish references only after their containing arrays, tuples and
      // unions have a node. This handles an Array<Node> root with recursive
      // children as well as a Node root with the exact same graph.
      pending.push(() => {
        for (const field of info.fields ?? []) {
          if (field.private) unsupported(id, "public DTO fields");
          plan.fields.push({
            name: field.name,
            doc: field.doc,
            optional: field.optional ?? false,
            type: resolve(field.type),
          });
        }
      });
      return plan;
    }
    if (info.kind === "union" && info.variants?.length) {
      const plan: Plan = { ...metadata, kind: "union", variants: [] };
      const members = info.variants.map(resolve);
      for (const member of members) {
        const tag = members.some(
          (other) => other.id !== member.id && other.name === member.name,
        )
          ? member.id
          : member.name;
        if (member.kind !== "custom" && (member.kind !== "record" || !member.nominal))
          unsupported(member.id, "a nominal payload");
        if (member.kind === "custom" ||
          types[member.id]?.fields?.some(field=>field.name==="$variant")) {
          const payload: RecordPlan = {
            id: member.id,
            name: member.name,
            doc: member.doc,
            kind: "record",
            nominal: true,
            fields: [{ name: "value", optional: false, type: member }],
          };
          plan.variants.push({ tag, payload, wrapped: true });
          continue;
        }
        plan.variants.push({ tag, payload: member });
      }
      return plan;
    }
    return unsupported(id);
  }

  const plan = resolve(root);
  for (const complete of pending) complete();
  building.forEach((node, id) => ready.set(id, node));
  plans.set(types, ready);
  return plan;
}

/** The versioned external package format currently represents trees only. */
export function dtoSchema(types: Types, root: string): VoydDtoSchema {
  const active = new Set<Plan>();
  const fieldsFor = ({ fields }: RecordPlan) =>
    fields.map((field) => ({
      name: field.name,
      schema: schema(field.type),
      ...(field.optional ? { optional: true } : {}),
    }));

  function schema(plan: Plan): VoydDtoSchema {
    if (active.has(plan)) unsupported(plan.id, "a nonrecursive adapter schema");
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
        return unsupported(plan.id, "a named record for an external adapter");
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

function unsupported(id: string, expected = "a supported data shape"): never {
  throw new VoydDataError({
    category: "InvalidShapeReference",
    path: "$",
    expected,
    actual: id,
  });
}
