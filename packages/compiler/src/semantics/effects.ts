import { display, operationText } from "./type-text.js";
import type { Expr, Expression, Handler } from "../parser/ast.js";
import { CompileError, fail, type Span } from "../source.js";
import { Body } from "./body.js";
import type { Signature } from "./catalog.js";
import { implicitParam } from "./calls.js";
import type { IR } from "./codegen-view/index.js";
import { checkContinuation, checkContinuationForm } from "./continuations.js";
import {
  requestsFrom,
  CallReads,
  checkConflicts,
  type HandlerAccess,
  type Loan,
} from "./access.js";
import { Specializations } from "./specializations.js";
import { selectHandlers, type Selection } from "./handler-selection.js";
import { scopedResult } from "./exits.js";
import type { ExpiredRequests, HandlerWrites } from "./flow.js";
import { closure, lift, freeNames } from "./functions.js";
import { block, get, read, runtime, snapshot, type Value } from "./ir.js";
import { emitCall, operationInfo } from "./targets.js";
import {
  hasParam,
  parameterType,
  same,
  type Parameter,
  type Ty,
} from "./types.js";

export type Continuation = {
  mode: "resume" | "tail";
  modeSpan?: Span;
  handle: IR;
  argument: Ty;
  answer: Ty;
  resumed: ReadonlySet<Span>;
  nonReturning: WeakSet<Expr>;
};

type BoundOperation = Pick<HandlerAccess, "fn" | "loans" | "beforeResume"> & {
  callback: IR;
};
type Plan = Selection & { installed?: () => BoundOperation };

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
  const { plans, mask, bind } = planHandlers(b, e, { items, result });
  const { child, captures } = lift(b, {
    expr: e.body,
    span,
    params: [],
    result,
    mode: "scope",
  });
  child.enclosing = b;
  if (b.requestSites) child.requestSites = [];
  // A lexical scope runs inside the same clause. The lifted Wasm helper
  // has its own slots, including the captured continuation handle.
  if (b.continuation) {
    const binding = child.locals.get(b.continuation.mode);
    if (binding)
      child.continuation = { ...b.continuation, handle: binding.value.ir };
  }
  const expired: ExpiredRequests = new Map();
  for (const { untilResume } of b.locals.values())
    if (untilResume && !b.revision(untilResume)) expired.set(untilResume, []);
  const { writes } = b.flow.observe(() =>
    b.flow.prompt({ plans, mask, expired }, () => {
      child.finish(child.expr(e.body, result, discard));
    }),
  );
  const type = child.fn.result!;
  const work = closure(child.fn, b.types.get("$continuation"), captures, span);
  const callbacks = [work.ir];
  const names: string[] = [];
  const handlers: HandlerAccess[] = [];
  bind({ child, writes, callbacks, names, handlers, expired });
  b.loans.push({ body: child.loans, mask, handlers });
  if (child.requestSites)
    b.requestSites?.push({ body: child.requestSites, mask, handlers });
  // Requests within the scope have already updated the enclosing storage
  // state at the point of the call. Only the outward row remains to link.
  b.link(child.fn, span, { mask });
  const op = e.kind === "try" ? "prompt" : "with";
  const exits = child.exits;
  const raw = runtime(
    span,
    op,
    exits.size ? "$completion" : type.id,
    callbacks,
    {
      names,
      name: exits.size ? "delimited" : undefined,
    },
  );
  items.push(scopedResult(b, { raw, type, exits }));
  return { type, ir: block(items, span) };
}

type BindingContext = {
  child: Body;
  writes: ReadonlySet<Span>;
  callbacks: IR[];
  names: string[];
  handlers: HandlerAccess[];
  expired: ExpiredRequests;
};

function planHandlers(
  b: Body,
  e: Expression<"try" | "with">,
  { items, result }: { items: IR[]; result?: Ty },
) {
  const { mask, selections, trait } = selectHandlers(b, e);
  const receiver = e.kind === "with" ? b.expr(e.value, trait) : undefined;
  if (e.kind === "with" && receiver)
    b.relations.check(receiver.type, trait!, b.scope.module, e.value.span);
  const place =
    receiver &&
    b.store(
      runtime(receiver.ir.span, "cell", "$place", [snapshot(receiver)]),
      items,
    );

  // An indirect call may reveal a specialization after this scope has
  // returned. Keep the lexical bindings used by its callback.
  const generic = selections.some((s) => s.family);
  const owner = generic ? new Body(b.world, b.fn, b.scope) : b;
  if (generic) {
    owner.locals = new Map(b.locals);
    owner.flow = b.flow.fork();
    owner.callReads = b.callReads;
  }
  const install = (req: Signature) =>
    installOperation(owner, {
      req,
      receiver: receiver!.type,
      place: place!,
      span: e.span,
    });

  const plans: HandlerWrites[] = [];
  const selected = new Map<string, Plan>();
  let append: ((operation?: string) => void) | undefined;
  for (const choice of selections) {
    const { sig, handler, family, fixed } = choice;
    const trait = sig.trait!.id;
    if (!family) {
      const operation = operationInfo(b.world, sig).id;
      if (sig.decl.generics.length)
        b.world.operations.identify(operation, sig.decl);
      const prepared = handler ? undefined : install(sig);
      const writes =
        prepared?.writes ?? clauseWrites(owner, { h: handler!, sig, result });
      plans.push({ trait, operation, writes });
      selected.set(operation, {
        ...choice,
        installed: prepared && (() => prepared),
      });
      continue;
    }
    const covered = mask.get(trait);
    const writesFor = (signature: Signature) =>
      handler
        ? clauseWrites(owner, { h: handler, sig: signature, result })
        : installedWrites(owner, signature);
    // Dynamic calls can run any compatible specialization. A partially
    // annotated inner clause shadows only that subset of the outer family.
    const key = sig.decl.generics.map(({ name }) => fixed?.get(name)?.id);
    const operation =
      "$family:" + JSON.stringify([trait, sig.decl.span.start, ...key]);
    b.world.operations.identify(operation, sig.decl);
    plans.push({ trait, operation, writes: writesFor(sig) });
    b.world.operations.install(sig, ({ id, signature }) => {
      for (const [name, type] of fixed ?? [])
        if (!same(type, signature.env.get(name)!)) return;
      if (covered && covered !== "all") covered.ids.add(id);
      selected.set(id, {
        ...choice,
        sig: signature,
        installed: handler ? undefined : () => install(signature),
      });
      if (append) append(id);
      else plans.push({ trait, operation: id, writes: writesFor(signature) });
    });
  }

  function bind(context: BindingContext) {
    if (generic) owner.flow = b.flow.fork();
    const binding = bindHandlers(owner, context, selected);
    append = binding.append;
    if (generic) b.world.operations.observe(context.child.fn, append);
    append();
    if (e.kind === "with") return;
    // An indirect target may be the only caller. Once dispatch has settled,
    // check unused bodies symbolically and reject incomplete closed scopes.
    for (const { sig, family, handler, fixed } of selections) {
      if (!handler || !sig.decl.generics.length) continue;
      b.world.accessChecks.push(() => {
        if (family && !binding.expanded.has(handler))
          clause(b.world.probe(owner), {
            h: handler,
            sig,
            answer: context.child.fn.result!,
            loans: [],
            resumed: context.writes,
          });
        if (!fixed?.size || e.open) return;
        const missing = b.world.operations.missing(
          sig,
          context.child.fn,
          selected,
        );
        if (missing)
          fail(
            e.span,
            "Incomplete handler, missing specialization " +
              operationText(missing),
            "effect",
          );
      });
    }
  }
  return { plans, mask, bind };
}

function installedWrites(b: Body, sig: Signature) {
  return b.flow.affected(
    (trait) =>
      !!sig.row?.open ||
      !!sig.row?.types.some(
        (row) =>
          row.id === trait ||
          (hasParam(row) && row.origin === b.types.table.get(trait)?.origin),
      ),
  );
}

function bindHandlers(
  b: Body,
  { child, writes, callbacks, names, handlers, expired }: BindingContext,
  selected: Map<string, Plan>,
) {
  const emitted = new Set<string>();
  const expanded = new Set<Handler>();
  const specialized = new Specializations();

  function emit(plan: Plan, operation: string) {
    const { sig, family, handler } = plan;
    if (emitted.has(operation)) return;
    if (
      family &&
      !b.world.operations.rows!.requests(child.fn, sig.trait!.id, operation)
    )
      return;
    emitted.add(operation);
    if (handler) expanded.add(handler);
    const make = () =>
      handler
        ? clause(b, {
            h: handler,
            sig,
            answer: child.fn.result!,
            loans: child.loans,
            resumed: writes,
            expired,
          })
        : plan.installed!();
    const bound = family ? specialized.check(sig, make) : make();
    handlers.push({
      trait: sig.trait!.id,
      operation,
      fn: bound.fn,
      loans: bound.loans,
      beforeResume: bound.beforeResume,
    });
    callbacks.push(bound.callback);
    names.push(operation);
  }

  function append(id?: string) {
    if (!id) return selected.forEach(emit);
    const plan = selected.get(id);
    if (plan) emit(plan, id);
  }
  return { append, expanded };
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
      ((binding.declared ?? binding.value.type).kind === "union" ||
        !!binding.value.callable ||
        !!binding.value.input)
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

function installOperation(
  b: Body,
  {
    req,
    receiver,
    place,
    span,
  }: { req: Signature; receiver: Ty; place: IR; span: Span },
) {
  const methods = b.catalog.methods(receiver, req.decl.name, {
    selected: req.trait,
  })[1]!;
  const sig = methods
    .map((m) => b.catalog.resolvedImplementation(m, req))
    .find((m) => m !== undefined);
  if (!sig) fail(span, "Missing implementation for " + req.decl.name, "trait");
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
    fn,
    loans: child.loans,
    writes,
  };
}

type Clause = {
  h: Handler;
  sig: Signature;
  answer: Ty;
  loans: Loan[];
  resumed: ReadonlySet<Span>;
  expired?: ExpiredRequests;
  observed?: Set<Span>;
};
function clause(
  b: Body,
  { h, sig, answer, loans, resumed, expired, observed }: Clause,
): BoundOperation {
  const { span, mode } = h;
  const result = mode === "tail" ? sig.result! : answer;
  const argument = sig.result!.id === "void" ? "" : display(sig.result!);
  const params: Parameter[] = [
    {
      decl: implicitParam(mode, h.modeSpan ?? span),
      type: b.types.get("$continuation"),
      displayType: "fn(" + argument + ") -> " + display(result),
    },
    ...h.params.map((decl, i) => {
      const operation = sig.params[i + 1]!;
      return {
        decl: { ...decl, optional: operation.decl.optional },
        type: operation.type,
      };
    }),
  ];
  checkContinuationForm(h);
  const { child, captures, uses } = lift(b, {
    expr: h.body,
    params,
    result,
    span,
    mode: "handler",
  });
  child.flow = b.flow.fork();
  const calls = (child.callReads ??= new CallReads());
  if (mode === "resume") child.requestSites = [];
  for (const span of resumed) child.invalidate(span);
  const operation = operationInfo(b.world, sig).id;
  if (expired) child.flow.enterClause(expired, sig.trait!.id, operation);
  // Resuming completes the original operation call, so its arguments
  // immediately belong to the caller again. A single flow marker covers
  // all projections and follows the binding through nested lifted scopes.
  if (mode === "resume" && h.params.some((p) => p.mutable)) {
    const marker = h.modeSpan ?? h.span;
    for (const param of h.params) {
      const binding = child.locals.get(param.name);
      if (param.mutable && binding) binding.untilResume = marker;
    }
    resumed = new Set([...resumed, marker]);
  }
  const nonReturning = new WeakSet<Expr>();
  child.continuation = {
    mode,
    modeSpan: h.modeSpan,
    handle: get(span, captures.length, "$continuation"),
    argument: sig.result!,
    answer,
    resumed,
    nonReturning,
  };
  const { writes, value: pending } = child.flow.observe(() => {
    const value = child.expr(h.body, result, result.id === "void");
    const { hasResumed, pendingAtCall } = checkContinuation(h, (e) =>
      nonReturning.has(e),
    );
    checkConflicts(b, {
      loans,
      calls,
      uses: uses.filter((use) => !hasResumed(use.capture ?? use.span)),
      trait: sig.trait!.id,
      operation,
    });
    child.finish(value);
    return (
      child.requestSites &&
      requestsFrom(child.requestSites, pendingAtCall, b.world.rows)
    );
  });
  if (observed) for (const written of writes) observed.add(written);
  b.link(child.fn, span);
  return {
    callback: closure(child.fn, b.types.get("$continuation"), captures, span)
      .ir,
    fn: child.fn,
    loans: child.loans,
    beforeResume: pending,
  };
}

export function continueCall(
  b: Body,
  c: Continuation,
  e: Expression<"call">,
): Value {
  const { span, args } = e;
  if (c.modeSpan && e.callee.kind === "name")
    b.world.analysis.references.push({
      span: e.callee.nameSpan ?? e.callee.span,
      definition: c.modeSpan,
    });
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
