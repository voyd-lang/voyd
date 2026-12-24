import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createSdk } from "@voyd-lang/sdk";
import type { Options } from "./commands.js";
import {
  checkCompilation,
  checkDiagnostics,
  InvocationFailure,
} from "./diagnostics.js";
import { entryFile, json, printValue } from "./files.js";
import { withGrants } from "./grants.js";

export const execute = async (
  path: string,
  options: Options,
): Promise<void> => {
  const modes = [
    options.run || options.measure,
    options.check,
    options.runWasm,
    options.emitParserAst,
    options.emitIrAst,
    options.emitAbi,
    options.emitWasm,
    options.emitWasmText,
  ];
  if (modes.filter(Boolean).length > 1) {
    throw new Error(
      "Select one operation (run, check, run-wasm or one output format)",
    );
  }
  if (
    options.runtime === "native" &&
    (options.run || options.runWasm || options.measure)
  ) {
    const { runNative } = await import("./native.js");
    return runNative(path, options);
  }
  const sdk = createSdk();
  const call = {
    entryName: options.entry,
    args: options.args?.values,
    argsFormat: "json" as const,
  };
  if (options.runWasm) {
    const file = resolve(path);
    const wasm = await readFile(file);
    return withGrants(file, { ...options, wasm }, async (grants) => {
      printValue(await sdk.run({ wasm, ...call, ...grants }));
    });
  }

  const entryPath = entryFile(path);
  if (options.emitParserAst) {
    const { parse } = await import("@voyd-lang/sdk/compiler");
    const source = await readFile(entryPath, "utf8");
    console.log(json(parse({ file: entryPath, source })));
    return;
  }

  const result = await sdk.compile({
    entryPath,
    pkgDirs: options.pkgDir,
    optimizationLevel: options.opt ? "release" : options.optLevel,
    emitWasmText: options.emitWasmText,
    instrument: options.measure,
  });
  checkCompilation(result);

  if (options.emitIrAst) return console.log(json(result.analysis.view));
  if (options.emitAbi) return console.log(json(result.artifact));
  if (options.emitWasmText) return printValue(result.wasmText);
  if (options.emitWasm) {
    process.stdout.write(result.wasm);
    return;
  }
  if (options.run || options.measure) {
    return withGrants(
      entryPath,
      {
        ...options,
        wasm: result.wasm,
        machineOutput: options.measure,
        sources: result.analysis.sources,
      },
      async (grants) => {
        const invoke = { ...call, ...grants };
        const value = options.measure
          ? await result.measure(invoke)
          : await result.run(invoke);
        printValue(value);
      },
    ).catch((cause: unknown) => {
      throw new InvocationFailure(cause, result.analysis.sources, result.wasm);
    });
  }
  console.log(`Checked ${entryPath}`);
};

export const document = async (
  path: string,
  { pkgDir }: Options,
  {
    format,
    out,
    namespace,
  }: { format: "json" | "html"; out?: string; namespace?: string },
): Promise<void> => {
  const { generateDocumentation } =
    await import("@voyd-lang/sdk/doc-generation");
  const { content, diagnostics } = await generateDocumentation({
    entryPath: resolve(path),
    pkgDirs: pkgDir,
    format,
    namespace,
  });
  checkDiagnostics(diagnostics);
  const target = resolve(out ?? `docs.${format}`);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
  console.log(target);
};
