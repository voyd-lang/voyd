import { display } from "./type-text.js";
import type {
  Analysis,
  CompileOptions,
  Definition,
  Span,
  ReceiverMember,
} from "../api.js";
import type { Declaration, FnDecl } from "../parser/ast.js";
import { visibilityError } from "./access.js";
import type { Catalog } from "./catalog.js";
import { fieldVisible, type Scope, type Ty } from "./types.js";

/** A generic body may be checked at many argument types. Give every source
 * token a single definition, preferring its own declaration's environment
 * over an instantiation chosen by a caller. Keep earlier bindings available
 * if checking fails before we reach the declaration. */
export class Definitions {
  readonly #locals = new WeakMap<Span, Definition>();
  #declarations?: Map<Span, number>;
  #scope?: Scope;

  constructor(
    private readonly analysis: Analysis,
    private readonly inspector?: MemberInspector,
    private readonly speculative = false,
  ) {}

  probe(analysis: Analysis) {
    return new Definitions(analysis, this.inspector, true);
  }

  inspect(scope: Scope, span: Span | undefined, type: Ty) {
    this.inspector?.inspect({
      scope,
      span,
      type,
      priority: this.speculative ? 0 : scope === this.#scope ? 2 : 1,
    });
  }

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

  indexDeclarations(catalog: Catalog) {
    this.#declarations = new Map();
    for (const [i, def] of this.analysis.definitions.entries()) {
      if (def.kind === "method") {
        const exported = catalog.implVisibility(def);
        if (exported !== undefined && exported !== def.exported)
          this.analysis.definitions[i] = { ...def, exported };
      }
      if (
        def.kind === "function" ||
        def.kind === "method" ||
        def.kind === "constant"
      )
        this.#declarations.set(def.span, i);
    }
  }

  inferred(decl: FnDecl | Declaration<"const">, type: Ty) {
    const i = this.#declarations?.get(decl.nameSpan ?? decl.span);
    if (i === undefined) return;
    const def = this.analysis.definitions[i]!;
    if (def.type !== undefined) return;
    const name = display(type);
    this.analysis.definitions[i] = {
      ...def,
      type: name,
      signature:
        decl.kind === "fn" ? def.signature + " -> " + name : def.signature,
    };
  }
}

type Receiver = { scope: Scope; type: Ty };
type Observation = Receiver & { span?: Span; priority: number };

/** A request is confined to one member token. The best evidence is the
 * declaration's own environment. While a call is unfinished none of its
 * overloads may succeed. In that case show the possible input members,
 * without committing the attempted bindings to the ordinary analysis. */
export class MemberInspector {
  private readonly receivers = new Map<Ty, Scope>();
  private priority = -1;
  constructor(private readonly at: NonNullable<CompileOptions["memberAt"]>) {}

  inspect({ scope, span, type, priority }: Observation) {
    if (
      span?.start !== this.at.start ||
      span.file !== this.at.file ||
      priority < this.priority
    )
      return;
    if (priority > this.priority) this.receivers.clear();
    this.priority = priority;
    this.receivers.set(type, scope);
  }

  /** Listing candidates can instantiate more types. Defer it until the
   * analysis has finished, including when a partial expression failed. */
  members(catalog: Catalog): ReceiverMember[] | undefined {
    if (!this.receivers.size) return;
    const members: ReceiverMember[] = [];
    for (const [type, scope] of this.receivers) {
      for (const f of (type.bound ?? type).fields) {
        if (!fieldVisible(f, scope.module)) continue;
        members.push({
          kind: "field",
          name: f.name,
          type: display(f.type),
          optional: f.optional,
          declaration: f.decl?.nameSpan ?? f.decl?.span,
        });
      }
      for (const method of catalog
        .methods(type, undefined, { from: scope.module })
        .flat()) {
        const { decl } = method;
        if (
          decl.params[0]?.name !== "self" ||
          visibilityError(method, scope.module, catalog)
        )
          continue;
        members.push({
          kind: "method",
          name: decl.name,
          declaration: decl.nameSpan ?? decl.span,
        });
      }
    }
    return members;
  }
}
