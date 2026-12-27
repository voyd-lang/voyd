import { typeText } from "./type-text.js";
import type { Decl, Named } from "../parser/ast.js";
import { fail } from "../source.js";
import type { Candidate, Implementation, Signature } from "./catalog.js";
import type { World } from "./check.js";
import { checkAdapter, HostIdentities } from "./declarations/attributes.js";
import { ExpansionGraph, prepareBounds } from "./declarations/bounds.js";
import { checkCoherence } from "./declarations/coherence.js";
import {
  argumentShape,
  byName,
  same,
  type Substitution,
  type Ty,
} from "./types.js";

/** Validate the complete, linked declaration set before selecting calls. An
 * invalid impl or an ambiguous overload is invalid even if nobody calls it. */
export function validateDeclarations(world: World): void {
  const { catalog, types, program } = world;
  const identities = new HostIdentities();
  const adapters: Signature[] = [];
  const signatures = new Set<string>();
  const expansion = new ExpansionGraph();
  for (const module of program.modules) {
    for (const decl of module.ast.declarations) {
      identities.register(module, decl);
      if (!module.trusted) checkTypeBindings(world, decl);
    }
  }
  const scopes = prepareBounds(world, expansion);
  for (const module of program.modules) {
    if (module.trusted) continue;
    for (const decl of module.ast.declarations) {
      if (decl.kind === "fn") {
        const sig = signature(world, catalog.free.get(decl)!);
        if ((module.symbols.get(decl.name)?.length ?? 0) > 1)
          checkOverload(signatures, module.name, sig);
        if (decl.attrs.some((attr) => attr.name === "external"))
          adapters.push(sig);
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
  // Intersections defer nominal projections to support recursive receivers.
  // Open them only after proving that the field graph is finite.
  for (const type of types.table.values())
    if (type.kind === "intersection") void type.fields;
  checkCoherence(world);
  for (const sig of adapters) checkAdapter(world, sig);
}

/** Type keys are assembled from lexical identifiers. A quoted operator is
 * a legal function name, but a type named 'Box<i32>' could impersonate a
 * specialization, including when checking an exclusive loan. */
function checkTypeBindings(world: World, decl: Decl): void {
  const checkIdentifier = (binding: Named) => {
    if (!/^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(binding.name))
      fail(
        binding.nameSpan ?? binding.span,
        "Expected an identifier for a type or module name",
        "resolve",
      );
  };
  if ("generics" in decl) decl.generics.forEach(checkIdentifier);
  if ("methods" in decl)
    for (const method of decl.methods) method.generics.forEach(checkIdentifier);
  if (decl.kind === "mod") checkIdentifier(decl);
  if (decl.kind === "union") decl.variants.forEach(checkIdentifier);
  if (
    decl.kind === "object" ||
    decl.kind === "trait" ||
    decl.kind === "alias" ||
    decl.kind === "union"
  ) {
    checkIdentifier(decl);
    if (world.types.table.get(decl.name)?.kind === "primitive")
      fail(
        decl.nameSpan ?? decl.span,
        "Cannot redefine primitive type " + decl.name,
        "resolve",
      );
  }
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
      checkOverload(
        overloads,
        module.name + " impl " + owner,
        signature(world, method),
      );
    return;
  }
  const localTarget =
    (target.kind === "object" ||
      target.kind === "builtin" ||
      (target.kind === "union" && target.origin?.decl.kind === "union")) &&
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
        trait.name +
          " requires " +
          typeText(required) +
          " for the same receiver",
        "trait",
      );
  }
  const hidden = decl.methods.find((method) => method.priv);
  if (hidden && trait.origin?.decl.pub)
    fail(
      hidden.span,
      "An implementation cannot make a public trait requirement private",
      "trait",
    );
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
    catalog.bindRequirement(actual.decl, req.decl);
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
    const token = (decl.optional ? "?" : "") + argumentShape(type);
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
