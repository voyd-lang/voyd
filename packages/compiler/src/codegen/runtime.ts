import binaryen from "binaryen";
import { arrayGet, arrayLen, defineArrayType, initFixedArray } from "@voyd-lang/lib/binaryen-gc/index.js";
import { maySuspend, type Signature } from "@voyd-lang/lib/abi.js";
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
  private readonly pack: Type;
  private readonly imports = new Set<string>();

  constructor(mod: binaryen.Module, view: ProgramCodegenView, instrument: boolean) {
    this.mod = mod;
    this.artifact = {
      types: view.types,
      sites: [],
      functions: Object.fromEntries(view.functions.map(fn => [fn.id, signature(fn)])),
      exports: Object.fromEntries(view.functions.filter(fn => fn.exportName !== undefined)
        .map(fn => [fn.exportName, signature(fn)])),
      tests: view.tests,
      instrument,
    };
    this.pack = defineArrayType(mod, externref, false, "Arguments");
    const pack = () => mod.local.get(0, this.pack);
    mod.addFunction("$len", this.pack, i32, [], arrayLen(mod, pack()));
    mod.addFunction("$at", binaryen.createType([this.pack, i32]), externref, [],
      arrayGet(mod, pack(), mod.local.get(1, i32), externref, false));
    mod.addFunctionExport("$len", "$len");
    mod.addFunctionExport("$at", "$at");
  }

  context(): Expr {
    return this.mod.local.get(0, externref);
  }

  root(): Expr {
    return this.call("root", [], externref);
  }

  frame(op: "enter" | "leave"): Expr {
    return this.call(op, [[externref, this.context()]], none);
  }

  invoke(op: string, site: Site, values: Expr[]): Expr {
    const packed = initFixedArray(this.mod, this.pack,
      values.map((value, i) => this.box(site.inputs[i]!, value)));
    const result = this.primitive(op, this.site(site), packed);
    if (site.type === "void") return this.mod.drop(result);
    if (site.type === "never") {
      return this.mod.block(null, [this.mod.drop(result), this.mod.unreachable()]);
    }
    const type = valueType(site.type);
    return type === externref
      ? result
      : this.call(`unbox_${site.type}`, [[externref, result]], type);
  }

  panic(span: Span, name: string): Expr {
    const index = this.site({ type: "never", span, name, inputs: [] });
    const panic = this.call("panic", [[externref, this.context()], [i32, index]], none);
    return this.mod.block(null, [panic, this.mod.unreachable()]);
  }

  private primitive(op: string, index: Expr, packed: Expr): Expr {
    if (!maySuspend(op)) {
      return this.call(op, [
        [externref, this.context()], [i32, index], [this.pack, packed],
      ], externref);
    }
    // Entering a JSPI import from a synchronous callback can itself suspend.
    // Decide inside Wasm after evaluating arguments once, before crossing
    // the boundary. The host checks that synchronous requests really finish.
    const id = `dispatch.${op}`;
    const { mod } = this;
    if (!mod.getFunction(id)) {
      const params = [externref, i32, this.pack];
      const invoke = (name: string) => this.call(name,
        params.map((type, i) => [type, mod.local.get(i, type)]), externref);
      const sync = this.call("sync", [[externref, this.context()]], i32);
      mod.addFunction(id, binaryen.createType(params), externref, [],
        mod.if(sync, invoke(`sync_${op}`), invoke(op)));
    }
    return mod.call(id, [this.context(), index, packed], externref);
  }

  private site(site: Site): Expr {
    return this.mod.i32.const(this.artifact.sites.push(site) - 1);
  }

  private box(id: TypeId, value: Expr): Expr {
    if (id === "void") return this.mod.block(null,
      [value, this.mod.ref.null(externref)], externref);
    const type = valueType(id);
    return type === externref ? value : this.call(`box_${id}`, [[type, value]], externref);
  }

  private call(name: string, args: [Type, Expr][], result: Type): Expr {
    const id = `voyd.${name}`;
    if (!this.imports.has(name)) {
      const params = binaryen.createType(args.map(([type]) => type));
      this.mod.addFunctionImport(id, "voyd", name, params, result);
      this.imports.add(name);
    }
    return this.mod.call(id, args.map(([, value]) => value), result);
  }
}

function signature({ params, result, effects, span, suspend }: FunctionView): Signature {
  return { params, result, effects, span, suspend };
}

export function resultType(id: TypeId): Type {
  return id === "void" || id === "never" ? none : valueType(id);
}

export function valueType(id: TypeId): Type {
  switch (id) {
    case "bool":
    case "i32": return i32;
    case "i64": return binaryen.i64;
    case "f32": return binaryen.f32;
    case "f64": return binaryen.f64;
    default: return externref;
  }
}
