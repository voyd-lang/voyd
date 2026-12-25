import type { Span } from "../source.js";
import { fail } from "../source.js";
import { Body } from "./body.js";
import type { Checked, World } from "./check.js";
import type { IR } from "./codegen-view/index.js";
import { runtime, type Value } from "./ir.js";
import { keyOperations } from "./keys.js";
import type { SymbolRef } from "./modules.js";

/** Check every initializer, including unused declarations. Evaluation is a
 * regular Wasm function, memoized by the host once per instance on first use.
 * A cache of compiler artifacts must never contain initialized runtime values. */
export function checkConstants(world: World): void {
  for (const ref of declarations(world)) {
    const fn = initializer(world, ref);
    if (ref.decl.kind === "const" && !ref.decl.type)
      world.definitions.inferred(ref.decl, fn.result!);
  }
}

/** Dynamic dispatch targets become available after function checking. */
export function checkConstantDependencies(world: World): void {
  const roots = new Map<string, SymbolRef>();
  for (const ref of declarations(world)) {
    const fn = initializer(world, ref);
    roots.set(fn.view.id, ref);
  }
  if (roots.size) checkDependencies(world, roots);
}

function* declarations(world: World): Iterable<SymbolRef> {
  for (const module of world.program.modules) {
    for (const decl of module.ast.declarations) {
      if (decl.kind !== "const") continue;
      yield module.symbols.get(decl.name)![0]!;
    }
  }
}

export function constant(b: Body, ref: SymbolRef, span: Span): Value {
  const fn = initializer(b.world, ref);
  const type = fn.result!;
  return {
    type,
    ir: runtime(span, "constant", type.id, [], { name: fn.view.id }),
  };
}

function initializer(world: World, ref: SymbolRef): Checked {
  const { module, decl } = ref;
  if (decl.kind !== "const")
    fail(decl.span, "Expected a module constant", "resolve");
  const key = "constant:" + ref.id;
  const previous = world.cache.get(key);
  if (previous) {
    // Inferred constants cannot depend on their own unfinished inference.
    // Annotated references are resolved here and checked for cycles below.
    if (!previous.result) cycle(ref);
    return previous;
  }
  const scope = { module, env: new Map() };
  const type = decl.type && world.types.resolve(decl.type, scope);
  const fn = world.create(decl.span, [], type);
  world.cache.set(key, fn);
  const body = new Body(world, fn, scope);
  const value = body.expr(decl.value, type);
  if (type?.id === "void") body.coerce(value, type, decl.value.span);
  body.finish(value);
  if (fn.needs.size) {
    fail(
      decl.span,
      `Initializer for '${decl.name}' requires an unhandled effect: ${[...fn.needs.keys()].join(", ")}`,
      "effect",
    );
  }
  return fn;
}

/** A constant read is an initialization dependency. Ordinary recursion is
 * permitted, so a function that occurs on both sides of a constant read
 * needs to be considered independently for the nested initializer. */
function checkDependencies(world: World, roots: Map<string, SymbolRef>) {
  const bodies = new Map(
    world.functions.map(({ view }) => [view.id, view.body]),
  );
  const completed = new Map<string, Flow>();
  const active = new Set<string>();
  function check(id: string): Flow {
    const result = completed.get(id);
    if (result) return result;
    if (active.has(id)) cycle(roots.get(id)!);
    active.add(id);
    const value = new Dependencies(world, bodies, check).call(id, []);
    active.delete(id);
    completed.set(id, value);
    return value;
  }
  roots.forEach((_, id) => check(id));
}

/** Carry possible call targets through lowered temporary slots, captures and
 * projections. A lambda may close over a constant without reading it until a
 * later invocation. Both arms of every branch contribute dependencies. */
type Flow = {
  type: string;
  target?: string;
  captures?: Flow[];
  fields?: Map<string, Flow>;
}[];
type Handlers = {
  prompt: boolean;
  callbacks: Map<string, Flow>;
  outer?: Handlers;
};
type Site = Extract<IR, { kind: "runtime" }>;

class Dependencies {
  readonly #active = new Set<string>();
  readonly #scalar = new Map<string, Flow>();

  constructor(
    readonly world: World,
    readonly bodies: Map<string, IR>,
    readonly read: (id: string) => Flow,
  ) {}

  call(id: string, args: Flow[], handlers?: Handlers): Flow {
    // Reuse context-free calls across a diamond of ordinary functions.
    const scalar = !handlers && args.every((a) => a.length === 0);
    const cached = scalar && this.#scalar.get(id);
    if (cached) return cached;
    const key =
      id +
      args
        .map(
          (arg) =>
            "/" +
            [...new Set(arg.map((head) => head.target ?? head.type))].join(","),
        )
        .join("");
    if (this.#active.has(key)) return [];
    this.#active.add(key);
    const slots = [...args];
    const results: Flow = [];
    const visit = (node: IR): Flow => {
      switch (node.kind) {
        case "literal":
        case "break":
        case "continue":
          return [];
        case "get":
          return slots[node.slot] ?? [];
        case "set":
          slots[node.slot] = visit(node.value);
          return [];
        case "block": {
          let out: Flow = [];
          for (const item of node.items) out = visit(item);
          return out;
        }
        case "return":
          results.push(...visit(node.value));
          return [];
        case "if":
          visit(node.condition);
          return [...new Set([...visit(node.yes), ...visit(node.no)])];
        case "while":
          visit(node.condition);
          visit(node.body);
          return [];
        case "binary":
          visit(node.left);
          visit(node.right);
          return [];
        case "unary":
          visit(node.value);
          return [];
        case "call":
          return this.call(node.target, node.args.map(visit), handlers);
        case "runtime":
          return this.#site(node, node.args.map(visit), handlers);
      }
    };
    results.push(...visit(this.bodies.get(id)!));
    this.#active.delete(key);
    const out = [...new Set(results)];
    if (scalar) this.#scalar.set(id, out);
    return out;
  }

  #invoke(targets: Flow, args: Flow[], handlers?: Handlers): Flow {
    return targets.flatMap(({ target, captures }) =>
      target ? this.call(target, [...captures!, ...args], handlers) : [],
    );
  }

  #site({ op, type, data }: Site, args: Flow[], handlers?: Handlers): Flow {
    const first = args[0] ?? [];
    switch (op) {
      case "constant":
        return this.read(data!.name!);
      case "record":
        return [
          {
            type,
            fields: new Map(data!.names!.map((key, i) => [key, args[i]!])),
          },
        ];
      case "closure":
        return [{ type, target: data!.name!, captures: args }];
      case "invoke":
        return this.#invoke(first, args.slice(1), handlers);
      case "field":
      case "lens":
        return first.flatMap((item) => item.fields?.get(data!.name!) ?? []);
      case "trait":
        return first.length ? first : [{ type: data!.types![0]! }];
      case "copy":
      case "read":
        return first;
      case "cell":
        return [...first];
      case "write":
        for (const item of args[1]!)
          if (!first.includes(item)) first.push(item);
        return [];
      case "ref_update":
      case "ref_try_update":
        return this.#invoke(args[1]!, [[]], handlers);
      case "array_update":
      case "dict_update":
        this.#invoke(args[2]!, [[]], handlers);
        break;
      case "dict_update_or_insert": {
        const initial = this.#invoke(args[2]!, [], handlers);
        this.#invoke(args[3]!, [initial], handlers);
        break;
      }
      case "dispatch": {
        const targets = data!.targets!;
        const known = first
          .map((head) => targets[head.type])
          .filter((id): id is string => !!id);
        return [
          ...new Set(known.length ? known : Object.values(targets)),
        ].flatMap((id) => this.call(id, args, handlers));
      }
      case "with":
      case "prompt": {
        const callbacks = new Map(
          data!.names!.map((key, i) => [key, args[i + 1]!]),
        );
        return this.#invoke(first, [], {
          prompt: op === "prompt",
          callbacks,
          outer: handlers,
        });
      }
      case "perform": {
        for (let h = handlers; h; h = h.outer) {
          const callback = h.callbacks.get(data!.operation!.id);
          if (callback)
            return h.prompt
              ? this.#invoke(callback, [[], ...args], h.outer)
              : this.#invoke(callback, args, handlers);
        }
        return [];
      }
    }
    const subject = data?.types?.[0];
    if (subject && this.world.metadata.size) {
      for (const target of implicitCalls(this.world, op, subject))
        this.call(target, [], handlers);
    }
    return [];
  }
}

/** Some primitives call user code through type metadata, including on
 * fields of a record with derived equality or a nested wire representation. */
function implicitCalls(world: World, op: string, subject: string): string[] {
  const key = keyOperations.has(op);
  const codec = encoders.has(op)
    ? "write"
    : decoders.has(op)
      ? "read"
      : undefined;
  if (!key && !codec && op !== "equal" && op !== "hash_value") return [];
  const seen = new Set<string>();
  const targets: string[] = [];
  function visit(id: string) {
    if (seen.has(id)) return;
    seen.add(id);
    const info = world.metadata.get(id);
    if (codec && info?.custom) {
      targets.push(info.custom[codec]);
      visit(info.custom.representation);
      return;
    }
    if (!codec) {
      if ((key || op === "hash_value") && info?.hash) targets.push(info.hash);
      if (op === "hash_value" && (info?.hash || info?.equality)) return;
      if (info?.equality) {
        targets.push(info.equality);
        return;
      }
    }
    const t = world.types.table.get(id);
    if (!t) return;
    if (t.kind === "tuple" || (t.kind === "builtin" && t.origin?.id !== "Ref"))
      t.args.forEach((arg) => visit(arg.id));
    if (t.kind === "union") t.variants.forEach((variant) => visit(variant.id));
    if (t.kind === "object" || t.kind === "record")
      t.fields.forEach((field) => visit(field.type.id));
  }
  visit(subject);
  return targets;
}

const encoders = new Set(["encode", "encode_data", "encode_json_data"]);
const decoders = new Set(["decode", "decode_data", "decode_json_data"]);

const cycle = (ref: SymbolRef): never =>
  fail(
    ref.decl.span,
    "Cyclic module initialization involving '" + ref.id + "'",
    "resolve",
  );
