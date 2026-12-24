import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  VOYD_PACKAGE_ADAPTER_ABI,
  voydInterfaceFingerprint,
  type VoydPackageAdapterContract,
} from "@voyd-lang/package-adapter";
import { createSdk, findVoydPackageAdapterSpecifiers } from "@voyd-lang/sdk";
import { renderBindings, renderRegistry } from "./bindings/typescript.js";
import { renderWit } from "./bindings/wit.js";
import { renderRust } from "./bindings/rust.js";
import { checkCompilation } from "./diagnostics.js";
import { entryFile, json } from "./files.js";

export const generate = async ({
  kind,
  path,
  out,
  pkgDirs,
}: {
  kind: "adapter" | "registry";
  path: string;
  out?: string;
  pkgDirs: string[];
}) => {
  const entryPath = entryFile(path, kind === "adapter");
  const result = await createSdk().compile({ entryPath, pkgDirs });
  checkCompilation(result);

  const functions = result.external.functions;
  const interfaceIds = [
    ...new Set(functions.map((fn) => fn.interfaceId)),
  ].sort();
  if (kind === "registry") {
    const specifiers = await findVoydPackageAdapterSpecifiers({
      interfaceIds,
      startDir: dirname(entryPath),
    });
    const target = resolve(out ?? "generated/voyd-adapters.ts");
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, renderRegistry(specifiers, interfaceIds));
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
  await mkdir(target, { recursive: true });
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      writeFile(join(target, name), content),
    ),
  );
  console.log(target);
};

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
