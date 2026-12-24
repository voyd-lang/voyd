import binaryen from "binaryen";
import type { FunctionView, IR } from "../../semantics/codegen-view/index.js";
import { FunctionEmitter } from "../function.js";
import { resultType, Runtime, valueType } from "../runtime.js";
import type { SourceLocations } from "../source-map.js";
import { platformOperation } from "./analysis.js";
import type { Flow, FlowExit } from "./flow.js";

const { eqref, i32, none } = binaryen;
type Expr = binaryen.ExpressionRef;
type Site = Extract<FlowExit, { kind: "suspend" }>;
const prefix = [eqref, i32, eqref, eqref]; // parent, block, live slots, answer

/** The same function runs an initial activation and its later segments.
 * On suspension there is no outstanding Wasm caller. A frame records one
 * successor and its live inputs, excluding the operand supplied by resume. */
export function emitResumable({
  runtime,
  fn,
  flow,
  locations,
}: {
  runtime: Runtime;
  fn: FunctionView;
  flow: Flow;
  locations: SourceLocations;
}) {
  const { mod } = runtime;
  const symbol = runtime.symbol(fn.id, fn.span);
  const params = fn.params.map(valueType);
  const emitter = new Segments(runtime, fn, flow);
  const body = emitter.build();
  const ref = mod.addFunction(
    symbol,
    binaryen.createType([...prefix, ...params]),
    eqref,
    emitter.locals,
    body,
  );
  locations.attach(ref, emitter.spans);

  if (fn.exportNames.length) {
    const entry = "entry." + symbol;
    const args = params.map((type, i) => mod.local.get(i, type));
    const call = startComputation(mod, symbol, args);
    const wrapper = mod.addFunction(
      entry,
      binaryen.createType(params),
      eqref,
      [],
      call,
    );
    locations.attach(wrapper, new Map([[call, fn.span]]));
    for (const name of runtime.program.exportNames(fn))
      mod.addFunctionExport(entry, name);
  }

  if (!flow.blocks.some((b) => b.exit.kind === "suspend")) return;
  const resumer = "resume." + symbol;
  const state = prefix.map((type, i) => mod.local.get(i, type));
  const padding = fn.params.map((id) => empty(mod, id));
  const resume = mod.return_call(symbol, [...state, ...padding], eqref);
  mod.addFunction(resumer, binaryen.createType(prefix), eqref, [], resume);
  mod.addActiveElementSegment(
    "resumers",
    "slot." + symbol,
    [resumer],
    runtime.token(fn.id),
  );
}

/** The dynamic entry table accepts a uniform argument vector. Resumption
 * does not inspect a type tag or function name. It uses a separate table
 * whose entries all implement the same four-argument convention. */
export function emitTargets(runtime: Runtime) {
  const { mod, program } = runtime;
  for (const { fn } of program.bodies) {
    if (!program.indirect.has(fn.id)) continue;
    const symbol = runtime.symbol(fn.id, fn.span);
    const name = "apply." + symbol;
    const args = fn.params.map((id, i) =>
      runtime.unbox(id, runtime.at(mod.local.get(0, eqref), i)),
    );
    const parent = () => mod.local.get(1, eqref);
    const call = runtime.artifact.functions[fn.id].suspending
      ? mod.return_call(symbol, [...start(mod, parent()), ...args], eqref)
      : mod.return_call(
          "resumeState",
          [
            parent(),
            runtime.box(
              fn.result,
              mod.call(symbol, args, resultType(fn.result)),
            ),
          ],
          eqref,
        );
    mod.addFunction(name, binaryen.createType([eqref, eqref]), eqref, [], call);
    mod.addActiveElementSegment(
      "targets",
      "target." + symbol,
      [name],
      runtime.token(fn.id),
    );
  }
}

class Segments extends FunctionEmitter {
  private readonly resumes = new Map<number, Site>();
  private readonly slots: string[];

  constructor(
    runtime: Runtime,
    private readonly source: FunctionView,
    private readonly flow: Flow,
  ) {
    super(runtime, { ...source, locals: flow.locals }, prefix.length);
    this.slots = [...source.params, ...flow.locals];
    for (const { exit } of flow.blocks)
      if (exit.kind === "suspend") this.resumes.set(exit.next, exit);
  }

  build(): Expr {
    const { mod, flow } = this;
    const labels = flow.blocks.map((_, i) => "case." + i);
    const pc = () => mod.local.get(1, i32);
    let code = mod.switch(labels, labels[flow.entry]!, pc());
    for (const [i, block] of flow.blocks.entries()) {
      const resume = this.resumes.get(i);
      code = this.sequence([
        mod.block(labels[i]!, [code], none),
        ...(resume ? this.restore(resume) : []),
        ...block.items.map((item) => this.discard(this.expression(item))),
        this.transfer(block.exit),
      ]);
    }
    const setup = [mod.global.set("active", this.parent())];
    if (this.runtime.artifact.instrument)
      setup.push(
        mod.if(
          mod.i32.eq(pc(), mod.i32.const(flow.entry)),
          this.runtime.frame("enter"),
        ),
      );
    return this.sequence([...setup, mod.loop("dispatch", code)]);
  }

  private parent() {
    return this.mod.local.get(0, eqref);
  }

  private live(site: Site) {
    return this.flow.blocks[site.next]!.live.filter(
      (slot) => slot !== site.slot,
    );
  }

  private capture(site: Site) {
    const { runtime, mod } = this;
    const slots = this.live(site).map((index) => {
      const id = this.slots[index]!;
      const value = mod.local.get(prefix.length + index, valueType(id));
      return id === "void" ? value : runtime.box(id, value);
    });
    return mod.call(
      "pushFrame",
      [
        this.parent(),
        runtime.token(this.source.id),
        mod.i32.const(site.next),
        runtime.pack(slots, (type) => this.temporary(type)),
      ],
      eqref,
    );
  }

  private restore(site: Site) {
    const { runtime, mod } = this;
    const assign = (slot: number, value: Expr) =>
      mod.local.set(
        prefix.length + slot,
        runtime.unbox(this.slots[slot]!, value),
      );
    const restore = this.live(site).map((slot, i) =>
      assign(slot, runtime.at(mod.local.get(2, eqref), i)),
    );
    if (site.slot !== null)
      restore.push(assign(site.slot, mod.local.get(3, eqref)));
    // The activation can suspend again inside a long loop. Sever references
    // to the previous captured values as soon as restoration is complete.
    restore.push(
      mod.local.set(2, mod.ref.null(eqref)),
      mod.local.set(3, mod.ref.null(eqref)),
    );
    return restore;
  }

  private transfer(exit: FlowExit): Expr {
    const { mod, runtime } = this;
    const jump = (pc: Expr) =>
      this.sequence([mod.local.set(1, pc), mod.br("dispatch")]);
    switch (exit.kind) {
      case "jump":
        return jump(mod.i32.const(exit.to));
      case "branch":
        return jump(
          mod.select(
            this.expression(exit.condition),
            mod.i32.const(exit.yes),
            mod.i32.const(exit.no),
          ),
        );
      case "return": {
        const value = this.expression(exit.value);
        if (binaryen.getExpressionType(value) === binaryen.unreachable)
          return value;
        const boxed = runtime.box(this.source.result, value);
        return this.forward({
          name: "resumeState",
          args: [this.parent(), boxed],
          tail: true,
          site: exit.value,
        });
      }
      case "tail":
      case "suspend": {
        const parent =
          exit.kind === "tail" ? this.parent() : this.capture(exit);
        const site = exit.call;
        const tail = exit.kind === "tail";
        if (site.kind === "call") {
          const args = site.args.map((a) => this.operand(a));
          const name = runtime.symbol(site.target, site.span);
          return this.forward({
            name,
            args: [...start(mod, parent), ...args],
            tail,
            site,
          });
        }
        const name = platformOperation(site.op)
          ? "request"
          : "control." + site.op;
        return this.forward({
          name,
          args: [runtime.site(site), this.arguments(site), parent],
          tail,
          site,
        });
      }
    }
  }

  private forward({
    name,
    args,
    tail,
    site,
  }: {
    name: string;
    args: Expr[];
    tail: boolean;
    site: IR;
  }) {
    const { mod, runtime } = this;
    const setup: Expr[] = [];
    if (tail && runtime.artifact.instrument) {
      // Operand evaluation still belongs to the caller's frame.
      args = args.map((value) => {
        const type = binaryen.getExpressionType(value);
        const slot = this.temporary(type);
        setup.push(mod.local.set(slot, value));
        return mod.local.get(slot, type);
      });
      setup.push(runtime.frame("leave"));
    }
    const call = mod.return_call(name, args, eqref);
    this.spans.set(call, site.span);
    return this.sequence([...setup, call]);
  }
}

export function startComputation(
  mod: binaryen.Module,
  target: string,
  args: Expr[],
) {
  return mod.return_call(
    target,
    [...start(mod, mod.ref.null(eqref)), ...args],
    eqref,
  );
}

function start(mod: binaryen.Module, parent: Expr) {
  return [parent, mod.i32.const(0), mod.ref.null(eqref), mod.ref.null(eqref)];
}
function empty(mod: binaryen.Module, id: string) {
  switch (id) {
    case "i32":
    case "bool":
      return mod.i32.const(0);
    case "i64":
      return mod.i64.const(0, 0);
    case "f32":
      return mod.f32.const(0);
    case "f64":
      return mod.f64.const(0);
    default:
      return mod.ref.null(eqref);
  }
}
