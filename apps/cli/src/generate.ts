import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  VOYD_PACKAGE_ADAPTER_ABI,
  readPortableVoydPackageAdapterContract,
  voydInterfaceFingerprint,
  type VoydPackageAdapterContract,
} from "@voyd-lang/package-adapter";
import { createSdk, findVoydBrowserPackageProviders } from "@voyd-lang/sdk";
import { renderBindings, renderRegistry } from "./bindings/typescript.js";
import { componentBindings, renderWit } from "@voyd-lang/sdk/component";
import { renderRust } from "./bindings/rust.js";
import { checkCompilation } from "./diagnostics.js";
import { entryFile, json } from "./files.js";

export const generate = async ({
  kind,
  path,
  out,
  check,
  portable,
  pkgDirs,
}: {
  kind: "adapter" | "registry";
  path: string;
  out?: string;
  check?: boolean;
  portable?: string;
  pkgDirs: string[];
}) => {
  if (portable && (kind !== "adapter" || !check))
    throw new Error("--portable requires generate adapter --check");
  const entryPath = entryFile(path, kind === "adapter");
  const result = await createSdk().compile({ entryPath, pkgDirs });
  checkCompilation(result);

  const functions = result.external.functions;
  const interfaceIds = [
    ...new Set(functions.map((fn) => fn.interfaceId)),
  ].sort();
  if (kind === "registry") {
    const providers = await findVoydBrowserPackageProviders({
      interfaceIds,
      startDir: dirname(entryPath),
    });
    const target = resolve(out ?? "generated/voyd-adapters.ts");
    const entries = await Promise.all(
      providers.map(async (provider, i) => {
        if (provider.kind === "javascript") return provider;
        const bytes = await readFile(provider.file);
        const descriptor = readPortableVoydPackageAdapterContract(bytes);
        for (const id of provider.interfaces)
          if (!descriptor.interfaces.some((entry) => entry.interfaceId === id))
            throw new Error(`Missing interface ${id} in ${provider.file}`);
        const file = basename(target) + "." + i + ".mjs";
        const glue = await componentBindings(bytes);
        await output(join(dirname(target), file), glue, check);
        await output(
          join(dirname(target), file.slice(0, -4) + ".d.mts"),
          bindingTypes,
          check,
        );
        return {
          bindings: "./" + file,
          interfaces: provider.interfaces,
          wasm: bytes.toString("base64"),
        };
      }),
    );
    await output(target, renderRegistry(entries), check);
    console.log(target);
    return;
  }

  if (functions.length === 0) {
    throw new Error(
      `No @external declarations found in the public API of ${entryPath}`,
    );
  }
  const contract: VoydPackageAdapterContract = {
    abiVersion: VOYD_PACKAGE_ADAPTER_ABI,
    packageName: await packageName(entryPath),
    interfaces: interfaceIds.map((interfaceId) => ({
      interfaceId,
      fingerprint: voydInterfaceFingerprint(
        functions.filter((fn) => fn.interfaceId === interfaceId),
      ),
    })),
    functions,
  };

  const files = {
    "contract.json": json(contract) + "\n",
    ...renderBindings(contract),
    ...renderWit(functions),
    ...(await renderRust(contract)),
  };
  const target = resolve(out ?? "generated/voyd-adapter");
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      output(join(target, name), content, check),
    ),
  );
  if (check) {
    const obsolete = (await readdir(target)).filter(
      (name) =>
        /^(?:interface(?:-\d+)?\.wit|voyd_portable\.rs)$/.test(name) &&
        !Object.hasOwn(files, name),
    );
    if (obsolete.length)
      throw new Error(
        `Remove obsolete bindings from ${target}: ${obsolete.join(", ")}`,
      );
  }
  if (portable) {
    const bytes = await readFile(portable);
    const embedded = readPortableVoydPackageAdapterContract(bytes);
    if (
      JSON.stringify(embedded.interfaces) !==
      JSON.stringify(contract.interfaces)
    )
      throw new Error(
        `Stale contract in ${portable}. Rebuild the portable adapter.`,
      );
    const glue = await componentBindings(bytes);
    if (existsSync(portable + ".mjs"))
      await output(portable + ".mjs", glue, true);
  }
  console.log(target);
};

async function output(path: string, content: string, check?: boolean) {
  if (check) {
    if (!existsSync(path) || (await readFile(path, "utf8")) !== content)
      throw new Error(
        `Missing or stale generated file ${path}. Run generate without --check.`,
      );
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

const packageName = async (file: string): Promise<string> => {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const { name } = JSON.parse(await readFile(manifest, "utf8"));
      if (typeof name === "string" && name.trim()) return name;
    }
    if (dir === dirname(dir)) return basename(file, ".voyd");
  }
};

const bindingTypes = `import type { ComponentBindings } from "@voyd-lang/package-adapter";
export declare const instantiate: ComponentBindings["instantiate"];
`;
