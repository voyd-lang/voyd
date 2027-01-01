import { readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { moduleResolve } from "import-meta-resolve";
import type { StorageFactory } from "./storage/index.js";
import { providerFile } from "./provider-files.js";
import {
  createPortableVoydPackageAdapter,
  isVoydPackageAdapter,
  restrictVoydPackageAdapter,
  VOYD_PACKAGE_ADAPTER_ABI,
  type VoydPackageAdapter,
} from "@voyd-lang/package-adapter";
import { externalContracts, readArtifact } from "@voyd-lang/js-host";

type Lookup = {
  interfaceIds: readonly string[];
  startDir?: string;
  providers?: ReadonlyMap<string, string>;
};
type AdapterMetadata = {
  abi?: number;
  interfaces?: string[];
  browser?: string;
  node?: string;
  native?: string;
  portable?: string;
  bindings?: string;
  default?: string;
};
type Provider = {
  name: string;
  root: string;
  metadata: AdapterMetadata;
  grants: string[];
};

export type VoydNativePackageProvider = {
  name: string;
  interfaces: string[];
  kind: "native" | "portable";
  file: string;
};

/** Metadata for a host planning a policy. No package entry point or build
 * script runs. Omitted interfaces have no installed provider for this host. */
export async function describeVoydPackageAdapters({
  interfaceIds,
  startDir = process.cwd(),
  runtime,
}: Lookup & { runtime: "node" | "native" }) {
  const installed = await findProviders(interfaceIds, startDir, {
    optional: true,
  });
  return installed.flatMap(({ name, grants, metadata }) => {
    const platform =
      metadata[runtime] ?? (runtime === "node" ? metadata.default : undefined);
    if (platform === undefined && metadata.portable === undefined) return [];
    return grants.map((interfaceId) => ({
      interfaceId,
      name,
      portable: platform === undefined,
    }));
  });
}

/** Resolve data only. A native build may execute trusted Rust build scripts,
 * so do not include any interface that the caller has not selected. */
export const findVoydNativePackageProviders = async ({
  interfaceIds,
  startDir = process.cwd(),
  providers: expected,
  wasm,
}: Lookup & { wasm: Uint8Array | WebAssembly.Module }): Promise<
  VoydNativePackageProvider[]
> => {
  if (!interfaceIds.length) return [];
  const required = await requiredInterfaces(wasm);
  const providers = await findProviders(
    interfaceIds.filter((id) => required.has(id)),
    startDir,
    { expected },
  );
  return Promise.all(
    providers.map(async (provider) => {
      const kind =
        provider.metadata.native !== undefined ? "native" : "portable";
      if (provider.metadata[kind] === undefined)
        throw new Error(
          `Package ${provider.name} has no native or portable adapter for ${provider.grants.join(", ")}. For a JavaScript provider use --runtime node.`,
        );
      return {
        name: provider.name,
        interfaces: provider.grants,
        kind,
        file: await providerFile(provider, kind),
      };
    }),
  );
};

/** Loading an installed JS adapter executes trusted package code. Only the
 * embedding host may nominate interfaces. A module can narrow, never add,
 * grants. Compilation, test discovery and ordinary run never import adapters. */
export const loadVoydPackageAdapters = async ({
  interfaceIds,
  startDir = process.cwd(),
  providers: expected,
  wasm,
}: Lookup & { wasm?: Uint8Array | WebAssembly.Module }): Promise<
  VoydPackageAdapter[]
> => {
  const required = wasm && (await requiredInterfaces(wasm));
  const grants = interfaceIds.filter((id) => !required || required.has(id));
  const providers = await findProviders(grants, startDir, { expected });
  return Promise.all(
    providers.map((provider) => loadAdapter(provider, startDir)),
  );
};

/** Metadata-only lookup for generating a static browser import registry. */
export const findVoydBrowserPackageProviders = async ({
  interfaceIds,
  startDir = process.cwd(),
}: Lookup) =>
  Promise.all(
    (await findProviders(interfaceIds, startDir)).map(async (provider) => ({
      interfaces: provider.grants,
      ...(usePortable(provider, "browser")
        ? {
            kind: "portable" as const,
            file: await providerFile(provider, "portable"),
            bindings:
              provider.metadata.bindings === undefined
                ? undefined
                : await providerFile(provider, "bindings"),
          }
        : {
            kind: "javascript" as const,
            specifier: specifier(provider, "browser"),
          }),
    })),
  );

/** JavaScript-only convenience for bundlers that need module specifiers. */
export const findVoydPackageAdapterSpecifiers = async ({
  interfaceIds,
  startDir = process.cwd(),
}: Lookup): Promise<string[]> =>
  (await findProviders(interfaceIds, startDir))
    .map((provider) => specifier(provider, "browser"))
    .sort();

const requiredInterfaces = async (input: Uint8Array | WebAssembly.Module) => {
  const module =
    input instanceof WebAssembly.Module
      ? input
      : await WebAssembly.compile(Uint8Array.from(input));
  return new Set(
    externalContracts(readArtifact(module)).map(
      ({ interfaceId }) => interfaceId,
    ),
  );
};

const findProviders = async (
  ids: readonly string[],
  startDir: string,
  {
    expected,
    optional,
  }: { expected?: ReadonlyMap<string, string>; optional?: boolean } = {},
): Promise<Provider[]> => {
  if (ids.length === 0) return [];
  const requested = new Set(ids);
  const byInterface = new Map<string, Provider>();
  const seen = new Set<string>();
  for (const directory of collectNodeModulesDirs(startDir)) {
    for (const name of await packageNames(directory)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const root = path.join(directory, name);
      const metadata = await adapterMetadata(root);
      if (!Array.isArray(metadata?.interfaces)) continue;
      const grants = metadata.interfaces.filter((id) => requested.has(id));
      if (!grants.length) continue;
      if (metadata.abi !== VOYD_PACKAGE_ADAPTER_ABI) {
        throw new Error(
          `Voyd package adapter ${name} declares unsupported ABI ${metadata.abi}`,
        );
      }
      const provider = { name, root, metadata, grants };
      for (const id of grants) {
        const pin = expected?.get(id);
        if (pin !== undefined && name !== pin)
          throw new Error(`Expected provider ${pin} for ${id}, found ${name}`);
        const existing = byInterface.get(id);
        if (existing) {
          throw new Error(
            `Multiple installed Voyd package adapters provide ${id}: ${existing.name}, ${name}`,
          );
        }
        byInterface.set(id, provider);
      }
    }
  }
  const missing = ids.filter((id) => !byInterface.has(id));
  if (missing.length && !optional)
    throw new Error(
      `Missing installed Voyd package adapters for interfaces: ${missing.join(", ")}`,
    );
  return [...new Set(byInterface.values())];
};

const usePortable = ({ metadata }: Provider, target: "node" | "browser") =>
  metadata[target] === undefined &&
  metadata.default === undefined &&
  metadata.portable !== undefined;

const loadAdapter = async (
  provider: Provider,
  startDir: string,
): Promise<VoydPackageAdapter> => {
  if (usePortable(provider, "node")) {
    const file = await providerFile(provider, "portable");
    const bytes = await readFile(file);
    const trusted =
      provider.metadata.bindings === undefined
        ? undefined
        : pathToFileURL(await providerFile(provider, "bindings"));
    const { loadComponentBindings } = await import("./component.js");
    const adapter = createPortableVoydPackageAdapter(
      bytes,
      await loadComponentBindings(bytes, trusted),
    );
    return grantedAdapter(adapter, provider, file);
  }
  const { entry, loaded } = await loadNodeProvider(provider, startDir);
  if (!isVoydPackageAdapter(loaded)) {
    throw new Error(
      `Expected ${entry} to default-export a Voyd package adapter`,
    );
  }
  return grantedAdapter(loaded, provider, entry);
};

async function loadNodeProvider(provider: Provider, startDir: string) {
  const entry = specifier(provider, "node");
  const parent = pathToFileURL(path.resolve(startDir, "__voyd__.mjs"));
  const url = resolveEntry(entry, parent);
  if (
    url.protocol !== "file:" ||
    !(await realpath(fileURLToPath(url))).startsWith(
      (await realpath(provider.root)) + path.sep,
    )
  ) {
    throw new Error(
      `Adapter entry ${entry} must resolve inside its provider package`,
    );
  }
  return { entry, loaded: (await import(url.href)).default as unknown };
}

/** Storage uses the same package boundaries as external adapters. Only the
 * named, host-selected package is considered. A nearer installation shadows
 * every outer installation, even if the nearer declaration is invalid. */
export async function findStorageAdapter(name: string, startDir: string) {
  if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))
    throw new Error("Expected an installed storage package name");
  for (const directory of collectNodeModulesDirs(startDir)) {
    const root = path.join(directory, name);
    let manifest;
    try {
      manifest = JSON.parse(
        await readFile(path.join(root, "package.json"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const metadata = manifest?.voyd?.storage;
    if (manifest?.name !== name || metadata?.abi !== 1)
      throw new Error("Expected voyd.storage ABI 1 in " + name);
    const provider = { name, root, metadata, grants: [] };
    return {
      async node(): Promise<StorageFactory> {
        if (typeof metadata.node !== "string")
          throw new Error("No Node storage adapter in " + name);
        const { loaded } = await loadNodeProvider(provider, startDir);
        if (typeof loaded !== "function")
          throw new Error("Expected a storage factory in " + name);
        return loaded as StorageFactory;
      },
      native: () => providerFile(provider, "native"),
    };
  }
  throw new Error("Missing installed storage package " + name);
}

const grantedAdapter = (
  loaded: VoydPackageAdapter,
  provider: Provider,
  entry: string,
) => {
  for (const id of provider.grants) {
    if (!Object.hasOwn(loaded.implementation, id))
      throw new Error(`Missing interface ${id} in ${entry}`);
  }
  return restrictVoydPackageAdapter(loaded, provider.grants);
};

const resolveEntry = (entry: string, parent: URL): URL => {
  try {
    return moduleResolve(entry, parent);
  } catch (error) {
    // The checkout exposes its TypeScript entry before the first build.
    if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND")
      throw error;
    return moduleResolve(entry, parent, new Set(["node", "voyd-source"]));
  }
};

const specifier = (
  { name, metadata }: Provider,
  runtime: "node" | "browser",
): string => {
  const entry = metadata[runtime] ?? metadata.default;
  if (!entry || typeof entry !== "string")
    throw new Error(`Missing ${runtime} adapter entry for ${name}`);
  const resolved = entry.startsWith("./") ? `${name}/${entry.slice(2)}` : entry;
  if (
    (resolved !== name && !resolved.startsWith(`${name}/`)) ||
    resolved
      .split("/")
      .some(
        (part) =>
          !part || part === "." || part === ".." || !/^[\w@.-]+$/.test(part),
      )
  ) {
    throw new Error(`Invalid adapter specifier for ${name}`);
  }
  return resolved;
};

export const collectNodeModulesDirs = (startDir: string): string[] => {
  const dirs: string[] = [];
  for (let dir = path.resolve(startDir); ; dir = path.dirname(dir)) {
    dirs.push(path.join(dir, "node_modules"));
    if (dir === path.dirname(dir)) return dirs;
  }
};

const packageNames = async (directory: string): Promise<string[]> => {
  const names: string[] = [];
  for (const entry of await directories(directory)) {
    if (entry.startsWith("@")) {
      for (const child of await directories(path.join(directory, entry)))
        names.push(`${entry}/${child}`);
    } else if (!entry.startsWith(".")) {
      names.push(entry);
    }
  }
  return names.sort();
};

const directories = async (directory: string) => {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map(({ name }) => name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

const adapterMetadata = async (
  root: string,
): Promise<AdapterMetadata | undefined> => {
  try {
    return JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
      ?.voyd?.adapter;
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return;
    throw error;
  }
};
