import binaryen from "binaryen";
import type { Artifact, Signature } from "@voyd-lang/lib/abi.js";
import { scalarPlan, type ScalarShape } from "@voyd-lang/lib/scalar-entry.js";
import { platformOperation } from "./continuations/analysis.js";
import { type Runtime, valueType } from "./runtime.js";

type Expr = binaryen.ExpressionRef;
type Plan = NonNullable<ReturnType<typeof scalarPlan>> & { captures: number };
export type ScalarEntries = Map<string, Plan>;

/** The transfer convention and immediate execution are independent. Both
 * optimizations retain $apply and neither depends on a particular host API. */
export function planCallbacks(artifact: Artifact) {
  const { sites, functions, types } = artifact;
  const entries: ScalarEntries = new Map();
  const records = new Set<string>();
  const exposed = new Set<string>();
  for (const site of sites) {
    // A synchronous adapter can observe task-local state even when the
    // source signature has no effects. Such instances use normal transfers.
    if (site.op === "external" && !site.operation?.effects?.length)
      return { entries, records };
    if (platformOperation(site.op) || site.op === "perform")
      for (const type of site.inputs) exposed.add(type);
  }
  for (const { op, name, inputs, type } of sites) {
    if (op !== "closure" || !name || !exposed.has(type) || entries.has(name))
      continue;
    const signature = functions[name];
    if (!signature) continue;
    if (!signature.suspending) {
      if (signature.effects.length) continue;
      signature.callback = { version: 1, captures: inputs.length };
    }
    const plan = scalarPlan(types, signature, inputs.length);
    if (!plan) continue;
    if (plan.input) collect(plan.input);
    collect(plan.output);
    entries.set(name, { ...plan, captures: inputs.length });
  }
  return { entries, records };

  function collect(shape: ScalarShape) {
    if ("index" in shape || records.has(shape.type)) return;
    records.add(shape.type);
    for (const field of shape.fields) collect(field.value);
  }
}

export function emitScalarEntries(runtime: Runtime): void {
  const { mod, program } = runtime;
  let serial = 0;
  const projections = new Map<string, string>();
  function expose(name: string): string {
    // Public quoted identifiers can have the same spelling as a helper.
    let wasmName: string;
    do wasmName = `$scalar.${serial++}`;
    while (mod.getExport(wasmName));
    mod.addFunctionExport(name, wasmName);
    return wasmName;
  }
  for (const [name, plan] of program.scalarEntries) {
    const signature = runtime.artifact.functions[name]!;
    const target = runtime.symbol(name, signature.span);
    const args = argumentsFor(runtime, signature, plan);
    if (!args) continue;
    const entry = `scalar.${target}`;
    const params = binaryen.createType([
      binaryen.eqref,
      ...plan.inputs.map((input) => valueType(input.type)),
    ]);
    if (!signature.suspending) {
      const call = mod.call(target, args, valueType(signature.result));
      const output = projectOutput({
        runtime,
        output: plan.output,
        call,
        firstLocal: plan.inputs.length + 1,
      });
      if (!output) continue;
      mod.addFunction(entry, params, output.type, output.locals, output.body);
      signature.callback!.scalar = expose(entry);
      continue;
    }
    let project = projections.get(signature.result);
    if (!project) {
      const raw = runtime.unbox(
        signature.result,
        mod.local.get(0, binaryen.eqref),
      );
      const output = projectOutput({
        runtime,
        output: plan.output,
        call: raw,
        firstLocal: 1,
      });
      if (!output) continue;
      const fn = `project.${target}`;
      mod.addFunction(
        fn,
        binaryen.eqref,
        output.type,
        output.locals,
        output.body,
      );
      project = expose(fn);
      projections.set(signature.result, project);
    }
    mod.addFunction(
      entry,
      params,
      binaryen.eqref,
      [],
      program.backend.start(mod, target, args),
    );
    signature.request = {
      version: 1,
      captures: plan.captures,
      start: expose(entry),
      project,
    };
  }
}

function argumentsFor(runtime: Runtime, signature: Signature, plan: Plan) {
  const { mod } = runtime;
  // The first argument is one opaque capture vector, bound once by the host.
  const args = signature.params
    .slice(0, plan.captures)
    .map((type, i) =>
      runtime.unbox(type, runtime.at(mod.local.get(0, binaryen.eqref), i)),
    );
  if (plan.input) {
    const arg = constructInput(runtime, plan.input);
    if (arg === undefined) return;
    args.push(arg);
  }
  return args;
}

function constructInput(
  runtime: Runtime,
  shape: ScalarShape,
): Expr | undefined {
  const { mod, program } = runtime;
  if ("index" in shape)
    return mod.local.get(shape.index + 1, valueType(shape.type));
  const make = program.layouts.construct(
    shape.type,
    shape.fields.map((field) => field.name),
    shape.fields.map((field) => field.value.type),
  );
  if (!make) return;
  const operands: Expr[] = [];
  for (const { value } of shape.fields) {
    const field = constructInput(runtime, value);
    if (field === undefined) return;
    operands.push(field);
  }
  return mod.call(make, operands, binaryen.eqref);
}

/** Evaluate the body once. Store each intermediate record once even when
 * several sibling results use it, then return all scalar lanes together. */
function projectOutput({
  runtime: { mod, program },
  output,
  call,
  firstLocal,
}: {
  runtime: Runtime;
  output: ScalarShape;
  call: Expr;
  firstLocal: number;
}) {
  const locals: binaryen.Type[] = [];
  const body: Expr[] = [];
  const values: Expr[] = [];
  if (!project(output, call)) return;
  const type = binaryen.createType(
    values.map((v) => binaryen.getExpressionType(v)),
  );
  body.push(values.length === 1 ? values[0]! : mod.tuple.make(values));
  return { locals, type, body: mod.block(null, body, type) };

  function project(shape: ScalarShape, expression: Expr): boolean {
    if ("index" in shape) {
      values.push(expression);
      return true;
    }
    const slot = firstLocal + locals.push(binaryen.eqref) - 1;
    body.push(mod.local.set(slot, expression));
    for (const { name, value } of shape.fields) {
      const read = program.layouts.reader(shape.type, name, value.type);
      if (!read) return false;
      const field = mod.call(
        read,
        [mod.local.get(slot, binaryen.eqref)],
        valueType(value.type),
      );
      if (!project(value, field)) return false;
    }
    return true;
  }
}
