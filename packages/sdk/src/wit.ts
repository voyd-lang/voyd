import { witInterface, witName } from "@voyd-lang/package-adapter";
import type {
  VoydDtoFieldSchema,
  VoydDtoSchema,
  VoydExternalFunctionContract as FunctionContract,
} from "@voyd-lang/package-adapter";

/** Generate a single world. Additional packages are nested WIT dependencies. */
export const renderWit = (functions: readonly FunctionContract[]) => ({
  "interface.wit": witWorld(functions).source,
});

export function witWorld(functions: readonly FunctionContract[]) {
  const packages = new Map<string, Map<string, string>>();
  const interfaces = [];
  const exports: string[] = [];
  for (const [id, entries] of Map.groupBy(functions, (fn) => fn.interfaceId)) {
    const { namespace, packageName, interfaceName, semver } = witInterface(id);
    const owner = identifier(namespace) + ":" + identifier(packageName);
    const pkg = owner + "@" + semver;
    const name = identifier(interfaceName);
    const group = packages.get(pkg) ?? new Map();
    if (group.has(name))
      throw new Error(`Conflicting interface names in ${pkg}: ${name}`);
    const plan = renderInterface(name, entries);
    group.set(name, plan.source);
    packages.set(pkg, group);
    interfaces.push({ id, entries, ...plan });
    const local = pkg === packages.keys().next().value;
    exports.push(
      "  export " + (local ? name : owner + "/" + name + "@" + semver) + ";",
    );
  }
  const [root, ...dependencies] = Array.from(packages, ([pkg, items], i) => {
    const body = [...items.values()].join("\n\n");
    return i === 0
      ? `package ${pkg};\n\n${body}`
      : `package ${pkg} {\n${body}\n}`;
  });
  const rootItems = packages.values().next().value;
  if (!rootItems) throw new Error("Expected at least one WIT interface");
  let worldName = "voyd-provider";
  while (rootItems.has(worldName)) worldName += "-world";
  const world = `world ${worldName} {\n${exports.join("\n")}\n}`;
  return {
    source: [root, world, ...dependencies].join("\n\n") + "\n",
    worldName,
    interfaces,
  };
}

const renderInterface = (name: string, functions: FunctionContract[]) => {
  const definitions: string[] = [];
  const types = new Map<
    string,
    {
      id: string;
      schema: Extract<VoydDtoSchema, { kind: "record" | "union" }>;
      payloads: Map<string, string>;
    }
  >();
  const aliases = new Map<string, string>();
  const names = new Set<string>();
  const methods = functions.map((fn) => unique(fn.functionName, names));
  let serial = 0;

  const record = (id: string, fields: readonly VoydDtoFieldSchema[]) => {
    // WIT rejects empty records. A singleton enum has exactly one value,
    // unlike a sentinel boolean or a nullable representation.
    if (!fields.length) {
      definitions.push(`  enum ${id} { unit }`);
      return id;
    }
    const members = new Set<string>();
    const entries = fields.map(({ name, schema, optional }) => {
      const field = unique(name, members);
      const type = wit(schema);
      return `    ${field}: ${optional ? `option<${type}>` : type},`;
    });
    definitions.push(`  record ${id} {\n${entries.join("\n")}\n  }`);
    return id;
  };

  const wit = (schema: VoydDtoSchema): string => {
    switch (schema.kind) {
      case "i32":
        return "s32";
      case "i64":
        return "s64";
      case "u32":
      case "u64":
      case "f32":
      case "f64":
      case "bool":
      case "string":
        return schema.kind;
      case "bytes":
        return "list<u8>";
      case "void":
        throw new Error("WIT parameters and fields require a value type");
      case "array":
        return `list<${wit(schema.element)}>`;
    }
    const key = JSON.stringify(schema);
    const known = aliases.get(key);
    if (known) return known;
    let id: string;
    do {
      id = `dto${++serial}`;
    } while (names.has(id));
    names.add(id);
    aliases.set(key, id);
    const payloads = new Map<string, string>();
    types.set(key, { id, schema, payloads });
    if (schema.kind === "record") return record(id, schema.fields);

    const variants = new Set<string>();
    const cases = schema.variants.map(({ name, fields }) => {
      const member = unique(name, variants);
      if (!fields.length) return `    ${member},`;
      const payload = unique(`${id}-payload${variants.size}`, names);
      payloads.set(name, payload);
      return `    ${member}(${record(payload, fields)}),`;
    });
    definitions.push(`  variant ${id} {\n${cases.join("\n")}\n  }`);
    return id;
  };

  const declarations = functions.map(
    ({ params, result, kind, capabilities, operations }, i) => {
      const args = params.map((p, j) => `arg${j}: ${wit(p)}`).join(", ");
      const output = result.kind === "void" ? undefined : wit(result);
      // A provider failure is distinct from a user-declared Result DTO.
      let value = output ?? "_";
      let resume = "";
      if (kind === "async") {
        const step = unique("step" + i, names);
        const cases = [output ? "done(" + output + ")" : "done"];
        const replies: string[] = [];
        for (const [index, op] of (operations ?? []).entries()) {
          const tag = "op" + index;
          cases.push(
            tag +
              (op.params.length
                ? "(tuple<" + op.params.map(wit).join(", ") + ">)"
                : ""),
          );
          replies.push(
            tag + (op.result.kind === "void" ? "" : "(" + wit(op.result) + ")"),
          );
        }
        definitions.push("  variant " + step + " { " + cases.join(", ") + " }");
        value = step;
        if (replies.length) {
          const reply = unique("reply" + i, names);
          definitions.push(
            "  variant " + reply + " { " + replies.join(", ") + " }",
          );
          resume =
            "\n  " +
            unique("resume-" + functions[i]!.functionName, names) +
            ": func(answer: " +
            reply +
            ") -> result<" +
            step +
            ", string>;";
        }
      }
      const required = capabilities.length
        ? `  /// Requires ${capabilities.map((id) => JSON.stringify(id)).join(", ")}.\n`
        : "";
      return `${required}  ${methods[i]}: func(${args}) -> result<${value}, string>;${resume}`;
    },
  );
  return {
    types,
    source: `interface ${name} {\n${[...definitions, ...declarations].join("\n")}\n}`,
  };
};

const unique = (name: string, scope: Set<string>): string => {
  const id = identifier(name);
  if (scope.has(id)) throw new Error(`Collision in WIT names for ${id}`);
  scope.add(id);
  return id;
};

const keywords = new Set([
  "as",
  "async",
  "bool",
  "borrow",
  "char",
  "constructor",
  "enum",
  "error-context",
  "export",
  "f32",
  "f64",
  "flags",
  "from",
  "func",
  "future",
  "import",
  "include",
  "interface",
  "list",
  "map",
  "option",
  "own",
  "package",
  "record",
  "resource",
  "result",
  "s8",
  "s16",
  "s32",
  "s64",
  "static",
  "stream",
  "string",
  "tuple",
  "type",
  "u8",
  "u16",
  "u32",
  "u64",
  "use",
  "variant",
  "with",
  "world",
]);

const identifier = (name: string): string => {
  const id = witName(name);
  return keywords.has(id) ? `%${id}` : id;
};
