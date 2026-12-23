import type { Span } from "../contract.js";

export class VoydPanic extends Error {
  readonly name = "VoydPanic";
  constructor(message: string, readonly span: Span) {
    super(message);
  }
}

export class UnhandledCapabilityError extends Error {
  readonly name = "UnhandledCapabilityError";
  constructor(message: string, readonly span: Span) {
    super(message);
  }
}

export class CancelledRunError extends Error {
  readonly name = "CancelledRunError";
  constructor(readonly reason?: unknown) {
    super("Run cancelled", { cause: reason });
  }
}

/** Internal control transfer, never confused with an application failure. */
export class HostExit {
  constructor(readonly value: unknown) {}
}

export function located(error: unknown, span: Span): unknown {
  if (error instanceof Error && !("span" in error) && Object.isExtensible(error)) {
    Object.defineProperty(error, "span", { value: span, configurable: true });
  }
  return error;
}
