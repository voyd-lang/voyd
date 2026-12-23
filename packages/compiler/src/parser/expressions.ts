import type { Arg, Expr, Expression, Handler, Param, TypeNode } from "./ast.js";
import type { Cursor, Token } from "./lexer.js";
import { html, stringLiteral } from "./literals.js";
import { pattern } from "./patterns.js";
import {
  annotation,
  handlerParameter,
  namedType,
  parameters,
  parseResult,
  parseRow,
  parseType,
  path,
} from "./types.js";

const levels = [
  ["=", "+=", "-=", "*=", "/=", "%="],
  ["??"],
  ["or"],
  ["and"],
  ["==", "!="],
  ["<", "<=", ">", ">=", "is"],
  ["..", "..<", "..="],
  ["+", "-"],
  ["*", "/", "%"],
];
const precedence = new Map(
  levels.flatMap((ops, level) => ops.map((op) => [op, level] as const)),
);
const rangeOps = new Set(["..", "..<", "..="]);
type Layout = { indent: number; labels: boolean };

/**
 * Parse one expression. Physical lines delimit expressions unless the left
 * side ends with an operator or a grammar production asks for a child block.
 * Keep the original indentation across precedence levels. In "a + b * c",
 * wrapping after both operators must let b and c align.
 */
export const expression = (
  p: Cursor,
  minimum = 0,
  layout: Layout = { indent: p.token.indent, labels: true },
): Expr => p.nested(() => infix(p, minimum, layout));

// A following block belongs to match or with, not to a trailing callback.
const beforeBlock = (p: Cursor) =>
  expression(p, 0, { indent: p.token.indent, labels: false });

const infix = (p: Cursor, minimum: number, layout: Layout): Expr => {
  const start = p.token;
  let left = postfix(p, primary(p, layout), layout);
  while (!p.newline && !p.eof && p.token.kind !== "quoted") {
    const op = p.token.value;
    const level = precedence.get(op);
    if (level === undefined || level < minimum) break;
    const operator = p.advance();
    if (rangeOps.has(op)) {
      left = range(p, operator, { layout, start: left });
      continue;
    }
    p.continuation(operator, layout.indent);
    if (op === "is") {
      const type = parseType(p);
      left = { kind: "is", value: left, type, span: p.from(start) };
      continue;
    }
    const right =
      level === 0 && p.newline
        ? block(p, start)
        : expression(p, level + (level <= 1 ? 0 : 1), layout);
    left = {
      kind: level === 0 ? "assign" : "binary",
      op,
      left,
      right,
      span: p.from(start),
    };
  }
  return left;
};

export const block = (p: Cursor, header: Token): Expression<"block"> => {
  const start = p.token;
  const items = p.indented(header, () => expression(p));
  return { kind: "block", items, span: p.from(start) };
};

export const lineOrBlock = (p: Cursor, header: Token): Expr =>
  p.newline ? block(p, header) : expression(p);

const primary = (p: Cursor, layout: Layout): Expr => {
  const start = p.token;
  if (start.kind === "number")
    return { kind: "number", raw: p.advance().value, span: start.span };
  if (p.at('"')) return stringLiteral(p, () => expression(p));
  if (p.at("<")) return html(p, () => expression(p));
  if (p.eat("true") || p.eat("false"))
    return { kind: "bool", value: start.value === "true", span: start.span };
  if (p.eat("void")) return { kind: "void", span: start.span };
  if (p.eat("break")) return { kind: "break", span: start.span };
  if (p.eat("continue")) return { kind: "continue", span: start.span };
  if (p.eat("return")) {
    const value =
      p.eof || p.newline || p.at("else") || p.at(")") || p.at("}") || p.at(",")
        ? undefined
        : expression(p);
    return { kind: "return", value, span: p.from(start) };
  }
  if (p.head("let") || p.head("var")) {
    const binding = pattern(p, "bind");
    const type = annotation(p);
    p.expectInline("=");
    const value = lineOrBlock(p, start);
    return {
      kind: "let",
      mutable: start.value === "var",
      pattern: binding,
      type,
      value,
      span: p.from(start),
    };
  }
  if (p.eat("if")) return conditional(p, start);
  if (p.at("else"))
    p.error("Align 'else' with the corresponding 'if' or other clauses");
  if (p.head("match")) {
    if (p.at("(") && p.offset === p.token.span.start)
      p.error("Write 'match value' without call parentheses");
    const value = beforeBlock(p);
    return matchCases(p, start, value);
  }
  if (p.head("for")) {
    const binding = pattern(p, "bind");
    p.expectInline("in");
    p.sameLine();
    const source = expression(p);
    const body = clause(p, start);
    return { kind: "for", pattern: binding, source, body, span: p.from(start) };
  }
  if (p.head("while")) {
    const condition = expression(p);
    const body = clause(p, start);
    return { kind: "while", condition, body, span: p.from(start) };
  }
  if (p.eat("try")) return handled(p, start);
  if (p.head("with")) {
    const trait = parseType(p);
    p.continuation(p.expectInline("="));
    const value = beforeBlock(p);
    const body = block(p, start);
    return { kind: "with", trait, value, body, span: p.from(start) };
  }
  if (p.at("(")) return grouped(p);
  if (p.at("[")) {
    const items = p.list("[", "]", () => expression(p));
    return { kind: "array", items, span: p.from(start) };
  }
  if (p.at("{")) return record(p);
  if (p.eat("-") || p.eat("+") || p.eat("not")) {
    p.continuation(start, layout.indent);
    const value = expression(p, levels.length, layout);
    return { kind: "unary", op: start.value, value, span: p.from(start) };
  }
  if (start.kind !== "quoted" && rangeOps.has(start.value))
    return range(p, p.advance(), { layout });
  if (start.kind !== "word" && start.kind !== "quoted")
    p.error(`Expected an expression, found ${p.describe()}`);
  const name = path(p, "value");
  if (p.follows("{")) return record(p, namedType(p, name));
  return { kind: "name", ...name };
};

const range = (
  p: Cursor,
  operator: Token,
  { layout, start }: { layout: Layout; start?: Expr },
): Expr => {
  const omitted =
    p.at("]") ||
    p.at(")") ||
    p.at(",") ||
    p.at(":") ||
    p.eof ||
    (p.newline && p.token.indent <= layout.indent);
  if (!omitted) p.continuation(operator, layout.indent);
  const end = omitted
    ? undefined
    : expression(p, precedence.get("..")! + 1, layout);
  return {
    kind: "range",
    start,
    end,
    inclusive: operator.value === "..=",
    span: p.from(start ?? operator),
  };
};

const record = (p: Cursor, type?: TypeNode): Expr => {
  const start = type ?? p.token;
  const fields = p.list("{", "}", () => {
    const key = p.token;
    if (p.eat("...")) {
      const value = expression(p);
      return { value, span: p.from(key) };
    }
    const { name, span } = p.name();
    const value: Expr = p.eat(":")
      ? expression(p)
      : {
          kind: "name",
          name,
          args: [],
          span,
          nameSpan: span,
          pathSpans: [span],
        };
    return { name, value, span: p.from(key) };
  });
  return { kind: "record", type, fields, span: p.from(start) };
};

const grouped = (p: Cursor): Expr => {
  const start = p.token;
  const signature = p.attempt(() => {
    const params = parameters(p, { kind: "lambda" });
    const row = parseRow(p);
    const result = parseResult(p);
    if (!p.follows("=>")) return undefined;
    p.advance();
    return { params, row, result };
  });
  if (signature) {
    const body = lineOrBlock(p, start);
    return { kind: "lambda", ...signature, body, span: p.from(start) };
  }
  const items = p.list("(", ")", () => expression(p));
  if (items.length === 0) p.error("Expected an expression or a lambda", start);
  return items.length === 1
    ? items[0]
    : { kind: "tuple", items, span: p.from(start) };
};

const postfix = (p: Cursor, value: Expr, layout: Layout): Expr => {
  let left = value;
  while (!p.newline && !p.eof) {
    if (p.at("(")) {
      left = call(p, left, layout.labels);
      continue;
    }
    if (p.at(".") || p.at("?.")) {
      const dot = p.advance();
      p.continuation(dot, layout.indent);
      if (dot.value === "." && p.eat("match")) {
        left = matchCases(p, dot, left, true);
        continue;
      }
      left = member(p, left, dot);
      continue;
    }
    if (p.at("[")) {
      const open = p.advance();
      if (p.eof) p.error("Unclosed '['. Expected an index and ']'", open);
      const index = expression(p);
      if (p.eof) p.error("Unclosed '['. Expected ']'", open, "]");
      p.expect("]");
      left = { kind: "index", receiver: left, index, span: p.from(left) };
      continue;
    }
    if (p.eat("?")) {
      left = { kind: "propagate", value: left, span: p.from(left) };
      continue;
    }
    break;
  }
  return left;
};

const member = (p: Cursor, receiver: Expr, dot: Token): Expr => {
  const optional = dot.value === "?.";
  if (p.at("(") && !optional) {
    const callee = grouped(p);
    if (callee.kind !== "lambda")
      p.error("Expected a lambda after '.'", callee);
    const arg = { value: receiver, mutable: false, span: receiver.span };
    return { kind: "call", callee, args: [arg], span: p.from(receiver) };
  }
  if (p.token.kind === "number") {
    const { value: name, span: nameSpan } = p.advance();
    return {
      kind: "member",
      receiver,
      name,
      nameSpan,
      pathSpans: [nameSpan],
      args: [],
      optional,
      span: p.from(receiver),
    };
  }
  const qualified = path(p, "value");
  const { name, trait } = qualifier(qualified);
  return {
    kind: "member",
    receiver,
    name,
    nameSpan: qualified.nameSpan,
    ownerSpan: qualified.ownerSpan,
    pathSpans: qualified.pathSpans,
    args: qualified.args,
    optional,
    trait,
    span: p.from(receiver),
  };
};

const qualifier = ({
  name,
  ownerArgs,
  ownerSpan,
  pathSpans,
  span,
}: ReturnType<typeof path>): { name: string; trait?: TypeNode } => {
  const i = name.lastIndexOf("::");
  if (i < 0) return { name };
  return {
    name: name.slice(i + 2),
    trait: {
      kind: "name",
      name: name.slice(0, i),
      nameSpan: pathSpans.at(-2),
      pathSpans: pathSpans.slice(0, -1),
      args: ownerArgs ?? [],
      span: ownerSpan ?? span,
    },
  };
};

const call = (p: Cursor, callee: Expr, labels: boolean): Expr => {
  const open = p.token;
  const args = p.list("(", ")", () => argument(p));
  if (p.follows("do")) {
    args.push(callback(p));
  } else if (
    labels &&
    p.newline &&
    p.token.indent === open.indent + 2 &&
    p.token.kind === "word"
  ) {
    args.push(...p.indented(open, () => callback(p, true)));
  }
  return { kind: "call", callee, args, span: p.from(callee) };
};

const argument = (p: Cursor): Arg => {
  const start = p.token;
  const label =
    start.kind === "word"
      ? p.attempt(() => {
          const { name } = p.name();
          return p.eat(":") ? name : undefined;
        })
      : undefined;
  const mutable = p.eat("~");
  const value = expression(p);
  return {
    label,
    labelSpan: label ? start.span : undefined,
    mutable,
    value,
    span: p.from(start),
  };
};

const callback = (p: Cursor, labeled = false): Arg => {
  const start = p.token;
  const label = labeled ? p.name().name : undefined;
  if (!labeled) p.expect("do");
  const params = labeled || p.at("(") ? parameters(p, { kind: "lambda" }) : [];
  const body = clause(p, start);
  const span = p.from(start);
  return {
    label,
    labelSpan: label ? start.span : undefined,
    mutable: false,
    value: { kind: "lambda", params, body, span },
    span,
  };
};

const clause = (p: Cursor, header: Token): Expr => {
  p.expectInline(":");
  return lineOrBlock(p, header);
};

const conditional = (p: Cursor, start: Token): Expr => {
  const branches = p.newline
    ? p.indented(start, () => {
        const head = p.token;
        const condition = p.eat("else") ? undefined : expression(p);
        const body = clause(p, head);
        return { condition, body, span: p.from(head) };
      })
    : simpleConditional(p, start);
  const fallback = branches.findIndex((branch) => !branch.condition);
  if (fallback === 0)
    p.error("An if needs a condition before else", branches[0]);
  if (fallback >= 0 && fallback !== branches.length - 1) {
    p.error("The else clause must be last", branches[fallback + 1]);
  }
  return { kind: "if", branches, span: p.from(start) };
};

const simpleConditional = (
  p: Cursor,
  start: Token,
): Expression<"if">["branches"] => {
  const condition = expression(p);
  if (p.follows("then")) p.advance();
  const body = clause(p, start);
  const branches: Expression<"if">["branches"] = [
    { condition, body, span: p.from(start) },
  ];
  if (p.at("else") && (!p.newline || p.token.indent === start.indent)) {
    const fallback = p.advance();
    const alternate = clause(p, fallback);
    branches.push({ body: alternate, span: p.from(fallback) });
  }
  return branches;
};

const matchCases = (
  p: Cursor,
  header: Token,
  value: Expr,
  postfix = false,
): Expr => {
  const cases = p.indented(header, () => {
    const start = p.token;
    const head = pattern(p, "match");
    const body = clause(p, start);
    return { pattern: head, body, span: p.from(start) };
  });
  return {
    kind: "match",
    value,
    cases,
    span: p.from(postfix ? value : header),
  };
};

const handled = (p: Cursor, start: Token): Expr => {
  const open = p.follows("open") && p.eat("open");
  const body = block(p, start);
  const handlers: Handler[] = [];
  while (
    !p.eof &&
    p.newline &&
    p.token.indent === start.indent &&
    p.token.kind === "word"
  ) {
    const header = p.token;
    const operation = p.attempt(() => {
      const target = path(p, "value");
      const { name, trait } = qualifier(target);
      if (!trait || !p.follows("(")) return undefined;
      p.advance();
      if (!(p.at("tail") || p.at("resume"))) return undefined;
      return { name, trait, args: target.args, nameSpan: target.nameSpan };
    });
    if (!operation) break;
    if (operation.args.length)
      p.error("Specialize the trait in a handler clause", operation.args[0]);
    const modeSpan = p.token.span;
    const mode = p.advance().value === "tail" ? "tail" : "resume";
    const params: Param[] = [];
    while (p.eat(",")) params.push(handlerParameter(p));
    p.expect(")");
    const response = clause(p, header);
    handlers.push({
      name: operation.name,
      nameSpan: operation.nameSpan,
      trait: operation.trait,
      params,
      mode,
      modeSpan,
      body: response,
      span: p.from(header),
    });
  }
  if (handlers.length === 0)
    p.error(
      "Expected an aligned handler clause with a tail or resume continuation",
      start,
    );
  return { kind: "try", open, body, handlers, span: p.from(start) };
};
