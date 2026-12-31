import {
  CancelledRunError,
  ExecutionLimitError,
  UnhandledCapabilityError,
  VoydDataError,
  VoydExit,
  VoydPanic,
  type Span,
} from "@voyd-lang/js-host";
import type { Answer } from "./protocol.js";

/** Structured cloning an Error drops spans, limit details and operation IDs. */
export function failure(error: unknown): Failure {
  const details = describe(error);
  if (error instanceof VoydPanic || error instanceof CancelledRunError)
    return { ...details, suppressed: error.suppressed.map(describe) };
  return details;
}

function describe(error: unknown) {
  if (!(error instanceof Error))
    return {
      name: "Error",
      message: String(error),
      stack: undefined,
      span: undefined,
    };
  const details = {
    name: error.name,
    message: error.message,
    stack: error.stack,
    span: "span" in error ? (error.span as Span) : undefined,
  };
  if (error instanceof VoydExit) return { ...details, exitCode: error.code };
  if (error instanceof UnhandledCapabilityError)
    return {
      ...details,
      operation: error.operation,
      via: error.via,
      service: error.service,
    };
  if (error instanceof ExecutionLimitError)
    return { ...details, limit: error.limit, maximum: error.maximum };
  if (error instanceof VoydDataError) {
    const { category, path, expected, actual, custom } = error;
    return { ...details, data: { category, path, expected, actual, custom } };
  }
  return details;
}

type Details = ReturnType<typeof describe>;
export type Failure = Details & { suppressed?: Details[] };

export function restore(info: Failure): Error {
  const { message, name, stack, span } = info;
  const error = construct();
  if (stack) error.stack = stack;
  if (error instanceof VoydPanic || error instanceof CancelledRunError)
    error.suppressed.push(...(info.suppressed ?? []).map(restore));
  if (span && !("span" in error))
    Object.defineProperty(error, "span", { value: span, configurable: true });
  return error;

  function construct() {
    if ("exitCode" in info && info.exitCode !== undefined)
      return new VoydExit(info.exitCode);
    if ("limit" in info && info.limit)
      return new ExecutionLimitError(info.limit, info.maximum!);
    if ("data" in info && info.data) return new VoydDataError(info.data);
    if (span && name === "VoydPanic") return new VoydPanic(message, span);
    if (span && name === "UnhandledCapabilityError" && "operation" in info)
      return new UnhandledCapabilityError(message, span, info);
    if (name === "CancelledRunError") return new CancelledRunError();
    if (name === "TypeError") return new TypeError(message);
    if (name === "RangeError") return new RangeError(message);
    if (name === "RuntimeError") return new WebAssembly.RuntimeError(message);
    if (name === "LinkError") return new WebAssembly.LinkError(message);
    if (name === "CompileError") return new WebAssembly.CompileError(message);
    return Object.assign(new Error(message), { name });
  }
}

export function unwrap(answer: Answer) {
  if ("error" in answer) throw restore(answer.error);
  return answer.value;
}
