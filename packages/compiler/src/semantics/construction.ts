import { typeText } from "./type-text.js";
import type { Expression, TypeNode } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import { fieldInputs } from "./callback-inputs.js";
import { checkStorageRow } from "./callbacks.js";
import type { IR } from "./codegen-view/index.js";
import { block, runtime, snapshot, type Value } from "./ir.js";
import { matchingAliases } from "./patterns/variants.js";
import { infer, substitute } from "./relations.js";
import {
  byName,
  fieldVisible,
  options,
  typeParameters,
  type Member,
  type Ty,
} from "./types.js";
import { none, optionalPayload, wrapOptional } from "./values.js";

type Initializer = { name?: string; value: Value; span: Span };

/** First infer the object specialization, then emit field conversions.
 * A generic optional must be wrapped using its concrete payload type. Each
 * initializer, including a spread, appears exactly once in the emitted IR. */
export function construct(
  b: Body,
  e: Expression<"record">,
  expected?: Ty,
): Value {
  const { span } = e;
  const plan = e.type ? constructionPlan(b, e.type, expected) : undefined;
  const object = plan?.type;
  if (object && object.kind !== "object")
    fail(
      span,
      "Only nominal object fields may be constructed directly",
      "access",
    );
  const context =
    object ?? (expected?.kind === "record" ? expected : undefined);
  const slots = new Map<string, Ty>();
  const last = new Map<string, Initializer>();
  const named = new Set<string>();
  const field = (name: string) => context?.fields.find((x) => x.name === name);
  const entries = e.fields.map((f) => {
    const { name } = f;
    if (name !== undefined) {
      if (named.has(name)) fail(f.span, "Duplicate field " + name);
      named.add(name);
      if (object && !field(name))
        fail(f.span, "Unknown field " + name + " on " + typeText(object));
    }
    const hint = name === undefined ? undefined : field(name)?.type;
    const value = b.expr(f.value, hint && substitute(b.types, hint, slots));
    const entry = { name, value, span: f.span };
    const include = (key: string, type: Ty) => {
      last.set(key, entry);
      const want = field(key);
      if (!want || !b.unresolved(want.type)) return;
      const payload = want.optional
        ? (optionalPayload(type) ??
          (type.origin?.id === "Some" ? type.args[0] : undefined))
        : undefined;
      if (!want.optional || type.id !== "None")
        infer(want.type, payload ?? type, slots);
    };
    if (name !== undefined) include(name, value.type);
    else {
      if (!["record", "object", "intersection"].includes(value.type.kind))
        fail(f.span, "Spread requires object fields");
      for (const member of value.type.fields) {
        if (!fieldVisible(member, b.scope.module))
          fail(
            f.span,
            "Private field " + member.name + " cannot be spread",
            "access",
          );
        include(member.name, member.type);
      }
    }
    return entry;
  });
  const target =
    plan?.specialize?.(slots) ??
    (context && substitute(b.types, context, slots));
  if (object && target && b.unresolved(target))
    fail(span, "Cannot infer type arguments for " + object.name);
  const fields = new Map<string, Member>();
  const args: IR[] = [],
    names: string[] = [];
  const addField = (name: string, actual: Member, entry: Initializer) => {
    if (last.get(name) !== entry) return;
    const want = target?.fields.find((f) => f.name === name);
    if (!want && object) return;
    if (want && !fieldVisible(want, b.scope.module))
      fail(entry.span, "Cannot initialize private field " + name, "access");
    const member = want && !b.unresolved(want.type) ? want : actual;
    if (object || member.optional)
      checkStorageRow(actual.type, member.type, entry.span);
    const type = object || member.optional ? member.type : actual.type;
    fields.set(name, { name, type, optional: member.optional });
    return member;
  };
  for (const entry of entries) {
    const { name, value, span: at } = entry;
    names.push(name ?? "");
    if (name === undefined) {
      const projected = value.type.fields.flatMap((actual) => {
        const member = addField(actual.name, actual, entry);
        return member
          ? [
              {
                name: actual.name,
                type: member.type,
                optional: member.optional,
              },
            ]
          : [];
      });
      const view = b.types.record(projected);
      const spread = b.coerce(value, view, at);
      for (const f of spread.type.fields) fields.set(f.name, f);
      args.push(block([snapshot(spread)], at, view.id));
      continue;
    }
    const member = addField(
      name,
      { name, type: value.type, optional: false },
      entry,
    );
    const item = !member
      ? value
      : member.optional
        ? wrapOptional(b, value, member.type, at)
        : b.coerce(value, member.type, at);
    if (member && !member.optional)
      fields.set(name, { name, type: item.type, optional: false });
    args.push(snapshot(item));
  }
  for (const field of target?.fields ?? []) {
    if (fields.has(field.name)) continue;
    if (!field.optional) fail(span, "Missing required field " + field.name);
    args.push(none(b, span).ir);
    names.push(field.name);
    fields.set(field.name, {
      name: field.name,
      type: field.type,
      optional: true,
    });
  }
  const type = object ? target! : b.types.record([...fields.values()]);
  return {
    type,
    ir: runtime(span, "record", type.id, args, { names }),
    input: object
      ? undefined
      : fieldInputs(
          [...last].map(([key, field]) => [
            key,
            field.name
              ? field.value.input
              : field.value.input?.fields?.get(key),
          ]),
        ),
    fresh: true,
  };
}

export function constructionType(b: Body, node: TypeNode, expected?: Ty): Ty {
  return constructionPlan(b, node, expected).type;
}

type ConstructionPlan = {
  type: Ty;
  specialize?: (slots: Map<string, Ty>) => Ty;
};

function constructionPlan(
  b: Body,
  node: TypeNode,
  expected?: Ty,
): ConstructionPlan {
  if (node.kind !== "name") fail(node.span, "Expected nominal type");
  const ref = byName(b.scope.module, node.name, node.span);
  if (!ref || !("generics" in ref.decl))
    fail(node.span, "Unknown object " + node.name, "resolve");
  const { generics, module } = typeParameters(ref);
  if (node.args.length || !generics.length)
    return { type: b.types.resolve(node, b.scope) };
  const aliased = ref.decl.kind === "alias" || ref.owner?.decl.kind === "alias";
  const hints = expected ? options(expected) : [];
  if (!aliased) {
    const candidates = hints.filter((t) => t.origin?.id === ref.id);
    if (candidates.length === 1) return { type: candidates[0]! };
  }
  const params = [...b.types.variables(generics, module).values()];
  const template = b.types.instantiate(ref, params, node.span);
  if (!aliased) return { type: template };
  // A transparent alias can reorder or constrain parameters. Infer against
  // its target but check the original alias again after field inference.
  const candidates = matchingAliases({
    types: b.types,
    ref,
    span: node.span,
    objects: hints,
    params,
    alias: template,
  });
  if (candidates.length === 1) return { type: candidates[0]! };
  return {
    type: template,
    specialize: (fields) =>
      b.types.instantiate(
        ref,
        params.map((t) => substitute(b.types, t, fields)),
        node.span,
      ),
  };
}
