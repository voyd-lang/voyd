import { readPolicy } from "./policy.js";
import { resolve } from "node:path";
import { runTestCases, type Span, type TestRunSummary } from "@voyd-lang/sdk";
import { compilerFor } from "./compiler.js";
import type { ExecutionOptions, Shard } from "./commands.js";
import {
  checkCompilation,
  locate,
  reportError,
  runtimeSpan,
} from "./diagnostics.js";
import { json, discoverTests } from "./files.js";
import { planGrants, withGrants } from "./grants.js";

type TestOptions = {
  reporter: "default" | "minimal" | "silent" | "json";
  list?: boolean;
  filter?: string;
  exact?: string;
  failEmptyTests?: boolean;
  shard?: Shard;
};

type Report = {
  title: string;
  location: { file: string; line: number; column: number };
  status: "listed" | "passed" | "failed";
  error?: string;
};

export const test = async (
  path: string,
  options: ExecutionOptions & TestOptions,
): Promise<void> => {
  const policy = await readPolicy(options, "test");
  const sdk = await compilerFor(options.compiler);
  const reports: Report[] = [];
  const files = await discoverTests(resolve(path), options.shard);
  const { exact, filter, list, reporter } = options;
  const human = reporter === "default" || reporter === "minimal";
  const matches = ({ title }: { title: string }) =>
    (exact === undefined || title === exact) &&
    (!filter || title.includes(filter));

  for (const entryPath of files) {
    const result = await sdk.compile({
      entryPath,
      pkgDirs: options.pkgDir,
      includeTests: true,
      testScope: "entry",
      optimizationLevel: options.opt ? "release" : options.optLevel,
    });
    checkCompilation(result);
    const selected = result.tests.filter(matches);
    if (!selected.length) continue;
    const location = (span: Span) => {
      const { file, line, column } = locate(
        span,
        result.analysis.sources?.[span.file] ?? "",
      );
      return { file, line, column };
    };
    if (list) {
      for (const item of selected) {
        reports.push({
          title: item.title,
          status: "listed",
          location: location(item.span),
        });
        if (human) console.log(item.title);
      }
      continue;
    }
    const plan = await planGrants({
      input: entryPath,
      runtime: options.runtime,
      artifact: result.artifact,
      policy,
      mode: "test",
      tests: selected,
    });
    const context = {
      input: entryPath,
      plan,
      wasm: result.wasm,
      module: result.module,
      debug: options.debug,
      logLevel: options.logLevel,
      storage: options.storage,
      authAdapters: options.authAdapters,
      machineOutput: reporter === "json",
      sources: result.analysis.sources,
    };
    let run: TestRunSummary;
    if (options.runtime === "native") {
      const { testNative } = await import("./native.js");
      run = await testNative(context, selected);
    } else if (options.storage) {
      // As on native, only persistent LMDB data survives between cases.
      run = await runTestCases(selected, ({ entryName }) =>
        withGrants(context, (authority) =>
          result.run({ ...authority, entryName }),
        ),
      );
    } else {
      run = await withGrants(context, (authority) =>
        result.runTests({ ...authority, filter: matches }),
      );
    }
    for (const { test: item, status, error } of run.results) {
      const title = item.title;
      const span = runtimeSpan(error) ?? item.span;
      reports.push({
        title,
        status,
        location: location(span),
        error: error ? String(error) : undefined,
      });
      if (status === "failed" && human) {
        console.error(`FAIL ${title}`);
        reportError(error, {
          fallback: item.span,
          debug: options.debug,
          wasm: result.wasm,
          sources: result.analysis.sources,
        });
      }
      if (status === "passed" && reporter === "default")
        console.log(`PASS ${title}`);
    }
  }

  const total = reports.length;
  const passed = reports.filter(({ status }) => status === "passed").length;
  const failed = reports.filter(({ status }) => status === "failed").length;
  if (reporter === "json")
    console.log(json({ total, passed, failed, results: reports }));
  if (total === 0) {
    if (human)
      console.log(`[discovery] No tests found for target: ${resolve(path)}`);
    if (options.failEmptyTests || exact !== undefined || filter !== undefined)
      process.exitCode = 1;
    return;
  }
  if (human && !list)
    console.log(`passed ${passed}, failed ${failed} (${total} total)`);
  if (failed) process.exitCode = 1;
};
