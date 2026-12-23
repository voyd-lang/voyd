import type { Candidate, Signature } from "./catalog.js";
import type { World } from "./check.js";
import { Body } from "./body.js";
import { get } from "./ir.js";
import { substitute } from "./relations.js";
import { parameterType, type Scope, type Ty, type Types } from "./types.js";
import type { FnDecl } from "../parser/ast.js";
import type { Span } from "../source.js";

type Site = { span: Span; nameSpan?: Span; name: string };
type Selection = { scope: Scope; method: Signature };

/** Specializing a checked generic body must satisfy the exact requirement
 * selected from its bounds. A concrete receiver can have additional
 * methods, implementations and UFCS overloads that weren't in scope there. */
export class TemplateMethods {
  private readonly scopes = new WeakSet<Scope>();
  private readonly selected = new WeakMap<Span, Map<string, Selection>>();
  private readonly pending = new Map<FnDecl, () => void>();
  private readonly constrained = new WeakSet<FnDecl>();
  private readonly results = new Map<FnDecl, { scope: Scope; type: Ty }>();
  inherited?: TemplateMethods;

  schedule(world: World, c: Candidate, requirement = false) {
    if (c.module.trusted) return;
    const generic = c.decl.generics.length || c.env.size;
    const defaults = c.decl.params.some((p) => p.default);
    if (!defaults && !generic && !requirement) return;
    if (
      c.decl.generics.some((p) => p.constraint) ||
      [...c.env.values()].some((t) => t.bound)
    )
      this.constrained.add(c.decl);
    this.pending.set(c.decl, () => {
      const env = world.types.variables(c.decl.generics, c.module, c.env);
      const sig = world.catalog.signature({ ...c, env });
      this.scopes.add(sig);
      if (defaults) checkDefaults(world, sig);
      if ((generic || requirement) && c.decl.body) {
        const fn = world.declaration(sig);
        if (requirement && !c.decl.result)
          this.results.set(c.decl, { scope: sig, type: fn.result! });
      }
    });
  }

  /** Establish constrained method choices before a template's first
   * specialization. Otherwise keep declaration order, including the
   * original entry point when diagnosing a growing recursive cycle. */
  prepare(decl: FnDecl) {
    if (!this.pending.size || !this.constrained.has(decl)) return;
    const run = this.pending.get(decl);
    if (run) this.run(decl, run);
  }

  private run(decl: FnDecl, run: () => void) {
    this.pending.delete(decl);
    run();
  }

  finish() {
    for (const [decl, run] of this.pending) this.run(decl, run);
  }

  result(types: Types, c: Candidate): Ty | undefined {
    const owner = c.trait?.origin?.decl;
    if (owner?.kind !== "trait" || !owner.methods.includes(c.decl)) return;
    const run = this.pending.get(c.decl);
    if (run) this.run(c.decl, run);
    const known = this.results.get(c.decl);
    if (known) return substitute(types, known.type, bindings(known.scope, c));
  }

  record(scope: Scope, site: Site, method: Signature) {
    if (
      !method.dynamic ||
      method.receiver?.kind !== "param" ||
      !this.scopes.has(scope)
    )
      return;
    const span = site.nameSpan ?? site.span;
    const selections = this.selected.get(span) ?? new Map();
    selections.set(site.name, { scope, method });
    this.selected.set(span, selections);
  }

  requirement(b: Body, site: Site): Candidate | undefined {
    const hit = this.selected.get(site.nameSpan ?? site.span)?.get(site.name);
    if (!hit) return this.inherited?.requirement(b, site);
    const { scope, method } = hit;
    if (scope === b.scope) return;
    return {
      ...method,
      trait: substitute(b.types, method.trait!, bindings(scope, b.scope)),
    };
  }
}

function bindings(template: Scope, use: Scope) {
  const slots = new Map<string, Ty>();
  for (const [name, type] of template.env) {
    const concrete = use.env.get(name);
    if (concrete) slots.set(type.id, concrete);
  }
  return slots;
}

/** Validate declarations independently of their eventual use sites. Abstract
 * parameters keep their constraints here. These symbolic bodies never enter
 * the concrete function table consumed by the backend. */
export function validateTemplates(world: World) {
  const { catalog, methods } = world;
  for (const c of catalog.free.values()) methods.schedule(world, c);
  for (const impl of catalog.impls) {
    if (impl.module.trusted) continue;
    for (const decl of impl.decl.methods)
      methods.schedule(world, { ...impl, receiver: impl.target, decl });
  }
  for (const trait of catalog.traits)
    for (const method of catalog.requirements(trait))
      methods.schedule(world, method, true);
  catalog.inferredResult = (c) => methods.result(catalog.types, c);
  methods.finish();
}

/** Defaults are evaluated in declaration order with read-only views of
 * preceding arguments. Their requirements matter at a call only if omitted. */
function checkDefaults(world: World, sig: Signature) {
  const fn = world.create(sig.decl.span, []);
  const body = new Body(world, fn, sig);
  for (const [i, p] of sig.params.entries()) {
    const decl = p.decl;
    if (decl.default)
      body.coerce(body.expr(decl.default, p.type), p.type, decl.default.span);
    const type = parameterType(p, world.types);
    body.locals.set(decl.name, {
      span: decl.nameSpan ?? decl.span,
      value: { type, ir: get(decl.span, i, type.id) },
    });
  }
  world.verifyRow(sig, fn);
}
