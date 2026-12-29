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

/** Intentional termination, delivered after the run has unwound. */
export class VoydExit extends Error {
  readonly name = "VoydExit";
  constructor(readonly code: number) {
    super(`Voyd exited with status ${code}`);
  }
}

export class VoydPanic extends Error {
  readonly name = "VoydPanic";
  readonly suppressed: unknown[] = [];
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
  readonly suppressed: unknown[] = [];
  constructor(readonly reason?: unknown) {
    super("Run cancelled", { cause: reason });
  }
}

/** An unwind may need another host reply before its original error can be
 * delivered. This wrapper never crosses the public SDK boundary. */
export class Unwinding {
  constructor(
    readonly primary: unknown,
    readonly outcome: unknown,
  ) {}
}

export function suppress(primary: unknown, error: unknown) {
  if (primary === error) return primary;
  if (primary instanceof VoydPanic || primary instanceof CancelledRunError) {
    primary.suppressed.push(error);
    if (error instanceof VoydPanic)
      primary.suppressed.push(...error.suppressed);
    return primary;
  }
  return new AggregateError([primary, error], "Voyd cleanup failed", {
    cause: primary,
  });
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
