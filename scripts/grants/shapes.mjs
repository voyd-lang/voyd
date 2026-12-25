import { deepStrictEqual } from "node:assert";

// Lower the data subset used by the file format once for both emitters.
// shape_of keeps the first occurrence inline and refers to repeated shapes
// (including arrays) by a key local to this particular graph.
export function declarations({ root, definitions }, { untagged = [] } = {}) {
  const references = new Map(definitions.map(({ key, shape }) => [key, shape]));
  const named = new Map();
  const visiting = new Set();

  function visit(node) {
    switch (node.$variant) {
      case "StringShape":
        return { kind: "string" };
      case "BoolShape":
        return { kind: "bool" };
      case "I64Shape":
        return { kind: "i64" };
      case "ArrayShape":
        return { kind: "array", element: visit(node.element) };
      case "RefShape": {
        const target = references.get(node.key);
        if (!target) throw new Error("Missing shape definition " + node.key);
        return visit(target);
      }
      case "RecordShape":
      case "UnionShape":
        return declare(node);
      default:
        throw new Error("Unsupported policy shape " + node.$variant);
    }
  }

  function fields(items) {
    return items.map(({ name, shape, optional, documentation }) => ({
      name,
      key: camel(name),
      type: visit(shape),
      optional,
      documentation,
    }));
  }

  function declare(node) {
    const { name } = node;
    if (visiting.has(name)) throw new Error("Recursive policy type " + name);
    visiting.add(name);
    const type =
      node.$variant === "RecordShape"
        ? { kind: "record", name, fields: fields(node.fields) }
        : {
            kind: "union",
            name,
            untagged: untagged.includes(name),
            variants: node.variants.map((variant) => ({
              name: variant.name,
              tag: variant.name[0].toLowerCase() + variant.name.slice(1),
              fields: fields(variant.fields),
            })),
          };
    visiting.delete(name);
    if (type.untagged) {
      for (const variant of type.variants) {
        const [value] = variant.fields;
        if (
          variant.fields.length !== 1 ||
          value.name !== "value" ||
          value.optional
        )
          throw new Error(
            "Expected one required value in " + name + "::" + variant.name,
          );
      }
    }
    if (named.has(name))
      deepStrictEqual(type, named.get(name), "Conflicting policy type " + name);
    named.set(name, type);
    return type;
  }

  visit(root);
  return named;
}

function camel(name) {
  return name.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}
