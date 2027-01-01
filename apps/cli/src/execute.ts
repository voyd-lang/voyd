import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, resolve } from "node:path";
import { createSdk, VoydExit } from "@voyd-lang/sdk";
import { compilerFor } from "./compiler.js";
import { inspectArtifact, readArtifact } from "@voyd-lang/sdk/js-host";
import type { InvocationOptions, SourceOptions } from "./commands.js";
import {
  checkCompilation,
  checkDiagnostics,
  InvocationFailure,
} from "./diagnostics.js";
import { entryFile, printValue } from "./files.js";
import { planGrants, withGrants } from "./grants.js";
import { readAuthConfig, readPolicy } from "./policy.js";
import type { ListenerOptions } from "./serve.js";

/** Run and serve resolve the same artifact before selecting providers. */
export async function execute(
  path: string,
  options: InvocationOptions,
  listener?: ListenerOptions,
) {
  const mode = listener ? "serve" : "run";
  const policy = await readPolicy(options, mode);
  const { input, wasm, module, artifact, sources } = await loadProgram(
    path,
    options,
    { instrument: options.measure },
  );
  if (options.measure && !artifact.instrument)
    throw new Error("Measurement requires a module built with --instrument");
  const inspection = inspectArtifact(artifact, { entryName: options.entry });
  const arity = artifact.exports[options.entry]!.params.length;
  const supplied = options.args?.values.length ?? 0;
  if (arity !== supplied)
    throw new Error(
      `${options.entry} expected ${arity} arguments, got ${supplied}`,
    );
  const plan = await planGrants({
    input,
    artifact,
    policy,
    inspection,
    runtime: options.runtime,
    mode,
  });
  const context = {
    input,
    wasm,
    module,
    plan,
    sources,
    debug: options.debug,
    logLevel: options.logLevel,
    storage: options.storage,
    machineOutput: options.measure,
  };
  if (options.runtime === "native") {
    const { runNative } = await import("./native.js");
    return runNative(context, options, listener);
  }
  const call = {
    entryName: options.entry,
    args: options.args?.values,
    argsFormat: "json" as const,
  };
  try {
    const auth = listener?.auth
      ? await readAuthConfig(listener.auth)
      : undefined;
    await withGrants(
      { ...context, authPath: auth?.path },
      async (run, request) => {
        if (listener) {
          const { serve } = await import("./serve.js");
          return serve({ context, listener, call, run, request, auth });
        }
        const sandbox = createSdk().sandbox({
          grants: run.grants,
          limits: run.limits,
        });
        const invocation = {
          ...call,
          onDetachedFailure: run.onDetachedFailure,
        };
        const value = options.measure
          ? await sandbox.measure(module, invocation)
          : await sandbox.run(module, invocation);
        printValue(value);
      },
    );
  } catch (error) {
    if (error instanceof VoydExit) {
      process.exitCode = error.code & 0xff;
      return;
    }
    throw new InvocationFailure(error, sources, wasm);
  }
}

type EmitOptions = {
  explainCosts?: boolean;
  instrument?: boolean;
  emitWasmText?: boolean;
};

export async function loadProgram(
  path: string,
  options: SourceOptions,
  emit: EmitOptions = {},
) {
  const input = entryFile(path);
  const raw = extname(input) === ".wasm";
  if (
    raw &&
    (options.compiler ||
      options.opt ||
      options.optLevel ||
      options.pkgDir.length ||
      emit.emitWasmText ||
      emit.explainCosts)
  )
    throw new Error(
      "Source compilation options cannot be used with an existing .wasm file",
    );
  const compiled = raw ? undefined : await compileSource(input, options, emit);
  const wasm = compiled?.wasm ?? (await readFile(input));
  const module =
    compiled?.module ?? (await WebAssembly.compile(Uint8Array.from(wasm)));
  return {
    input,
    wasm,
    module,
    artifact: readArtifact(module),
    sources: compiled?.analysis.sources,
  };
}

export async function compileSource(
  input: string,
  options: SourceOptions,
  emit: EmitOptions = {},
) {
  if (extname(input) === ".wasm")
    throw new Error("Expected Voyd source. Use inspect for compiled Wasm.");
  const compiler = await compilerFor(options.compiler);
  const result = await compiler.compile({
    entryPath: input,
    pkgDirs: options.pkgDir,
    optimizationLevel: options.opt ? "release" : options.optLevel,
    ...emit,
  });
  checkCompilation(result);
  return result;
}

export async function check(path: string, options: SourceOptions) {
  const input = entryFile(path);
  if (extname(input) === ".wasm")
    throw new Error("Expected Voyd source. Use inspect for compiled Wasm.");
  const compiler = await compilerFor(options.compiler);
  const result = await compiler.check({
    entryPath: input,
    pkgDirs: options.pkgDir,
    optimizationLevel: options.opt ? "release" : options.optLevel,
  });
  checkDiagnostics(result.diagnostics, result.sources);
  console.log(`Checked ${input}`);
}

export async function document(
  path: string,
  {
    pkgDir,
    format,
    out,
    namespace,
    compiler,
  }: {
    compiler?: string;
    pkgDir: string[];
    format: "json" | "html";
    out?: string;
    namespace?: string;
  },
) {
  const { generateDocumentation } =
    await import("@voyd-lang/sdk/doc-generation");
  const target = resolve(out ?? `docs.${format}`);
  const { content, diagnostics, pages } = await generateDocumentation({
    htmlFileName: basename(target),
    entryPath: resolve(path),
    pkgDirs: pkgDir,
    format,
    namespace,
    compiler,
  });
  checkDiagnostics(diagnostics);
  await mkdir(dirname(target), { recursive: true });
  for (const [name, html] of pages) {
    await writeFile(resolve(dirname(target), name), html);
  }
  await writeFile(target, content);
  console.log(target);
}
