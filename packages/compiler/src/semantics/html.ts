import type { Expr, Expression, FnDecl } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { invokeNamed, type Input } from "./calls.js";
import type { Signature } from "./catalog.js";
import { runtime, snapshot, type Value } from "./ir.js";
import type { BoundModule } from "./modules.js";
import { infer, substitute } from "./relations.js";
import { hasParam, isNumber, type Parameter, type Ty } from "./types.js";
import { optionalPayload } from "./values.js";

/** Markup is a library call. Only visible annotated functions participate,
 * so neither a spelling in the prelude nor a particular DOM model is special. */
export function html(b: Body, e: Expression<"html">, expected?: Ty): Value {
  const tagSpan = {
    ...e.span,
    start: e.span.start + 1,
    end: e.span.start + 1 + e.name.length,
  };
  const { name, decl } = lookup(b, tagSpan, e.name);
  const signature = signatureOf(b, decl);
  const slots = new Map<string, Ty>();
  if (expected && signature.result) infer(signature.result, expected, slots);
  const params = new Map(signature.params.map((p) => [p.decl.label, p]));
  const args = attributes(b, e, { params, slots });
  const children = params.get("children");
  if (children) {
    const array = substitute(b.types, children.type, slots);
    if (array.origin?.id !== "Array" || children.decl.mutable) {
      fail(
        children.decl.span,
        "Element children must be an ordinary Array parameter",
      );
    }
    const childType = array.args[0];
    args.push({
      label: "children",
      span: e.span,
      mutable: false,
      value: { kind: "array", span: e.span, items: e.children },
      checked: checkedChildren(
        b,
        e,
        childType && !b.unresolved(childType) ? childType : undefined,
      ),
    });
  } else if (e.children.length) {
    fail(e.children[0].span, "Element <" + e.name + "> cannot accept children");
  }
  // Lookup selected a unique constructor before we considered its result.
  // Preserve that contextual specialization even when an attribute contains
  // just one variant of the generic message union.
  const types = decl.generics.map(({ name }) =>
    substitute(b.types, signature.env.get(name)!, slots),
  );
  return invokeNamed(b, {
    name,
    decl,
    args,
    expected,
    span: e.span,
    nameSpan: tagSpan,
    typeArgs: types.some((t) => b.unresolved(t)) ? undefined : types,
  });
}

function signatureOf(b: Body, decl: FnDecl): Signature {
  const candidate = b.catalog.free.get(decl)!;
  const env = b.types.variables(decl.generics, candidate.module);
  return b.catalog.signature({ ...candidate, env });
}

function attributes(
  b: Body,
  e: Expression<"html">,
  {
    params,
    slots,
  }: { params: Map<string | undefined, Parameter>; slots: Map<string, Ty> },
): Input[] {
  const labels = new Set<string>();
  return e.attrs.map((attr) => {
    const label = attr.name.replaceAll("-", "_");
    const span = attr.nameSpan ?? attr.span;
    if (label === "children")
      fail(span, "Supply children inside <" + e.name + ">", "overload");
    if (labels.has(label))
      fail(
        span,
        "Duplicate attribute " + label + " on <" + e.name + ">",
        "overload",
      );
    labels.add(label);
    const arg = { label, span: attr.span, value: attr.value, mutable: false };
    const param = params.get(label);
    if (!param)
      fail(
        span,
        "Unknown attribute " + attr.name + " on <" + e.name + ">",
        "overload",
      );
    b.world.analysis.references.push({
      span,
      definition: param.decl.nameSpan ?? param.decl.span,
    });
    // Check in source order and reuse this IR in the ordinary call. A
    // generic attribute can determine the child type without a result hint.
    const target = substitute(b.types, param.type, slots);
    const generic = b.unresolved(target);
    const checked = b.expr(attr.value, generic ? undefined : target);
    if (generic) {
      const payload = param.decl.optional
        ? optionalPayload(checked.type)
        : undefined;
      infer(param.type, payload ?? checked.type, slots);
    }
    return { ...arg, checked };
  });
}

function checkedChildren(b: Body, e: Expression<"html">, expected?: Ty): Value {
  const items = e.children.map((child) => checkedChild(b, child, expected));
  if (!items.length && !expected) {
    fail(
      e.span,
      "Cannot infer the child type of <" +
        e.name +
        ">. Give the view a result type",
    );
  }
  const itemType =
    expected ??
    b.relations.join(
      items.map((item) => item.type),
      b.scope.module,
      e.span,
    );
  const values = items.map((item) =>
    snapshot(b.coerce(item, itemType, item.ir.span)),
  );
  const type = b.types.standard("Array", [itemType]);
  return {
    type,
    fresh: true,
    ir: runtime(e.span, "array", type.id, values),
  };
}

function checkedChild(b: Body, e: Expr, expected?: Ty): Value {
  const contextual =
    e.kind === "call" || e.kind === "record" || returnsMarkup(e);
  const value = b.expr(e, contextual ? expected : undefined);
  if (expected && b.relations.fits(value.type, expected, b.scope.module))
    return value;
  if (e.kind === "html") return value;
  const { name, decl } = lookup(b, e.span);
  const isScalar = isNumber(value.type) || value.type.id === "bool";
  const param = signatureOf(b, decl).params[0];
  const checked =
    isScalar && param?.type.id === "String"
      ? {
          type: b.types.get("String"),
          ir: runtime(e.span, "text", "String", [value.ir]),
        }
      : value;
  // Diagnose the mismatch against the child type when no conversion applies.
  if (
    expected &&
    param &&
    !param.decl.optional &&
    !hasParam(param.type) &&
    !b.relations.fits(checked.type, param.type, b.scope.module)
  )
    return value;
  const input = { span: e.span, mutable: false, value: e, checked };
  return invokeNamed(b, { name, decl, span: e.span, expected, args: [input] });
}

/** A branch returning markup needs the surrounding element's specialization.
 * A branch returning text is checked on its own before calling @text. */
function returnsMarkup(e: Expr): boolean {
  switch (e.kind) {
    case "html":
      return true;
    case "block":
      return !!e.items.length && returnsMarkup(e.items.at(-1)!);
    case "if":
      return e.branches.some((branch) => returnsMarkup(branch.body));
    case "match":
      return e.cases.some((branch) => returnsMarkup(branch.body));
    case "with":
    case "try":
      return returnsMarkup(e.body);
    default:
      return false;
  }
}

type Builder = { name: string; decl: FnDecl };
type Registry = Map<string | undefined, Map<FnDecl, Builder>>;
const registries = new WeakMap<BoundModule, Registry>();

function lookup(b: Body, span: Span, tag?: string): Builder {
  const module = b.scope.module;
  const registry = registries.get(module) ?? collect(module);
  const matches = registry.get(tag);
  const label = tag ? "element <" + tag + ">" : "text constructor";
  if (!matches?.size)
    fail(
      span,
      "No visible " + label + " for " + (tag ? "@element" : "@text"),
      "resolve",
    );
  if (matches.size > 1)
    fail(span, "Ambiguous " + label + " in this module", "overload");
  return matches.values().next().value!;
}

function collect(module: BoundModule): Registry {
  const registry: Registry = new Map();
  for (const [name, refs] of module.symbols) {
    for (const { decl, owner } of refs) {
      if (decl.kind !== "fn" || owner) continue;
      for (const attr of decl.attrs) {
        if (attr.name !== "element" && attr.name !== "text") continue;
        const tag = attr.name === "element" ? attr.args.name : undefined;
        if (attr.name === "element" && !tag)
          fail(attr.span, "@element requires a name");
        const matches = registry.get(tag) ?? new Map<FnDecl, Builder>();
        matches.set(decl, { name, decl });
        registry.set(tag, matches);
      }
    }
  }
  registries.set(module, registry);
  return registry;
}
