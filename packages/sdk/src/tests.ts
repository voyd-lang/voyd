import type {
  RunOptions,
  SandboxOptions,
  LifecycleOptions,
} from "@voyd-lang/js-host";
import type { Artifact } from "@voyd-lang/lib/abi.js";

export type TestCase = Artifact["tests"][number];
export type TestResult = {
  test: TestCase;
  status: "passed" | "failed";
  error?: unknown;
  durationMs: number;
};
export type TestRunSummary = {
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  results: TestResult[];
};
export type TestEvent =
  | { type: "discovery:complete"; cases: readonly TestCase[] }
  | { type: "test:start"; test: TestCase }
  | { type: "test:result"; result: TestResult }
  | { type: "run:complete"; summary: TestRunSummary };
export type TestReporter = {
  onEvent(event: TestEvent): void | Promise<void>;
};
export type TestRunOptions = SandboxOptions &
  LifecycleOptions & {
    filter?: (test: TestCase) => boolean;
    reporter?: TestReporter;
  };

export const runTests = async (
  cases: readonly TestCase[],
  run: (options: RunOptions) => Promise<unknown>,
  { filter, reporter, ...grants }: TestRunOptions = {},
): Promise<TestRunSummary> => {
  const start = performance.now();
  const results: TestResult[] = [];
  await reporter?.onEvent({ type: "discovery:complete", cases });
  for (const test of cases) {
    if (filter && !filter(test)) continue;
    grants.signal?.throwIfAborted();
    await reporter?.onEvent({ type: "test:start", test });
    const began = performance.now();
    const outcome = await run({ ...grants, entryName: test.entryName }).then(
      () => ({ status: "passed" as const }),
      (error: unknown) => ({ status: "failed" as const, error }),
    );
    const result = { test, ...outcome, durationMs: performance.now() - began };
    results.push(result);
    await reporter?.onEvent({ type: "test:result", result });
  }
  const total = results.length;
  const failed = results.filter(({ status }) => status === "failed").length;
  const summary = {
    total,
    passed: total - failed,
    failed,
    durationMs: performance.now() - start,
    results,
  };
  await reporter?.onEvent({ type: "run:complete", summary });
  return summary;
};
