import { typeText } from "../type-text.js";
import type { Decl } from "../../parser/ast.js";
import { fail, type Span } from "../../source.js";
import type { World } from "../check.js";
import type { SymbolRef } from "../modules.js";
import { byName, typeKey, type Substitution, type Ty } from "../types.js";
import { parts } from "./unification.js";

type GenericSite = { ref: SymbolRef; args: Ty[] };
type Obligation = GenericSite & { span: Span };

/** Record the symbolic flow of constrained arguments before proving the
 * bounds. T: Order<T> is productive, T: Order<(T,T)> cannot be specialized
 * finitely when Order's own parameter has that same constraint. */
export function prepareBounds(world: World, graph: ExpansionGraph) {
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
              typeText(arg) +
              " does not satisfy " +
              typeText(bound) +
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

type ExpansionEdge = { to: string; grows: boolean; span: Span };

/** Recursion through nominal values is legal. Recursively *growing* a type
 * argument is not a finite specialization graph. Track parameter flow, so
 * harmless permutations and specializations which stabilize remain legal. */
export class ExpansionGraph {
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
      const add = (item: Ty, grows: boolean) => {
        const from = variables.get(item.id);
        if (from) {
          const edges = this.edges.get(from) ?? [];
          edges.push({
            to: target.ref.id + "#" + i,
            grows,
            span: target.span,
          });
          this.edges.set(from, edges);
        }
        // Repeated unions flatten and deduplicate. X | End stabilizes,
        // while X | Link<X> grows through Link's type argument.
        for (const child of parts(item))
          add(child, grows || item.kind !== "union");
      };
      add(arg, false);
    });
  }

  check(kind = "type"): void {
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
            "Unbounded recursive specialization of a generic " + kind,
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
