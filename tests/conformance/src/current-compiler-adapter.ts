import { createSdk, VoydPanic, type EffectHandler } from "@voyd-lang/sdk";
import type {
  ConformanceCompileResult,
  ConformanceCompilerAdapter,
  ConformanceEffectResponse,
  ConformanceHostInteraction,
} from "./compiler-adapter.js";

export const createCurrentCompilerAdapter = (): ConformanceCompilerAdapter => {
  const sdk = createSdk();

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
            const handlersByLabelSuffix = Object.fromEntries(
              Object.entries(host?.effects ?? {}).map(([label, response]) => [
                label,
                createEffectHandler({ label, response, interactions }),
              ]),
            );

            try {
              const value = await result.run({
                entryName,
                ...(Object.keys(handlersByLabelSuffix).length > 0
                  ? { handlersByLabelSuffix }
                  : {}),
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
};

const createEffectHandler = ({
  label,
  response,
  interactions,
}: {
  label: string;
  response: ConformanceEffectResponse;
  interactions: ConformanceHostInteraction[];
}): EffectHandler =>
  ((
    control: {
      resume(value?: unknown): unknown;
      end(value?: unknown): unknown;
    },
    ...args: unknown[]
  ) => {
    interactions.push({ kind: "effect", label, args });
    return control[response.action](response.value);
  }) as EffectHandler;

export const normalizeRuntimeTrap = (
  error: unknown,
): {
  name: string;
  message: string;
  span?: { file: string; start: number; end: number };
} => {
  if (error instanceof VoydPanic) {
    return { name: error.name, message: error.message, span: error.span };
  }
  if (error instanceof WebAssembly.RuntimeError)
    return { name: error.name, message: error.message };
  throw error;
};

export const createConformanceCompilerAdapter = createCurrentCompilerAdapter;
