import { realpath } from "node:fs/promises";
import path from "node:path";

export type ProviderFiles = {
  name: string;
  root: string;
  metadata: { native?: string; portable?: string; bindings?: string };
};

/** Apply the same package boundary to builds, verification and execution. */
export const providerFile = async (
  provider: ProviderFiles,
  kind: "native" | "portable" | "bindings",
) => {
  const entry = provider.metadata[kind];
  const suffix =
    kind === "native" ? "/Cargo.toml" : kind === "bindings" ? ".mjs" : ".wasm";
  if (
    typeof entry !== "string" ||
    !entry.startsWith("./") ||
    !entry.endsWith(suffix) ||
    entry
      .slice(2)
      .split("/")
      .some(
        (part) =>
          !part || part === "." || part === ".." || /[\\\0\r\n]/.test(part),
      )
  )
    throw new Error(
      `Invalid ${kind} adapter path for ${provider.name}, expected ./…${suffix}`,
    );
  const file = await realpath(path.resolve(provider.root, entry));
  if (!file.startsWith((await realpath(provider.root)) + path.sep))
    throw new Error(
      `Adapter entry ${entry} must resolve inside its provider package`,
    );
  return file;
};
