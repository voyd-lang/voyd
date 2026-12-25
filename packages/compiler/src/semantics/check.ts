import { typeText } from "./type-text.js";
import { checkConstants, checkConstantDependencies } from "./constants.js";
import { Definitions, MemberInspector } from "./definitions.js";
import { GenericOperations } from "./generic-operations.js";
import { HashUses } from "./keys.js";
import { Requirements } from "./requirements.js";
import { RecursiveRows } from "./recursive-rows.js";
import { selectReachable } from "./reachable.js";
import { Specializations } from "./specializations.js";
import { TemplateMethods, validateTemplates } from "./templates.js";
import { validateDeclarations } from "./declarations.js";
import { linkData, linkShapes } from "./data.js";
import { foreign, emitCall, effectId } from "./targets.js";
import { publicCapabilities } from "./public-capabilities.js";
import type { TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Analysis, CompileOptions, Span } from "../api.js";
import type { Source } from "./callback-inputs.js";
import type { FnDecl, Param } from "../parser/ast.js";
import { CompileError, fail } from "../source.js";
import { Catalog, type Signature } from "./catalog.js";
import { forwardsWitness } from "./witness.js";
import type { FunctionView, ProgramCodegenView } from "./codegen-view/index.js";
import type { Program } from "./modules.js";
import {
  hasParam,
  layoutKey,
  Types,
  type Parameter,
  type Ty,
} from "./types.js";
import { Body } from "./body.js";
import { get, unit } from "./ir.js";

export type CheckRequest = {
  program: Program;
  analysis: Analysis;
  options: CompileOptions;
  recursion?: RecursiveRows;
};
export type Checked = {
  view: FunctionView;
  /** User call that requested a bundled library specialization. */
  userSite?: Span;
  result?: Ty;
  resultInput?: Source;
  callbackParameters?: Map<Param, number>;
  needs: Map<string, Span>;
  complete?: boolean;
};

export function check(request: CheckRequest): ProgramCodegenView {
  const { analysis } = request;
  const recursion = new RecursiveRows();
  // Keep source and binding information from the linker. Publish only the
  // final pass's inferred definitions and references, including on failure.
  for (;;) {
    const pass: Analysis = {
      ...analysis,
      definitions: analysis.definitions.slice(),
      references: [],
    };
    let retry = false;
    const inspector =
      request.options.memberAt && new MemberInspector(request.options.memberAt);
    let world: World | undefined;
    try {
      world = new World(
        { ...request, analysis: pass, recursion },
        undefined,
        new Definitions(pass, inspector),
      );
      const view = world.build();
      retry = recursion.changed();
      if (!retry) {
        world.hashUses.diagnose(world);
        return view;
      }
    } finally {
      if (!retry) {
        analysis.definitions = pass.definitions;
        analysis.references = analysis.references.concat(pass.references);
        if (inspector && world)
          analysis.members = inspector.members(world.catalog);
      }
    }
  }
}

export class World {
  inferringArguments = false;
  readonly accessChecks: (() => void)[] = [];
  readonly rows = new Requirements({
    familyOf: (id) => this.operations.familyOf(id),
  });
  readonly recursion: RecursiveRows;
  readonly methods = new TemplateMethods();
  readonly hashUses = new HashUses();
  readonly operations: GenericOperations;
  private active = new Specializations();
  /** A selected call can specialize an open callback parameter by the
   * operations its argument requests. Never attach that fact to a shared Ty. */
  readonly callbackTargets = new WeakMap<Parameter, Checked>();
  readonly callbackInputs = new WeakMap<Parameter, Source>();
  readonly limits = new Map<Checked, Signature>();
  readonly types: Types;
  readonly catalog: Catalog;
  readonly functions: Checked[] = [];
  readonly tests: ProgramCodegenView["tests"] = [];
  readonly cache = new Map<string, Checked>();
  readonly metadata = new Map<string, Partial<TypeInfo>>();
  readonly dynamic: {
    sig: Signature;
    targets: Record<string, string>;
    caller: Checked;
    span: Span;
  }[] = [];
  readonly receivers = new Set<Ty>();
  readonly program: Program;
  readonly analysis: Analysis;
  readonly options: CompileOptions;

  constructor(
    { program, analysis, options, recursion }: CheckRequest,
    context?: Catalog,
    readonly definitions = new Definitions(analysis),
  ) {
    this.program = program;
    this.analysis = analysis;
    this.options = options;
    this.recursion = recursion ?? new RecursiveRows();
    this.types = context?.types ?? new Types(program);
    this.catalog = context ?? new Catalog(this.types, program);
    this.operations = new GenericOperations(this.catalog);
  }

  /** Type-check a potential overload without committing captures, effect
   * edges, dynamic targets, locals or partial bodies from rejected signatures. */
  probe(b: Body) {
    const analysis = {
      ...this.analysis,
      definitions: [],
      references: [],
      diagnostics: [],
    };
    const world = new World(
      { program: this.program, analysis, options: this.options },
      this.catalog,
      this.definitions.probe(analysis),
    );
    world.inherited = this;
    world.methods.inherited = this.methods;
    world.inferringArguments = this.inferringArguments;
    world.rows.inherited = this.rows;
    world.operations.inherited = this.operations;
    world.active = this.active;
    return forkScope(world, b);
  }
  private inherited?: World;

  build(): ProgramCodegenView {
    this.definitions.indexDeclarations(this.catalog);
    validateDeclarations(this);
    const templates = new World(this, this.catalog, this.definitions);
    validateTemplates(templates);
    templates.verifyRows();
    this.methods.inherited = templates.methods;
    const { entry } = this.program;
    const names = new Map<FnDecl, string[]>();
    const external = new Map<FnDecl, string>();
    for (const [name, refs] of entry.exports) {
      // An overloaded family has no single Wasm entry signature. Its public
      // external members still form part of the package adapter interface.
      for (const { decl } of refs) {
        if (decl.kind !== "fn") continue;
        const attr = decl.attrs.find((a) => a.name === "external");
        if (attr) external.set(decl, attr.args.id + "::" + decl.name);
      }
      const decl = refs.length === 1 ? refs[0]!.decl : undefined;
      if (decl?.kind !== "fn" || decl.test !== undefined) continue;
      names.set(decl, [...(names.get(decl) ?? []), name]);
    }
    checkConstants(this);
    for (const c of this.catalog.free.values()) {
      const { decl, module } = c;
      if (
        decl.generics.length ||
        (module.trusted && !names.has(decl) && !external.has(decl))
      )
        continue;
      if (
        decl.test !== undefined &&
        this.options.includeTests &&
        (this.options.testScope === "all" || module === entry)
      ) {
        const entryName = "$test." + this.tests.length;
        names.set(decl, [entryName]);
        this.tests.push({ entryName, title: decl.test, span: decl.span });
      }
      const { view } = this.declaration(this.catalog.signature(c));
      view.exportNames = names.get(decl) ?? [];
      if (external.has(decl)) view.exportedExternal = external.get(decl);
    }
    for (const impl of this.catalog.impls) {
      if (impl.module.trusted || impl.env.size) continue;
      for (const decl of impl.decl.methods) {
        if (decl.generics.length) continue;
        this.declaration(
          this.catalog.signature({ ...impl, receiver: impl.target, decl }),
        );
      }
    }
    const capabilities = publicCapabilities(this);
    linkData(this);
    this.linkKeys();
    this.resolveDispatch();
    this.verifyRows();
    checkConstantDependencies(this);
    const types = Object.create(null) as Record<string, TypeInfo>;
    for (const t of this.types.table.values()) {
      if (
        t.kind === "param" ||
        t.kind === "intersection" ||
        t.id.startsWith("$") ||
        hasParam(t)
      )
        continue;
      const info: TypeInfo = {
        kind: t.kind,
        name: t.name,
        doc: t.origin?.decl.doc,
        ...this.metadata.get(t.id),
      };
      if (t.args.length) info.args = t.args.map((x) => x.id);
      if (t.kind === "union") info.variants = t.variants.map((x) => x.id);
      if (t.fields.length || t.kind === "object" || t.kind === "record")
        info.fields = t.fields.map((f) => ({
          name: f.name,
          type: f.type.id,
          optional: f.optional,
          doc: f.decl?.doc,
          private: f.decl ? !f.decl.pub : false,
        }));
      types[t.id] = info;
    }
    linkShapes(this, types);
    return selectReachable(
      {
        types,
        functions: this.functions.map((f) => f.view),
        tests: this.tests,
        capabilities,
      },
      (id) => effectId(this.types.get(id)),
    );
  }

  /** Custom key witnesses are selected per concrete specialization, even
   * when the implementation itself is generic. */
  private linkKeys() {
    const candidates = this.catalog.impls.filter(
      (i) => i.trait?.origin?.id === "Eq" || i.trait?.origin?.id === "Hash",
    );
    if (!candidates.length) return;
    for (const t of this.types.table.values()) {
      if (hasParam(t) || t.id.startsWith("$")) continue;
      for (const impl of candidates) {
        const concrete = this.catalog.match(impl, t);
        if (!concrete || concrete.trait?.args[0]?.id !== t.id) continue;
        const key = concrete.trait.name === "Eq" ? "equality" : "hash";
        const decl = impl.decl.methods.find(
          (m) => m.name === (key === "hash" ? "hash" : "eq"),
        )!;
        const f = this.function(
          this.catalog.signature({ ...concrete, receiver: t, decl }),
        );
        this.metadata.set(t.id, {
          ...this.metadata.get(t.id),
          [key]: f.view.id,
        });
      }
    }
  }

  resolveDispatch() {
    let prior = -1;
    while (prior !== this.receivers.size) {
      prior = this.receivers.size;
      for (const { sig, targets, caller, span } of this.dynamic) {
        for (const receiver of this.receivers) {
          if (
            targets[receiver.id] ||
            forwardsWitness(this.catalog, receiver, sig.trait!) ||
            !this.catalog.implements(receiver, sig.trait!)
          )
            continue;
          const candidates = this.catalog.methods(receiver, sig.decl.name, {
            selected: sig.trait,
          })[1]!;
          const c = candidates
            .map((x) => this.catalog.resolvedImplementation(x, sig))
            .find((candidate) => candidate !== undefined);
          if (!c)
            fail(
              sig.decl.span,
              "Missing implementation of " +
                sig.decl.name +
                " for " +
                typeText(receiver),
              "trait",
            );
          const target = this.function(c);
          targets[receiver.id] = target.view.id;
          this.operations.rows?.forward(target, { caller, span });
        }
      }
    }
  }

  callbackArguments(fn: Checked | undefined, actuals: Parameter[]) {
    if (!fn?.callbackParameters) return;
    return new Map(
      [...fn.callbackParameters].map(([decl, index]) => [
        decl,
        this.callbackInputs.get(actuals[index]!),
      ]),
    );
  }

  create(span: Span, params: string[], result?: Ty): Checked {
    const id = "$f" + this.functions.length;
    const view: FunctionView = {
      span,
      id,
      params,
      locals: [],
      effects: [],
      exportNames: [],
      result: result?.id ?? "void",
      body: unit(span),
    };
    const fn = { view, result, needs: new Map<string, Span>() };
    this.functions.push(fn);
    return fn;
  }

  declaration(sig: Signature): Checked {
    const fn = this.definitions.declaration(sig, () => this.function(sig));
    if (!sig.decl.result && sig.decl.test === undefined)
      this.definitions.inferred(sig.decl, fn.result!);
    return fn;
  }

  function(sig: Signature, site?: Span): Checked {
    const { decl, module } = sig;
    this.methods.prepare(decl);
    const key = [
      module.name,
      decl.span.start,
      sig.receiver?.id,
      ...[...sig.env.values()].map(layoutKey),
      ...sig.params.map(
        (p) => p.type.id + this.rows.describe(this.callbackTargets.get(p)),
      ),
    ].join(";");
    const hit = this.lookup(key);
    if (hit) {
      if (!hit.result)
        fail(decl.span, "Recursive function needs an explicit result type");
      if (!hit.complete && !this.inherited)
        this.recursion.read(this, hit, { key, sig });
      return hit;
    }
    try {
      return this.active.check(sig, () => this.checkBody(sig, key, site));
    } catch (error) {
      // A specialization failure in bundled library source belongs at the
      // call that supplied the type argument, not a compiler-owned file.
      if (
        site &&
        module.trusted &&
        error instanceof CompileError &&
        error.diagnostic.span.file === decl.span.file
      ) {
        throw new CompileError({ ...error.diagnostic, span: site });
      }
      throw error;
    }
  }

  private lookup(key: string): Checked | undefined {
    return this.cache.get(key) ?? this.inherited?.lookup(key);
  }

  private checkBody(sig: Signature, key: string, site?: Span): Checked {
    const { decl, module } = sig;
    const params = sig.params.map((p) =>
      p.decl.mutable
        ? "$place"
        : p.decl.optional
          ? this.types.optional(p.type).id
          : p.type.id,
    );
    const req = this.catalog.resolvedRequirement(sig);
    if (
      req?.result &&
      !req.decl.result &&
      sig.result &&
      sig.result.id !== req.result.id
    )
      fail(
        decl.result?.span ?? decl.span,
        "Result of " +
          decl.name +
          " must match its trait requirement of " +
          typeText(req.result),
        "trait",
      );
    const declared = sig.result ?? req?.result;
    const fn = this.create(
      decl.span,
      params,
      decl.test !== undefined ? this.types.get("void") : declared,
    );
    fn.view.debugName = module.name + "::" + decl.name;
    if (module.trusted) fn.userSite = site;
    this.cache.set(key, fn);
    const body = new Body(this, fn, sig);
    body.parameters(sig.params);
    const external = decl.attrs.find((a) => a.name === "external");
    const args = params.map((t, i) => get(decl.span, i, t));
    const value = decl.body
      ? body.expr(decl.body, fn.result, fn.result?.id === "void")
      : external
        ? foreign(body, sig, external.args.id!, args)
        : (sig.dynamic && sig.receiver?.kind === "param") ||
            (module.trusted &&
              (sig.derived || decl.attrs.some((a) => a.name === "intrinsic")))
          ? emitCall(body, sig, args, decl.span)
          : fail(decl.span, "Function " + decl.name + " needs a body");
    if (
      sig.chain &&
      !["void", "never"].includes(value.type.id) &&
      value.path !== "self"
    )
      fail(
        value.ir.span,
        "A chain must finish like a void method and cannot return a different receiver",
        "access",
      );
    body.finish(value);
    this.verifyRow(sig, fn);
    return fn;
  }

  /** A caller can finish before its recursive callee discovers an effect. */
  private verifyRows() {
    for (const [fn, sig] of this.limits) this.verifyRow(sig, fn);
    this.accessChecks.forEach((check) => check());
  }

  verifyRow(sig: Signature, fn: Checked) {
    this.limits.set(fn, sig);
    const { decl } = sig;
    const req = this.catalog.resolvedRequirement(sig);
    for (const [id, span] of fn.needs) {
      // A concrete method can make a stricter promise than its trait.
      // Omission infers the former but closes the latter to an empty row.
      const permits = (row: Signature["row"]) =>
        row?.open || row?.types.some((t) => t.id === id);
      if ((sig.row && !permits(sig.row)) || (req && !permits(req.row)))
        fail(
          span,
          "Effect " +
            typeText(this.types.get(id)) +
            " is outside the declared row",
          "effect",
        );
      if (
        !this.catalog.isApiFunction(sig) ||
        sig.row?.types.some((t) => t.id === id)
      )
        continue;
      if (
        this.rows.introduced(fn, id, (param) =>
          sig.params.some((p) => p.decl === param),
        )
      )
        fail(
          decl.nameSpan ?? decl.span,
          "Exported function must declare effect " +
            typeText(this.types.get(id)),
          "effect",
        );
    }
  }
}

/** A probe can start inside a lifted try or with. Preserve its lexical
 * targets, including the return type of the nearest source function. All
 * scopes in the copy share one private flow and record their own exits. */
function forkScope(
  world: World,
  source: Body,
  flow = source.flow.fork({ speculative: true }),
): Body {
  const { fn, extent, scope, enclosing, continuation } = source;
  const copy = new Body(
    world,
    world.create(extent, fn.view.params, fn.result),
    scope,
  );
  copy.fn.view.locals = [...fn.view.locals];
  copy.locals = new Map(source.locals);
  copy.flow = flow;
  copy.loops = source.loops;
  if (enclosing) copy.enclosing = forkScope(world, enclosing, flow);
  if (continuation)
    copy.continuation = {
      ...continuation,
      nonReturning: copy.enclosing?.continuation?.nonReturning ?? new WeakSet(),
    };
  return copy;
}
