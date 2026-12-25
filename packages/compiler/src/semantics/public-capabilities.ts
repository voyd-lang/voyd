import type { World } from "./check.js";
import type { PublicCapability } from "./codegen-view/index.js";
import { capabilityAttribute } from "./declarations/attributes.js";
import { operationInfo } from "./targets.js";

/** Use the same specialization as a contextual call, including for re-exports.
 * A generic or mutable member must never silently become a marker capability. */
export function publicCapabilities(world: World): PublicCapability[] {
  const result: PublicCapability[] = [];
  for (const [name, refs] of world.program.entry.exports) {
    for (const ref of refs) {
      const { decl } = ref;
      if (decl.kind !== "trait") continue;
      const attr = capabilityAttribute(decl);
      if (!attr) continue;
      const capability: PublicCapability = {
        name,
        id: attr.args.id,
        operations: [],
        unsupported: [],
      };
      result.push(capability);
      if (decl.generics.length) {
        capability.unsupported.push(name);
        continue;
      }
      const trait = world.types.instantiate(ref, [], decl.span);
      for (const candidate of world.catalog.requirements(trait)) {
        const method = candidate.decl;
        if (method.params[0]?.name !== "self") continue;
        if (
          method.generics.length ||
          method.params.some((p) => p.mutable) ||
          !method.result
        ) {
          capability.unsupported.push(method.name);
          continue;
        }
        capability.operations.push({
          name: method.name,
          arguments: method.params.slice(1).map((p) => p.label ?? p.name),
          operation: operationInfo(world, world.catalog.signature(candidate)),
        });
      }
    }
  }
  return result;
}
