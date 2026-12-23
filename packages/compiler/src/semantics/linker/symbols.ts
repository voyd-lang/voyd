import type { Decl } from "../../parser/ast.js";
import { fail, type Span } from "../../source.js";
import type { BoundModule, SymbolRef } from "../modules.js";

export type Namespace = Map<string, SymbolRef[]>;

/** Imported names preserve the original declaration. Reaching an overload
 * twice through different facades is idempotent. */
export function bind(
  table: Namespace,
  ref: SymbolRef,
  alias?: { name: string; span: Span },
): boolean {
  const { name, span } = alias ?? ref.decl;
  if ((alias || !ref.owner) && pathRoots.has(name)) {
    fail(
      alias?.span ?? ref.decl.nameSpan ?? span,
      `'${name}' is reserved as a module path root`,
      "resolve",
    );
  }
  const current = table.get(name);
  if (!current) {
    table.set(name, [ref]);
    return true;
  }
  if (
    current.some(
      (item) =>
        item.decl === ref.decl &&
        item.module === ref.module &&
        item.owner === ref.owner,
    )
  )
    return false;
  if (
    ref.decl.kind !== "fn" ||
    current.some((item) => item.decl.kind !== "fn")
  ) {
    fail(span, `Duplicate binding '${name}' in module scope`, "resolve");
  }
  current.push(ref);
  return true;
}

const pathRoots = new Set(["src", "std", "pkg", "self", "super"]);

export const declare = (module: BoundModule, decl: Decl): SymbolRef => ({
  module,
  decl,
  id:
    module.name.startsWith("std::") &&
    ["object", "union", "alias", "trait"].includes(decl.kind)
      ? decl.name
      : `${module.name}::${decl.name}`,
});

export const namespace = (owner: SymbolRef): Namespace | undefined => {
  const { module, decl } = owner;
  if (decl.kind === "union") {
    const table: Namespace = new Map();
    for (const variant of decl.variants) {
      const object: Decl = {
        ...variant,
        kind: "object",
        generics: decl.generics,
        attrs: [],
        pub: decl.pub,
      };
      bind(table, {
        module,
        decl: object,
        owner,
        id: `${owner.id}::${variant.name}`,
      });
    }
    return table;
  }
  if (decl.kind === "trait") {
    const table: Namespace = new Map();
    for (const method of decl.methods) {
      if (method.params[0]?.name === "self") {
        bind(table, {
          module,
          decl: method,
          owner,
          id: `${owner.id}::${method.name}`,
        });
      }
    }
    return table;
  }
};

export const moduleRef = (module: BoundModule, inline?: Decl): SymbolRef => {
  const span: Span = { ...module.ast.span, end: module.ast.span.start };
  return {
    module,
    id: module.name,
    decl: inline ?? {
      kind: "mod",
      name: module.name.split("::").at(-1)!,
      span,
      pub: true,
      attrs: [],
      doc: module.ast.doc,
      declarations: module.ast.declarations,
    },
  };
};
