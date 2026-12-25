import type { Span } from "../source.js";
import type { World } from "./check.js";
import { typeText } from "./type-text.js";
import type { Ty } from "./types.js";

/** Primitives that call key witnesses. Constructors also put a type to
 * use as a key, but allocate an empty table without calling either witness. */
export const keyOperations = new Set([
  "dict_set",
  "dict_try_insert",
  "dict_vacant",
  "dict_update",
  "dict_update_or_insert",
  "dict_get",
  "dict_contains",
  "dict_remove",
  "set_contains",
  "set_insert",
  "set_remove",
]);

/** Collect only selected calls. Speculative overloads and symbolic templates
 * have their own World. Wait for concrete Eq and Hash witnesses before
 * following exactly the members that contribute to a structural hash. */
export class HashUses {
  readonly #sites = new Map<string, Span>();

  record(op: string, type: Ty | undefined, span: Span) {
    if (
      type &&
      (op === "hash_value" ||
        op === "dict_new" ||
        op === "dict_capacity_new" ||
        op === "set_new" ||
        keyOperations.has(op)) &&
      !this.#sites.has(type.id)
    )
      this.#sites.set(type.id, span);
  }

  diagnose(world: World) {
    const visited = new Set<string>();
    function visit(type: Ty, span: Span) {
      if (visited.has(type.id) || type.origin?.id === "Ref") return;
      visited.add(type.id);
      const info = world.metadata.get(type.id);
      if (info?.hash) return;
      if (info?.equality) {
        const name = typeText(type);
        world.analysis.diagnostics.push({
          code: "constant-hash",
          phase: "type",
          severity: "warning",
          span,
          message: `${name} implements Eq without Hash. Its derived hash is constant, so table lookups can take linear time. Implement Hash<${name}> using the fields compared by Eq, for example self.id.hash(into: into).`,
        });
        return;
      }
      if (type.kind === "tuple" || type.kind === "builtin")
        type.args.forEach((t) => visit(t, span));
      type.fields.forEach(({ type }) => visit(type, span));
      type.variants.forEach((t) => visit(t, span));
    }
    for (const [id, span] of this.#sites) visit(world.types.get(id), span);
  }
}
