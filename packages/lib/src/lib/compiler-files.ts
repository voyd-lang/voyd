import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Read the whole compiler set before instantiation. Explicit standalone
 * SDK inputs may omit build.json. A present manifest is always binding. */
export async function readCompilerFiles(
  path: string,
  {
    allowStandalone = false,
    manifestHash,
  }: {
    allowStandalone?: boolean;
    manifestHash?: string;
  } = {},
) {
  const root = dirname(resolve(path));
  const file = (name: string) => readFile(resolve(root, name));
  const fail = (message: string) =>
    new Error(
      `${message} in ${root}. Restore the compiler, runtime.wasm, runtime-instrumented.wasm and build.json from one verified build.`,
    );
  const stamp = await file("build.json").catch(optional);
  if (!stamp && (!allowStandalone || manifestHash))
    throw fail("Missing compiler manifest build.json");
  if (stamp && manifestHash && digest(stamp) !== manifestHash)
    throw fail("Pinned seed manifest build.json has changed");
  let build: Manifest | undefined;
  if (stamp) {
    try {
      const value = JSON.parse(stamp.toString("utf8"));
      if (
        !value ||
        typeof value.compiler !== "string" ||
        typeof value.runtime !== "string" ||
        !(
          typeof value.instrumented === "string" ||
          (allowStandalone && value.instrumented === null)
        )
      )
        throw fail("Incomplete compiler manifest build.json");
      build = value;
    } catch (error) {
      if (error instanceof SyntaxError)
        throw fail("Malformed compiler manifest build.json");
      throw error;
    }
  }
  const [compiler, runtime, instrumentedRuntime] = await Promise.all([
    readFile(path).catch(optional),
    file("runtime.wasm").catch(optional),
    build?.instrumented === null
      ? undefined
      : file("runtime-instrumented.wasm").catch(optional),
  ]);
  if (!compiler) throw fail("Missing compiler " + path);
  if (!runtime) throw fail("Missing runtime.wasm");
  if (build) {
    if (digest(compiler) !== build.compiler)
      throw fail("The selected compiler has changed");
    if (digest(runtime) !== build.runtime)
      throw fail("The selected compiler's runtime has changed");
    if (build.instrumented !== null) {
      if (!instrumentedRuntime) throw fail("Missing runtime-instrumented.wasm");
      if (digest(instrumentedRuntime) !== build.instrumented)
        throw fail("The selected compiler's instrumented runtime has changed");
    }
  }
  return { compiler, runtime, instrumentedRuntime, build };
}

type Manifest = {
  compiler: string;
  runtime: string;
  instrumented: string | null;
  version?: string;
  abi?: string;
  runtimeObjectVersion?: number;
};

function optional(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
}

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
