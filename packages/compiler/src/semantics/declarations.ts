import type { Attribute, Decl } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Candidate, Implementation, Signature } from "./catalog.js";
import type { World } from "./check.js";
import type { BoundModule, SymbolRef } from "./modules.js";
import { substitute } from "./relations.js";
import {
  byName,
  hasParam,
  options,
  same,
  typeKey,
  type Substitution,
  type Ty,
} from "./types.js";

/** Validate the complete, linked declaration set before selecting calls. An
 * invalid impl or an ambiguous overload is invalid even if nobody calls it. */
export function validateDeclarations(world: World): void {
  const { catalog, types, program } = world;
  const identities = new HostIdentities();
  const signatures = new Set<string>();
  const expansion = new ExpansionGraph();
  const scopes = prepareBounds(world, expansion);
  for (const module of program.modules) {
    for (const decl of module.ast.declarations) {
      identities.register(module, decl);
      if (module.trusted) continue;
      if (decl.kind === "fn") {
        const fn = catalog.free.get(decl)!;
        checkOverload(signatures, module.name, signature(world, fn));
      } else if (
        decl.kind === "trait" ||
        decl.kind === "alias" ||
        decl.kind === "object" ||
        decl.kind === "union"
      ) {
        const env = scopes.get(decl) ?? types.variables(decl.generics, module);
        const ref = byName(module, decl.name)!;
        const type = types.instantiate(ref, [...env.values()], decl.span);
        if (decl.kind === "trait") {
          checkMethods(world, catalog.requirements(type));
        } else if (decl.kind === "object") {
          expansion.visit(type);
        } else if (decl.kind === "union") {
          // A one-variant union may have the same identity as its member.
          for (const variant of decl.variants) {
            const member = byName(module, decl.name + "::" + variant.name)!;
            expansion.visit(
              types.instantiate(member, [...env.values()], variant.span),
            );
          }
        }
      }
    }
  }
  expansion.check();
  for (const impl of catalog.impls) {
    if (impl.module.trusted) continue;
    checkImplementation(world, impl, signatures);
  }
  checkCoherence(world);
}

type GenericSite = { ref: SymbolRef; args: Ty[] };
type Obligation = GenericSite & { span: Span };

/** Record the symbolic flow of constrained arguments before proving the
 * bounds. T: Order<T> is productive, T: Order<(T,T)> cannot be specialized
 * finitely when Order's own parameter has that same constraint. */
function prepareBounds(world: World, graph: ExpansionGraph) {
  const { program, types } = world;
  const pending: Obligation[] = [];
  const scopes = new Map<Decl, Substitution>();
  types.checkBounds = (ref, args, span) => {
    pending.push({ ref, args, span });
  };
  checkDependencies(world);
  for (const module of program.modules) {
    if (module.trusted) continue;
    for (const decl of module.ast.declarations) {
      if (
        decl.kind !== "trait" &&
        decl.kind !== "alias" &&
        decl.kind !== "object" &&
        decl.kind !== "union"
      )
        continue;
      if (!decl.generics.some((g) => g.constraint)) continue;
      const start = pending.length;
      const env = types.variables(decl.generics, module);
      scopes.set(decl, env);
      const source = {
        ref: byName(module, decl.name)!,
        args: [...env.values()],
      };
      for (const target of pending.slice(start)) graph.edge(source, target);
    }
  }
  graph.check();
  types.checkBounds = boundChecker(world);
  for (const { ref, args, span } of pending) types.checkBounds(ref, args, span);
  return scopes;
}

/** Type instantiation is also used while assembling the catalog, so resolve
 * constraints only after all implementations have been indexed. */
function boundChecker({ types, catalog }: World) {
  const verified = new Set<string>();
  const active = new Set<string>();
  return (ref: SymbolRef, args: Ty[], span: Span) => {
    const { module, decl } = ref;
    if (!("generics" in decl)) return;
    // Structural bounds can be satisfied by a private field inside its
    // declaring module, but the same specialization may fail outside it.
    const from =
      types.program.modules.findLast(
        ({ ast }) =>
          ast.span.file === span.file &&
          ast.span.start <= span.start &&
          ast.span.end >= span.end,
      ) ?? module;
    const key = from.name + " " + typeKey(ref.id, args);
    if (verified.has(key) || active.has(key)) return;
    active.add(key);
    try {
      const env = new Map(decl.generics.map((p, i) => [p.name, args[i]!]));
      decl.generics.forEach((p, i) => {
        if (!p.constraint) return;
        const bound = types.resolve(p.constraint, { module, env });
        const arg = args[i]!;
        if (!catalog.relations.fits(arg, bound, from))
          fail(
            span,
            "Type argument " +
              arg.name +
              " does not satisfy " +
              bound.id +
              " required by " +
              decl.name,
          );
      });
      verified.add(key);
    } finally {
      active.delete(key);
    }
  };
}

function checkImplementation(
  world: World,
  impl: Implementation,
  overloads: Set<string>,
) {
  const { decl, module, target, trait } = impl;
  const { catalog, types } = world;
  // Revisit the target through the bound checker now that the catalog is complete.
  for (const p of decl.generics)
    if (p.constraint) types.resolve(p.constraint, impl);
  types.resolve(decl.target, impl);
  if (decl.trait) types.resolve(decl.trait, impl);
  // Implementation parameters are inferred, never passed by ordinal. Give
  // impl<A,B> Pair<A,B> and impl<B,A> Pair<A,B> the same binding order.
  const position = (type: Ty) => target.id.indexOf(type.id);
  const env = new Map(
    [...impl.env].sort(([, a], [, b]) => position(a) - position(b)),
  );
  for (const p of decl.generics) {
    const variable = env.get(p.name)!;
    if (position(variable) === -1 && !trait?.id.includes(variable.id))
      fail(p.span, "Unconstrained implementation parameter " + p.name, "trait");
  }
  const methods = decl.methods.map((method) => ({
    module,
    env,
    receiver: target,
    trait,
    decl: method,
  }));
  if (!trait) {
    const constraints = [...env.values()].map((t) => t.bound?.id ?? "");
    const owner = normalize(JSON.stringify([target.id, constraints]), env);
    for (const method of methods)
      checkOverload(overloads, "impl " + owner, signature(world, method));
    return;
  }
  const localTarget =
    (target.kind === "object" || target.kind === "builtin") &&
    target.origin?.module.package === module.package;
  if (!localTarget && trait.origin?.module.package !== module.package)
    fail(
      decl.target.span,
      "An implementation must own the trait or the nominal target. A type alias gives no ownership",
      "trait",
    );
  for (const required of catalog.dependencies(trait).slice(1)) {
    if (!catalog.implements(target, required))
      fail(
        decl.target.span,
        trait.name + " requires " + required.id + " for the same receiver",
        "trait",
      );
  }
  const provided = checkMethods(world, methods);
  const missing = new Map(provided.map((s) => [methodKey(s), s]));
  for (const req of catalog.requirements(trait)) {
    const expected = signature(world, { ...req, receiver: target });
    const key = methodKey(expected);
    const actual = missing.get(key);
    if (!actual) {
      if (req.decl.body) continue;
      const wrong = provided.find((s) => s.decl.name === req.decl.name);
      fail(
        wrong?.decl.nameSpan ?? decl.target.span,
        trait.name +
          " requires method " +
          req.decl.name +
          " with matching receiver access and parameters",
        "trait",
      );
    }
    if (
      expected.chain !== actual.chain ||
      (expected.result &&
        actual.result &&
        normalize(actual.result.id, methodVariables(actual)) !==
          normalize(expected.result.id, methodVariables(expected)))
    ) {
      fail(
        actual.decl.result?.span ?? actual.decl.span,
        "Result of " + actual.decl.name + " must match its trait requirement",
        "trait",
      );
    }
    missing.delete(key);
  }
  for (const extra of missing.values())
    fail(
      extra.decl.nameSpan ?? extra.decl.span,
      "Method " +
        extra.decl.name +
        " does not implement a requirement of " +
        trait.name,
      "trait",
    );
}

function checkDependencies({ catalog, types }: World) {
  const done = new Set<string>();
  const visiting = new Set<string>();
  function visit(trait: Ty) {
    const origin = trait.origin;
    if (origin?.decl.kind !== "trait" || done.has(origin.id)) return;
    const { decl, module } = origin;
    if (!decl.dependency) return;
    if (visiting.has(origin.id))
      fail(
        decl.dependency.span,
        "Cyclic trait dependency involving " + decl.name,
        "trait",
      );
    visiting.add(origin.id);
    const env = new Map(decl.generics.map((g, i) => [g.name, trait.args[i]!]));
    const dependencies = types.resolve(decl.dependency, { module, env });
    for (const dep of dependencies.kind === "intersection"
      ? dependencies.args
      : [dependencies]) {
      if (dep.kind !== "trait")
        fail(
          decl.dependency.span,
          "A trait dependency must name a trait",
          "trait",
        );
      visit(dep);
    }
    visiting.delete(origin.id);
    done.add(origin.id);
  }
  catalog.traits.forEach(visit);
}

function checkMethods(world: World, candidates: Candidate[]): Signature[] {
  const signatures = new Set<string>();
  return candidates.map((method) => {
    const sig = signature(world, method);
    checkOverload(signatures, "method", sig);
    return sig;
  });
}

function signature(world: World, c: Candidate): Signature {
  const { decl, module, receiver } = c;
  const env = world.types.variables(decl.generics, module, c.env);
  const names = new Set<string>(),
    labels = new Set<string>();
  for (const [i, p] of decl.params.entries()) {
    if (names.has(p.name) && p.name !== "_")
      fail(p.span, "Duplicate parameter " + p.name);
    if (p.label && labels.has(p.label))
      fail(p.span, "Duplicate parameter label " + p.label);
    if (
      receiver &&
      p.name === "self" &&
      (i !== 0 || p.label || p.optional || p.default)
    )
      fail(p.span, "The self receiver must be the first positional parameter");
    names.add(p.name);
    if (p.label) labels.add(p.label);
  }
  if (!decl.result && !decl.body)
    fail(decl.span, "A bodyless function needs a result type");
  const sig = world.catalog.signature({ ...c, env });
  if (
    receiver &&
    decl.params[0]?.name === "self" &&
    !same(sig.params[0]!.type, receiver)
  )
    fail(
      decl.params[0].span,
      "The self receiver must have the implementation type",
    );
  return sig;
}

/** Parameter names, effect annotations, writes, defaults and results cannot
 * distinguish overloads. The order of *named* arguments is immaterial. */
function checkOverload(seen: Set<string>, owner: string, sig: Signature): void {
  const positional: string[] = [],
    labeled: string[] = [];
  for (const { type, decl } of sig.params) {
    const token = (decl.optional ? "?" : "") + type.id;
    if (decl.label) labeled.push(decl.label + ":" + token);
    else positional.push(token);
  }
  const instance = !!sig.receiver && sig.params[0]?.decl.name === "self";
  const key =
    owner +
    " " +
    sig.decl.name +
    " " +
    normalize(
      JSON.stringify([instance, positional, labeled.sort(), bounds(sig)]),
      sig.env,
    );
  if (seen.has(key))
    fail(
      sig.decl.nameSpan ?? sig.decl.span,
      "Duplicate overload signature for " +
        sig.decl.name +
        ". A result, effect or mutable parameter cannot distinguish overloads",
      "overload",
    );
  seen.add(key);
}

function bounds({ decl, env }: Signature): string[] {
  return decl.generics.map((g) => env.get(g.name)!.bound?.id ?? "");
}

/** Trait conformance is stricter than overload identity: writes, receiver
 * kind, argument order and optionality must agree at dynamic call sites. */
function methodKey(s: Signature): string {
  const params = s.params.map(({ type, decl }) => [
    decl.name === "self",
    decl.label,
    decl.mutable,
    decl.optional,
    type.id,
  ]);
  return normalize(
    JSON.stringify([s.decl.name, params, bounds(s)]),
    methodVariables(s),
  );
}

const methodVariables = (s: Signature) =>
  new Map(s.decl.generics.map((g) => [g.name, s.env.get(g.name)!]));

function normalize(text: string, env: Substitution): string {
  let i = 0;
  for (const type of env.values())
    if (type.kind === "param") text = text.replaceAll(type.id, "#" + i++);
  return text;
}

class HostIdentities {
  private readonly effects = new Set<string>();
  private readonly operations = new Set<string>();
  private readonly external = new Set<string>();

  register(module: BoundModule, decl: Decl) {
    this.attributes(module, decl);
    if ("methods" in decl)
      for (const method of decl.methods) this.attributes(module, method, decl);
  }

  private attributes(module: BoundModule, decl: Decl, parent?: Decl): void {
    const seen = new Set<string>();
    for (const attr of decl.attrs) {
      if (seen.has(attr.name))
        fail(attr.span, "Duplicate attribute @" + attr.name);
      seen.add(attr.name);
      switch (attr.name) {
        case "intrinsic":
          if (!module.trusted)
            fail(
              attr.span,
              "Raw intrinsics are reserved for the trusted standard library",
              "access",
            );
          break;
        case "external": {
          if (decl.kind !== "fn" || parent || decl.body)
            fail(
              attr.span,
              "An external must be a function declaration without a body",
            );
          if (decl.params.some((p) => p.mutable))
            fail(
              attr.span,
              "An external declaration cannot lend mutable storage to its adapter",
              "access",
            );
          const id = attributeValue(attr, "id");
          if (!/^[^\s@]+@(?:0|[1-9]\d*)$/.test(id))
            fail(
              attr.span,
              "An external interface ID must include its major version, for example example:pkg/api@1",
            );
          this.reserve(this.external, id + "::" + decl.name, attr);
          break;
        }
        case "effect":
          if (decl.kind !== "trait")
            fail(attr.span, "@effect belongs on a trait", "effect");
          this.reserve(this.effects, hostId(module, attr), attr);
          break;
        case "operation":
          if (
            parent?.kind !== "trait" ||
            decl.kind !== "fn" ||
            decl.params[0]?.name !== "self"
          )
            fail(
              attr.span,
              "@operation requires an instance operation on a trait",
              "effect",
            );
          this.reserve(this.operations, hostId(module, attr), attr);
          break;
        case "text":
        case "element":
          if (decl.kind !== "fn" || parent || !decl.body)
            fail(attr.span, "@" + attr.name + " requires a function body");
          if (attr.name === "element") attributeValue(attr, "name");
          else if (Object.keys(attr.args).length)
            fail(attr.span, "@text takes no arguments");
          break;
        default:
          fail(attr.span, "Unknown attribute @" + attr.name, "resolve");
      }
    }
  }

  private reserve(seen: Set<string>, key: string, attr: Attribute) {
    if (seen.has(key))
      fail(attr.span, "Duplicate " + attr.name + " identity " + key, "effect");
    seen.add(key);
  }
}

function attributeValue(attr: Attribute, key: string): string {
  const value = attr.args[key];
  if (!value || /\s/.test(value) || Object.keys(attr.args).length !== 1)
    fail(attr.span, "@" + attr.name + " requires a nonempty " + key);
  return value;
}

function hostId(module: BoundModule, attr: Attribute): string {
  const id = attributeValue(attr, "id");
  if (!module.trusted && /^voyd\.(std|web)(\.|$)/.test(id))
    fail(
      attr.span,
      "The host identity " + id + " is reserved for a trusted module",
      "access",
    );
  if (/::|[<>()]/.test(id))
    fail(
      attr.span,
      "Host identities cannot contain compiler-generated path or signature delimiters",
      "effect",
    );
  return id;
}

/** One substitution must unify both the receiver and the trait arguments.
 * Treating them independently misses overlaps such as
 * impl<T> M<T> for Pair<T, i32> and impl<U> M<String> for Pair<String, U>. */
function checkCoherence(world: World) {
  const groups = new Map<string, Implementation[]>();
  for (const current of world.catalog.impls) {
    if (!current.trait) continue;
    const name = current.trait.origin!.id;
    const previous = groups.get(name) ?? [];
    for (const other of previous) {
      if (current.module.trusted && other.module.trusted) continue;
      const later = current.module.trusted ? other : current;
      if (overlap(world, current, other))
        fail(
          later.decl.target.span,
          "Overlapping implementations of " + name + " for " + later.target.id,
          "trait",
        );
    }
    previous.push(current);
    groups.set(name, previous);
  }
}

function overlap(world: World, a: Implementation, b: Implementation): boolean {
  for (const match of unify(a.trait!, b.trait!, new Map())) {
    for (const slots of unify(a.target, b.target, match)) {
      if (compatibleBounds(world, [a, b], slots)) return true;
    }
  }
  return false;
}

type Constraint = { type: Ty; module: BoundModule };

function compatibleBounds(
  world: World,
  impls: Implementation[],
  slots: Substitution,
): boolean {
  const resolve = (t: Ty): Ty => {
    for (let n = 0; n < slots.size; n++) {
      const next = substitute(world.types, t, slots);
      if (same(t, next)) break;
      t = next;
    }
    return t;
  };
  const constraints = new Map<string, Constraint[]>();
  for (const { env, module } of impls) {
    for (const variable of env.values()) {
      if (!variable.bound) continue;
      const target = resolve(variable),
        bound = resolve(variable.bound);
      if (target.kind === "param") {
        const others = constraints.get(target.id) ?? [];
        const next = { type: bound, module };
        if (others.some((other) => !compatible(world, other, next)))
          return false;
        others.push(next);
        constraints.set(target.id, others);
        continue;
      }
      if (
        !hasParam(target) &&
        !hasParam(bound) &&
        !world.catalog.relations.fits(target, bound, module)
      )
        return false;
    }
  }
  return true;
}

/** There may be future implementations of two unrelated traits. Reject an
 * overlap unless incompatibility follows from the types already in scope. */
function compatible(world: World, a: Constraint, b: Constraint): boolean {
  const x = a.type,
    y = b.type;
  if (same(x, y) || x.kind === "param" || y.kind === "param") return true;
  if (x.kind === "intersection")
    return x.args.every((type) => compatible(world, { ...a, type }, b));
  if (y.kind === "intersection") return compatible(world, b, a);
  if (x.kind === "union")
    return x.variants.some((type) => compatible(world, { ...a, type }, b));
  if (y.kind === "union") return compatible(world, b, a);
  if (x.kind === "record" && y.kind === "record") {
    return x.fields.every((f) => {
      const g = y.fields.find((other) => other.name === f.name);
      return (
        !g ||
        (f.optional === g.optional &&
          compatible(world, { ...a, type: f.type }, { ...b, type: g.type }))
      );
    });
  }
  if (x.kind === "trait" || x.kind === "record") {
    if (y.kind === "trait" || y.kind === "record" || hasParam(x) || hasParam(y))
      return true;
    return world.catalog.relations.fits(y, x, a.module);
  }
  if (y.kind === "trait" || y.kind === "record") return compatible(world, b, a);
  if (x.fn && y.fn) return true;
  return !unify(x, y, new Map()).next().done;
}

/** Each match produces a substitution. A set of alternatives may have
 * several matches; a constraint on a later component can rule out the
 * first one. Never commit a speculative binding to an enclosing search. */
function* unify(a: Ty, b: Ty, slots: Substitution): Generator<Substitution> {
  const resolve = (t: Ty): Ty =>
    t.kind === "param" && slots.has(t.id) ? resolve(slots.get(t.id)!) : t;
  a = resolve(a);
  b = resolve(b);
  if (same(a, b)) {
    yield slots;
    return;
  }
  if (a.kind === "param" || b.kind === "param") {
    const [p, t] = a.kind === "param" ? [a, b] : [b, a];
    const contains = (x: Ty): boolean =>
      same(x, p) || parts(x).some((part) => contains(resolve(part)));
    if (!contains(t)) yield new Map(slots).set(p.id, t);
    return;
  }
  if (a.kind === "union" || b.kind === "union") {
    yield* unifySet(options(a), options(b), slots);
    return;
  }
  if (
    a.kind !== b.kind ||
    a.kind === "primitive" ||
    a.origin?.id !== b.origin?.id
  )
    return;
  if (a.kind === "intersection") {
    yield* unifySet(a.args, b.args, slots);
    return;
  }
  if (a.kind === "record") {
    if (a.fields.length !== b.fields.length) return;
    const right: Ty[] = [];
    for (const f of a.fields) {
      const g = b.fields.find((other) => other.name === f.name);
      if (!g || f.optional !== g.optional) return;
      right.push(g.type);
    }
    yield* unifyList(parts(a), right, slots);
    return;
  }
  if (a.fn && b.fn) {
    const x = a.fn,
      y = b.fn;
    if (
      x.params.some(({ decl }, i) => {
        const other = y.params[i]?.decl;
        return (
          !other ||
          decl.label !== other.label ||
          decl.mutable !== other.mutable ||
          decl.optional !== other.optional
        );
      }) ||
      x.row?.open !== y.row?.open
    )
      return;
    for (const next of unifyList(a.args, b.args, slots))
      yield* unifySet(x.row?.types ?? [], y.row?.types ?? [], next);
    return;
  }
  yield* unifyList(a.args, b.args, slots);
}

function* unifyList(
  left: Ty[],
  right: Ty[],
  slots: Substitution,
): Generator<Substitution> {
  if (left.length !== right.length) return;
  function* match(i: number, current: Substitution): Generator<Substitution> {
    if (i === left.length) {
      yield current;
      return;
    }
    for (const next of unify(left[i]!, right[i]!, current))
      yield* match(i + 1, next);
  }
  yield* match(0, slots);
}

function* unifySet(
  left: Ty[],
  right: Ty[],
  slots: Substitution,
): Generator<Substitution> {
  // Union identity is extensional. Check coverage both ways so equal
  // alternatives can collapse at a concrete specialization.
  const terms = [...left, ...right];
  function* cover(i: number, current: Substitution): Generator<Substitution> {
    if (i === terms.length) {
      yield current;
      return;
    }
    const term = terms[i]!;
    for (const candidate of i < left.length ? right : left) {
      for (const next of unify(term, candidate, current)) {
        yield* cover(i + 1, next);
        if (next === current) return;
      }
    }
  }
  yield* cover(0, slots);
}

function parts(t: Ty): Ty[] {
  if (t.kind === "union") return t.variants;
  if (t.kind === "record") return t.fields.map((f) => f.type);
  if (t.fn?.row) return [...t.args, ...t.fn.row.types];
  return t.args;
}

type ExpansionEdge = { to: string; grows: boolean; span: Span };

/** Recursion through nominal values is legal. Recursively *growing* a type
 * argument is not a finite specialization graph. Track parameter flow, so
 * harmless permutations and specializations which stabilize remain legal. */
class ExpansionGraph {
  private readonly edges = new Map<string, ExpansionEdge[]>();

  visit(type: Ty): void {
    const source = { ref: type.origin!, args: type.args };
    for (const field of type.fields) {
      this.collect(field.type, source, field.decl!.span);
    }
  }

  edge(source: GenericSite, target: Obligation): void {
    const variables = new Map(
      source.args.map((arg, i) => [arg.id, source.ref.id + "#" + i]),
    );
    target.args.forEach((arg, i) => {
      const add = (item: Ty) => {
        const from = variables.get(item.id);
        if (from) {
          const edges = this.edges.get(from) ?? [];
          edges.push({
            to: target.ref.id + "#" + i,
            grows: arg !== item,
            span: target.span,
          });
          this.edges.set(from, edges);
        }
        parts(item).forEach(add);
      };
      add(arg);
    });
  }

  check(): void {
    for (const [from, edges] of this.edges) {
      for (const edge of edges) {
        if (!edge.grows) continue;
        const seen = new Set<string>();
        const returns = (name: string): boolean => {
          if (name === from) return true;
          if (seen.has(name)) return false;
          seen.add(name);
          return !!this.edges.get(name)?.some((e) => returns(e.to));
        };
        if (returns(edge.to))
          fail(
            edge.span,
            "Unbounded recursive specialization of a generic type",
          );
      }
    }
  }

  private collect(type: Ty, source: GenericSite, span: Span) {
    if (type.kind === "object" && type.origin)
      this.edge(source, { ref: type.origin, args: type.args, span });
    parts(type).forEach((t) => this.collect(t, source, span));
  }
}
