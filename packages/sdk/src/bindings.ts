import type {
  VoydDtoFieldSchema,
  VoydDtoSchema,
  VoydExternalFunctionContract,
  VoydPackageAdapterContract,
} from "@voyd-lang/package-adapter";
import { operationContract } from "@voyd-lang/js-host";
import { externalFunctionKey } from "@voyd-lang/package-adapter";
import type { CompileSuccessResult } from "./shared.js";
import type { OperationContract } from "./grants.js";

const json = (value: unknown) => JSON.stringify(value, null, 2);

export const renderBindings = (
  contract: VoydPackageAdapterContract,
  capabilities: readonly CapabilityDeclaration[] = [],
) => {
  const members = contract.interfaces.map(({ interfaceId }) => {
    const methods = contract.functions
      .filter((fn) => fn.interfaceId === interfaceId)
      .map(signature);
    return `  readonly ${JSON.stringify(interfaceId)}: {\n${methods.join("\n")}\n  };`;
  });
  return {
    "grants.ts": grantSource({
      capabilities,
      functions: contract.functions,
      sharedContract: true,
    }),
    "contract.ts": `import type { VoydPackageAdapterContract } from "@voyd-lang/package-adapter";

export const contract = ${json(contract)} as const satisfies VoydPackageAdapterContract;
`,
    "voyd-adapter.ts": `import { defineVoydPackageAdapter, type VoydPackageAdapterInvocationContext } from "@voyd-lang/package-adapter";
import { contract } from "./contract.js";

export type AdapterImplementation = {
${members.join("\n")}
};

export const defineAdapter = (implementation: AdapterImplementation) =>
  defineVoydPackageAdapter(contract, implementation);
`,
  };
};

const signature = (fn: VoydExternalFunctionContract) => {
  const args = fn.params.map((type, i) => `arg${i}: ${ts(type)}`);
  const params = ["this: VoydPackageAdapterInvocationContext", ...args].join(
    ", ",
  );
  const result = ts(fn.result);
  const returns =
    fn.kind === "sync" ? result : `${result} | Promise<${result}>`;
  return `    readonly ${JSON.stringify(fn.functionName)}: (${params}) => ${returns};`;
};

const ts = (type: VoydDtoSchema): string => {
  switch (type.kind) {
    case "bool":
      return "boolean";
    case "u64":
    case "i64":
      return "bigint";
    case "u32":
    case "i32":
    case "f32":
    case "f64":
      return "number";
    case "string":
    case "void":
      return type.kind;
    case "bytes":
      return "Uint8Array";
    case "array":
      return `ReadonlyArray<${ts(type.element)}>`;
    case "record":
      return shape(type.fields);
    case "union":
      return type.variants.map((v) => shape(v.fields, v.name)).join(" | ");
  }
};

const shape = (
  fields: readonly VoydDtoFieldSchema[],
  variant?: string,
): string => {
  const members = fields.map(
    (field) =>
      `${JSON.stringify(field.name)}${field.optional ? "?" : ""}: ${ts(field.schema)}`,
  );
  if (variant) members.unshift(`$variant: ${JSON.stringify(variant)}`);
  return members.length ? `{ ${members.join("; ")} }` : "Record<string, never>";
};

export type CapabilityDeclaration = {
  name: string;
  id: string;
  operations: {
    name: string;
    arguments: string[];
    contract: OperationContract;
  }[];
};

export function publicExternals(
  analysis: CompileSuccessResult["analysis"],
  functions: VoydExternalFunctionContract[],
) {
  const ids = new Set<string>();
  for (const fn of analysis.view?.functions ?? []) {
    if (fn.exportedExternal) ids.add(fn.exportedExternal);
  }
  return selectExternals(ids, functions);
}

export function selectExternals(
  ids: ReadonlySet<string>,
  functions: VoydExternalFunctionContract[],
) {
  return functions.filter((fn) =>
    ids.has(externalFunctionKey(fn.interfaceId, fn.functionName)),
  );
}

/** Bind from public declarations, including unused methods. Never infer a
 * provider's interface from the subset of operations used by a caller. */
export function capabilityDeclarations({
  analysis,
  artifact,
}: Pick<
  CompileSuccessResult,
  "analysis" | "artifact"
>): CapabilityDeclaration[] {
  return bindCapabilities(analysis.view?.capabilities ?? [], artifact);
}

export type PublicCapabilities = NonNullable<
  NonNullable<CompileSuccessResult["analysis"]["view"]>["capabilities"]
>;

export function bindCapabilities(
  capabilities: PublicCapabilities,
  artifact: CompileSuccessResult["artifact"],
): CapabilityDeclaration[] {
  return capabilities.map(({ name, id, unsupported, operations }) => {
    if (unsupported.length)
      throw new TypeError(
        `Cannot generate ${name}. Expected concrete, immutable operations with declared results for ${unsupported.join(", ")}`,
      );
    return {
      name,
      id,
      operations: operations.map((member) => {
        try {
          const contract = operationContract(artifact, member.operation);
          return { name: member.name, arguments: member.arguments, contract };
        } catch (error) {
          throw new TypeError(
            `Cannot generate ${name}.${member.name}. ${String(error)}`,
            { cause: error },
          );
        }
      }),
    };
  });
}

/** Standalone TypeScript for consumers that do not build an adapter. */
export function generateBindings(
  program: Pick<CompileSuccessResult, "capabilities" | "external">,
  options: { grantsModule?: string } = {},
): string {
  return grantSource({
    capabilities: program.capabilities,
    functions: program.external.declarations,
    module: options.grantsModule,
  });
}

function grantSource({
  capabilities,
  functions,
  sharedContract,
  module = "@voyd-lang/sdk/grants",
}: {
  capabilities: readonly CapabilityDeclaration[];
  functions: readonly VoydExternalFunctionContract[];
  sharedContract?: boolean;
  module?: string;
}) {
  const parts = ["// Generated from Voyd declarations. Do not edit."];
  if (capabilities.length) {
    const imports = ["defineCapability"];
    if (capabilities.some((c) => c.operations.length))
      imports.push("defineOperation");
    imports.push("type CapabilityImplementation");
    parts.push(
      `import { ${imports.join(", ")} } from ${JSON.stringify(module)};`,
    );
  }
  if (functions.length && sharedContract)
    parts.push('import { contract } from "./contract.js";');
  const identifiers = new Set([
    "defineCapability",
    "defineOperation",
    "CapabilityImplementation",
    "externals",
    "contract",
  ]);
  for (const capability of capabilities) {
    const { name, id, operations } = capability;
    for (const key of [name, name + "Handlers"]) {
      if (!identifier(key) || identifiers.has(key))
        throw new Error(
          `Invalid or conflicting TypeScript capability name ${key}. Export the trait under a different name.`,
        );
      identifiers.add(key);
    }
    const names = new Set(["id", "operations"]);
    const methods = operations.map((op) => {
      const key = operationName(capability, op);
      if (names.has(key))
        throw new Error(
          `Conflicting binding ${name}.${key}. Use distinct @operation IDs.`,
        );
      names.add(key);
      const params = op.contract.params.map((p, i) => {
        const label = camel(op.arguments[i] ?? "");
        const arg = identifier(label) ? label : "arg" + i;
        return arg + ": " + ts(p);
      });
      return `  [${JSON.stringify(key)}]: defineOperation<[${params.join(", ")}], ${ts(op.contract.result)}>(${JSON.stringify(op.contract)}),`;
    });
    parts.push(
      "",
      `export const ${name} = defineCapability(${JSON.stringify(id)}, {`,
      ...methods,
      "});",
      `export type ${name}Handlers = CapabilityImplementation<typeof ${name}.operations>;`,
    );
  }
  if (functions.length) {
    // Keep pure adapter packages independent of the compiler and the SDK.
    // A selector carries the full declaration for grant.external to check.
    parts.push("", "export const externals = {");
    functions.forEach((fn, index) => {
      const name = camel(fn.functionName);
      const unique =
        functions.filter((other) => camel(other.functionName) === name)
          .length === 1;
      const key =
        unique && name ? name : fn.interfaceId + "::" + fn.functionName;
      const value = sharedContract
        ? "contract.functions[" + index + "]"
        : JSON.stringify(fn);
      parts.push(`  [${JSON.stringify(key)}]: ${value},`);
    });
    parts.push("} as const;");
  }
  return parts.join("\n") + "\n";
}

function operationName(
  capability: CapabilityDeclaration,
  op: CapabilityDeclaration["operations"][number],
) {
  const base = camel(op.name);
  const family = capability.operations.filter(
    (other) => camel(other.name) === base,
  );
  if (base && family.length === 1 && base !== "id" && base !== "operations")
    return base;
  // A pinned overload name is stable across parameter renames and reordering.
  const suffix = camel(op.contract.id.split(".").at(-1)!);
  if (suffix && suffix !== base && !op.contract.id.includes("::"))
    return suffix.startsWith(base) ? suffix : base + upper(suffix);
  const labels = (member: typeof op) =>
    member.arguments.map((name) => upper(camel(name))).join("And");
  const unique = family.every(
    (other) => other === op || labels(other) !== labels(op),
  );
  const suffixByType = op.contract.params
    .map((param) => upper(param.kind))
    .join("And");
  return base + "By" + ((unique ? labels(op) : suffixByType) || "Value");
}
const upper = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1);
const camel = (word: string) =>
  word.replace(/_([a-z])/g, (_match, c: string) => c.toUpperCase());
const reserved = new Set(
  "await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield arguments eval".split(
    " ",
  ),
);
const identifier = (name: string) =>
  /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(name) && !reserved.has(name);
