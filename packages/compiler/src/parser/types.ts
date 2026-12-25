import type { Expr, Field, Generic, Param, Row, TypeNode } from "./ast.js";
import type { Cursor } from "./lexer.js";

/** Intersections bind more tightly than unions. */
export const parseType = (p: Cursor): TypeNode =>
  p.nested(() =>
    combine(p, "union", () => combine(p, "intersection", () => primaryType(p))),
  );

const combine = (
  p: Cursor,
  kind: "union" | "intersection",
  read: () => TypeNode,
): TypeNode => {
  const indent = p.token.indent;
  const items = [read()];
  while (p.follows(kind === "union" ? "|" : "&")) {
    p.continuation(p.advance(), indent);
    items.push(read());
  }
  return items.length === 1
    ? items[0]
    : { kind, items, span: p.from(items[0]) };
};

const primaryType = (p: Cursor): TypeNode => {
  const start = p.token;
  if (p.eat("fn")) {
    const params = parameters(p, { kind: "type" });
    const row = parseRow(p);
    p.continuation(p.expectInline("->"));
    const result = parseType(p);
    return { kind: "fn", params, result, row, span: p.from(start) };
  }
  if (p.at("(")) {
    const items = p.list("(", ")", () => parseType(p));
    if (!items.length) p.error("Expected a type inside parentheses", start);
    return items.length === 1
      ? items[0]
      : { kind: "tuple", items, span: p.from(start) };
  }
  if (p.at("{")) {
    const fields = parseFields(p);
    return { kind: "record", fields, span: p.from(start) };
  }
  if (p.at("~"))
    p.error("Mutable access is a parameter permission, not a type");
  return namedType(p, path(p, "type"));
};

export const annotation = (p: Cursor): TypeNode | undefined => {
  if (!p.follows(":")) return undefined;
  p.continuation(p.advance());
  return parseType(p);
};

export const parseResult = (p: Cursor): TypeNode | undefined => {
  if (!p.follows("->")) return undefined;
  p.continuation(p.advance());
  if (!p.at("~")) return parseType(p);
  const start = p.advance();
  p.expectInline("self");
  const span = p.from(start);
  return {
    kind: "name",
    name: "~self",
    args: [],
    nameSpan: span,
    pathSpans: [span],
    span,
  };
};

export const parseRow = (p: Cursor): Row | undefined => {
  if (!p.follows(":")) return undefined;
  const start = p.advance();
  p.continuation(start);
  let open = false;
  const types = p.at("(")
    ? p
        .list("(", ")", () => {
          if (open) p.error("'open' must come last in an effect row");
          if (!p.eat("open")) return parseType(p);
          open = true;
          return undefined;
        })
        .filter((type): type is TypeNode => type !== undefined)
    : [parseType(p)];
  return { types, open, span: p.from(start) };
};

/** Structural records have no declaring module and always expose their fields. */
export const parseFields = (p: Cursor, parentPublic?: boolean): Field[] =>
  p.delimited({
    open: "{",
    close: "}",
    allowNewlines: parentPublic !== undefined,
    item: () => {
      const start = p.token;
      const visibility = p.visibility(parentPublic !== undefined);
      const pub = visibility ? visibility === "pub" : (parentPublic ?? true);
      const name = p.name();
      const optional = p.eat("?");
      p.expect(":");
      const type = parseType(p);
      return {
        ...name,
        doc: start.doc,
        type,
        optional,
        pub,
        span: p.from(start),
      };
    },
  });

export const generics = (p: Cursor): Generic[] => {
  if (!p.follows("<")) return [];
  const params = p.list("<", ">", () => {
    const name = p.name();
    const constraint = p.eat(":") ? parseType(p) : undefined;
    return { ...name, constraint, span: p.from(name) };
  });
  if (!params.length) p.error("Expected a generic parameter");
  return params;
};

const typeArgs = (p: Cursor): TypeNode[] => {
  const start = p.token;
  const args = p.list("<", ">", () => parseType(p));
  if (!args.length) p.error("Expected a type argument", start);
  return args;
};

/** Prefer specialization only when the token after '>' can follow a name.
 * In f(a<b,c>1), both b and c parse as types. In f(a<b,c>=d), a type
 * annotation could split '>=' into two tokens, but a value cannot. */
const maybeArgs = (p: Cursor, context: "type" | "value"): TypeNode[] => {
  if (!p.follows("<")) return [];
  if (context === "type") return typeArgs(p);
  if (p.token.span.start !== p.offset) return [];
  return (
    p.attempt(() => {
      const args = typeArgs(p);
      if (!p.newline) {
        if (
          p.token.kind === "word" &&
          !["and", "or", "is", "then", "else"].some((word) => p.at(word))
        )
          return undefined;
        if (
          p.token.kind === "number" ||
          p.token.kind === "quoted" ||
          p.at('"') ||
          p.at("=") ||
          p.at("-") ||
          p.at("+")
        )
          return undefined;
      }
      return args;
    }) ?? []
  );
};

export const path = (p: Cursor, context: "type" | "value") => {
  const start = p.name();
  const parts = [start.name];
  const pathSpans = [start.span];
  let nameSpan = start.span;
  let ownerSpan: typeof nameSpan | undefined;
  let args = maybeArgs(p, context);
  let ownerArgs: TypeNode[] | undefined;
  while (p.follows("::")) {
    if (args.length) {
      if (ownerArgs) p.error("Unexpected nested specialization");
      ownerArgs = args;
    }
    ownerSpan = p.from(start);
    p.continuation(p.advance());
    const part = p.name();
    parts.push(part.name);
    pathSpans.push(part.span);
    nameSpan = part.span;
    args = maybeArgs(p, context);
  }
  return {
    name: parts.join("::"),
    args,
    ownerArgs,
    span: p.from(start),
    nameSpan,
    ownerSpan,
    pathSpans,
  };
};

export const namedType = (
  p: Cursor,
  qualified: ReturnType<typeof path>,
): Extract<TypeNode, { kind: "name" }> => {
  const { ownerArgs, args, ...info } = qualified;
  if (ownerArgs && args.length)
    p.error("Unexpected second type argument list", args[0]);
  return { kind: "name", ...info, args: ownerArgs ?? args };
};

type ParameterContext =
  | { kind: "function"; expression: () => Expr }
  | { kind: "lambda" | "type" | "handler" };

export const parameters = (p: Cursor, context: ParameterContext): Param[] =>
  p
    .list("(", ")", () => {
      if (
        (context.kind === "function" || context.kind === "type") &&
        p.at("{")
      ) {
        const group = p.token;
        const params = p.list("{", "}", () => parameter(p, context, true));
        if (!params.length) p.error("Expected a labeled parameter", group);
        if (params.length === 1 && group.doc) params[0].doc ??= group.doc;
        return params;
      }
      return [parameter(p, context, false)];
    })
    .flat();

export const handlerParameter = (p: Cursor): Param =>
  parameter(p, { kind: "handler" }, false);

const parameter = (
  p: Cursor,
  context: ParameterContext,
  labeled: boolean,
): Param => {
  const start = p.token;
  const mutable = p.eat("~");
  if (context.kind === "type" && !labeled) {
    const named = p.attempt(() => {
      const name = p.name();
      const optional = p.eat("?");
      if (!p.eat(":")) return undefined;
      return { ...name, optional };
    });
    if (mutable && named?.optional)
      p.error("A mutable parameter cannot be optional", start);
    const type = parseType(p);
    return {
      name: named?.name ?? "_",
      nameSpan: named?.nameSpan,
      doc: start.doc,
      mutable,
      optional: named?.optional ?? false,
      type,
      span: p.from(start),
    };
  }
  const first = p.name();
  const label = labeled ? first.name : undefined;
  const local = labeled && p.token.kind === "word" ? p.name() : first;
  const optional = p.eat("?");
  const type = p.eat(":") ? parseType(p) : undefined;
  if (!type && context.kind === "function" && local.name !== "self") {
    p.error(`Expected a type for parameter '${local.name}'`, local);
  }
  if (mutable && optional)
    p.error("A mutable parameter cannot be optional", start);
  const value =
    context.kind === "function" && p.eat("=")
      ? context.expression()
      : undefined;
  if (value && optional)
    p.error("An optional parameter cannot also have a default", start);
  if (value && mutable)
    p.error(
      "A mutable parameter needs caller storage and cannot have a default",
      start,
    );
  return {
    ...local,
    label,
    doc: start.doc,
    mutable,
    optional,
    type,
    default: value,
    span: p.from(start),
  };
};
