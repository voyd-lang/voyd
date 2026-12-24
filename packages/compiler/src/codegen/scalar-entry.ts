import binaryen from "binaryen";
import type { Artifact, Signature } from "@voyd-lang/lib/abi.js";
import { scalarPlan, type ScalarShape } from "@voyd-lang/lib/scalar-entry.js";
import { platformOperation } from "./continuations/analysis.js";
import { type Runtime, valueType } from "./runtime.js";

type Expr = binaryen.ExpressionRef;
type Plan = NonNullable<ReturnType<typeof scalarPlan>>;
export type ScalarEntries = Map<string, Plan>;

/** Certify closed callbacks for immediate execution. A subset also gets
 * a scalar entry alongside $apply. Neither decision depends on the API
 * through which a host obtains a callback or uses its return value. */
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
    if (!signature || signature.suspending || signature.effects.length)
      continue;
    signature.callback = { version: 1, captures: inputs.length };
    const plan = scalarPlan(types, signature, inputs.length);
    if (!plan) continue;
    if (plan.input) collect(plan.input);
    collect(plan.output);
    entries.set(name, plan);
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
  for (const [name, plan] of program.scalarEntries) {
    const signature = runtime.artifact.functions[name]!;
    const target = runtime.symbol(name, signature.span);
    const entry = emitAdapter({ runtime, target, plan, signature });
    if (!entry) continue;
    // Public quoted identifiers can have the same spelling as a helper.
    let wasmName: string;
    do wasmName = `$scalar.${serial++}`;
    while (mod.getExport(wasmName));
    mod.addFunctionExport(entry, wasmName);
    signature.callback!.scalar = wasmName;
  }
}

function emitAdapter({
  runtime,
  target,
  plan,
  signature,
}: {
  runtime: Runtime;
  target: string;
  plan: Plan;
  signature: Signature;
}): string | undefined {
  const { mod } = runtime;
  const params = [
    binaryen.eqref,
    ...plan.inputs.map((input) => valueType(input.type)),
  ];
  const results = plan.results.map((result) => valueType(result.type));
  // The first argument is one opaque capture vector, bound once by the host.
  const args = signature.params
    .slice(0, signature.callback!.captures)
    .map((type, i) =>
      runtime.unbox(type, runtime.at(mod.local.get(0, binaryen.eqref), i)),
    );
  if (plan.input) {
    const arg = constructInput(runtime, plan.input);
    if (arg === undefined) return;
    args.push(arg);
  }
  const call = mod.call(target, args, valueType(signature.result));
  const output = projectOutput(runtime, plan, call);
  if (!output) return;
  const entry = `scalar.${target}`;
  const resultType = binaryen.createType(results);
  mod.addFunction(
    entry,
    binaryen.createType(params),
    resultType,
    output.locals,
    mod.block(null, output.body, resultType),
  );
  return entry;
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
function projectOutput({ mod, program }: Runtime, plan: Plan, call: Expr) {
  const locals: binaryen.Type[] = [];
  const body: Expr[] = [];
  const values: Expr[] = [];
  const firstLocal = 1 + plan.inputs.length;
  if (!project(plan.output, call)) return;
  body.push(values.length === 1 ? values[0]! : mod.tuple.make(values));
  return { locals, body };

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
