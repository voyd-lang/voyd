import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { build } from "vite";

it("builds the production browser entry without Node modules or filesystem shims", async () => {
  const configFile = fileURLToPath(
    new URL("../../../../vite.config.ts", import.meta.url),
  );
  const result = await build({
    configFile,
    build: { write: false },
    logLevel: "error",
  });
  const outputs = Array.isArray(result) ? result : [result];
  const chunks = outputs.flatMap((output) =>
    "output" in output
      ? output.output.filter((file) => file.type === "chunk")
      : [],
  );
  expect(chunks.some(({ exports }) => exports.includes("createSdk"))).toBe(
    true,
  );
  const dependencies = chunks.flatMap((chunk) => [
    ...chunk.imports,
    ...chunk.dynamicImports,
    ...Object.keys(chunk.modules),
  ]);
  expect(
    dependencies.filter((name) => /^node:|browser-external/.test(name)),
  ).toEqual([]);
});
