import type { SourceFile, Span } from "../source.js";
import type { Attribute, Decl, FnDecl, Module, Named } from "./ast.js";
import { block, expression, lineOrBlock } from "./expressions.js";
import { Cursor, type Token } from "./lexer.js";
import { constantString } from "./literals.js";
import {
  generics,
  parameters,
  annotation,
  parseFields,
  parseResult,
  parseRow,
  parseType,
} from "./types.js";

export type * from "./ast.js";

export const parse = (input: SourceFile): Module => {
  const p = new Cursor(input);
  const before = p.token.moduleDoc;
  const noPrelude = p.at("#");
  if (noPrelude) {
    const start = p.advance();
    p.expect("!");
    p.expect("no_prelude");
    if (
      start.indent !== 0 ||
      p.source.slice(start.span.start, p.offset) !== "#!no_prelude"
    ) {
      p.error("Expected '#!no_prelude' at the start of the file", start);
    }
    p.lineEnd();
  }
  const doc = before ?? p.token.moduleDoc;
  const declarations: Decl[] = [];
  while (!p.eof) {
    if (p.token.indent !== 0)
      p.error(
        "Unexpected indentation. Top-level declarations start in column one",
      );
    declarations.push(...declaration(p));
    p.lineEnd();
  }
  return { declarations, noPrelude, doc, span: p.span(0, input.source.length) };
};

const modifiers = (p: Cursor, impl = false) => {
  const start = p.token;
  const attrs: Attribute[] = [];
  while (p.at("@")) {
    const mark = p.advance();
    p.sameLine();
    const name = p.name();
    const argumentNames = new Set<string>();
    const entries = p.follows("(")
      ? p.list("(", ")", () => {
          const key = p.name();
          if (argumentNames.has(key.name))
            p.error(`Duplicate attribute argument '${key.name}'`, key);
          argumentNames.add(key.name);
          p.expect(":");
          if (!p.at('"'))
            p.error(
              `Expected a quoted string for @${name.name} argument '${key.name}'`,
            );
          return [key.name, constantString(p)];
        })
      : [];
    attrs.push({
      ...name,
      args: Object.fromEntries(entries),
      span: p.from(mark),
    });
    if (p.newline && !p.eof && p.token.indent !== start.indent)
      p.error("Align the attribute with its declaration");
  }
  const visibility = p.visibility(impl);
  return {
    start,
    attrs,
    doc: start.doc,
    pub: visibility === "pub",
    ...(visibility === "priv" && { priv: true }),
  };
};

type Modifiers = ReturnType<typeof modifiers>;

const declaration = (p: Cursor): Decl[] => {
  const info = modifiers(p);
  const { start, ...base } = info;
  if (p.at("fn") || p.at("resume")) return [fn(p, info, false)];
  if (p.head("use")) {
    const imports = usePaths(p);
    const span = p.from(start);
    return imports.map((item) => ({ kind: "use", ...base, ...item, span }));
  }
  if (p.head("test")) return [testDeclaration(p, info)];
  if (p.head("impl")) return [implementation(p, info)];
  if (p.head("mod")) {
    const name = p.name();
    const doc = p.token.moduleDoc ?? base.doc;
    const declarations = p
      .indented(start, () => p.nested(() => declaration(p)))
      .flat();
    return [
      { ...name, ...base, doc, kind: "mod", declarations, span: p.from(start) },
    ];
  }
  if (p.head("let")) {
    const name = p.name();
    const type = annotation(p);
    const header = p.from(start);
    p.expectInline("=");
    const value = lineOrBlock(p, start);
    return [
      {
        ...name,
        ...base,
        kind: "const",
        type,
        value,
        header,
        span: p.from(start),
      },
    ];
  }
  if (p.at("var"))
    p.error(
      "Module-level variables are not permitted. Use 'let' for a constant",
    );
  return [typeDeclaration(p, info)];
};

const testDeclaration = (p: Cursor, { start, ...base }: Modifiers): FnDecl => {
  const first = p.token;
  const test = constantString(p);
  const nameSpan = p.from(first);
  p.expectInline(":");
  const body = block(p, start);
  return {
    ...base,
    kind: "fn",
    name: `$test_${start.span.start}`,
    nameSpan,
    test,
    body,
    generics: [],
    params: [],
    resume: false,
    span: p.from(start),
  };
};

const implementation = (p: Cursor, { start, ...base }: Modifiers): Decl => {
  const params = generics(p);
  if (params.length) p.sameLine();
  const first = parseType(p);
  const trait = p.follows("for") && p.head("for") ? first : undefined;
  const target = trait ? parseType(p) : first;
  const methods = parseMethods(p, start, false);
  return {
    ...base,
    kind: "impl",
    name: "impl",
    target,
    trait,
    generics: params,
    methods,
    span: p.from(start),
  };
};

const typeDeclaration = (p: Cursor, { start, ...base }: Modifiers): Decl => {
  if (!(p.at("type") || p.at("obj") || p.at("trait") || p.at("union"))) {
    p.error(`Unexpected ${p.describe()}. Expected a declaration`);
  }
  const declarationKind = p.advance().value;
  p.sameLine();
  const common = { ...p.name(), ...base, generics: generics(p) };
  if (declarationKind === "type") {
    p.continuation(p.expectInline("="));
    const type = parseType(p);
    return { ...common, kind: "alias", type, span: p.from(start) };
  }
  if (declarationKind === "obj") {
    const fields = parseFields(p, base.pub);
    return { ...common, kind: "object", fields, span: p.from(start) };
  }
  if (declarationKind === "trait") {
    const dependency = annotation(p);
    const header = p.from(start);
    const methods = parseMethods(p, start, true);
    return {
      ...common,
      kind: "trait",
      dependency,
      header,
      methods,
      span: p.from(start),
    };
  }
  const header = p.from(start);
  const variants = p.indented(start, () => {
    const name = p.name();
    const fields = p.follows("{") ? parseFields(p, base.pub) : [];
    return { ...name, fields, span: p.from(name) };
  });
  return { ...common, kind: "union", variants, header, span: p.from(start) };
};

const parseMethods = (p: Cursor, start: Token, trait: boolean): FnDecl[] =>
  !p.eof && p.newline && p.token.indent > start.indent
    ? p.indented(start, () => fn(p, modifiers(p, !trait), trait))
    : [];

const fn = (p: Cursor, info: Modifiers, trait: boolean): FnDecl => {
  const { start, ...base } = info;
  const resume = p.head("resume");
  if (resume && !trait)
    p.error("Only a trait operation can be declared 'resume fn'", start);
  p.expect("fn");
  p.sameLine();
  const name = p.name();
  const typeParams = generics(p);
  p.sameLine();
  const params = parameters(p, {
    kind: "function",
    expression: () => expression(p),
  });
  const row = parseRow(p);
  const result = parseResult(p);
  const noBody =
    trait ||
    base.attrs.some(
      (attr) => attr.name === "external" || attr.name === "intrinsic",
    );
  const header = p.from(start);
  const body = functionBody(p, start, noBody);
  return {
    ...name,
    ...base,
    kind: "fn",
    params,
    generics: typeParams,
    row,
    result,
    header,
    body,
    resume,
    span: p.from(start),
  };
};

const functionBody = (p: Cursor, start: Token, allowOmission: boolean) => {
  if (p.follows("=")) {
    const sign = p.advance();
    if (p.newline || p.eof)
      p.error("A short '=' body requires an expression on the same line", sign);
    return expression(p);
  }
  if (allowOmission && (p.eof || p.token.indent <= start.indent))
    return undefined;
  return block(p, start);
};

type Import = Pick<Named, "name" | "nameSpan"> & {
  path: string;
  pathSpans: Span[];
  alias?: string;
};

const usePaths = (p: Cursor, prefix: Named[] = []): Import[] => {
  if (p.at("{")) {
    const start = p.token;
    const items = p
      .list("{", "}", () => p.nested(() => usePaths(p, prefix)))
      .flat();
    if (!items.length) p.error("Expected an imported name", start);
    return items;
  }
  const token = p.token;
  const name = p.name();
  const path = [...prefix, name];
  if (p.follows("::")) {
    if (token.kind === "quoted")
      p.error("Only the final imported name may be quoted", token);
    p.continuation(p.advance());
    return p.nested(() => usePaths(p, path));
  }
  const alias = p.follows("as") && p.head("as") ? p.name() : undefined;
  return [
    {
      path: path.map((part) => part.name).join("::"),
      pathSpans: path.map((part) => part.span),
      alias: alias?.name,
      name: alias?.name ?? name.name,
      nameSpan: (alias ?? name).span,
    },
  ];
};
