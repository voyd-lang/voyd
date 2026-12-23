import type { Span } from "../source.js";
import type { Checked } from "./check.js";

/** Omitted rows are inferred as a least fixed point. Every fact is either one
 * operation, or the abstract requirement promised by a closed signature.
 * Carry the former through partial handlers even when callers are recursive. */
type Need = { trait: string; operation?: string };
export type Mask = Map<string, Set<string> | "all">;
type Edge = { caller: Checked; span: Span; mask?: Mask };
type Pending = Need & { target: Checked; span: Span };
type Options = {
  publish?: boolean;
  onFact?: (target: Checked, need: Need) => void;
};

export class Requirements {
  inherited?: Requirements;
  constructor(private readonly options: Options = {}) {}

  private readonly sources = new Map<Checked, Checked[]>();
  private readonly edges = new Map<Checked, Edge[]>();
  private readonly facts = new Map<
    Checked,
    Map<string, Set<string | undefined>>
  >();

  add(target: Checked, span: Span, need: Need) {
    const stack: Pending[] = [{ target, span, ...need }];
    while (stack.length) {
      const current = stack.pop()!;
      const { target, trait, operation } = current;
      const facts =
        this.facts.get(target) ?? new Map<string, Set<string | undefined>>();
      const ops = facts.get(trait) ?? new Set<string | undefined>();
      if (ops.has(operation)) continue;
      ops.add(operation);
      facts.set(trait, ops);
      this.facts.set(target, facts);
      if (this.options.publish !== false && !target.needs.has(trait)) {
        target.needs.set(trait, current.span);
        target.view.effects.push(trait);
      }
      this.options.onFact?.(target, current);
      for (const edge of this.edges.get(target) ?? []) {
        if (passes(edge.mask, trait, operation))
          stack.push({
            target: edge.caller,
            span: edge.span,
            trait,
            operation,
          });
      }
    }
  }

  private known(
    source: Checked,
  ): Map<string, Set<string | undefined>> | undefined {
    return this.facts.get(source) ?? this.inherited?.known(source);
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
    return !!requested && (requested.has(id) || requested.has(undefined));
  }

  describe(source?: Checked): string {
    if (!source) return "";
    const facts = this.known(source);
    if (!facts) return "";
    return JSON.stringify([...facts].map(([id, ops]) => [id, [...ops].sort()]));
  }

  forward(source: Checked, edge: Edge) {
    const dependencies = this.sources.get(edge.caller) ?? [];
    dependencies.push(source);
    this.sources.set(edge.caller, dependencies);
    const edges = this.edges.get(source) ?? [];
    edges.push(edge);
    this.edges.set(source, edges);
    for (const [trait, ops] of this.known(source) ?? []) {
      for (const operation of ops)
        if (passes(edge.mask, trait, operation))
          this.add(edge.caller, edge.span, { trait, operation });
    }
  }
}

function passes(mask: Mask | undefined, trait: string, operation?: string) {
  const handled = mask?.get(trait);
  return handled !== "all" && (!operation || !handled?.has(operation));
}
