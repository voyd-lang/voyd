import binaryen from "binaryen";
import type { Artifact, Signature } from "@voyd-lang/lib/abi.js";
import { requestPlan, type ScalarShape } from "@voyd-lang/lib/scalar-entry.js";
import { platformOperation } from "./continuations/analysis.js";
import { type Runtime, valueType } from "./runtime.js";

type Expr = binaryen.ExpressionRef;
type Plan = NonNullable<ReturnType<typeof requestPlan>> & { captures: number };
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
    const plan = requestPlan(types, signature, inputs.length);
    if (!plan) continue;
    if (plan.input) collect(plan.input);
    for (const array of plan.arrays) collect(array.element);
    collect(plan.output);
    entries.set(name, { ...plan, captures: inputs.length });
  }
  return { entries, records };

  function collect(shape: ScalarShape) {
    if (!("fields" in shape) || records.has(shape.type)) return;
    records.add(shape.type);
    for (const field of shape.fields) collect(field.value);
  }
}

export function emitScalarEntries(runtime: Runtime): void {
  const { mod, program } = runtime;
  let serial = 0;
  const projections = new Map<string, string>();
  const writers = new Map<string, { single: string; batch: string }>();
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
      ...plan.arrays.map(() => binaryen.eqref),
    ]);
    if (!signature.suspending && !plan.arrays.length) {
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
    const project = projection(signature, plan, target);
    if (!project) continue;
    const stores: string[] = [];
    const batches: string[] = [];
    for (const array of plan.arrays) {
      const store = writer(array);
      if (!store) break;
      stores.push(store.single);
      batches.push(store.batch);
    }
    if (stores.length !== plan.arrays.length) continue;
    const outcome = signature.suspending
      ? program.backend.start(mod, target, args)
      : runtime.box(
          signature.result,
          mod.call(target, args, valueType(signature.result)),
        );
    mod.addFunction(entry, params, binaryen.eqref, [], outcome);
    signature.request = {
      version: 1,
      captures: plan.captures,
      start: expose(entry),
      project,
      ...(stores.length && { writers: stores, writers4: batches }),
    };
  }

  function projection(signature: Signature, plan: Plan, target: string) {
    const cached = projections.get(signature.result);
    if (cached) return cached;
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
    if (!output) return;
    const fn = `project.${target}`;
    mod.addFunction(
      fn,
      binaryen.eqref,
      output.type,
      output.locals,
      output.body,
    );
    const project = expose(fn);
    projections.set(signature.result, project);
    return project;
  }

  // A batch delegates to the normal constructor inside Wasm. Each invocation
  // supplies its own vector. No scratch buffer survives an asynchronous wait.
  function writer(array: Plan["arrays"][number]) {
    const cached = writers.get(array.type);
    if (cached) return cached;
    const value = constructInput(runtime, array.element, { offset: 2 });
    if (value === undefined) return;
    const fn = "row." + writers.size;
    mod.addFunction(
      fn,
      binaryen.createType([
        binaryen.eqref,
        binaryen.i32,
        ...array.fields.map((field) => valueType(field.type)),
      ]),
      binaryen.none,
      [],
      mod.call(
        "put",
        [
          mod.local.get(0, binaryen.eqref),
          mod.local.get(1, binaryen.i32),
          runtime.box(array.element.type, value),
        ],
        binaryen.none,
      ),
    );
    // At most 64 scalar fields per row. Even the widest batch stays
    // below the Wasm parameter limit. Never pad or write a partial batch.
    const fields = array.fields.map((field) => valueType(field.type));
    const rows = [0, 1, 2, 3];
    const batch = fn + ".four";
    mod.addFunction(
      batch,
      binaryen.createType([
        binaryen.eqref,
        binaryen.i32,
        ...rows.flatMap(() => fields),
      ]),
      binaryen.none,
      [],
      mod.block(
        null,
        rows.map((row) =>
          mod.call(
            fn,
            [
              mod.local.get(0, binaryen.eqref),
              mod.i32.add(mod.local.get(1, binaryen.i32), mod.i32.const(row)),
              ...fields.map((type, index) =>
                mod.local.get(2 + row * fields.length + index, type),
              ),
            ],
            binaryen.none,
          ),
        ),
      ),
    );
    const store = { single: expose(fn), batch: expose(batch) };
    writers.set(array.type, store);
    return store;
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
    const arg = constructInput(runtime, plan.input, {
      offset: 1,
      vectors: plan.inputs.length + 1,
    });
    if (arg === undefined) return;
    args.push(arg);
  }
  return args;
}

function constructInput(
  runtime: Runtime,
  shape: ScalarShape,
  params: { offset: number; vectors?: number },
): Expr | undefined {
  const { mod, program } = runtime;
  if ("index" in shape)
    return mod.local.get(shape.index + params.offset, valueType(shape.type));
  if ("vector" in shape) {
    if (params.vectors === undefined) return;
    return mod.call(
      "array",
      [
        runtime.token(shape.type),
        mod.local.get(params.vectors + shape.vector, binaryen.eqref),
      ],
      binaryen.eqref,
    );
  }
  const make = program.layouts.construct(
    shape.type,
    shape.fields.map((field) => field.name),
    shape.fields.map((field) => field.value.type),
  );
  if (!make) return;
  const operands: Expr[] = [];
  for (const { value } of shape.fields) {
    const field = constructInput(runtime, value, params);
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
    if ("vector" in shape) return false;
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
