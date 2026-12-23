import type { Expr, Expression, Handler, Pattern } from "../parser/ast.js";
import { fail, type Span } from "../source.js";

/** Check lexical restrictions before ordinary value typing can obscure
 * an illegal escape. There are no paths to count until calls are typed. */
export function checkContinuationForm(handler: Handler): void {
  handler.params.forEach(checkBinding);
  new ContinuationFlow(handler.mode).visit(handler.body, unreachable, true);
}

/** Check reachable uses after resolving the clause's calls. A typed
 * never expression (e.g. a panic) has no normal successor. */
export function checkContinuation(
  handler: Handler,
  isNever?: (expr: Expr) => boolean,
) {
  handler.params.forEach(checkBinding);
  const flow = new ContinuationFlow(handler.mode, isNever);
  const fallthrough = flow.visit(handler.body, available, true);
  if (handler.mode === "tail" && fallthrough) {
    reject(
      handler.modeSpan ?? handler.trait.span,
      "A tail continuation must be called on every normal path through the handler",
    );
  }
  return {
    hasResumed: (span: Span) => flow.entries.get(span) === consumed,
    pendingAtCall: (span: Span) =>
      !!(
        (flow.calls.get(span) ?? flow.entries.get(span) ?? available) &
        available
      ),
  };
}

// The two bits record which paths reach a program point. A branch joins
// them by union. A tail transfer, return, or panic removes its path entirely.
type Paths = number;
const unreachable = 0;
const available = 1;
const consumed = 2;
type Branch = { yes: Paths; no: Paths };
type Loop = { breaks: Paths; continues: Paths };

class ContinuationFlow {
  /** Only a use reached exclusively after resume can see its caller's
   * storage again. A loop can reach a node in both states. */
  readonly entries = new WeakMap<Span, Paths>();
  readonly calls = new WeakMap<Span, Paths>();
  private loop?: Loop;
  private prompt?: { exits: Paths };

  constructor(
    private readonly mode: Handler["mode"],
    private readonly isNever?: (expr: Expr) => boolean,
    private readonly inClosure = false,
  ) {}

  visit(node: Expr, paths: Paths, final = false): Paths {
    if (this.mode === "resume")
      this.entries.set(node.span, (this.entries.get(node.span) ?? 0) | paths);
    if (this.prompt) this.prompt.exits |= paths;
    const result = this.expression(node, paths, final);
    return this.isNever?.(node) ? unreachable : result;
  }

  private expression(node: Expr, paths: Paths, final: boolean): Paths {
    switch (node.kind) {
      case "number":
      case "void":
      case "bool":
        return paths;
      case "name":
        if (continuationName(node.name)) {
          reject(
            node.span,
            "A continuation cannot escape its handler or be stored as a value",
          );
        }
        return paths;
      case "call":
        return this.call(node, paths, final);
      case "block":
      case "tuple":
      case "array":
        return node.items.reduce(
          (state, item, i) =>
            this.visit(
              item,
              state,
              final && node.kind === "block" && i === node.items.length - 1,
            ),
          paths,
        );
      case "record":
        return node.fields.reduce(
          (state, { value }) => this.visit(value, state),
          paths,
        );
      case "html": {
        const attrs = node.attrs.reduce(
          (state, { value }) => this.visit(value, state),
          paths,
        );
        return node.children.reduce(
          (state, value) => this.visit(value, state),
          attrs,
        );
      }
      case "string":
        return node.parts.reduce<Paths>(
          (state, part) =>
            typeof part === "string" ? state : this.visit(part, state),
          paths,
        );
      case "member":
        return this.visit(node.receiver, paths);
      case "index":
        return this.visit(node.index, this.visit(node.receiver, paths));
      case "range": {
        const start = node.start ? this.visit(node.start, paths) : paths;
        return node.end ? this.visit(node.end, start) : start;
      }
      case "is":
      case "unary":
        return this.visit(node.value, paths);
      case "let":
        checkPattern(node.pattern);
        return this.visit(node.value, paths);
      case "assign":
      case "binary": {
        if (node.op === "and" || node.op === "or") {
          const branch = this.condition(node, paths);
          return branch.yes | branch.no;
        }
        const left = this.visit(node.left, paths);
        const right = this.visit(node.right, left);
        return node.op === "??" ? left | right : right;
      }
      case "lambda":
        this.checkCaptures(node);
        return paths;
      case "if":
        return this.branches(node, paths, final);
      case "match": {
        const input = this.visit(node.value, paths);
        // Exhaustiveness is checked separately. Only one arm runs.
        return node.cases.reduce((joined, { pattern, body }) => {
          checkPattern(pattern);
          return joined | this.visit(body, input, final);
        }, unreachable);
      }
      case "return": {
        const exits = node.value ? this.visit(node.value, paths, true) : paths;
        this.checkExit(node.span, exits);
        return unreachable;
      }
      case "propagate": {
        const exits = this.visit(node.value, paths);
        this.checkExit(node.span, exits);
        return exits;
      }
      case "break":
      case "continue":
        if (!this.loop)
          reject(
            node.span,
            "Control cannot leave a continuation handler this way",
          );
        if (node.kind === "break") this.loop.breaks |= paths;
        else this.loop.continues |= paths;
        return unreachable;
      case "while":
        return this.iterate(node, paths);
      case "for":
        checkPattern(node.pattern);
        return this.iterate(node, this.visit(node.source, paths));
      case "with":
        return this.visit(node.body, this.visit(node.value, paths), final);
      case "try":
        return this.handled(node, paths, final);
    }
  }

  private checkCaptures(node: Expression<"lambda">): void {
    node.params.forEach(checkBinding);
    const closure = new ContinuationFlow(this.mode, this.isNever, true);
    for (const parameter of node.params) {
      if (parameter.default) closure.visit(parameter.default, unreachable);
    }
    closure.visit(node.body, unreachable);
  }

  private branches(
    node: Expression<"if">,
    paths: Paths,
    final: boolean,
  ): Paths {
    let remaining = paths;
    let joined = unreachable;
    for (const { condition, body } of node.branches) {
      if (!condition) return joined | this.visit(body, remaining, final);
      const { yes, no } = this.condition(condition, remaining);
      joined |= this.visit(body, yes, final);
      remaining = no;
    }
    return joined | remaining;
  }

  private handled(
    node: Expression<"try">,
    paths: Paths,
    final: boolean,
  ): Paths {
    // Each inner clause gets its own binding and flow analysis. If a clause
    // can abandon the inner computation, include intermediate states too.
    // A return or panic later in that body might never execute.
    if (!node.handlers.some((h) => h.mode === "resume"))
      return this.visit(node.body, paths, final);
    const outer = this.prompt;
    const current = (this.prompt = { exits: unreachable });
    const normal = this.visit(node.body, paths, final);
    if (outer) outer.exits |= current.exits;
    this.prompt = outer;
    return normal | current.exits;
  }

  private call(node: Expression<"call">, paths: Paths, final: boolean): Paths {
    const { callee, args } = node;
    const direct = callee.kind === "name" && continuationName(callee.name);
    const start = direct ? paths : this.visit(callee, paths);
    const after = args.reduce(
      (state, arg) => this.visit(arg.value, state),
      start,
    );
    // A call's operations start after evaluating even its last argument.
    if (this.mode === "resume")
      this.calls.set(node.span, (this.calls.get(node.span) ?? 0) | after);
    if (!direct)
      return callee.kind === "member" && callee.optional
        ? start | after
        : after;
    if (this.inClosure)
      reject(callee.span, "A closure cannot capture a continuation");
    if (callee.name !== this.mode)
      reject(
        callee.span,
        "This handler binds the " + this.mode + " continuation",
      );
    if (
      callee.args.length ||
      args.length > 1 ||
      args.some((arg) => arg.label || arg.mutable)
    ) {
      reject(
        node.span,
        "A continuation accepts only an ordinary positional result",
      );
    }
    if (this.mode === "tail") {
      if (!final)
        reject(
          node.span,
          "Calling tail must be the final action in its handler",
        );
      return unreachable;
    }
    if (after & consumed)
      reject(
        node.span,
        "A resume continuation cannot be invoked twice on the same path",
      );
    return after ? consumed : unreachable;
  }

  private checkExit(span: Span, paths: Paths): void {
    if (paths && this.mode === "tail")
      reject(span, "Cannot return without calling the tail continuation");
  }

  private condition(test: Expr, paths: Paths): Branch {
    if (test.kind === "bool")
      return test.value
        ? { yes: paths, no: unreachable }
        : { yes: unreachable, no: paths };
    if (test.kind === "unary" && test.op === "not") {
      const { yes, no } = this.condition(test.value, paths);
      return { yes: no, no: yes };
    }
    if (test.kind === "binary" && test.op === "and") {
      const left = this.condition(test.left, paths);
      const right = this.condition(test.right, left.yes);
      return { yes: right.yes, no: left.no | right.no };
    }
    if (test.kind === "binary" && test.op === "or") {
      const left = this.condition(test.left, paths);
      const right = this.condition(test.right, left.no);
      return { yes: left.yes | right.yes, no: right.no };
    }
    const result = this.visit(test, paths);
    return { yes: result, no: result };
  }

  private iterate(node: Expression<"for" | "while">, paths: Paths): Paths {
    const outer = this.loop;
    const loop = (this.loop = { breaks: unreachable, continues: unreachable });
    let exits = unreachable;
    let seen = unreachable;
    // Revisit a loop head only for newly reachable states. Even nested
    // loops converge, as each entry bit can be added only once per loop.
    do {
      seen |= paths;
      const { yes, no } =
        node.kind === "while"
          ? this.condition(node.condition, paths)
          : { yes: paths, no: paths };
      exits |= no;
      const fallthrough = this.visit(node.body, yes);
      paths = (fallthrough | loop.continues) & ~seen;
    } while (paths);
    this.loop = outer;
    return exits | loop.breaks;
  }
}

const continuationName = (name: string): boolean =>
  name === "tail" || name === "resume";

function checkBinding({ name, span }: { name: string; span: Span }): void {
  if (continuationName(name))
    reject(span, "Cannot shadow a continuation inside its handler");
}

function checkPattern(pattern: Pattern): void {
  switch (pattern.kind) {
    case "else":
      return;
    case "bind":
      return checkBinding(pattern);
    case "tuple":
      return pattern.items.forEach(checkPattern);
    case "variant":
      if (pattern.as) checkBinding({ name: pattern.as, span: pattern.span });
      pattern.fields.forEach((f) => checkPattern(f.value));
      return;
    case "record":
      pattern.fields.forEach((f) => checkPattern(f.value));
  }
}

function reject(span: Span, message: string): never {
  fail(span, message, "effect");
}
