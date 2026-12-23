import type { Declaration, FnDecl } from "../parser/ast.js";
import { fail } from "../source.js";
import { hasWitness } from "./witness.js";
import type { Program, SymbolRef } from "./modules.js";
import {
  byName,
  distinct,
  hasParam,
  same,
  type Effects,
  type Parameter,
  type Scope,
  type Ty,
  type Types,
} from "./types.js";
import { Relations, substitute } from "./relations.js";
import {
  includesParameter,
  trySpecialization,
  substitutions,
} from "./declarations/unification.js";

export type Candidate = Scope & {
  decl: FnDecl;
  receiver?: Ty;
  /** Original receiver shape, before matching its implementation variables. */
  receiverPattern?: Ty;
  /** An unqualified method call can infer otherwise open trait arguments.
   * The selected trait must be matched again after checking the call. */
  partialImpl?: Implementation;
  trait?: Ty;
  /** Calls through an existential receiver dispatch on the dynamic type. */
  dynamic?: boolean;
  /** The standard data traits have compiler-provided witnesses when no
   * user implementation applies. Their contracts still come from Voyd. */
  derived?: "equal" | "hash_value";
  operation?: boolean;
};
export type Signature = Candidate & {
  params: Parameter[];
  result?: Ty;
  row?: Effects;
  chain: boolean;
};
export type Implementation = Scope & {
  decl: Declaration<"impl">;
  target: Ty;
  trait?: Ty;
};

export class Catalog {
  /** Inferred in the declaration's symbolic environment during checking. */
  inferredResult?: (candidate: Candidate) => Ty | undefined;
  readonly impls: Implementation[] = [];
  readonly relations: Relations;
  readonly free = new Map<FnDecl, Candidate>();
  readonly traits: Ty[] = [];
  private active = new Set<string>();
  private readonly requirementLinks = new Map<FnDecl, FnDecl>();

  constructor(
    readonly types: Types,
    readonly program: Program,
  ) {
    this.relations = new Relations(types, (a, b) => this.implements(a, b));
    for (const module of program.modules)
      for (const decl of module.ast.declarations) {
        const scope = { module, env: new Map<string, Ty>() };
        if (decl.kind === "fn") this.free.set(decl, { ...scope, decl });
        if (decl.kind === "impl") {
          scope.env = types.variables(decl.generics, module);
          const target = types.resolve(decl.target, scope);
          const trait = decl.trait && types.resolve(decl.trait, scope);
          if (trait && trait.kind !== "trait")
            fail(decl.span, "An implementation requires a trait", "trait");
          this.impls.push({ ...scope, decl, target, trait });
        }
        if (decl.kind === "trait") {
          const ref = byName(module, decl.name)!;
          const env = types.variables(decl.generics, module);
          this.traits.push(
            types.instantiate(ref, [...env.values()], decl.span),
          );
        }
      }
  }

  signature(c: Candidate): Signature {
    const { decl, receiver } = c;
    const params = this.types.params(decl.params, c, receiver);
    const result = decl.result
      ? this.types.resolve(decl.result, c)
      : this.inferredResult?.(c);
    const chain = result?.id === "~self";
    if (
      chain &&
      !(receiver && params[0]?.decl.name === "self" && params[0].decl.mutable)
    )
      fail(
        decl.span,
        "Chaining -> ~self requires a mutable method receiver",
        "access",
      );
    return {
      ...c,
      params,
      result: chain ? this.types.get("void") : result,
      chain,
      row: this.types.row(decl.row, c),
    };
  }

  /** With no name, enumerate available declarations for editor inspection.
   * One viable specialization per implementation suffices in that case. */
  methods(receiver: Ty, name?: string, selected?: Ty): Candidate[][] {
    const wanted = (decl: FnDecl) => name === undefined || decl.name === name;
    const inherent: Candidate[] = [],
      traits: Candidate[] = [];
    for (const impl of this.impls) {
      const contract = impl.trait?.origin?.decl;
      const hasDefault =
        contract?.kind === "trait" &&
        contract.methods.some((d) => wanted(d) && d.body);
      if (!hasDefault && !impl.decl.methods.some(wanted)) continue;
      if (selected && selected.origin?.id !== impl.trait?.origin?.id) continue;
      let count = 0;
      for (const concrete of this.specializations(impl, receiver, {
        selected,
        allowOpen: !selected,
      })) {
        const { module, env, trait } = concrete;
        const owner = {
          receiver,
          receiverPattern: impl.target,
          partialImpl: concrete.open ? impl : undefined,
        };
        for (const decl of impl.decl.methods.filter(wanted))
          (trait ? traits : inherent).push({
            decl,
            module,
            env,
            ...owner,
            trait,
          });
        if (trait && hasDefault)
          for (const req of this.requirements(trait)) {
            if (!wanted(req.decl) || !req.decl.body) continue;
            if (
              !impl.decl.methods.some(
                (d) =>
                  d.name === req.decl.name &&
                  this.matchesRequirement(
                    { ...concrete, decl: d, receiver },
                    req,
                  ),
              )
            )
              traits.push({ ...req, ...owner });
          }
        if (name === undefined) break;
        // Once two distinct trait specializations have identical call inputs,
        // no further permutation of this implementation can break the tie.
        // Keep both candidates so a different, more specific method can win.
        if (
          ++count === 2 &&
          !concrete.open &&
          !selected &&
          impl.trait &&
          this.fixedInputs(impl.trait, name)
        )
          break;
      }
    }
    if (
      receiver.kind === "trait" ||
      receiver.kind === "param" ||
      receiver.kind === "intersection"
    ) {
      for (const trait of this.dependencies(receiver)) {
        if (selected && !same(selected, trait)) continue;
        for (const req of this.requirements(trait))
          if (wanted(req.decl))
            traits.push({ ...req, receiver, dynamic: true });
      }
    }
    const derived =
      name && this.derivedMethod({ receiver, name, selected, traits });
    if (derived) traits.push(derived);
    return [inherent, traits];
  }

  private fixedInputs(pattern: Ty, name: string): boolean {
    return this.requirements(pattern)
      .filter((req) => req.decl.name === name)
      .every((req) => {
        if (req.decl.generics.length) return false;
        return this.types
          .params(req.decl.params, req, pattern)
          .every((p) => p.decl.name === "self" || !hasParam(p.type));
      });
  }

  private derivedMethod({
    receiver,
    name,
    selected,
    traits,
  }: {
    receiver: Ty;
    name: string;
    selected?: Ty;
    traits: Candidate[];
  }): Candidate | undefined {
    const kind = name === "eq" ? "Eq" : name === "hash" ? "Hash" : undefined;
    if (
      !kind ||
      !this.types.std.has(kind) ||
      (selected && selected.origin?.id !== kind)
    )
      return;
    const trait = this.types.standard(kind, [receiver]);
    if (selected && !same(selected, trait)) return;
    if (
      traits.some((c) => c.trait && same(c.trait, trait)) ||
      !this.derives(receiver, kind)
    )
      return;
    const requirement = this.requirements(trait).find(
      (c) => c.decl.name === name,
    );
    if (!requirement) return;
    return {
      ...requirement,
      receiver,
      derived: kind === "Eq" ? "equal" : "hash_value",
    };
  }

  requirements(trait: Ty): Candidate[] {
    const origin = trait.origin;
    if (origin?.decl.kind !== "trait") return [];
    const env = new Map(
      origin.decl.generics.map((g, i) => [g.name, trait.args[i]!]),
    );
    return origin.decl.methods.map((decl) => ({
      module: origin.module,
      env,
      decl,
      trait,
      receiver: trait,
    }));
  }

  dependencies(t: Ty, seen = new Set<string>()): Ty[] {
    if (seen.has(t.id)) return [];
    seen.add(t.id);
    if (t.kind === "param")
      return t.bound ? this.dependencies(t.bound, seen) : [];
    if (t.kind === "intersection")
      return distinct(t.args.flatMap((a) => this.dependencies(a, seen)));
    if (t.kind !== "trait") return [];
    const origin = t.origin!;
    if (origin.decl.kind !== "trait" || !origin.decl.dependency) return [t];
    const env = new Map(
      origin.decl.generics.map((g, i) => [g.name, t.args[i]!]),
    );
    const dependency = this.types.resolve(origin.decl.dependency, {
      module: origin.module,
      env,
    });
    return [t, ...this.dependencies(dependency, seen)];
  }

  implements(t: Ty, trait: Ty): boolean {
    if (this.dependencies(t).some((d) => same(d, trait))) return true;
    if (
      (trait.origin?.id === "Eq" || trait.origin?.id === "Hash") &&
      same(trait.args[0]!, t) &&
      this.derives(t, trait.name)
    )
      return true;
    return this.explicit(t, trait);
  }

  private explicit(t: Ty, trait: Ty) {
    const key = t.id + " as " + trait.id;
    if (this.active.has(key)) return false;
    this.active.add(key);
    try {
      return this.impls.some(
        (i) =>
          i.trait?.origin?.id === trait.origin?.id && !!this.match(i, t, trait),
      );
    } finally {
      this.active.delete(key);
    }
  }

  derives(t: Ty, kind: string): boolean {
    const seen = new Set<string>();
    const added: string[] = [];
    const check = (v: Ty) => {
      if (derive(v)) return true;
      const trait = this.types.standard(kind, [v]);
      return (
        this.dependencies(v).some((d) => same(d, trait)) ||
        this.explicit(v, trait)
      );
    };
    const derive = (v: Ty): boolean => {
      if (v.kind === "fn" || hasWitness(v) || v.kind === "param") return false;
      if (v.origin?.id === "Ref" || seen.has(v.id)) return true;
      // Reuse shared subgraphs and allow recursive edges to the current
      // assumption. On failure, discard every result that could rely on it
      // before trying a custom witness or visiting a sibling field.
      const start = added.length;
      seen.add(v.id);
      added.push(v.id);
      const supported =
        v.kind === "builtin"
          ? ["StringSlice", "Bytes", "Array", "FixedArray", "Range"].includes(
              v.name,
            ) && v.args.every(check)
          : v.fields.every((f) => check(f.type)) && v.variants.every(check);
      if (!supported) {
        while (added.length > start) seen.delete(added.pop()!);
      }
      return supported;
    };
    return derive(t);
  }

  match(
    impl: Implementation,
    receiver: Ty,
    selected?: Ty,
  ): Implementation | undefined {
    let answer: Implementation | undefined;
    for (const concrete of this.matches(impl, receiver, selected)) {
      if (answer) this.ambiguous(impl);
      answer = concrete;
    }
    return answer;
  }

  /** A caller looking for possible trait arguments can inspect each closed
   * specialization. A single witness lookup must use match instead. */
  matches(
    impl: Implementation,
    receiver: Ty,
    selected?: Ty,
  ): Generator<Implementation> {
    return this.specializations(impl, receiver, { selected });
  }

  /** During inference a receiver may determine only some of a trait's
   * arguments. The remaining variables must have independent evidence. */
  *witnesses(receiver: Ty, requirement: Ty) {
    const matches = (trait?: Ty) =>
      trait?.origin?.id === requirement.origin?.id;
    for (const trait of this.dependencies(receiver))
      if (matches(trait)) yield { trait };
    for (const impl of this.impls) {
      if (!matches(impl.trait)) continue;
      for (const match of this.specializations(impl, receiver, {
        allowOpen: true,
      }))
        yield { trait: match.trait!, open: match.open ? impl : undefined };
    }
  }

  private *specializations(
    impl: Implementation,
    receiver: Ty,
    { selected, allowOpen = false }: { selected?: Ty; allowOpen?: boolean },
  ): Generator<Implementation & { open?: boolean }> {
    const { target, trait } = impl;
    if (selected && (!trait || trait.origin?.id !== selected.origin?.id))
      return;
    if (!impl.env.size) {
      if (same(target, receiver) && (!selected || same(trait!, selected)))
        yield impl;
      return;
    }
    // Union identity belongs to its alternatives. An alias can retain a
    // different origin for docs and layout without affecting dispatch.
    if (
      target.kind !== "param" &&
      target.kind !== "union" &&
      target.origin?.id !== receiver.origin?.id
    )
      return;
    const initial = new Map<string, Ty>();
    const accepts = (slots: Map<string, Ty>) =>
      !!trySpecialization(() => this.partialBounds(impl, slots));
    const matches = selected
      ? substitutions(trait!, selected, { slots: initial, accepts })
      : [initial];
    const witnesses = new Map<string, Implementation>();
    for (const partial of matches) {
      for (const slots of substitutions(target, receiver, {
        slots: partial,
        accepts,
      })) {
        const concrete = trySpecialization(() =>
          this.specialize({ impl, receiver, selected, slots, allowOpen }),
        );
        if (!concrete) continue;
        const key = concrete.trait?.id ?? "";
        const previous = witnesses.get(key);
        if (previous) {
          for (const [name, type] of previous.env)
            if (!same(concrete.env.get(name)!, type)) this.ambiguous(impl);
          continue;
        }
        witnesses.set(key, concrete);
        yield concrete;
      }
    }
  }

  private ambiguous(impl: Implementation): never {
    fail(
      impl.decl.target.span,
      "Ambiguous implementation parameters for " +
        (impl.trait?.name ?? impl.target.name) +
        ". Multiple substitutions match the same receiver",
      "trait",
    );
  }

  private partialBounds(impl: Implementation, slots: Map<string, Ty>): boolean {
    for (const param of impl.env.values()) {
      const actual = slots.get(param.id);
      if (!actual || !param.bound || hasParam(actual)) continue;
      if (
        hasParam(param.bound) &&
        [...impl.env.values()].some(
          (p) => !slots.has(p.id) && includesParameter(param.bound!, p),
        )
      )
        continue;
      const required = substitute(this.types, param.bound, slots);
      if (
        !hasParam(required) &&
        !this.relations.fits(actual, required, impl.module)
      )
        return false;
    }
    return true;
  }

  private specialize({
    impl,
    receiver,
    selected,
    slots,
    allowOpen,
  }: {
    impl: Implementation;
    receiver: Ty;
    selected?: Ty;
    slots: Map<string, Ty>;
    allowOpen: boolean;
  }): (Implementation & { open?: boolean }) | undefined {
    const env = new Map<string, Ty>();
    let bindings = 0;
    const pending: Ty[] = [];
    for (const [name, param] of impl.env) {
      const actual = slots.get(param.id);
      if (actual) bindings++;
      else if (
        !includesParameter(receiver, param) &&
        !(selected && includesParameter(selected, param))
      ) {
        if (
          !allowOpen ||
          !impl.trait ||
          includesParameter(impl.target, param) ||
          !includesParameter(impl.trait, param)
        )
          return;
        pending.push(param);
      }
      env.set(name, actual ?? param);
    }
    // Coherence unifies in both directions; lookup can only bind the
    // implementation's variables, never those of the caller.
    if (bindings !== slots.size) return;
    for (const [name, param] of impl.env) {
      if (
        param.bound &&
        !pending.some(
          (p) => same(p, param) || includesParameter(param.bound!, p),
        ) &&
        !this.relations.fits(
          env.get(name)!,
          substitute(this.types, param.bound, slots),
          impl.module,
        )
      )
        return;
    }
    if (!same(substitute(this.types, impl.target, slots), receiver)) return;
    const trait = impl.trait && substitute(this.types, impl.trait, slots);
    if (selected && !same(trait!, selected)) return;
    return { ...impl, env, target: receiver, trait, open: !!pending.length };
  }
  /** Remember the symbolic match before specialization can make two
   * overloads appear identical. A default method is its own requirement. */
  bindRequirement(method: FnDecl, requirement: FnDecl): void {
    this.requirementLinks.set(method, requirement);
  }

  resolvedRequirement(sig: Signature): Signature | undefined {
    if (!sig.trait) return;
    const req = this.requirements(sig.trait).find((r) =>
      this.matchesRequirement(sig, r),
    );
    if (!req) return;
    return this.signature(
      this.withMethodArguments({ ...req, receiver: sig.receiver }, sig),
    );
  }

  resolvedImplementation(
    candidate: Candidate,
    requirement: Signature,
  ): Signature | undefined {
    if (!this.matchesRequirement(candidate, requirement)) return;
    return this.signature(this.withMethodArguments(candidate, requirement));
  }

  matchesRequirement(c: Candidate, req: Candidate): boolean {
    if (!c.trait || !req.trait || !same(c.trait, req.trait)) return false;
    if (c.decl === req.decl) return true;
    const linked = this.requirementLinks.get(c.decl);
    if (linked) return linked === req.decl;
    const owner = c.trait.origin?.decl;
    if (owner?.kind === "trait" && owner.methods.includes(c.decl)) return false;
    if (
      c.decl.name !== req.decl.name ||
      c.decl.generics.length !== req.decl.generics.length
    )
      return false;
    // Bundled implementations may not have passed through source validation.
    // Compare both signatures in a single symbolic method environment.
    if (c.decl.generics.length) {
      c = { ...c, env: this.types.variables(c.decl.generics, c.module, c.env) };
      req = this.withMethodArguments(req, c);
    }
    const params = this.types.params(c.decl.params, c, c.receiver);
    const expected = this.types.params(req.decl.params, req, c.receiver);
    return (
      params.length === expected.length &&
      params.every((p, i) => {
        const q = expected[i]!;
        return (
          same(p.type, q.type) &&
          (p.decl.name === "self") === (q.decl.name === "self") &&
          p.decl.label === q.decl.label &&
          p.decl.mutable === q.decl.mutable &&
          p.decl.optional === q.decl.optional
        );
      })
    );
  }

  private withMethodArguments(
    candidate: Candidate,
    source: Candidate,
  ): Candidate {
    if (!candidate.decl.generics.length) return candidate;
    const env = new Map(candidate.env);
    candidate.decl.generics.forEach((parameter, i) => {
      const argument = source.env.get(source.decl.generics[i]!.name);
      if (!argument)
        fail(
          source.decl.span,
          "Missing method specialization for " + source.decl.name,
          "trait",
        );
      env.set(parameter.name, argument);
    });
    return { ...candidate, env };
  }
  fromRef(ref: SymbolRef): Candidate[] {
    if (ref.decl.kind !== "fn") return [];
    if (!ref.owner) return [this.free.get(ref.decl)!];
    const trait = this.types.instantiate(ref.owner, [], ref.decl.span);
    return this.requirements(trait)
      .filter((c) => c.decl === ref.decl)
      .map((c) => ({ ...c, operation: true }));
  }
}
