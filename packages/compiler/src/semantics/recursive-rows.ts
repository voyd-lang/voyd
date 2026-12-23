import { fail, type Span } from "../source.js";
import type { Input, Source } from "./callback-inputs.js";
import type { Signature } from "./catalog.js";
import type { Checked, World } from "./check.js";
import { parts } from "./declarations/unification.js";
import { rebuild } from "./relations.js";
import type { Need } from "./requirements.js";
import type { Ty, Types } from "./types.js";

type Assumption = {
  requirements: { need: Need; type: Ty; span: Span }[];
  result: Ty;
  input: Checked["resultInput"];
};

/** The requirements graph propagates later discoveries to direct callers.
 * An immutable function type created during recursion can already have
 * escaped into another signature, a record or a closure. Recheck just when
 * a recursive read used a row or result that subsequently grew. The next
 * read starts with the previous solution for this exact specialization.
 * Nothing is reused across analyses, even for the same source path. */
export class RecursiveRows {
  private readonly assumptions = new Map<string, Assumption>();
  private readonly results = new WeakMap<Checked, Ty>();
  private readonly reads = new Map<Checked, () => boolean>();
  private iterations = 0;

  read(
    world: World,
    fn: Checked,
    { key, sig }: { key: string; sig: Signature },
  ) {
    if (this.reads.has(fn)) return;
    const { types, rows } = world;
    const prior = this.assumptions.get(key);
    if (prior) {
      const current = restore(types, sig);
      for (const { need, type, span } of prior.requirements) {
        current(type);
        rows.add(fn, span, need);
      }
      this.results.set(fn, current(prior.result));
      fn.resultInput = prior.input;
    } else {
      this.results.set(fn, initialResult(types, fn.result!));
    }
    const row = requirements(world, fn);
    const origins = inputKey(fn.resultInput);
    const result = this.result(fn);
    this.reads.set(fn, () => {
      if (
        requirements(world, fn) === row &&
        fn.result!.id === result.id &&
        inputKey(fn.resultInput) === origins
      )
        return false;
      if (this.iterations >= 32)
        fail(
          fn.view.span,
          "Recursive effect inference needs an explicit row",
          "effect",
        );
      this.assumptions.set(key, {
        requirements: Array.from(rows.requirements(fn), (need) => ({
          need,
          type: types.get(need.trait),
          span: fn.needs.get(need.trait)!,
        })),
        result: fn.result!,
        input: fn.resultInput,
      });
      return true;
    });
  }

  result(fn: Checked): Ty {
    return fn.complete ? fn.result! : (this.results.get(fn) ?? fn.result!);
  }

  changed() {
    let changed = false;
    for (const check of this.reads.values()) if (check()) changed = true;
    this.reads.clear();
    this.iterations++;
    return changed;
  }
}

/** A recursive edge contributes no evidence about the callbacks it
 * returns until there is a returning path. In particular an explicit
 * upper bound isn't evidence that the callee added that capability. */
function initialResult(types: Types, type: Ty): Ty {
  const child = (t: Ty) => initialResult(types, t);
  if (type.fn)
    return types.function({
      ...type.fn,
      result: child(type.fn.result),
      row: { types: [], open: false },
    });
  if (type.kind === "tuple") return types.tuple(type.args.map(child));
  // Rebuilding an alias application would restore the original declared
  // bounds on its fields. Walk the transparent structure itself.
  if (type.kind === "record")
    return types.record(
      type.fields.map((field) => ({ ...field, type: child(field.type) })),
    );
  return type;
}

function originKey(origin: Input | undefined) {
  if (!origin) return;
  const { file, start } = origin.parameter.span;
  return [file, start, ...origin.path];
}

function requirements(world: World, fn: Checked) {
  const keys = Array.from(world.rows.requirements(fn), (need) =>
    JSON.stringify([need.trait, need.operation, originKey(need.via)]),
  );
  return JSON.stringify([...new Set(keys)].sort());
}

function inputKey(source?: Source) {
  if (!source) return;
  const keys = new Set<string>();
  const visit = (node: Source, path: string[]) => {
    node.effects?.forEach((via, id) => {
      for (const input of via)
        keys.add(JSON.stringify([path, id, originKey(input)]));
    });
    node.fields?.forEach((value, field) => visit(value, [...path, field]));
  };
  visit(source, []);
  return JSON.stringify([...keys].sort());
}

// A generic parameter is owned by the currently checked template. Even
// with an identical specialization key its bindings belong to this pass.
function restore(types: Types, sig: Signature) {
  const parameters = new Map<string, Ty>();
  const collect = (type: Ty) => {
    if (type.kind === "param") parameters.set(type.id, type);
    else parts(type).forEach(collect);
  };
  sig.env.forEach(collect);
  return function current(type: Ty): Ty {
    if (type.kind === "param") return parameters.get(type.id) ?? type;
    const found = types.table.get(type.id);
    if (found && !type.layout) return found;
    return rebuild(types, type, current);
  };
}
