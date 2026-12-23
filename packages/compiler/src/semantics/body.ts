import { StorageFlow, loopBody } from "./flow.js";
import { rootName } from "./access.js";
import { coerce } from "./coercion.js";
import type { Loan } from "./access.js";
import { assign, binary } from "./operators.js";
import { parameterInput, mergedInput } from "./callback-inputs.js";
import { retainRows } from "./callbacks.js";
import type { Forwarding, Mask } from "./requirements.js";
import { lexicalExit, type ExitKind } from "./exits.js";
import { handle, type Continuation } from "./effects.js";
import { lambda, functionValue } from "./functions.js";
import { construct } from "./construction.js";
import { collection, optionalAccess, project, unwrap } from "./values.js";
import { constant } from "./constants.js";
import { branches, isTest, guard, refine } from "./branches.js";
import { html } from "./html.js";
import { forLoop, subscript } from "./iteration.js";
import type { Expr, Pattern } from "../parser/ast.js";
import { fail, type Span } from "../source.js";
import type { Checked, World } from "./check.js";
import type { IR } from "./codegen-view/index.js";
import {
  atPlace,
  block,
  get,
  runtime,
  set,
  snapshot,
  unit,
  type Value,
} from "./ir.js";
import {
  display,
  isNumber,
  parameterType,
  type Parameter,
  type Scope,
  type Ty,
} from "./types.js";
import { call, invokeMethod } from "./calls.js";
import { planPattern } from "./patterns.js";

export type Binding = {
  revision?: number;
  declared?: Ty;
  value: Value;
  span: Span;
  loan?: boolean;
};
export class Body {
  readonly types;
  readonly catalog;
  readonly relations;
  selecting = false;
  locals = new Map<string, Binding>();
  loans: Loan[] = [];
  flow = new StorageFlow();
  revision(span: Span) {
    return this.flow.version(span);
  }
  invalidate(span: Span) {
    this.flow.write(span);
  }
  local(name: string) {
    const binding = this.locals.get(name);
    if (
      !binding ||
      binding.revision === undefined ||
      binding.revision === this.revision(binding.span)
    )
      return binding;
    const { value } = binding;
    return {
      ...binding,
      value: {
        ...value,
        type: binding.declared ?? value.type,
        callable: undefined,
        input: undefined,
      },
    };
  }
  storage(value: Value) {
    if (value.readonlyProjection !== undefined)
      fail(
        value.ir.span,
        "Field " +
          value.readonlyProjection +
          " may have narrower storage behind the trait object",
        "access",
      );
    const path = value.path;
    if (!path) return value;
    if (path.includes(".")) {
      this.checkProjection(value);
      return value;
    }
    const declared = this.locals.get(rootName(path))?.declared;
    return declared ? { ...value, type: declared } : value;
  }
  checkProjection(value: Value) {
    const ref = value.refinement;
    if (
      ref &&
      value.path?.includes(".") &&
      ref.version !== this.revision(ref.declaration)
    )
      fail(
        value.ir.span,
        "Writable projection may no longer belong to the current variant",
        "access",
      );
  }
  written(value: Value) {
    this.checkProjection(value);
    if (value.path) this.writePath(value.path);
  }
  writePath(path: string) {
    const local = this.locals.get(rootName(path));
    if (local && (!path.includes(".") || local.value.input))
      this.invalidate(local.span);
  }
  continuation?: Continuation;
  loops = 0;
  /** A lexical handler body is lifted into a backend helper, unlike a user
   * lambda it keeps its enclosing function and loop targets. */
  enclosing?: Body;
  exits = new Map<ExitKind, Ty>();
  returns: Pick<Value, "type" | "input">[] = [];
  get owner(): Body {
    return this.enclosing?.owner ?? this;
  }
  unresolved(type: Ty): boolean {
    if (type.kind === "param")
      return ![...this.scope.env.values()].includes(type);
    if (type.kind === "record")
      return type.fields.some((field) => this.unresolved(field.type));
    if (type.kind === "union")
      return type.variants.some((t) => this.unresolved(t));
    return type.args.some((t) => this.unresolved(t));
  }
  extent: Span;
  constructor(
    readonly world: World,
    readonly fn: Checked,
    public scope: Scope,
  ) {
    this.types = world.types;
    this.catalog = world.catalog;
    this.relations = this.catalog.relations;
    this.extent = fn.view.span;
  }
  parameters(params: Parameter[], offset = 0) {
    params.forEach((p, i) => {
      const { name, mutable, nameSpan, span } = p.decl;
      const t = parameterType(p, this.types);
      const slot = get(span, i + offset, mutable ? "$place" : t.id);
      const implementation = this.world.callbackTargets.get(p);
      const input = !mutable ? parameterInput(p) : undefined;
      if (input) (this.fn.callbackParameters ??= new Map()).set(p.decl, i);
      const value = mutable
        ? atPlace(t, slot, name)
        : {
            type: t,
            ir: slot,
            callable: implementation ? { implementation } : undefined,
            input,
          };
      this.bind(name, { span: nameSpan ?? span, value, loan: mutable }, p);
    });
  }
  bind(name: string, binding: Binding, parameter?: Parameter) {
    if (name === "_") return;
    this.locals.set(name, binding);
    const type = parameter?.displayType ?? display(binding.value.type);
    this.world.analysis.definitions.push({
      kind: parameter ? "parameter" : "variable",
      name,
      span: binding.span,
      scope: this.extent,
      type,
      signature: name + ": " + type,
    });
  }
  finish(v: Value) {
    const { fn } = this;
    const returned = this.returns.map((v) => v.type);
    if (!fn.result)
      fn.result = this.returns.length
        ? this.relations.join(
            [...returned, v.type],
            this.scope.module,
            v.ir.span,
          )
        : v.type;
    if (fn.result.id !== "void") {
      fn.resultInput = mergedInput([...this.returns, v]);
      v = this.coerce(v, fn.result, v.ir.span);
      fn.result = retainRows(this.types, fn.result, [...returned, v.type]);
    }
    fn.view.result = fn.result.id;
    fn.view.body =
      fn.result.id === "void"
        ? block([v.ir, unit(v.ir.span)], v.ir.span)
        : v.ir;
    fn.view.effects = [...fn.needs.keys()];
    fn.complete = true;
  }

  require(
    types: Ty[],
    span: Span,
    {
      operation,
      linked,
      via,
    }: { operation?: string; linked?: boolean; via?: Value["input"] } = {},
  ) {
    for (const t of types) {
      this.flow.request(
        (trait, id) => t.id === trait && (!operation || id === operation),
      );
      for (const input of via?.effects?.get(t.id) ?? [undefined])
        this.world.rows.add(this.fn, span, {
          trait: t.id,
          operation,
          via: input,
        });
      // Known call targets carry their concrete method specializations
      // separately, even when the public signature closes the effect row.
      if (!linked)
        this.world.operations.rows?.add(this.fn, span, {
          trait: t.id,
          operation,
        });
    }
  }
  requests(source: Checked, trait: string, id: string) {
    const { rows } = this.world;
    return rows.requests(source, trait, id) || rows.pending(source);
  }
  forward(source: Checked, span: Span, forwarding?: Forwarding) {
    this.flow.request((trait, id) => this.requests(source, trait, id));
    this.link(source, span, forwarding);
  }
  link(
    source: Checked,
    span: Span,
    options: Forwarding & { mask?: Mask } = {},
  ) {
    const edge = { caller: this.fn, span, ...options };
    this.world.rows.forward(source, edge);
    this.world.operations.rows?.forward(source, {
      caller: this.fn,
      span,
      mask: options.mask,
    });
  }
  coerce(v: Value, t: Ty, span: Span): Value {
    return coerce(this, v, t, v.resultSpan ?? span);
  }
  expr(e: Expr, expected?: Ty, discard = false): Value {
    const { span } = e;
    const builtin = (name: string) => this.types.get(name);
    const literal = (
      type: string,
      value: bigint | number | boolean | string,
    ): Value => ({
      type: builtin(type),
      ir: { kind: "literal", type, span, value },
    });
    switch (e.kind) {
      case "number": {
        const raw = e.raw.replaceAll("_", "");
        const suffix = (
          /^-?0x/i.test(raw) ? /i(?:32|64)$/ : /[if](?:32|64)$/
        ).exec(raw)?.[0];
        const text = suffix ? raw.slice(0, -suffix.length) : raw;
        const whole = /^-?(?:\d+|0[xX][\da-fA-F]+|0[bB][01]+)$/.test(text);
        const type =
          suffix ??
          (expected &&
          isNumber(expected) &&
          (whole || expected.id.startsWith("f"))
            ? expected.id
            : whole
              ? "i32"
              : "f64");
        if (type[0] === "i") {
          if (!whole) fail(span, "Fractional value cannot be used as " + type);
          const n = text.startsWith("-")
            ? -BigInt(text.slice(1))
            : BigInt(text);
          if (BigInt.asIntN(type === "i32" ? 32 : 64, n) !== n)
            fail(span, "Integer literal outside " + type + " range");
          return literal(type, type === "i64" ? n : Number(n));
        }
        const value = text.startsWith("-")
          ? -Number(text.slice(1))
          : Number(text);
        if (!Number.isFinite(type === "f32" ? Math.fround(value) : value))
          fail(span, "Numeric literal outside " + type + " range");
        return literal(type, value);
      }
      case "bool":
        return literal("bool", e.value);
      case "void":
        return this.void(unit(span));
      case "string": {
        if (e.parts.every((s) => typeof s === "string"))
          return literal("String", e.parts.join(""));
        const parts = e.parts.map((p) =>
          typeof p === "string" ? literal("String", p) : this.expr(p),
        );
        return {
          type: builtin("String"),
          ir: runtime(span, "text", "String", parts.map(snapshot), {
            types: parts.map((p) => p.type.id),
          }),
        };
      }
      case "name": {
        const local = this.local(e.name);
        if (local) {
          this.world.analysis.references.push({ span, definition: local.span });
          const refinement =
            local.value.place &&
            local.declared &&
            local.value.type.id !== local.declared.id
              ? { declaration: local.span, version: this.revision(local.span) }
              : undefined;
          return {
            ...local.value,
            refinement,
            ir: { ...local.value.ir, span },
          };
        }
        const ref = this.scope.module
          .lookup(e.name, span)
          .find((r) => r.decl.kind === "const");
        if (ref) return constant(this, ref, span);
        return functionValue(this, e, expected);
      }
      case "block":
        return this.scoped(span, () => {
          const items: IR[] = [];
          let last = this.void(unit(span));
          e.items.forEach((item, i) => {
            const final = i === e.items.length - 1;
            last = this.expr(
              item,
              final ? expected : undefined,
              !final || discard,
            );
            items.push(last.ir);
          });
          return {
            type: last.type,
            ir: block(items, span),
            resultSpan: last.resultSpan ?? e.items.at(-1)?.span,
            fresh: last.fresh,
            callable: last.callable,
            input: last.input,
          };
        });
      case "let": {
        const type = e.type && this.types.resolve(e.type, this.scope);
        const v = this.expr(e.value, type);
        const stored = type ? this.coerce(v, type, e.value.span) : v;
        const items = this.bindPattern(e.pattern, stored, e.mutable);
        if (v.type.id === "never")
          return { type: v.type, ir: block(items, span, "never") };
        return this.void(block(items, span));
      }
      case "if":
      case "match":
        return branches(this, e, expected, discard);
      case "is":
        return isTest(this, e);
      case "array":
      case "tuple":
        return collection(this, { ...e, kind: e.kind }, expected);
      case "range":
        return collection(this, e, expected);
      case "member":
        return e.optional
          ? optionalAccess(this, e.receiver, (v) =>
              project(this, v, e.name, span),
            )
          : project(this, this.expr(e.receiver), e.name, span);
      case "record":
        return construct(this, e, expected);
      case "index":
        return subscript(this, e);
      case "propagate":
        return unwrap(this, e);
      case "for":
        return forLoop(this, e);
      case "html":
        return html(this, e, expected);
      case "while": {
        let condition: IR;
        const body = loopBody(this, (b) => {
          const test = guard(b, e.condition);
          condition = test.ir;
          return b.scoped(e.body.span, () => {
            refine(b, test.yes);
            b.loops++;
            try {
              return b.expr(e.body, undefined, true).ir;
            } finally {
              b.loops--;
            }
          });
        });
        return this.void({
          kind: "while",
          span,
          type: "void",
          condition: condition!,
          body,
        });
      }
      case "break":
      case "continue": {
        this.flow.exit(e.kind);
        return { type: builtin("never"), ir: lexicalExit(this, e.kind, span) };
      }
      case "return": {
        const result = this.owner.fn.result;
        const value = e.value
          ? this.expr(e.value, result)
          : this.void(unit(span));
        const returned = result
          ? this.coerce(value, result, e.value?.span ?? span)
          : value;
        this.owner.returns.push({ type: returned.type, input: returned.input });
        return {
          type: builtin("never"),
          ir: lexicalExit(this, "return", span, returned),
        };
      }
      case "binary": {
        if (e.op === "??") return unwrap(this, { ...e, kind: "binary" });
        if (e.op === "and" || e.op === "or")
          return { type: builtin("bool"), ir: guard(this, e).ir };
        const left = this.expr(
          e.left,
          expected && isNumber(expected) ? expected : undefined,
        );
        return binary(this, left, { op: e.op, right: e.right, span, expected });
      }
      case "unary": {
        if (e.op === "-" && e.value.kind === "number")
          return this.expr(
            { ...e.value, raw: "-" + e.value.raw, span },
            expected,
          );
        const v = this.expr(e.value, expected);
        if (v.type.id === "never") return v;
        if (!isNumber(v.type) && e.op !== "not")
          return invokeMethod(this, v, { span, name: e.op, args: [] });
        if (e.op === "+" && isNumber(v.type)) return v;
        if (e.op === "not" ? v.type.id !== "bool" : !isNumber(v.type))
          fail(span, "Invalid operand for " + e.op);
        return {
          type: v.type,
          ir: { kind: "unary", op: e.op, value: v.ir, type: v.type.id, span },
        };
      }
      case "assign":
        return assign(this, e);
      case "try":
      case "with":
        return handle(this, e, expected, discard);
      case "lambda":
        return lambda(this, e, expected);
      case "call": {
        const value = call(this, e, expected);
        // Ending a chain in statement position commits the last operation
        // without reading back the receiver only to discard its value.
        if (discard && value.place)
          return this.void(block([value.place, unit(span)], span));
        return value;
      }
    }
  }

  condition(e: Expr): IR {
    const v = this.expr(e, this.types.get("bool"));
    if (v.type.id !== "bool") fail(e.span, "Condition requires bool");
    return v.ir;
  }
  bindPattern(pattern: Pattern, value: Value, mutable: boolean): IR[] {
    const items: IR[] = [];
    if (pattern.kind === "bind") {
      const { span, name } = pattern;
      const storage = mutable
        ? runtime(span, "cell", "$place", [snapshot(value)])
        : snapshot(value);
      const local = this.store(storage, items);
      this.bind(name, {
        span,
        revision:
          mutable && (value.callable || value.input)
            ? this.revision(span)
            : undefined,
        value: {
          ...(mutable
            ? atPlace(value.type, local, name)
            : { type: value.type, ir: local }),
          callable: value.callable,
          input: value.input,
        },
      });
    } else {
      const stable = {
        type: value.type,
        ir: this.store(value.ir, items),
        input: value.input,
      };
      const plan = planPattern({
        types: this.types,
        scope: this.scope,
        value: stable,
        pattern,
      });
      for (const b of plan.bindings)
        items.push(
          ...this.bindPattern(
            { kind: "bind", name: b.name, span: b.span },
            b.value,
            mutable,
          ),
        );
    }
    return items;
  }
  void(ir: IR): Value {
    return { type: this.types.get("void"), ir };
  }
  store(ir: IR, items: IR[]): IR {
    const { params, locals } = this.fn.view;
    const slot = params.length + locals.push(ir.type) - 1;
    items.push(set(ir.span, slot, ir));
    return get(ir.span, slot, ir.type);
  }
  scoped<T>(span: Span, act: () => T): T {
    const { locals, extent } = this;
    this.locals = new Map(locals);
    this.extent = span;
    try {
      return act();
    } finally {
      this.locals = locals;
      this.extent = extent;
    }
  }
}
