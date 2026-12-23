import { fail, type Span } from "../source.js";
import type { Body } from "./body.js";
import type { IR } from "./codegen-view/index.js";
import { block, runtime, select, unit, type Value } from "./ir.js";
import type { Ty } from "./types.js";

export type ExitKind = "return" | "break" | "continue";

/** Exit the innermost source loop or function, crossing as many delimited
 * stacks as necessary. Only a body with a nonlocal exit needs a tagged
 * completion at the host boundary. Local branches remain Wasm branches. */
export function lexicalExit(
  b: Body,
  kind: ExitKind,
  span: Span,
  value?: Value,
): IR {
  if (kind !== "return" && b.loops) return { kind, type: "never", span };
  if (!b.enclosing) {
    if (kind !== "return") fail(span, kind + " requires a loop");
    return { kind, type: "never", span, value: value!.ir };
  }
  const prior = b.exits.get(kind);
  const actual = value?.type ?? b.types.get("void");
  b.exits.set(
    kind,
    prior ? b.relations.join([prior, actual], b.scope.module, span) : actual,
  );
  const payload = value && value.type.id !== "void" ? [value.ir] : [];
  const exit = runtime(span, "escape", "never", payload, { name: kind });
  return value?.type.id === "void" ? block([value.ir, exit], span) : exit;
}

type ScopeResult = { raw: IR; type: Ty; exits: Map<ExitKind, Ty> };
export function scopedResult(b: Body, { raw, type, exits }: ScopeResult): IR {
  if (!exits.size) return raw;
  const { span } = raw;
  const items: IR[] = [];
  const outcome = b.store(raw, items);
  const unpack = (t: Ty) =>
    t.id === "void"
      ? unit(span)
      : runtime(span, "escape_value", t.id, [outcome]);
  for (const [name, returned] of exits) {
    const test = runtime(span, "is_escape", "bool", [outcome], { name });
    const value =
      name === "return" ? { type: returned, ir: unpack(returned) } : undefined;
    items.push(
      select(span, "void", test, lexicalExit(b, name, span, value), unit(span)),
    );
  }
  return block([...items, unpack(type)], span);
}
