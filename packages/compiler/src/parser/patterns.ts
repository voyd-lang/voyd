import type { Pattern } from "./ast.js";
import type { Cursor } from "./lexer.js";
import { namedType, path } from "./types.js";

export const pattern = (p: Cursor, context: "match" | "bind"): Pattern => {
  const start = p.token;
  if (p.at("(")) {
    const items = p.list("(", ")", () => p.nested(() => pattern(p, context)));
    return { kind: "tuple", items, span: p.from(start) };
  }
  if (p.at("{")) {
    const fields = fieldPatterns(p, context);
    return { kind: "record", fields, span: p.from(start) };
  }
  if (context === "bind") {
    if (p.at("~"))
      p.error(
        "Mutable aliases are not supported. Use 'var' for writable storage",
      );
    const { name, span } = p.name();
    return { kind: "bind", name, span };
  }
  if (p.eat("else")) return { kind: "else", span: start.span };
  const { name, args, nameSpan, ownerSpan, pathSpans } = namedType(
    p,
    path(p, "type"),
  );
  if (
    !name.includes("::") &&
    !args.length &&
    !/^\p{Lu}/u.test(name) &&
    !p.at("{") &&
    !p.at("as")
  ) {
    return { kind: "bind", name, span: start.span };
  }
  const fields = p.at("{") ? fieldPatterns(p, "match") : [];
  const alias = p.follows("as") && p.head("as") ? p.name() : undefined;
  return {
    kind: "variant",
    name,
    nameSpan,
    ownerSpan,
    pathSpans,
    args,
    as: alias?.name,
    asSpan: alias?.span,
    fields,
    span: p.from(start),
  };
};

const fieldPatterns = (p: Cursor, context: "match" | "bind") =>
  p.list("{", "}", () => {
    const key = p.name();
    const value: Pattern = p.eat(":")
      ? p.nested(() => pattern(p, context))
      : { kind: "bind", name: key.name, span: key.span };
    return { ...key, value, span: p.from(key) };
  });
