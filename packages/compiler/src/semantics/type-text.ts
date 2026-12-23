import type { Signature } from "./catalog.js";
import type { Effects, Parameter, Ty } from "./types.js";

/** Compiler keys contain allocation numbers for generic slots and encode
 * rows differently from source syntax. Retain nominal qualification for
 * diagnostics so two equally named variants remain distinguishable. */
export const typeText = printer(true);
export const display = printer(false);

export function operationText(sig: Signature) {
  const args = sig.decl.generics.map((g) => typeText(sig.env.get(g.name)!));
  const params = sig.params.slice(1).map((p) => typeText(p.type));
  const method =
    quote(sig.decl.name) + (args.length ? "<" + args.join(", ") + ">" : "");
  return typeText(sig.trait!) + "::" + method + "(" + params.join(", ") + ")";
}

function printer(qualified: boolean) {
  return render;

  function render(type: Ty): string {
    if (type.kind === "param") return type.name;
    if (type.fn) {
      const { params, row, result } = type.fn;
      const inputs = params.map(parameterText).join(", ");
      return `fn(${inputs})${rowText(row)} -> ${render(result)}`;
    }
    if (type.kind === "union") return type.variants.map(render).join(" | ");
    if (type.kind === "intersection")
      return type.args
        .map((t) => (t.kind === "union" ? "(" + render(t) + ")" : render(t)))
        .join(" & ");
    if (type.kind === "record") {
      if (!type.fields.length) return "{}";
      const fields = type.fields.map(
        ({ name, optional, type }) =>
          quote(name) + (optional ? "?: " : ": ") + render(type),
      );
      return "{ " + fields.join(", ") + " }";
    }
    const args = type.args.map(render).join(", ");
    if (type.kind === "tuple") return "(" + args + ")";
    const name = qualified && type.origin ? type.origin.id : type.name;
    return args ? name + "<" + args + ">" : name;
  }

  function parameterText({ decl, type }: Parameter) {
    const prefix = decl.mutable ? "~" : "";
    const value = render(type);
    if (decl.label) {
      const label = quote(decl.label) + (decl.optional ? "?: " : ": ");
      return "{ " + prefix + label + value + " }";
    }
    if (decl.optional) return quote(decl.name) + "?: " + value;
    // A bare record in a parameter list would describe labeled inputs.
    return prefix + (type.kind === "record" ? "(" + value + ")" : value);
  }

  function rowText(row?: Effects) {
    if (!row) return "";
    const names = row.types.map(render);
    if (row.open) names.push("open");
    return names.length === 1 && !row.open
      ? ": " + names[0]
      : ": (" + names.join(", ") + ")";
  }
}

const quote = (name: string) =>
  /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(name) ? name : "'" + name + "'";
