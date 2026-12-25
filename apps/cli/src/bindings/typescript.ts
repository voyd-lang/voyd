export { renderBindings } from "@voyd-lang/sdk/bindings";
type RegistryEntry = { interfaces: string[] } & (
  | { specifier: string }
  | { wasm: string; bindings: string }
);

export const renderRegistry = (entries: RegistryEntry[]) => {
  if (!entries.length) return "export const adapters = [] as const;\n";
  const imports = entries.map((entry, i) =>
    "specifier" in entry
      ? `import adapter${i} from ${JSON.stringify(entry.specifier)};`
      : `import * as bindings${i} from ${JSON.stringify(entry.bindings)};
const adapter${i} = createPortableVoydPackageAdapter(Uint8Array.from(atob(${JSON.stringify(entry.wasm)}), c => c.charCodeAt(0)), bindings${i});`,
  );
  const adapters = entries.map(
    ({ interfaces }, i) =>
      `  restrictVoydPackageAdapter(adapter${i}, ${JSON.stringify(interfaces)}),`,
  );
  const portable = entries.some((e) => "wasm" in e)
    ? ", createPortableVoydPackageAdapter"
    : "";
  return `import { restrictVoydPackageAdapter${portable} } from "@voyd-lang/package-adapter";
${imports.join("\n")}

export const adapters = [
${adapters.join("\n")}
] as const;
`;
};
