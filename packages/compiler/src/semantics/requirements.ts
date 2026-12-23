import {
  substituteOrigin,
  type Arguments,
  type Input,
  type Source,
} from "./callback-inputs.js";
import type { Param } from "../parser/ast.js";
import type { Span } from "../source.js";
import type { Checked } from "./check.js";

/** Within a trait a concrete operation has a string ID. A generic family is
 * identified by its declaration offset, regardless of which specializations
 * have been discovered so far. */
export type OperationKey = string | number;

/** Omitted rows are inferred as a least fixed point. Requirements arriving
 * via an input callback and requirements introduced by the body are distinct
 * facts even when they request the very same operation. */
export type Need = { trait: string; operation?: OperationKey; via?: Input };
export type Mask = Map<
  string,
  "all" | { ids: Set<OperationKey>; remaining: readonly OperationKey[] }
>;
export type Forwarding = {
  /** Invoke a supplied callback, attributing its requirements to that input. */
  via?: Source;
  /** Substitute the actual argument for each callee callback parameter. */
  inputs?: Arguments;
};
type Edge = Forwarding & { caller: Checked; span: Span; mask?: Mask };
type Pending = Need & { target: Checked; span: Span };
type Facts = Map<string, Map<OperationKey | undefined, Set<Input | undefined>>>;
type Options = {
  publish?: boolean;
  familyOf?: (id: string) => number | undefined;
  onFact?: (target: Checked, need: Need) => void;
};

export class Requirements {
  inherited?: Requirements;
  constructor(private readonly options: Options = {}) {}

  private readonly sources = new Map<Checked, Checked[]>();
  private readonly edges = new Map<Checked, Edge[]>();
  private readonly facts = new Map<Checked, Facts>();

  add(target: Checked, span: Span, need: Need) {
    const stack: Pending[] = [{ target, span, ...need }];
    while (stack.length) {
      const current = stack.pop()!;
      const { target, trait, operation, via } = current;
      const facts: Facts = this.facts.get(target) ?? new Map();
      const ops =
        facts.get(trait) ??
        new Map<OperationKey | undefined, Set<Input | undefined>>();
      const origins = ops.get(operation) ?? new Set<Input | undefined>();
      if (origins.has(via)) continue;
      origins.add(via);
      ops.set(operation, origins);
      facts.set(trait, ops);
      this.facts.set(target, facts);
      if (this.options.publish !== false && !target.needs.has(trait)) {
        target.needs.set(trait, current.span);
        target.view.effects.push(trait);
      }
      if (origins.size === 1) this.options.onFact?.(target, current);
      for (const edge of this.edges.get(target) ?? []) {
        for (const need of forwarded(edge, current))
          stack.push({ target: edge.caller, span: edge.span, ...need });
      }
    }
  }

  private known(source: Checked): Facts | undefined {
    return this.facts.get(source) ?? this.inherited?.known(source);
  }

  /** Rechecking a recursive reference must retain operation identity
   * (for partial handlers) and callback provenance (for public APIs). */
  *requirements(source: Checked): Iterable<Need> {
    for (const [trait, ops] of this.known(source) ?? [])
      for (const [operation, origins] of ops)
        for (const via of origins) yield { trait, operation, via };
  }

  /** A lifted closure can itself be passed as a callback. Recursive
   * origins are checked again if the graph gains an independent use. */
  captured(source: Checked): Source | undefined {
    if (!source.needs.size) return;
    const effects = new Map<string, Set<Input>>();
    effect: for (const [trait, ops] of this.known(source) ?? []) {
      const group = new Set<Input>();
      for (const origins of ops.values()) {
        for (const origin of origins) {
          if (!origin) continue effect;
          group.add(origin);
        }
      }
      effects.set(trait, group);
    }
    return effects.size ? { effects } : undefined;
  }

  /** Every path must forward an input. A single independent use requires
   * the package API to name the capability, even in a recursive function. */
  introduced(source: Checked, trait: string, accepts: (p: Param) => boolean) {
    const facts = this.known(source)?.get(trait);
    if (!facts) return true;
    for (const origins of facts.values()) {
      for (const input of origins)
        if (!input || !accepts(input.parameter)) return true;
    }
    return false;
  }

  /** A recursive source can discover new requirements after its caller has
   * been checked. During flow analysis such a call can still reach a handler. */
  pending(source: Checked, seen = new Set<Checked>()): boolean {
    if (seen.has(source)) return false;
    seen.add(source);
    const via = this.sources.get(source) ?? this.inherited?.sources.get(source);
    return !source.complete || !!via?.some((fn) => this.pending(fn, seen));
  }

  requests(source: Checked, trait: string, id: string) {
    const requested = this.known(source)?.get(trait);
    if (!requested) return false;
    if (requested.has(id) || requested.has(undefined)) return true;
    const family = this.options.familyOf?.(id);
    return family !== undefined && requested.has(family);
  }

  describe(source?: Checked): string {
    if (!source) return "";
    const facts = this.known(source);
    if (!facts) return "";
    return JSON.stringify(
      [...facts].map(([id, ops]) => [id, [...ops.keys()].sort()]),
    );
  }

  forward(source: Checked, edge: Edge) {
    const dependencies = this.sources.get(edge.caller) ?? [];
    dependencies.push(source);
    this.sources.set(edge.caller, dependencies);
    const edges = this.edges.get(source) ?? [];
    edges.push(edge);
    this.edges.set(source, edges);
    for (const need of this.requirements(source))
      for (const next of forwarded(edge, need))
        this.add(edge.caller, edge.span, next);
  }
}

function originsFor(edge: Edge, trait: string, via: Input | undefined) {
  if (edge.via?.effects?.has(trait)) return edge.via.effects.get(trait)!;
  return via
    ? (substituteOrigin(edge.inputs, trait, via) ?? [undefined])
    : [undefined];
}

/** A declared capability permits every instance operation. Split this bound
 * at the first partial handler so enclosing handlers see just the remainder.
 * Apply the same rule to existing facts and later recursive discoveries. */
function* forwarded(
  edge: Edge,
  { trait, operation, via }: Need,
): Iterable<Need> {
  const handled = edge.mask?.get(trait);
  if (handled === "all") return;
  if (operation !== undefined && handled?.ids.has(operation)) return;
  const remaining =
    operation === undefined && handled ? handled.remaining : [operation];
  for (const input of originsFor(edge, trait, via))
    for (const id of remaining) yield { trait, operation: id, via: input };
}
