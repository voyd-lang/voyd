import type { TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Field, Generic, Param, Row, TypeNode } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { BoundModule, Program, SymbolRef } from "./modules.js";

export type Ty = {
  id: string;
  name: string;
  kind: TypeInfo["kind"] | "param" | "intersection";
  origin?: SymbolRef;
  aliases?: Set<SymbolRef>;
  /** Declaration-specific labels and order for reification. Type identity
   * and exact writable storage always use the canonical id above. */
  layout?: {
    key: string;
    /** Internal source identity, independent of the shared reified layout. */
    site: string;
    alias?: { ref: SymbolRef; args: Ty[] };
  };
  args: Ty[];
  fields: Member[];
  variants: Ty[];
  fn?: FunctionType;
  bound?: Ty;
};
export type Member = {
  name: string;
  type: Ty;
  optional: boolean;
  decl?: Field;
  owner?: BoundModule;
};
export type Parameter = {
  decl: Param;
  type: Ty;
  /** Source signature of a parameter represented by an internal handle. */
  displayType?: string;
};
export type FunctionType = { params: Parameter[]; result: Ty; row?: Effects };
export type Effects = { types: Ty[]; open: boolean };
export type Substitution = Map<string, Ty>;
export type Scope = { module: BoundModule; env: Substitution };

const base = (id: string, kind: Ty["kind"], name = id): Ty => ({
  id,
  kind,
  name,
  args: [],
  fields: [],
  variants: [],
});
const primitives = [
  "void",
  "bool",
  "i32",
  "i64",
  "f32",
  "f64",
  "String",
  "never",
];
const internal = ["~self", "$place", "$missing", "$continuation"];
// Quoted field names and labels can contain the delimiters used in type IDs.
export const labelKey = (value: string) =>
  /^[\p{L}_][\p{L}\p{N}_]*$/u.test(value) ? value : JSON.stringify(value);
/** Input matching ignores a callback's permission and capability checks.
 * They are enforced on the selected declaration, including through UFCS. */
export function argumentShape(type: Ty): string {
  if (!type.fn) return type.id;
  const inputs = type.fn.params.map(({ decl, type }) => [
    decl.label,
    decl.optional,
    argumentShape(type),
  ]);
  return JSON.stringify(["callback", inputs, argumentShape(type.fn.result)]);
}
export const isNumber = (t: Ty): boolean =>
  ["i32", "i64", "f32", "f64"].includes(t.id);
export const options = (t: Ty) => (t.kind === "union" ? t.variants : [t]);
export const same = (a: Ty, b: Ty) => a.id === b.id;
export const layoutKey = (t: Ty): string => t.layout?.key ?? t.id;
const sourceKey = (t: Ty): string => t.layout?.site ?? t.id;
export const distinct = (list: Ty[]) => [
  ...new Map(list.map((t) => [t.id, t])).values(),
];
export const parameterType = (p: Parameter, types: Types) =>
  p.decl.optional ? types.optional(p.type) : p.type;
export const hasParam = (t: Ty): boolean =>
  t.kind === "param" ||
  t.args.some(hasParam) ||
  !!t.fn?.row?.types.some(hasParam) ||
  (t.kind === "record" && t.fields.some((f) => hasParam(f.type))) ||
  (t.kind === "union" && t.variants.some(hasParam));
/** A generic appearing only in a callback row doesn't change the
 * specificity of its argument list. */
export const shapeHasParam = (t: Ty): boolean =>
  t.fn ? t.args.some(shapeHasParam) : hasParam(t);
/** Hide compiler-assigned type variable IDs and namespace prefixes in
 * editor text, preserving quoted labels verbatim. */
export const display = (t: Ty) =>
  t.id.replace(
    /"(?:\\.|[^"\\])*"|\$\d+:|(?:[\p{ID_Continue}-]+::)+/gu,
    (token) => (token.startsWith('"') ? token : ""),
  );
export const byName = (m: BoundModule, name: string, span?: Span) =>
  m
    .lookup(name, span)
    .find((r) => ["alias", "object", "union", "trait"].includes(r.decl.kind));
/** An alias can fix, reorder, or wrap a family's parameters. Qualified
 * members take the parameters visible at the alias, in its lexical scope. */
export const typeParameters = (ref: SymbolRef) => {
  const { decl, module } = ref.owner?.decl.kind === "alias" ? ref.owner : ref;
  return { module, generics: "generics" in decl ? decl.generics : [] };
};
export const typeKey = (name: string, args: Ty[]) =>
  args.length ? name + "<" + args.map((a) => a.id).join(",") + ">" : name;

export class Types {
  /** Installed once the complete implementation catalog is available. */
  checkBounds?: (ref: SymbolRef, args: Ty[], span: Span) => void;
  readonly table = new Map<string, Ty>(
    [...primitives, ...internal].map((id) => [id, base(id, "primitive")]),
  );
  readonly shapeRequests = new Map<Ty, string>();
  readonly std = new Map<string, SymbolRef>();
  private readonly expanding = new Set<string>();
  private readonly instances = new Map<string, Ty>();
  private readonly layouts = new Map<string, string>();
  private readonly sites = new Map<string, Ty>();
  private serial = 0;

  constructor(readonly program: Program) {
    for (const m of program.modules) {
      if (!m.trusted) continue;
      for (const [k, refs] of m.symbols) {
        const symbol = refs.find(
          (r) =>
            r.module === m &&
            ["object", "trait", "alias", "union"].includes(r.decl.kind),
        );
        if (symbol && !symbol.owner) this.std.set(k, symbol);
      }
    }
  }

  get(id: string) {
    const t = this.table.get(id);
    if (!t) throw new Error("Internal missing type " + id);
    return t;
  }

  standard(name: string, args: Ty[] = []): Ty {
    const ref = this.std.get(name);
    if (!ref)
      fail(
        this.program.entry.ast.span,
        "Missing standard type " + name,
        "resolve",
      );
    return this.instantiate(ref, args, ref.decl.span);
  }
  optional(value: Ty): Ty {
    return this.standard("Optional", [value]);
  }

  resolve(node: TypeNode, scope: Scope): Ty {
    const each = (n: TypeNode) => this.resolve(n, scope);
    switch (node.kind) {
      case "name": {
        const chain =
          node.name === "~self" && scope.module.source[node.span.start] === "~";
        const known =
          scope.env.get(node.name) ??
          (chain || primitives.includes(node.name)
            ? this.get(node.name)
            : undefined);
        if (known) {
          if (node.args.length)
            fail(node.span, "Unexpected type arguments to " + node.name);
          return known;
        }
        const ref = byName(scope.module, node.name, node.span);
        if (!ref) fail(node.span, "Unknown type " + node.name, "resolve");
        return this.instantiate(ref, node.args.map(each), node.span);
      }
      case "record":
        return this.record(this.fields(node.fields, scope));
      case "union":
        return this.union(node.items.map(each), node.span);
      case "tuple":
        return this.tuple(node.items.map(each));
      case "intersection":
        return this.intersection(node.items.map(each), node.span);
      case "fn":
        return this.function({
          params: this.params(node.params, scope),
          result: each(node.result),
          row: this.row(node.row, scope),
        });
    }
  }

  params(params: Param[], scope: Scope, receiver?: Ty): Parameter[] {
    return params.map((decl) => {
      const type = decl.type
        ? this.resolve(decl.type, scope)
        : decl.name === "self"
          ? receiver
          : undefined;
      if (!type)
        fail(decl.span, "Parameter requires a type or a method receiver");
      return { decl, type };
    });
  }
  row(row: Row | undefined, scope: Scope): Effects | undefined {
    if (!row) return;
    const types = row.types.map((n) => this.resolve(n, scope));
    if (types.some((t) => t.kind !== "trait"))
      fail(row.span, "Effect row requires traits", "effect");
    return { open: row.open, types: distinct(types) };
  }

  variables(
    generics: Generic[],
    module: BoundModule,
    outer?: Substitution,
  ): Substitution {
    const env = new Map(outer);
    const fresh = new Set<string>();
    for (const p of generics) {
      if (fresh.has(p.name))
        fail(p.span, "Duplicate generic parameter " + p.name);
      fresh.add(p.name);
      env.set(
        p.name,
        base("$" + ++this.serial + ":" + p.name, "param", p.name),
      );
    }
    if (!generics.some((p) => p.constraint)) return env;
    // An F-bound such as T: Ordered<T> must see the complete environment
    // before checking the arguments of Ordered, including later parameters.
    const check = this.checkBounds;
    const pending: { ref: SymbolRef; args: Ty[]; span: Span }[] = [];
    if (check)
      this.checkBounds = (ref, args, span) => {
        pending.push({ ref, args, span });
      };
    try {
      for (const p of generics)
        if (p.constraint)
          env.get(p.name)!.bound = this.resolve(p.constraint, { module, env });
    } finally {
      this.checkBounds = check;
    }
    const done = new Set<Ty>(),
      active = new Set<Ty>();
    const visit = (type: Ty, span: Span): void => {
      if (done.has(type)) return;
      if (active.has(type))
        fail(span, "Cyclic generic constraint involving " + type.name);
      active.add(type);
      if (type.kind === "param" && type.bound) visit(type.bound, span);
      if (type.kind === "intersection")
        type.args.forEach((t) => visit(t, span));
      if (type.kind === "union") type.variants.forEach((t) => visit(t, span));
      active.delete(type);
      done.add(type);
    };
    for (const p of generics)
      if (p.constraint) visit(env.get(p.name)!, p.constraint.span);
    for (const { ref, args, span } of pending) check!(ref, args, span);
    return env;
  }

  instantiate(ref: SymbolRef, args: Ty[], span: Span): Ty {
    const { decl, module } = ref;
    if (ref.owner?.decl.kind === "alias") {
      // Resolve the family before looking in the nominal instance cache.
      // The alias's arguments can differ from the member's canonical ones.
      const family = this.instantiate(ref.owner, args, span);
      const member = family.variants.find(
        (variant) => variant.origin?.id === ref.id,
      );
      if (!member) fail(span, "Unknown variant " + decl.name, "resolve");
      return member;
    }
    if (
      decl.kind !== "alias" &&
      decl.kind !== "object" &&
      decl.kind !== "union" &&
      decl.kind !== "trait"
    )
      fail(span, decl.name + " is not a type");
    if (args.length !== decl.generics.length)
      fail(
        span,
        decl.name + " requires " + decl.generics.length + " type arguments",
      );
    if (decl.generics.some((g) => g.constraint))
      this.checkBounds?.(ref, args, span);
    const id = typeKey(ref.id, args);
    const key = JSON.stringify([ref.id, ...args.map(sourceKey)]);
    const existing = this.instances.get(key);
    if (existing) return existing;
    const scope = {
      module,
      env: new Map(decl.generics.map((g, i) => [g.name, args[i]!])),
    };
    if (this.expanding.has(ref.id))
      fail(span, "Recursive type alias " + decl.name);
    if (decl.kind === "alias") return this.alias(ref, decl.type, scope);
    if (decl.kind === "union") {
      const members = decl.variants.map((v) => {
        const member = byName(module, decl.name + "::" + v.name);
        if (!member)
          fail(v.span, "Unresolved union member " + v.name, "resolve");
        return this.instantiate(member, args, v.span);
      });
      const result = this.union(members, span, true);
      if (result.kind === "union") {
        result.origin = ref;
        result.name = decl.name;
        result.args = args;
      }
      this.instances.set(key, result);
      return result;
    }
    const builtin =
      module.trusted && decl.attrs.some((a) => a.name === "intrinsic");
    const result = base(id, builtin ? "builtin" : decl.kind, decl.name);
    result.args = args;
    result.origin = ref;
    this.instances.set(key, result);
    if (args.some((arg) => arg.layout))
      this.layout(result, ["instance", ref.id, ...args.map(layoutKey)]);
    this.save(result);
    if (decl.kind === "object")
      lazyFields(result, () => this.fields(decl.fields, scope, module));
    return result;
  }

  /** The catalog visits aliases before installing the bound checker. Resolve
   * their targets again when checking declarations, interning only the layout. */
  private alias(ref: SymbolRef, target: TypeNode, scope: Scope): Ty {
    this.expanding.add(ref.id);
    try {
      const type = this.resolve(target, scope);
      const args = [...scope.env.values()];
      if (type.kind === "union") {
        const canonical = this.get(type.id);
        type.aliases = canonical.aliases ??= new Set();
        type.aliases.add(ref);
        if (!canonical.origin && target.kind === "union") {
          canonical.name = ref.decl.name;
          canonical.origin = ref;
          canonical.args = args;
        }
      }
      // Forwarding aliases preserve the declared layout of their target.
      if (
        target.kind === "name" ||
        (type.kind !== "record" && type.kind !== "union")
      )
        return type;
      return this.layout({ ...type }, ["alias", ref.id, layoutKey(type)], {
        ref,
        args,
      });
    } finally {
      this.expanding.delete(ref.id);
    }
  }

  private fields(fields: Field[], scope: Scope, owner?: BoundModule): Member[] {
    const seen = new Set<string>();
    return fields.map((decl) => {
      if (seen.has(decl.name)) fail(decl.span, "Duplicate field " + decl.name);
      seen.add(decl.name);
      return {
        name: decl.name,
        type: this.resolve(decl.type, scope),
        optional: decl.optional,
        decl,
        owner,
      };
    });
  }

  private save(t: Ty): Ty {
    const prev = this.table.get(t.id);
    if (prev) return prev;
    this.table.set(t.id, t);
    return t;
  }
  private layout(
    t: Ty,
    parts: unknown[],
    alias?: { ref: SymbolRef; args: Ty[] },
  ): Ty {
    const shape = JSON.stringify(parts);
    const key = this.layouts.get(shape) ?? "#" + this.layouts.size;
    this.layouts.set(shape, key);
    return this.atSite(t, key, alias);
  }

  /** A structural declaration retains its own field locations, even under a
   * tuple or generic wrapper. Equal layouts still share checked function bodies.
   * Refer only to immediate children so recursive types stay finite. */
  private atSite(
    t: Ty,
    key: string,
    alias?: { ref: SymbolRef; args: Ty[] },
  ): Ty {
    const origins =
      t.kind === "record"
        ? t.fields.map(({ decl, type }) => [
            decl?.span.file,
            decl?.span.start,
            sourceKey(type),
          ])
        : (t.kind === "union" ? t.variants : t.args).map(sourceKey);
    const site = JSON.stringify([key, origins, alias?.args.map(sourceKey)]);
    const previous = this.sites.get(site);
    if (previous) return previous;
    t.layout = { key, site: "@" + this.sites.size, alias };
    this.sites.set(site, t);
    return t;
  }
  record(fields: Member[]): Ty {
    const id =
      "{" +
      fields
        .map(
          (f) => labelKey(f.name) + (f.optional ? "?" : "") + ":" + f.type.id,
        )
        .sort()
        .join(",") +
      "}";
    const t = { ...base(id, "record"), fields };
    const canonical = this.save(t);
    if (!fields.some((f) => f.decl || f.type.layout)) return canonical;
    return this.layout(t, [
      "record",
      fields.map((f) => [f.name, f.optional, layoutKey(f.type), f.decl?.doc]),
    ]);
  }
  tuple(args: Ty[]): Ty {
    const id = "(" + args.map((x) => x.id).join(",") + ")";
    const t = {
      ...base(id, "tuple"),
      args,
      fields: args.map((type, i) => ({
        name: String(i),
        type,
        optional: false,
      })),
    };
    const canonical = this.save(t);
    return args.some((a) => a.layout)
      ? this.layout(t, ["tuple", ...args.map(layoutKey)])
      : canonical;
  }
  intersection(args: Ty[], span: Span): Ty {
    const fields = () => intersectFields(args, span);
    if (args.every((t) => t.kind === "record")) return this.record(fields());
    const id = args
      .map((t) => t.id)
      .sort()
      .join("&");
    const previous = this.table.get(id);
    if (previous) return previous;
    const result = { ...base(id, "intersection"), args };
    lazyFields(result, fields);
    return this.save(result);
  }
  union(items: Ty[], span: Span, declared = false): Ty {
    const variants = distinct(items.flatMap(options));
    if (variants.some((t) => t.kind !== "object" && t.kind !== "param"))
      fail(span, "Union variants must be nominal objects");
    // Narrowing to one alternative returns that nominal object. A declared
    // singleton still carries a union discriminator at a data boundary.
    if (variants.length === 1 && !declared) return variants[0]!;
    const id =
      (variants.length === 1 ? "|" : "") +
      variants
        .map((x) => x.id)
        .sort()
        .join("|");
    const canonical = this.save({ ...base(id, "union"), variants });
    if (
      variants.every(
        (member, i) => sourceKey(canonical.variants[i]!) === sourceKey(member),
      )
    )
      return canonical;
    return variants.every(
      (member, i) => layoutKey(canonical.variants[i]!) === layoutKey(member),
    )
      ? this.atSite({ ...canonical, variants }, layoutKey(canonical))
      : this.layout({ ...canonical, variants }, [
          "union",
          ...variants.map(layoutKey),
        ]);
  }
  function(fn: FunctionType): Ty {
    const input = fn.params
      .map(
        ({ decl: p, type: t }) =>
          (p.label ? labelKey(p.label) + ":" : "") +
          (p.mutable ? "~" : "") +
          t.id +
          (p.optional ? "?" : ""),
      )
      .join(",");
    const row = fn.row
      ? ":(" +
        fn.row.types
          .map((t) => t.id)
          .sort()
          .join(",") +
        (fn.row.open ? ",open" : "") +
        ")"
      : "";
    const id = "fn(" + input + ")" + row + "->" + fn.result.id;
    const args = [...fn.params.map((p) => p.type), fn.result];
    // Defaults belong to a named declaration. All values of this type share
    // an arity, even when one of their declarations can supply a default.
    const params = fn.params.map((p) =>
      p.decl.default ? { ...p, decl: { ...p.decl, default: undefined } } : p,
    );
    const type = { ...base(id, "fn"), fn: { ...fn, params }, args };
    const canonical = this.save(type);
    return args.some((a) => a.layout)
      ? this.layout(type, ["fn", id, ...args.map(layoutKey)])
      : canonical;
  }
}

/** Do not open a nominal receiver while resolving one of its own fields.
 * This also covers an indirect reference such as Node & Visit. */
function lazyFields(type: Ty, resolve: () => Member[]) {
  let fields: Member[] | undefined;
  Object.defineProperty(type, "fields", {
    enumerable: true,
    get: () => (fields ??= resolve()),
  });
}

function intersectFields(args: Ty[], span: Span): Member[] {
  const fields = new Map<string, Member>();
  for (const type of args) {
    for (const field of type.fields) {
      const prev = fields.get(field.name);
      if (
        prev &&
        (!same(prev.type, field.type) || prev.optional !== field.optional)
      )
        fail(span, "Conflicting intersection field " + field.name);
      fields.set(field.name, field);
    }
  }
  return [...fields.values()];
}

export function fieldVisible(field: Member, module: BoundModule): boolean {
  return !field.owner || field.owner === module || !!field.decl?.pub;
}
export const memberType = (field: Member, types: Types) =>
  field.optional ? types.optional(field.type) : field.type;
