import { readFile } from "node:fs/promises";
import type { ScopeInspection } from "@voyd-lang/sdk";
import { inspectArtifact } from "@voyd-lang/sdk/js-host";
import type { ExecutionOptions } from "./commands.js";
import { compilerFor } from "./compiler.js";
import { annotate, checkDiagnostics, providerHint } from "./diagnostics.js";
import { entryFile, json, printValue } from "./files.js";
import { loadProgram, compileSource } from "./execute.js";
import { inspectionPolicy, key, planGrants } from "./grants.js";
import { standardGrants } from "./policy.generated.js";
import { readPolicy, standardGrant } from "./policy.js";

type InspectOptions = ExecutionOptions & {
  entry?: string;
  ast?: boolean;
  ir?: boolean;
  costs?: boolean;
  abi?: boolean;
  wat?: boolean;
  json?: boolean;
};

export async function expand(
  path: string,
  options: Pick<ExecutionOptions, "pkgDir" | "compiler">,
) {
  const file = entryFile(path);
  if (file.endsWith(".wasm")) throw new Error("expand requires Voyd source");
  const compiler = await compilerFor(options.compiler);
  const analysis = await compiler.analyze({
    entryPath: file,
    pkgDirs: options.pkgDir,
  });
  checkDiagnostics(analysis.diagnostics, analysis.sources);
  if (analysis.expansions === undefined)
    throw new Error("This compiler does not support expansion inspection");
  if (analysis.expansions) console.log(analysis.expansions);
}

export async function inspect(path: string, options: InspectOptions) {
  if (options.ast) {
    const file = entryFile(path);
    if (
      file.endsWith(".wasm") ||
      options.opt ||
      options.optLevel ||
      options.pkgDir.length
    )
      throw new Error(
        "--ast expects a source file without compilation options",
      );
    const input = { file, source: await readFile(file, "utf8") };
    const compiler = await compilerFor(options.compiler);
    const tree = await compiler.parse(input);
    checkDiagnostics(tree.diagnostics, { [file]: input.source });
    return console.log(json(tree));
  }
  if (options.costs) {
    const program = await compileSource(entryFile(path), options, {
      explainCosts: true,
    });
    if (!program.costs)
      throw new Error("--costs requires a compiler that supports cost reports");
    if (options.json) return console.log(json(program.costs));
    const sources = program.analysis.sources;
    console.log(
      "Voyd lowering decisions before Wasm post-link. Emitted operations run if reached.",
    );
    for (const cost of program.costs) {
      console.log(
        annotate(
          cost.span,
          `[${cost.certainty} ${cost.kind}] ${cost.owner} (${cost.ty}) ${cost.reason}`,
          { sources },
        ),
      );
      for (const span of cost.related) {
        const label =
          cost.kind === "copy"
            ? "possible later write"
            : cost.kind === "closure"
              ? "captured here"
              : "callee";
        console.log(annotate(span, label, { sources }));
      }
    }
    return;
  }
  if (options.ir) {
    const file = entryFile(path);
    if (file.endsWith(".wasm")) throw new Error("--ir requires Voyd source");
    const compiler = await compilerFor(options.compiler);
    const inputs = { entryPath: file, pkgDirs: options.pkgDir };
    const analysis = await compiler.analyze(inputs);
    checkDiagnostics(analysis.diagnostics, analysis.sources);
    return console.log(json(analysis.view));
  }
  if (options.wat) {
    const program = await compileSource(entryFile(path), options, {
      emitWasmText: options.wat,
    });
    return printValue(program.wasmText);
  }
  const policy = await readPolicy(options, "inspect");
  const { input, artifact } = await loadProgram(path, options);
  if (options.abi) return console.log(json(artifact));
  const selection = { entryName: options.entry };
  const inspection = inspectArtifact(artifact, selection);
  const plan = await planGrants({
    input,
    artifact,
    inspection,
    policy,
    mode: "inspect",
    runtime: options.runtime,
  });
  const report = inspectArtifact(artifact, selection, {
    run: inspectionPolicy(plan.run),
    request: inspectionPolicy(plan.request),
  });
  const providers = Object.fromEntries(plan.providers);
  const unresolved = plan.unresolved;
  if (options.json)
    return console.log(
      json({
        ...report,
        ...selection,
        runtime: options.runtime,
        providers,
        unresolved,
      }),
    );
  console.log(
    `Scope   ${report.scope}\nEntries ${report.scope === "entry" ? options.entry : report.entries.join(", ") || "(none)"}\nHost    ${options.runtime}`,
  );
  describe(report.request ? "Startup" : "Program", report, plan.run.operations);
  if (report.request)
    describe("HTTP requests", report.request, plan.request.operations, true);
  for (const [id, name] of plan.providers)
    console.log(`Provider  ${id}  ${name} (metadata only)`);
  for (const id of unresolved) console.log("Missing provider  " + id);
  console.log(
    "\nPossible requests only. The host checks each call at runtime.",
  );
}

function describe(
  label: string,
  scope: ScopeInspection,
  granted: string[],
  request = false,
) {
  console.log("\n" + label);
  console.log("  Capabilities  " + (scope.capabilities.join(", ") || "(none)"));
  const status = (id: string, via?: string) => {
    const failure = scope.missing.find(
      (item) => item.id === id && item.via === via,
    );
    return !failure
      ? "GRANTED"
      : failure.reason === "contract"
        ? "MISMATCH"
        : "MISSING";
  };
  for (const op of scope.operations) {
    const state = status(op.id);
    console.log(`  ${state}  ${op.id}`);
    const hint = providerHint(op.id, request);
    if (hint) console.log("    " + hint);
    const leaf = standardGrant(op.id);
    if (!leaf || (request && !leaf.request)) continue;
    if (state === "MISSING") {
      const option = request ? "--request-grant" : "--grant";
      const groups = standardGrants
        .filter((g) => g.operations.length > 1 && g.operations.includes(op.id))
        .map((g) => g.names[0]);
      console.log(
        `    ${option} ${leaf.names[0]}${leaf.directory ? ":<relative-path>" : ""}`,
      );
      if (groups.length)
        console.log("    Also included in " + groups.join(", "));
    } else if (state === "GRANTED" && leaf.directory) {
      const paths = granted
        .filter((id) => id.startsWith(op.id + ":"))
        .map((id) => id.slice(op.id.length + 1));
      console.log("    Paths  " + paths.join(", "));
    }
  }
  for (const fn of scope.externals) {
    const id = key(fn);
    console.log(`  ${status(id)}  ${id}`);
    if (fn.capabilities.length)
      console.log("    requires " + fn.capabilities.join(", "));
    for (const missing of scope.missing.filter((item) => item.via === id))
      console.log(`    ${status(missing.id, id)}  ${missing.id} via ${id}`);
  }
  for (const service of scope.services)
    console.log(`  SERVICE  ${service} (requires serve)`);
  if (!scope.requests.length) console.log("  No external requests");
}
