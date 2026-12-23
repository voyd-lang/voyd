import type { Analysis, Definition, Span } from "../api.js";
import type { Declaration, FnDecl } from "../parser/ast.js";
import { display, type Scope, type Ty } from "./types.js";

/** A generic body may be checked at many argument types. Give every source
 * token a single definition, preferring its own declaration's environment
 * over an instantiation chosen by a caller. Keep earlier bindings available
 * if checking fails before we reach the declaration. */
export class Definitions {
  readonly #locals = new WeakMap<Span, Definition>();
  #declarations?: Map<Span, Definition>;
  #scope?: Scope;

  constructor(private readonly analysis: Analysis) {}

  declaration<T>(scope: Scope, check: () => T): T {
    const outer = this.#scope;
    this.#scope = scope;
    try {
      return check();
    } finally {
      this.#scope = outer;
    }
  }

  local(scope: Scope, definition: Definition) {
    const previous = this.#locals.get(definition.span);
    if (previous) {
      if (scope === this.#scope) Object.assign(previous, definition);
      return;
    }
    this.#locals.set(definition.span, definition);
    this.analysis.definitions.push(definition);
  }

  inferred(decl: FnDecl | Declaration<"const">, type: Ty) {
    if (!this.#declarations) {
      this.#declarations = new Map();
      for (const def of this.analysis.definitions) {
        if (
          def.kind === "function" ||
          def.kind === "method" ||
          def.kind === "constant"
        )
          this.#declarations.set(def.span, def);
      }
    }
    const def = this.#declarations.get(decl.nameSpan ?? decl.span);
    if (!def || def.type !== undefined) return;
    def.type = display(type);
    if (decl.kind === "fn") def.signature += " -> " + def.type;
  }
}
