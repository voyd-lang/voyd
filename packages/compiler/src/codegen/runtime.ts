import binaryen from "binaryen";
import {
  defineFixedArray,
  type FixedArray,
} from "@voyd-lang/lib/binaryen-gc/index.js";
import {
  maySuspend,
  NATIVE_PREFIX,
  type Signature,
} from "@voyd-lang/lib/abi.js";
import { fail } from "../source.js";
import type {
  Artifact,
  FunctionView,
  ProgramCodegenView,
  Site,
  Span,
  TypeId,
} from "../semantics/codegen-view/index.js";

type Expr = binaryen.ExpressionRef;
type Type = binaryen.Type;
const { externref, i32, none } = binaryen;

/** Only runtime imports see the boxed ABI. Voyd calls stay in Wasm and pass
 * native scalars, reference values, and a leading per-invocation context. */
export class Runtime {
  readonly artifact: Artifact;
  readonly mod: binaryen.Module;
  private readonly pack: FixedArray;
  private readonly imports = new Set<string>();
  private readonly symbols = new Map<string, string>();

  constructor(
    mod: binaryen.Module,
    view: ProgramCodegenView,
    instrument: boolean,
  ) {
    this.mod = mod;
    const exported = new Set(["$len", "$at"]);
    for (const fn of view.functions) {
      for (const name of [fn.id, ...fn.exportNames]) {
        if (!name || name.includes("\0"))
          fail(fn.span, "Invalid Wasm export name", "emit.export");
        if (exported.has(name))
          fail(fn.span, `Duplicate Wasm export ${name}`, "emit.export");
        exported.add(name);
      }
      // Debug names can repeat across specializations. Export stable ids for
      // the host independently of the symbols used in the Wasm name section.
      const label = (fn.debugName ?? fn.exportNames[0] ?? fn.id).replaceAll(
        "\0",
        "_",
      );
      this.symbols.set(fn.id, `fn.${this.symbols.size}.${label}`);
    }
    this.artifact = {
      types: view.types,
      sites: [],
      functions: Object.fromEntries(
        view.functions.map((fn) => [fn.id, signature(fn)]),
      ),
      exports: Object.fromEntries(
        view.functions.flatMap((fn) =>
          fn.exportNames.map((name) => [name, signature(fn)]),
        ),
      ),
      tests: view.tests,
      instrument,
    };
    this.pack = defineFixedArray(mod, externref, "Arguments");
    const pack = () => mod.local.get(0, this.pack.type);
    mod.addFunction("$len", this.pack.type, i32, [], this.pack.length(pack()));
    mod.addFunction(
      "$at",
      binaryen.createType([this.pack.type, i32]),
      externref,
      [],
      this.pack.get(pack(), mod.local.get(1, i32)),
    );
    mod.addFunctionExport("$len", "$len");
    mod.addFunctionExport("$at", "$at");
  }

  context(): Expr {
    return this.mod.local.get(0, externref);
  }

  symbol(id: string, span: Span): string {
    const name = this.symbols.get(id);
    if (!name) fail(span, `Missing resolved function ${id}`, "emit.target");
    return name;
  }

  root(): Expr {
    return this.call("root", [], externref);
  }

  frame(op: "enter" | "leave"): Expr {
    return this.call(op, [[externref, this.context()]], none);
  }

  string(span: Span, name: string): Expr {
    const index = this.site({ span, type: "String", name, inputs: [] });
    return this.call(
      "string",
      [
        [externref, this.context()],
        [i32, index],
      ],
      externref,
    );
  }

  invoke({
    op,
    intrinsic,
    site,
    values,
    reserveLocal,
    spans,
  }: {
    op: string;
    intrinsic?: boolean;
    site: Site;
    values: Expr[];
    reserveLocal: (type: Type) => number;
    spans: Map<Expr, Span>;
  }): Expr {
    if (intrinsic && !maySuspend(op)) {
      const args: [Type, Expr][] = [
        [externref, this.context()],
        [i32, this.site(site)],
      ];
      for (const [i, value] of values.entries()) {
        const id = site.inputs[i]!;
        args.push([valueType(id), id === "void" ? this.box(id, value) : value]);
      }
      return this.call(NATIVE_PREFIX + op, args, resultType(site.type));
    }
    const packed = this.pack.create(
      values.map((value, i) => this.box(site.inputs[i]!, value)),
      reserveLocal,
    );
    const result = this.primitive(op, this.site(site), packed);
    // A trap or host failure points at the call, even when its result is
    // discarded or unboxed by another expression.
    spans.set(result, site.span);
    if (site.type === "void") return this.mod.drop(result);
    if (site.type === "never") {
      return this.mod.block(null, [
        this.mod.drop(result),
        this.mod.unreachable(),
      ]);
    }
    const type = valueType(site.type);
    return type === externref
      ? result
      : this.call(`unbox_${site.type}`, [[externref, result]], type);
  }

  panic(span: Span, name: string, spans: Map<Expr, Span>): Expr {
    const index = this.site({ type: "never", span, name, inputs: [] });
    const panic = this.call(
      "panic",
      [
        [externref, this.context()],
        [i32, index],
      ],
      none,
    );
    spans.set(panic, span);
    return this.mod.block(null, [panic, this.mod.unreachable()]);
  }

  private primitive(op: string, index: Expr, packed: Expr): Expr {
    if (!maySuspend(op)) {
      return this.call(
        op,
        [
          [externref, this.context()],
          [i32, index],
          [this.pack.type, packed],
        ],
        externref,
      );
    }
    // Entering a JSPI import from a synchronous callback can itself suspend.
    // Decide inside Wasm after evaluating arguments once, before crossing
    // the boundary. The host checks that synchronous requests really finish.
    const id = `dispatch.${op}`;
    const { mod } = this;
    if (!mod.getFunction(id)) {
      const params = [externref, i32, this.pack.type];
      const invoke = (name: string) =>
        this.call(
          name,
          params.map((type, i) => [type, mod.local.get(i, type)]),
          externref,
        );
      const sync = this.call("sync", [[externref, this.context()]], i32);
      mod.addFunction(
        id,
        binaryen.createType(params),
        externref,
        [],
        mod.if(sync, invoke(`sync_${op}`), invoke(op)),
      );
    }
    return mod.call(id, [this.context(), index, packed], externref);
  }

  private site(site: Site): Expr {
    return this.mod.i32.const(this.artifact.sites.push(site) - 1);
  }

  private box(id: TypeId, value: Expr): Expr {
    if (id === "void")
      return this.mod.block(
        null,
        [value, this.mod.ref.null(externref)],
        externref,
      );
    const type = valueType(id);
    return type === externref
      ? value
      : this.call(`box_${id}`, [[type, value]], externref);
  }

  private call(name: string, args: [Type, Expr][], result: Type): Expr {
    // One intrinsic can occur at multiple scalar and reference layouts.
    const native = name.startsWith(NATIVE_PREFIX);
    const layout = native
      ? "." + args.map(([type]) => type).join(".") + "." + result
      : "";
    const id = `voyd.${name}${layout}`;
    if (!this.imports.has(id)) {
      const params = binaryen.createType(args.map(([type]) => type));
      this.mod.addFunctionImport(id, "voyd", name, params, result);
      this.imports.add(id);
    }
    return this.mod.call(
      id,
      args.map(([, value]) => value),
      result,
    );
  }
}

function signature({ params, result, effects, span }: FunctionView): Signature {
  return { params, result, effects, span };
}

export function resultType(id: TypeId): Type {
  return id === "void" || id === "never" ? none : valueType(id);
}

export function valueType(id: TypeId): Type {
  switch (id) {
    case "bool":
    case "i32":
      return i32;
    case "i64":
      return binaryen.i64;
    case "f32":
      return binaryen.f32;
    case "f64":
      return binaryen.f64;
    default:
      return externref;
  }
}
