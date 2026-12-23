import type { Param } from "../parser/ast.js";
import type { Parameter, Ty } from "./types.js";

/** A path is part of a callback's identity. Calling the second callback in a
 * record says nothing about the first, even if both require the same trait. */
export type Input = { parameter: Param; path: string[] };
export type Source = {
  effects?: ReadonlyMap<string, ReadonlySet<Input>>;
  fields?: ReadonlyMap<string, Source>;
};
type Choice = { type: Ty; input?: Source };

export function parameterInput(p: Parameter) {
  if (!p.type.fn && p.type.kind !== "tuple" && p.type.kind !== "record") return;
  return collect([p], { parameter: p.decl, path: [] });
}

export function mergedInput(values: Choice[]) {
  if (!values.some((value) => value.input)) return;
  return collect(values);
}

export function fieldInputs(
  entries: Iterable<readonly [string, Source | undefined]>,
): Source | undefined {
  const fields = new Map<string, Source>();
  for (const [name, child] of entries) if (child) fields.set(name, child);
  if (fields.size) return { fields };
}

export function projectInput(source: Source | undefined, path: string[]) {
  for (const field of path) source = source?.fields?.get(field);
  return source;
}

/** Merge only when every alternative that can request a capability forwards
 * it. A pure branch adds no requirement. A concrete use on any branch makes
 * that capability part of the function's own obligations. */
function collect(values: Choice[], parameter?: Input): Source | undefined {
  // A diamond in the control flow can reach the same parameter many times.
  // Carry each origin once regardless of the number of paths to it.
  const effects = new Map<string, Set<Input>>();
  const concrete = new Set<string>();
  const fields = new Map<string, Choice[]>();
  for (const { type, input } of values) {
    if (type.id === "never") continue;
    const visit = (name: string, type: Ty) => {
      const group = fields.get(name) ?? [];
      group.push({ type, input: input?.fields?.get(name) });
      fields.set(name, group);
    };
    if (type.kind === "record" || type.kind === "tuple") {
      for (const field of type.fields) visit(field.name, field.type);
    }
    if (!type.fn) continue;
    visit("()", type.fn.result);
    for (const { id } of type.fn.row?.types ?? []) {
      const origins = parameter ? [parameter] : input?.effects?.get(id);
      if (!origins) concrete.add(id);
      else {
        const group = effects.get(id) ?? new Set<Input>();
        for (const origin of origins) group.add(origin);
        effects.set(id, group);
      }
    }
  }
  for (const id of concrete) effects.delete(id);
  const nested = fieldInputs(
    [...fields].map(([name, group]) => {
      const child = parameter && {
        ...parameter,
        path: [...parameter.path, name],
      };
      return [name, collect(group, child)] as const;
    }),
  );
  return effects.size ? { ...nested, effects } : nested;
}

export type Arguments = ReadonlyMap<Param, Source | undefined>;

/** Rebind a callee's parameter references at the call site. An unbound
 * parameter from an outer scope is a capture, so it keeps its identity. */
export function substituteOrigin(
  inputs: Arguments | undefined,
  id: string,
  origin: Input,
) {
  if (!inputs?.has(origin.parameter)) return [origin];
  return projectInput(inputs.get(origin.parameter), origin.path)?.effects?.get(
    id,
  );
}

export function substituteInput(
  source?: Source,
  inputs?: Arguments,
): Source | undefined {
  if (!source || !inputs) return source;
  const effects = new Map<string, Set<Input>>();
  effect: for (const [id, origins] of source.effects ?? []) {
    const group = new Set<Input>();
    for (const origin of origins) {
      const actual = substituteOrigin(inputs, id, origin);
      if (!actual) continue effect;
      for (const input of actual) group.add(input);
    }
    effects.set(id, group);
  }
  const nested =
    source.fields &&
    fieldInputs(
      [...source.fields].map(([name, field]) => [
        name,
        substituteInput(field, inputs),
      ]),
    );
  return effects.size ? { ...nested, effects } : nested;
}
