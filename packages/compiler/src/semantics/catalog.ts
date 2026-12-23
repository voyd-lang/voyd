import type { Declaration, FnDecl } from "../parser/ast.js";
import { fail } from "../source.js";
import { hasWitness } from "./witness.js";
import type { Program, SymbolRef } from "./modules.js";
import {
  byName,
  distinct,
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
  unify,
} from "./declarations/unification.js";

export type Candidate = Scope & {
  decl: FnDecl;
  receiver?: Ty;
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
    const result = decl.result ? this.types.resolve(decl.result, c) : undefined;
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

  methods(receiver: Ty, name: string, selected?: Ty): Candidate[][] {
    const inherent: Candidate[] = [],
      traits: Candidate[] = [];
    for (const impl of this.impls) {
      const contract = impl.trait?.origin?.decl;
      const hasDefault =
        contract?.kind === "trait" &&
        contract.methods.some((d) => d.name === name && d.body);
      if (!hasDefault && !impl.decl.methods.some((d) => d.name === name))
        continue;
      if (selected && selected.origin?.id !== impl.trait?.origin?.id) continue;
      const concrete = this.match(impl, receiver, selected);
      if (!concrete) continue;
      const { module, env, trait } = concrete;
      for (const decl of impl.decl.methods.filter((d) => d.name === name))
        (trait ? traits : inherent).push({
          decl,
          module,
          env,
          receiver,
          trait,
        });
      if (trait && hasDefault)
        for (const req of this.requirements(trait)) {
          if (req.decl.name !== name || !req.decl.body) continue;
          if (
            !impl.decl.methods.some(
              (d) =>
                d.name === name &&
                this.matchesRequirement(
                  { ...concrete, decl: d, receiver },
                  req,
                ),
            )
          )
            traits.push({ ...req, receiver });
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
          if (req.decl.name === name)
            traits.push({ ...req, receiver, dynamic: true });
      }
    }
    const derived = this.derivedMethod({ receiver, name, selected, traits });
    if (derived) traits.push(derived);
    return [inherent, traits];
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
    const { target, trait } = impl;
    if (selected && (!trait || trait.origin?.id !== selected.origin?.id))
      return;
    if (!impl.env.size)
      return same(target, receiver) && (!selected || same(trait!, selected))
        ? impl
        : undefined;
    // Union identity belongs to its alternatives. An alias can retain a
    // different origin for docs and layout without affecting dispatch.
    if (
      target.kind !== "param" &&
      target.kind !== "union" &&
      target.origin?.id !== receiver.origin?.id
    )
      return;
    const initial = new Map<string, Ty>();
    const matches = selected ? unify(trait!, selected, initial) : [initial];
    for (const partial of matches) {
      for (const slots of unify(target, receiver, partial)) {
        const concrete = trySpecialization(() =>
          this.specialize({ impl, receiver, selected, slots }),
        );
        if (concrete) return concrete;
      }
    }
  }

  private specialize({
    impl,
    receiver,
    selected,
    slots,
  }: {
    impl: Implementation;
    receiver: Ty;
    selected?: Ty;
    slots: Map<string, Ty>;
  }): Implementation | undefined {
    const env = new Map<string, Ty>();
    let bindings = 0;
    for (const [name, param] of impl.env) {
      const actual = slots.get(param.id);
      if (actual) bindings++;
      else if (
        !includesParameter(receiver, param) &&
        !(selected && includesParameter(selected, param))
      )
        return;
      env.set(name, actual ?? param);
    }
    // Coherence unifies in both directions; lookup can only bind the
    // implementation's variables, never those of the caller.
    if (bindings !== slots.size) return;
    for (const [name, param] of impl.env) {
      if (
        param.bound &&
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
    return { ...impl, env, target: receiver, trait };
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
