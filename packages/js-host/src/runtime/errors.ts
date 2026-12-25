import type { Operation } from "@voyd-lang/lib/abi.js";
import type { Span } from "../contract.js";
import type { ExecutionLimits } from "../grants/types.js";

export class ExecutionLimitError extends Error {
  readonly name = "ExecutionLimitError";
  constructor(
    readonly limit: keyof ExecutionLimits,
    readonly maximum: number,
  ) {
    super(`Voyd execution exceeded ${limit} (${maximum})`);
  }
}

export class VoydPanic extends Error {
  readonly name = "VoydPanic";
  constructor(
    message: string,
    readonly span: Span,
  ) {
    super(message);
  }
}

export class UnhandledCapabilityError extends Error {
  readonly name = "UnhandledCapabilityError";
  readonly operation?: Operation;
  readonly via?: string;
  readonly service?: string;
  constructor(
    message: string,
    readonly span: Span,
    details: { operation?: Operation; via?: string; service?: string } = {},
  ) {
    super(message);
    this.operation = details.operation;
    this.via = details.via;
    this.service = details.service;
  }
}

export class CancelledRunError extends Error {
  readonly name = "CancelledRunError";
  constructor(readonly reason?: unknown) {
    super("Run cancelled", { cause: reason });
  }
}

export function located(error: unknown, span: Span): unknown {
  if (
    error instanceof Error &&
    !("span" in error) &&
    Object.isExtensible(error)
  ) {
    Object.defineProperty(error, "span", { value: span, configurable: true });
  }
  return error;
}
