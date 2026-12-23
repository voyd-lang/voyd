import type {
  VoydDtoFieldSchema,
  VoydDtoSchema,
  VoydExternalFunctionContract,
  VoydPackageAdapterContract,
} from "@voyd-lang/package-adapter";
import { json } from "../files.js";

export const renderBindings = (contract: VoydPackageAdapterContract) => {
  const members = contract.interfaces.map(({ interfaceId }) => {
    const methods = contract.functions
      .filter((fn) => fn.interfaceId === interfaceId)
      .map(signature);
    return `  readonly ${JSON.stringify(interfaceId)}: {\n${methods.join("\n")}\n  };`;
  });
  return {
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

export const renderRegistry = (
  specifiers: string[],
  interfaceIds: string[],
) => {
  if (!specifiers.length) return "export const adapters = [] as const;\n";
  const imports = specifiers.map(
    (name, i) => `import adapter${i} from ${JSON.stringify(name)};`,
  );
  const adapters = specifiers.map(
    (_, i) => `  restrictVoydPackageAdapter(adapter${i}, grants),`,
  );
  return `import { restrictVoydPackageAdapter } from "@voyd-lang/package-adapter";
${imports.join("\n")}

const grants = ${JSON.stringify(interfaceIds)};
export const adapters = [
${adapters.join("\n")}
] as const;
`;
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
    case "i64":
      return "bigint";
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
  return `{ ${members.join("; ")} }`;
};
