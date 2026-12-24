import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { buildComponent } from "@voyd-lang/sdk/component";

export async function buildAdapter(
  input: string,
  output: string,
  check: boolean,
) {
  const path = resolve(output);
  if (path === resolve(input) || !path.endsWith(".wasm"))
    throw new Error("Choose a separate .wasm component output");
  const { bytes, bindings } = await buildComponent(await readFile(input));
  if (!check) await mkdir(dirname(path), { recursive: true });
  const emit = async (file: string, content: Uint8Array | string) => {
    if (!check) return writeFile(file, content);
    const existing = await readFile(file).catch(() => undefined);
    if (!existing?.equals(Buffer.from(content)))
      throw new Error("Missing or stale adapter output " + file);
  };
  await emit(path, bytes);
  await emit(path + ".mjs", bindings);
  console.log(path);
}
