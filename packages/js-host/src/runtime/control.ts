import type { Site } from "../contract.js";
import type { Invocation } from "./machine.js";

/** Lexical control leaving a body lifted into another Wasm function.
 * Keep this distinct from panic, cancellation and abandoned resumptions. */
class Escape {
  constructor(
    readonly kind: string,
    readonly value: unknown,
  ) {}
}

export const lexicalControl = {
  escape(_ctx: Invocation, site: Site, [value]: unknown[]): never {
    throw new Escape(site.name!, value);
  },
  is_escape(_ctx: Invocation, site: Site, [value]: unknown[]) {
    return value instanceof Escape && value.kind === site.name;
  },
  escape_value(_ctx: Invocation, _site: Site, [value]: unknown[]) {
    return value instanceof Escape ? value.value : value;
  },
};

/** Only a marked scope can translate lexical control into an opaque return.
 * Unwinding first ensures that resume clauses and receiver guards settle. */
export function delimit<T>(
  run: (ctx: Invocation, site: Site, args: T[]) => unknown,
) {
  return (ctx: Invocation, site: Site, args: T[]) => {
    if (site.name !== "delimited") return run(ctx, site, args);
    try {
      const result = run(ctx, site, args);
      return result instanceof Promise ? result.catch(capture) : result;
    } catch (error) {
      return capture(error);
    }
  };
}

function capture(error: unknown): Escape {
  if (error instanceof Escape) return error;
  throw error;
}
