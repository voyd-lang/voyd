import type { Artifact } from "../../semantics/codegen-view/index.js";

type Storage = "i32" | "bool" | "i64" | "f32" | "f64" | "eqref";
type Slot = { name: string; storage: Storage; reader?: string };
export type RecordLayout = {
  index: number;
  type: string;
  make: string;
  slots: readonly Slot[];
};

/** Constructor operands and the public key/value vectors use written order.
 * Keep a layout per order, even when two declarations have the same canonical
 * type. A reader specializes one order and accepts the others via $field. */
export class RecordLayouts {
  readonly all: readonly RecordLayout[];
  readonly hasLenses: boolean;
  private readonly tags = new Map<string, ReadonlySet<string>>();
  private readonly snapshots = new Map<string, boolean>();
  private readonly byType = new Map<string, RecordLayout[]>();

  constructor(
    private readonly artifact: Artifact,
    enabled: boolean,
    abiTypes: ReadonlySet<string> = new Set(),
  ) {
    const layouts: RecordLayout[] = [];
    this.all = layouts;
    this.hasLenses =
      enabled && artifact.sites.some((site) => site.op === "lens");
    if (!enabled) return;
    if (artifact.sites.some((site) => site.op === "is"))
      this.planTags(artifact.types);
    const orders = constructionOrders(artifact, abiTypes);
    for (const [type, variants] of orders) {
      const info = artifact.types[type];
      if (!info) continue;
      if (info.kind !== "object" && info.kind !== "record") continue;
      // The Wasm constructor has one parameter per field. Keep larger records
      // on the vector path, which also handles arbitrary spreads.
      if (!info.fields?.length || info.fields.length > 1000) continue;
      const fields = new Map<string, Storage>(
        info.fields.map((field) => [
          field.name,
          field.optional ? "eqref" : storage(field.type),
        ]),
      );
      const family: RecordLayout[] = [];
      for (const { names } of variants) {
        if (names.length !== fields.size || new Set(names).size !== fields.size)
          continue;
        if (names.some((name) => !fields.has(name))) continue;
        const index = layouts.length;
        const slots = names.map((name, i) => ({
          name,
          storage: fields.get(name)!,
          reader: family.length ? undefined : `record.get.${index}.${i}`,
        }));
        const layout = { type, slots, index, make: `record.make.${index}` };
        family.push(layout);
        layouts.push(layout);
      }
      if (family.length) this.byType.set(type, family);
    }
  }

  /** A host may send a shape token that canonicalizes to a variant, or
   * an erased library constructor such as Some. Only use token equality
   * for closed families whose members each have one nominal spelling. */
  private planTags(types: Artifact["types"]) {
    const aliases = new Set(Object.values(types).map((t) => t.canonical));
    const nominal = (id: string) => {
      const t = types[id];
      return (
        t?.kind === "object" &&
        !t.args?.length &&
        !t.custom &&
        !t.canonical &&
        !aliases.has(id)
      );
    };
    for (const [id, t] of Object.entries(types)) {
      if (
        t.kind === "union" &&
        !t.canonical &&
        !t.args?.length &&
        t.variants?.every(nominal)
      )
        this.tags.set(id, new Set(t.variants));
    }
  }

  hasDirectTag(type: string, variant: string): boolean {
    return this.tags.get(type)?.has(variant) ?? false;
  }

  /** Only closed shapes prove that no mutable storage is reachable. A
   * structural record or trait may have unseen fields. Stop on recursive
   * edges instead of assuming a cycle contains only immutable objects. */
  immutable(type: string): boolean {
    const known = this.snapshots.get(type);
    if (known !== undefined) return known;
    this.snapshots.set(type, false);
    const t = this.artifact.types[type];
    const safe =
      t?.kind === "primitive" ||
      t?.kind === "fn" ||
      (t?.kind === "builtin" &&
        ["Bytes", "StringSlice", "Ref"].includes(t.name)) ||
      (t?.kind === "object" &&
        !!t.fields?.every((f) => this.immutable(f.type))) ||
      (t?.kind === "union" && !!t.variants?.every((id) => this.immutable(id)));
    this.snapshots.set(type, safe);
    return safe;
  }

  construct(
    type: string,
    names: readonly string[],
    inputs: readonly string[],
  ): string | undefined {
    const layout = this.byType.get(type)?.find((v) => sameOrder(v, names));
    if (!layout || inputs.length !== names.length) return;
    if (inputs.some((input, i) => storage(input) !== layout.slots[i]!.storage))
      return;
    return layout.make;
  }

  reader(type: string, name: string, result: string): string | undefined {
    if (result === "void" || result === "never") return;
    // A pattern can project a variant while the saved subject still has
    // the union type. Each reader guards its concrete layout at runtime and
    // falls back to the ordinary field path for other variants or orders.
    const t = this.artifact.types[type];
    const candidates = t?.kind === "union" && t.variants ? t.variants : [type];
    for (const id of candidates) {
      const layout = this.byType.get(id)?.[0];
      const slot = layout?.slots.find((slot) => slot.name === name);
      if (slot?.storage === storage(result)) return slot.reader;
    }
    return;
  }
}

/** Only actual constructors need a dynamic projection table entry. Prefer
 * declaration order for direct reads, then the most frequent source order. */
function constructionOrders(artifact: Artifact, abiTypes: ReadonlySet<string>) {
  type Order = { names: string[]; count: number };
  const orders = new Map<string, Map<string, Order>>();
  function add(type: string, names?: string[]) {
    if (!names?.length || names.includes("")) return;
    const family = orders.get(type) ?? new Map<string, Order>();
    const key = JSON.stringify(names);
    const order = family.get(key) ?? { names, count: 0 };
    order.count++;
    family.set(key, order);
    orders.set(type, family);
  }
  const declared = (type: string) =>
    artifact.types[type]?.fields?.map((f) => f.name);
  for (const type of abiTypes) add(type, declared(type));
  for (const site of artifact.sites)
    if (site.op === "record") add(site.type, site.names);
  return Array.from(orders, ([type, family]) => {
    const canonical = family.get(JSON.stringify(declared(type)));
    const variants = Array.from(family.values()).sort(
      (a, b) =>
        Number(b === canonical) - Number(a === canonical) || b.count - a.count,
    );
    return [type, variants] as const;
  });
}

function sameOrder(layout: RecordLayout, names: readonly string[]): boolean {
  return (
    names.length === layout.slots.length &&
    layout.slots.every((slot, i) => !!names[i] && slot.name === names[i])
  );
}

function storage(type: string): Storage {
  switch (type) {
    case "i32":
    case "bool":
    case "i64":
    case "f32":
    case "f64":
      return type;
    default:
      return "eqref";
  }
}
