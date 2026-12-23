import type { Artifact, Site } from "@voyd-lang/lib/abi.js";

type Mark = (target: string) => void;

/** Every indirect reference must be retained during reachability and
 * accessible to the runtime through the same function id. */
export function visitWitnesses(types: Artifact["types"], mark: Mark) {
  for (const type of Object.values(types)) {
    if (type.equality) mark(type.equality);
    if (type.hash) mark(type.hash);
    if (type.custom) {
      mark(type.custom.read);
      mark(type.custom.write);
    }
  }
}

export function visitTargets(
  op: string,
  data: Pick<Site, "name" | "targets"> | undefined,
  mark: Mark,
) {
  if ((op === "constant" || op === "closure") && data?.name) mark(data.name);
  if (data?.targets) Object.values(data.targets).forEach(mark);
}
