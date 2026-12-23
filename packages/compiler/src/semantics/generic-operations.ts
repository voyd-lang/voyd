import type { FnDecl } from "../parser/ast.js";
import type { Catalog, Signature } from "./catalog.js";
import type { Checked } from "./check.js";
import { Requirements } from "./requirements.js";

type Specialization = { id: string; signature: Signature };
type Install = (specialization: Specialization) => void;

/** A generic operation has one Wasm signature per concrete use. Calls and
 * their handlers may be checked in either order, including through recursive
 * functions and dynamic dispatch targets discovered at the end of checking.
 * Speculative overload worlds inherit uses without publishing new ones. */
export class GenericOperations {
  private parent?: GenericOperations;
  readonly rows?: Requirements;
  private readonly uses = new Map<FnDecl, Map<string, Specialization>>();
  private readonly sites = new Map<FnDecl, Install[]>();
  private readonly listeners = new Map<Checked, (operation?: string) => void>();
  private readonly families = new Map<string, number>();

  constructor(catalog: Catalog) {
    // Closed signatures expose a capability bound. Its actual generic
    // instantiations are still needed to build typed handler callbacks.
    // Keep these facts out of the published rows.
    if (
      catalog.traits.some((t) => {
        const decl = t.origin?.decl;
        return (
          decl?.kind === "trait" &&
          decl.methods.some(
            (m) => m.generics.length && m.params[0]?.name === "self",
          )
        );
      })
    )
      this.rows = new Requirements({
        publish: false,
        familyOf: (id) => this.familyOf(id),
        onFact: (target, { operation }) =>
          this.listeners.get(target)?.(
            typeof operation === "string" ? operation : undefined,
          ),
      });
  }

  set inherited(parent: GenericOperations) {
    this.parent = parent;
    if (this.rows) this.rows.inherited = parent.rows;
  }

  /** Dynamic dispatch can discover a call after the prompt was checked. */
  observe(caller: Checked, update: (id?: string) => void) {
    this.listeners.set(caller, update);
  }

  /** A clause can be checked before any concrete request. Keep its symbolic
   * flow key and all later specializations in the same declaration family. */
  identify(id: string, decl: FnDecl) {
    this.families.set(id, decl.span.start);
  }

  familyOf(id: string): number | undefined {
    return this.families.get(id) ?? this.parent?.familyOf(id);
  }

  request(id: string, signature: Signature) {
    const { decl } = signature;
    this.identify(id, decl);
    const instances = this.uses.get(decl) ?? new Map<string, Specialization>();
    if (instances.has(id)) return;
    const use = { id, signature };
    instances.set(id, use);
    this.uses.set(decl, instances);
    this.sites.get(decl)?.forEach((install) => install(use));
  }

  install(template: Signature, materialize: Install) {
    const { decl, trait } = template;
    const seen = new Set<string>();
    const install = (use: Specialization) => {
      if (use.signature.trait?.id !== trait!.id || seen.has(use.id)) return;
      seen.add(use.id);
      materialize(use);
    };
    const listeners = this.sites.get(decl) ?? [];
    listeners.push(install);
    this.sites.set(decl, listeners);
    this.replay(decl, install);
  }

  /** Run once after dispatch has settled. A typed clause may cover only
   * some of the specializations used by this particular scope. */
  missing(
    template: Signature,
    caller: Checked,
    covered: ReadonlyMap<string, unknown>,
  ) {
    const trait = template.trait!.id;
    let missing: Signature | undefined;
    this.replay(template.decl, ({ id, signature }) => {
      if (
        signature.trait?.id === trait &&
        !covered.has(id) &&
        this.rows!.requests(caller, trait, id)
      )
        missing ??= signature;
    });
    return missing;
  }

  private replay(decl: FnDecl, install: Install) {
    this.parent?.replay(decl, install);
    this.uses.get(decl)?.forEach(install);
  }
}
