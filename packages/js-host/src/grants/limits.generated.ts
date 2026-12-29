// Generated from apps/cli/policy.voyd by npm run generate:grants. Do not edit.

export type ExecutionLimits = Readonly<{
  /** Hard wall-clock deadline. Requires an isolated SDK worker. */
  timeoutMs?: number;
  /** Cumulative child and detached task creations, excluding the root. */
  maxTasks?: number;
  /** UTF-8 bytes in stdout, stderr and log messages before host filtering. */
  maxOutputBytes?: number;
}>;

export const executionLimitRules = Object.freeze({
  timeoutMs: Object.freeze({ min: 1, max: 2147483647, http: false }),
  maxTasks: Object.freeze({ min: 0, max: 9007199254740991, http: true }),
  maxOutputBytes: Object.freeze({ min: 0, max: 9007199254740991, http: true }),
} satisfies Record<
  keyof ExecutionLimits,
  { min: number; max: number; http: boolean }
>);
