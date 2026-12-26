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
    const exit: IR = { kind, type: "never", span, value: value!.ir };
    if (!b.fn.result) b.inferredReturns.push({ value: value!, exit });
    return exit;
  }
  const payload = value && value.type.id !== "void" ? [value.ir] : [];
  const exit = runtime(span, "escape", "never", payload, { name: kind });
  if (value && !b.owner.fn.result) {
    b.inferredReturns.push({ value, exit });
  } else {
    b.exits.set(kind, value?.type ?? b.types.get("void"));
  }
  return value?.type.id === "void" ? block([value.ir, exit], span) : exit;
}

/** Inference sees all the returns together. Convert their payloads only
 * once we know the common representation. A lifted handler carries its own
 * return payload through the delimiter, separate from its normal result. */
export function finishReturns(b: Body, result: Ty) {
  const sites = b.inferredReturns;
  if (!sites.length) return;
  const target = b.enclosing
    ? b.relations.join(
        sites.map(({ value }) => value.type),
        b.scope.module,
        b.extent,
      )
    : result;
  if (b.enclosing) b.exits.set("return", target);
  for (const { exit, value } of sites) {
    if (value.type.id === target.id) continue;
    const payload = b.coerce(value, target, value.ir.span).ir;
    if (exit.kind === "return") exit.value = payload;
    if (exit.kind === "runtime") exit.args[0] = payload;
  }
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
