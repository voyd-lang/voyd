import type { Expr, Expression, Handler } from "../parser/ast.js";
import { CompileError, fail, type Span } from "../source.js";
import { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import { implicitParam } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import { checkContinuation } from "./continuations.js";
import { checkConflicts, forwardLoans, type Loan } from "./access.js";
import type { Mask } from "./requirements.js";
import { scopedResult } from "./exits.js";
import type { HandlerWrites } from "./flow.js";
import { closure, lift, freeNames } from "./functions.js";
import { block, get, read, runtime, snapshot, type Value } from "./ir.js";
import { emitCall, operationInfo } from "./targets.js";
import { parameterType, same, type Parameter, type Ty } from "./types.js";

export type Continuation = {
  mode: "resume" | "tail";
  handle: IR;
  argument: Ty;
  answer: Ty;
  resumed: ReadonlySet<Span>;
};

type Plan = HandlerWrites & {
  sig: Signature;
  handler?: Handler;
  callback?: IR;
};

export function handle(
  b: Body,
  e: Expression<"try" | "with">,
  expected?: Ty,
  discard = false,
): Value {
  const { span } = e;
  const items: IR[] = [];
  const result = discard ? undefined : expected;
  // A with receiver is evaluated in the enclosing scope, before both the
  // capture of the body and installation of the new operations.
  const { plans, mask } = planHandlers(b, e, { items, result });
  const { child, captures } = lift(b, {
    expr: e.body,
    span,
    params: [],
    result,
    mode: "scope",
  });
  child.enclosing = b;
  const { writes } = b.flow.observe(() =>
    b.flow.prompt(plans, () => {
      child.finish(child.expr(e.body, result, discard));
    }),
  );
  const type = child.fn.result!;
  const work = closure(child.fn, b.types.get("$continuation"), captures, span);
  const callbacks = plans.map(
    ({ handler, sig, callback }) =>
      callback ??
      clause(b, {
        h: handler!,
        sig,
        answer: type,
        loans: child.loans,
        resumed: writes,
      }),
  );
  forwardLoans(b, child.loans, mask);
  // Requests within the scope have already updated the enclosing storage
  // state at the point of the call. Only the outward row remains to link.
  b.link(child.fn, span, mask);
  const op = e.kind === "try" ? "prompt" : "with";
  const exits = child.exits;
  const raw = runtime(
    span,
    op,
    exits.size ? "$completion" : type.id,
    [work.ir, ...callbacks],
    {
      names: plans.map((plan) => plan.operation),
      name: exits.size ? "delimited" : undefined,
    },
  );
  items.push(scopedResult(b, { raw, type, exits }));
  return { type, ir: block(items, span) };
}

function planHandlers(
  b: Body,
  e: Expression<"try" | "with">,
  { items, result }: { items: IR[]; result?: Ty },
) {
  const plans: Plan[] = [];
  const handled = new Map<Ty, Set<string>>();
  const register = (
    sig: Signature,
    at: Span,
    info: Pick<Plan, "handler" | "callback" | "writes">,
  ) => {
    const operation = operationInfo(b.world, sig).id;
    const trait = sig.trait!;
    const ids = handled.get(trait) ?? new Set<string>();
    if (ids.has(operation))
      fail(at, "Duplicate handler for " + sig.decl.name, "effect");
    ids.add(operation);
    handled.set(trait, ids);
    plans.push({ sig, trait: trait.id, operation, ...info });
  };
  if (e.kind === "with") {
    const trait = b.types.resolve(e.trait, b.scope);
    if (trait.kind !== "trait")
      fail(e.trait.span, "with requires a trait capability", "effect");
    const receiver = b.expr(e.value, trait);
    b.relations.check(receiver.type, trait, b.scope.module, e.value.span);
    const place = b.store(
      runtime(e.value.span, "cell", "$place", [snapshot(receiver)]),
      items,
    );
    for (const req of operations(b, trait)) {
      register(
        req,
        e.span,
        installOperation(b, {
          req,
          receiver: receiver.type,
          place,
          span: e.span,
        }),
      );
    }
    if (!handled.has(trait)) handled.set(trait, new Set());
  } else {
    for (const h of e.handlers) {
      const sig = selectOperation(b, h);
      const writes = clauseWrites(b, { h, sig, result });
      register(sig, h.span, { handler: h, writes });
    }
  }
  const mask: Mask = new Map();
  for (const [trait, ids] of handled) {
    const missing = operations(b, trait).find(
      (req) => !ids.has(operationInfo(b.world, req).id),
    );
    mask.set(trait.id, missing ? ids : "all");
    if (missing && e.kind === "try" && !e.open)
      fail(
        e.span,
        "Incomplete handler, missing operation " + missing.decl.name,
        "effect",
      );
  }
  return { plans, mask };
}

/** A handler may run repeatedly. Find the captured union slots it can replace
 * before checking reads after a request. Use real overload and loan selection
 * for mutable receivers. Nested previews use the conservative capture set. */
function clauseWrites(
  b: Body,
  { h, sig, result }: { h: Handler; sig: Signature; result?: Ty },
) {
  const possible = b.flow.affected();
  const free = freeNames(
    h.body,
    new Set([h.mode, ...h.params.map((p) => p.name)]),
  );
  for (const name of free.keys()) {
    const binding = b.locals.get(name);
    if (
      binding?.value.place &&
      (binding.declared ?? binding.value.type).kind === "union"
    )
      possible.add(binding.span);
  }
  if (!possible.size || b.flow.preview) return possible;
  const probe = b.world.probe(b);
  probe.flow.preview = true;
  try {
    const observed = new Set<Span>();
    clause(probe, {
      h,
      sig,
      answer: result ?? sig.result!,
      loans: [],
      resumed: new Set(),
      observed,
    });
    return new Set([...observed].filter((span) => possible.has(span)));
  } catch (error) {
    // In particular an inferred resume answer can depend on the body. The
    // authoritative check below has its real type and reports any error.
    if (!(error instanceof CompileError)) throw error;
    return possible;
  }
}

function operations(b: Body, trait: Ty): Signature[] {
  return b.catalog
    .requirements(trait)
    .filter((c) => c.decl.params[0]?.name === "self")
    .map((c) => b.catalog.signature(c));
}

function installOperation(
  b: Body,
  {
    req,
    receiver,
    place,
    span,
  }: { req: Signature; receiver: Ty; place: IR; span: Span },
) {
  const methods = b.catalog.methods(receiver, req.decl.name, req.trait)[1]!;
  const method = methods.find((m) => b.catalog.matchesRequirement(m, req));
  if (!method)
    fail(span, "Missing implementation for " + req.decl.name, "trait");
  const sig = b.catalog.signature(method);
  const params = req.params
    .slice(1)
    .map((p) => (p.decl.mutable ? "$place" : parameterType(p, b.types).id));
  const fn = b.world.create(span, ["$place", ...params], req.result);
  const child = new Body(b.world, fn, b.scope);
  const base = get(span, 0, "$place");
  const args = [
    sig.params[0]!.decl.mutable ? base : read(base, receiver),
    ...params.map((t, i) => get(span, i + 1, t)),
  ];
  child.finish(emitCall(child, sig, args, span));
  b.link(fn, span);
  const writes = b.flow.affected((trait, id) => b.requests(fn, trait, id));
  return {
    callback: closure(fn, b.types.get("$continuation"), [place], span).ir,
    writes,
  };
}

function selectOperation(b: Body, h: Handler): Signature {
  const trait = b.types.resolve(h.trait, b.scope);
  const options = operations(b, trait).filter((s) => s.decl.name === h.name);
  if (options.length > 1 && h.params.some((p) => !p.type))
    fail(
      h.span,
      "Overloaded handler arguments need explicit type annotations",
      "effect",
    );
  const matches = options.filter(
    (s) =>
      s.params.length === h.params.length + 1 &&
      h.params.every(
        (p, i) =>
          !p.type ||
          same(b.types.resolve(p.type, b.scope), s.params[i + 1]!.type),
      ),
  );
  if (matches.length !== 1)
    fail(
      h.span,
      "Expected a unique operation signature for " + h.name,
      "effect",
    );
  const sig = matches[0]!;
  if ((h.mode === "resume") !== sig.decl.resume)
    fail(
      h.span,
      "Handler continuation must be " + (sig.decl.resume ? "resume" : "tail"),
      "effect",
    );
  return sig;
}

type Clause = {
  h: Handler;
  sig: Signature;
  answer: Ty;
  loans: Loan[];
  resumed: ReadonlySet<Span>;
  observed?: Set<Span>;
};
function clause(
  b: Body,
  { h, sig, answer, loans, resumed, observed }: Clause,
): IR {
  const { span, mode } = h;
  const result = mode === "tail" ? sig.result! : answer;
  const params: Parameter[] = [
    {
      decl: implicitParam(mode, h.modeSpan ?? span),
      type: b.types.get("$continuation"),
    },
    ...h.params.map((decl, i) => ({ decl, type: sig.params[i + 1]!.type })),
  ];
  const never = (e: Expr) =>
    e.kind === "call" &&
    e.callee.kind === "name" &&
    b.scope.module
      .lookup(e.callee.name)
      .some(
        (r) =>
          r.decl.kind === "fn" &&
          r.decl.result?.kind === "name" &&
          r.decl.result.name === "never",
      );
  checkContinuation(h, never);
  const { child, captures, uses } = lift(b, {
    expr: h.body,
    params,
    result,
    span,
    mode: "handler",
  });
  checkConflicts(b, {
    loans,
    uses,
    trait: sig.trait!.id,
    operation: operationInfo(b.world, sig).id,
  });
  child.flow = b.flow.fork();
  for (const span of resumed) child.invalidate(span);
  child.continuation = {
    mode,
    handle: get(span, captures.length, "$continuation"),
    argument: sig.result!,
    answer,
    resumed,
  };
  const { writes } = child.flow.observe(() =>
    child.finish(child.expr(h.body, result, result.id === "void")),
  );
  if (observed) for (const written of writes) observed.add(written);
  b.link(child.fn, span);
  return closure(child.fn, b.types.get("$continuation"), captures, span).ir;
}

export function continueCall(
  b: Body,
  c: Continuation,
  e: Expression<"call">,
): Value {
  const { span, args } = e;
  if (args.length !== (c.argument.id === "void" ? 0 : 1))
    fail(span, "Wrong argument count for " + c.mode, "effect");
  const v = args.length
    ? b.coerce(b.expr(args[0]!.value, c.argument), c.argument, span)
    : undefined;
  if (c.mode === "tail")
    return v ?? b.void({ kind: "literal", type: "void", span, value: null });
  for (const declaration of c.resumed) b.invalidate(declaration);
  return {
    type: c.answer,
    ir: runtime(span, "resume", c.answer.id, [c.handle, ...(v ? [v.ir] : [])]),
  };
}
