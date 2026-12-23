import type {
  VoydDtoFieldSchema,
  VoydDtoSchema,
  VoydExternalFunctionContract as FunctionContract,
} from "@voyd-lang/package-adapter";

/** Produce a standalone WIT package for each versioned package in the API.
 * Schema names are local to their interface, with dependencies declared first. */
export const renderWit = (
  functions: readonly FunctionContract[],
): Record<string, string> => {
  const packages = new Map<string, Map<string, string>>();
  for (const [id, entries] of Map.groupBy(functions, (fn) => fn.interfaceId)) {
    const { pkg, name } = parseId(id);
    const interfaces = packages.get(pkg) ?? new Map();
    if (interfaces.has(name))
      throw new Error(`Conflicting interface names in ${pkg}: ${name}`);
    interfaces.set(name, renderInterface(name, entries));
    packages.set(pkg, interfaces);
  }
  return Object.fromEntries(
    [...packages].map(([pkg, interfaces], i) => [
      i === 0 ? "interface.wit" : `interface-${i + 1}.wit`,
      `package ${pkg};\n\n${[...interfaces.values()].join("\n\n")}\n`,
    ]),
  );
};

const parseId = (id: string) => {
  const match =
    /^([a-zA-Z][\w-]*):([a-zA-Z][\w-]*)\/([a-zA-Z][\w-]*)@(0|[1-9]\d*)$/.exec(
      id,
    );
  if (!match)
    throw new Error(
      `Expected namespace:package/interface@version for WIT, found ${id}`,
    );
  const [, owner, pkg, name, version] = match;
  return {
    pkg: `${identifier(owner)}:${identifier(pkg)}@${version}.0.0`,
    name: identifier(name),
  };
};

const renderInterface = (name: string, functions: FunctionContract[]) => {
  const definitions: string[] = [];
  const aliases = new Map<string, string>();
  const names = new Set<string>();
  const methods = functions.map((fn) => unique(fn.functionName, names));
  let serial = 0;

  const record = (id: string, fields: readonly VoydDtoFieldSchema[]) => {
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
    if (schema.kind === "record") return record(id, schema.fields);

    const variants = new Set<string>();
    const cases = schema.variants.map(({ name, fields }) => {
      const member = unique(name, variants);
      if (!fields.length) return `    ${member},`;
      const payload = unique(`${id}-payload${variants.size}`, names);
      return `    ${member}(${record(payload, fields)}),`;
    });
    definitions.push(`  variant ${id} {\n${cases.join("\n")}\n  }`);
    return id;
  };

  const declarations = functions.map(
    ({ params, result, kind, capabilities }, i) => {
      const args = params.map((p, j) => `arg${j}: ${wit(p)}`).join(", ");
      const returns = result.kind === "void" ? "" : ` -> ${wit(result)}`;
      const call = kind === "async" ? "async func" : "func";
      const required = capabilities.length
        ? `  /// Requires ${capabilities.map((id) => JSON.stringify(id)).join(", ")}.\n`
        : "";
      return `${required}  ${methods[i]}: ${call}(${args})${returns};`;
    },
  );
  return `interface ${name} {\n${[...definitions, ...declarations].join("\n")}\n}`;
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
  const id = name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  if (!/^[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*$/.test(id)) {
    throw new Error(
      `Cannot express ${JSON.stringify(name)} as a WIT identifier`,
    );
  }
  return keywords.has(id) ? `%${id}` : id;
};
