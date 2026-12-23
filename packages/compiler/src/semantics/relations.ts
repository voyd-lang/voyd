import { typeText } from "./type-text.js";
import { fail, type Span } from "../source.js";
import type { BoundModule } from "./modules.js";
import {
  distinct,
  fieldVisible,
  hasParam,
  same,
  type Effects,
  type Ty,
  type Types,
} from "./types.js";

/** Rows are part of a function type, but cannot determine which overload
 * wins. Only collect evidence from them once a declaration is known. */
export const infer = unification(true);
export const inferShape = unification(false);

export function inferRow(
  pattern: Effects | undefined,
  actual: Effects | undefined,
  slots: Map<string, Ty>,
) {
  if (!actual || !pattern) return;
  const remaining = actual.types.filter(
    (t) => !pattern.types.some((p) => same(p, t)),
  );
  for (const capability of pattern.types) {
    if (!hasParam(capability)) continue;
    const candidates = remaining.filter(
      (t) => t.origin?.id === capability.origin?.id,
    );
    if (candidates.length === 1) infer(capability, candidates[0]!, slots);
  }
}

function unification(rows: boolean) {
  return function match(pattern: Ty, actual: Ty, slots: Map<string, Ty>): void {
    if (pattern.kind === "param") {
      if (!slots.has(pattern.id) && !same(pattern, actual))
        slots.set(pattern.id, actual);
      return;
    }
    if (pattern.kind === "record" || pattern.kind === "intersection") {
      for (const f of pattern.fields) {
        const other = actual.fields.find((a) => a.name === f.name);
        if (other) match(f.type, other.type, slots);
      }
      return;
    }
    if (pattern.kind === "union") {
      for (const variant of pattern.variants) {
        const options = actual.kind === "union" ? actual.variants : [actual];
        const matches = options.filter(
          (t) => t.origin?.id === variant.origin?.id,
        );
        if (matches.length === 1) match(variant, matches[0]!, slots);
      }
      return;
    }
    if (
      pattern.origin?.id !== actual.origin?.id ||
      pattern.kind !== actual.kind
    )
      return;
    pattern.args.forEach((t, i) => {
      if (actual.args[i]) match(t, actual.args[i]!, slots);
    });
    if (rows && pattern.fn) inferRow(pattern.fn.row, actual.fn?.row, slots);
  };
}

export function substitute(types: Types, t: Ty, slots: Map<string, Ty>): Ty {
  if (!slots.size || !hasParam(t)) return t;
  if (t.kind === "param") return slots.get(t.id) ?? t;
  return rebuild(types, t, (type) => substitute(types, type, slots));
}

/** Re-intern a type after transforming its immediate constituents. */
export function rebuild(types: Types, t: Ty, replace: (type: Ty) => Ty): Ty {
  const alias = t.layout?.alias;
  if (alias)
    return types.instantiate(
      alias.ref,
      alias.args.map(replace),
      alias.ref.decl.span,
    );
  const args = t.args.map(replace);
  if (t.origin) return types.instantiate(t.origin, args, t.origin.decl.span);
  if (t.fn)
    return types.function({
      params: t.fn.params.map((p) => ({ ...p, type: replace(p.type) })),
      result: replace(t.fn.result),
      row: t.fn.row && { ...t.fn.row, types: t.fn.row.types.map(replace) },
    });
  if (t.kind === "tuple") return types.tuple(args);
  if (t.kind === "record")
    return types.record(t.fields.map((f) => ({ ...f, type: replace(f.type) })));
  if (t.kind === "intersection")
    return types.intersection(args, types.program.entry.ast.span);
  if (t.kind === "union")
    return types.union(t.variants.map(replace), types.program.entry.ast.span);
  return t;
}

export class Relations {
  constructor(
    readonly types: Types,
    readonly implementsTrait: (from: Ty, to: Ty) => boolean,
  ) {}

  fits(from: Ty, to: Ty, m: BoundModule): boolean {
    if (same(from, to) || from.id === "never") return true;
    if (to.kind === "intersection")
      return to.args.every((t) => this.fits(from, t, m));
    if (from.kind === "param" && from.bound)
      return this.fits(from.bound, to, m);
    if (
      from.kind === "intersection" &&
      from.args.some((a) => this.fits(a, to, m))
    )
      return true;
    if (to.kind === "trait") return this.implementsTrait(from, to);
    if (from.kind === "union")
      return from.variants.every((t) => this.fits(t, to, m));
    if (to.kind === "union")
      return to.variants.some((t) => this.fits(from, t, m));
    if (from.kind === "tuple" && to.kind === "tuple")
      return (
        from.args.length === to.args.length &&
        from.args.every((t, i) => this.fits(t, to.args[i]!, m))
      );
    if (to.kind === "record") return !this.shapeProblem(from, to, m);
    if (from.fn && to.fn) {
      const source = from.fn,
        target = to.fn;
      return (
        source.params.length === target.params.length &&
        source.params.every((p, i) => {
          const q = target.params[i]!;
          return (
            p.decl.mutable === q.decl.mutable &&
            p.decl.label === q.decl.label &&
            p.decl.optional === q.decl.optional &&
            same(p.type, q.type)
          );
        }) &&
        this.fits(source.result, target.result, m) &&
        (!target.row ||
          target.row.open ||
          (!!source.row &&
            !source.row.open &&
            source.row.types.every((t) =>
              target.row!.types.some((x) => same(t, x)),
            )))
      );
    }
    return false;
  }
  private shapeProblem(from: Ty, to: Ty, m: BoundModule): string | undefined {
    if (!["record", "object", "intersection"].includes(from.kind))
      return "A structural view needs a value with visible fields";
    for (const field of to.fields) {
      const source = from.fields.find((f) => f.name === field.name);
      if (!source) return "Missing field " + field.name;
      if (!fieldVisible(source, m))
        return "Field " + field.name + " is private in " + typeText(from);
      if (source.optional !== field.optional) {
        const found = source.optional ? "optional" : "required";
        const expected = field.optional
          ? "an optional field"
          : "a required field";
        return (
          "Field " +
          field.name +
          " is " +
          found +
          " but the declared shape expects " +
          expected
        );
      }
      if (!this.fits(source.type, field.type, m))
        return (
          "Field " +
          field.name +
          " requires " +
          typeText(field.type) +
          " but has type " +
          typeText(source.type)
        );
    }
  }

  check(from: Ty, to: Ty, m: BoundModule, span: Span): void {
    if (this.fits(from, to, m)) return;
    const message = "Expected " + typeText(to) + " but found " + typeText(from);
    if (to.kind !== "record") fail(span, message);
    const source =
      from.kind === "union"
        ? from.variants.find((v) => !this.fits(v, to, m))!
        : (from.bound ?? from);
    const problem = this.shapeProblem(source, to, m);
    fail(span, problem ? message + ". " + problem : message);
  }
  join(items: Ty[], m: BoundModule, span: Span): Ty {
    const options = distinct(items.filter((t) => t.id !== "never"));
    if (!options.length) return this.types.get("never");
    const all = options.find((t) => options.every((x) => this.fits(x, t, m)));
    if (all) return all;
    if (options.every((t) => t.kind === "object" || t.kind === "union"))
      return this.types.union(options, span);
    fail(
      span,
      "Incompatible branch types " + options.map(typeText).join(" and "),
    );
  }
}
