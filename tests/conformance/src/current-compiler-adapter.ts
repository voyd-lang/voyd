import {
  grant,
  VoydPanic,
  type CompileOptions,
  type CompileResult,
  type EffectHandler,
} from "@voyd-lang/sdk";
import { CancelledRunError } from "@voyd-lang/sdk/js-host";
import { loadSelfHostedCompiler } from "@voyd-lang/sdk/selfhost";
import type {
  ConformanceCompileResult,
  ConformanceCompilerAdapter,
  ConformanceEffectResponse,
  ConformanceHostInteraction,
} from "./compiler-adapter.js";

export const createCurrentCompilerAdapter =
  async (): Promise<ConformanceCompilerAdapter> =>
    createSdkCompilerAdapter(await loadSelfHostedCompiler());

/** Keep host behavior and diagnostics identical across compiler stages. */
export function createSdkCompilerAdapter(sdk: {
  compile(request: CompileOptions): Promise<CompileResult<unknown>>;
}): ConformanceCompilerAdapter {
  return {
    async measure({ source, entryName, args, optimize }) {
      const result = await sdk.compile({ source, optimize, instrument: true });
      if (!result.success)
        throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
      const report = await result.measure({ entryName, args });
      if (typeof report.value !== "number")
        throw new TypeError("Expected numeric measurement result");
      return { ...report, value: report.value };
    },
    async compile(request): Promise<ConformanceCompileResult> {
      const result = await sdk.compile(request);
      if (!result.success) {
        return {
          success: false,
          diagnostics: result.diagnostics.map((diagnostic) => ({
            code: diagnostic.code,
            message: diagnostic.message,
            phase: diagnostic.phase,
            span: diagnostic.span,
          })),
        };
      }

      return {
        success: true,
        wasm: result.wasm,
        program: {
          async run({ entryName, host }) {
            const interactions: ConformanceHostInteraction[] = [];
            const owner = new AbortController();
            try {
              const grants = Object.entries(host?.effects ?? {}).map(
                ([label, response]) => {
                  // Portable fixtures name a trait and member. Resolve this
                  // pair only inside the selected entry, then grant the ID.
                  const matches = result
                    .inspect({ entryName })
                    .operations.filter(
                      (op) =>
                        op.label.split("::").slice(-2).join("::") === label,
                    );
                  if (matches.length !== 1)
                    throw new Error("Expected one operation for " + label);
                  return grant.handler(
                    matches[0]!.id,
                    createEffectHandler({
                      label,
                      response,
                      interactions,
                      owner,
                    }),
                  );
                },
              );
              const value = await result.run({
                entryName,
                grants,
                signal: owner.signal,
              });
              return { success: true, value, interactions };
            } catch (error) {
              return {
                success: false,
                trap: normalizeRuntimeTrap(error),
                interactions,
              };
            }
          },
        },
      };
    },
  };
}

const createEffectHandler = ({
  label,
  response,
  interactions,
  owner,
}: {
  owner: AbortController;
  label: string;
  response: ConformanceEffectResponse;
  interactions: ConformanceHostInteraction[];
}): EffectHandler =>
  ((
    control: {
      signal: AbortSignal;
      resume(value?: unknown): unknown;
      end(value?: unknown): unknown;
    },
    ...args: unknown[]
  ) => {
    interactions.push({ kind: "effect", label, args });
    if (response.cancelAt === interactions.length) {
      owner.abort("cancelled at host wait");
      if (control.signal.aborted) return new Promise(() => {});
    }
    const answer = control[response.action](response.value);
    return response.cancelAt === undefined ? answer : Promise.resolve(answer);
  }) as EffectHandler;

export const normalizeRuntimeTrap = (
  error: unknown,
): {
  name: string;
  message: string;
  suppressed?: string[];
  span?: { file: string; start: number; end: number };
} => {
  if (error instanceof VoydPanic || error instanceof CancelledRunError) {
    return {
      name: error.name,
      message: error.message,
      span: error instanceof VoydPanic ? error.span : undefined,
      ...(error.suppressed.length
        ? {
            suppressed: error.suppressed.map((e) =>
              e instanceof Error ? e.message : String(e),
            ),
          }
        : {}),
    };
  }
  if (error instanceof WebAssembly.RuntimeError)
    return { name: error.name, message: error.message };
  throw error;
};

export const createConformanceCompilerAdapter = createCurrentCompilerAdapter;
