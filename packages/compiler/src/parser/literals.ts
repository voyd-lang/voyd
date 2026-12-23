import type { Expr, Expression, Named } from "./ast.js";
import type { Cursor } from "./lexer.js";

type ReadExpr = () => Expr;

export const stringLiteral = (
  p: Cursor,
  read?: ReadExpr,
): Expression<"string"> => {
  const opening = p.expect('"');
  const parts: (string | Expr)[] = [];
  let text = "";
  let i = p.offset;
  while (i < p.source.length) {
    const ch = p.source[i];
    if (ch === '"') {
      p.raw(i + 1);
      if (text || !parts.length) parts.push(text);
      return { kind: "string", parts, span: p.from(opening) };
    }
    if (ch === "\r" || ch === "\n") break;
    if (ch === "\\") {
      const escape = readEscape(p, i);
      text += escape.value;
      i += escape.width;
      continue;
    }
    if (p.source.startsWith("${", i)) {
      if (!read)
        p.error("Expected a constant string with no interpolation", opening);
      if (text) parts.push(text);
      text = "";
      const marker = { span: p.span(i, i + 2) };
      p.raw(i + 2);
      if (p.eof || p.at("}"))
        p.error("Expected an expression inside string interpolation", marker);
      parts.push(read());
      if (p.eof) p.error("Unterminated string interpolation", marker, '}"');
      p.expect("}");
      i = p.offset;
      continue;
    }
    text += ch;
    i++;
  }
  return p.error("Unterminated string literal", opening);
};

export const constantString = (p: Cursor): string =>
  stringLiteral(p).parts.join("");

const escapes = new Map(
  Object.entries({
    n: "\n",
    r: "\r",
    t: "\t",
    b: "\b",
    f: "\f",
    "0": "\0",
    "\\": "\\",
    '"': '"',
    "/": "/",
    $: "$",
  }),
);

const readEscape = (p: Cursor, i: number) => {
  const raw = p.source[i + 1];
  const value = escapes.get(raw);
  if (value !== undefined) return { value, width: 2 };
  if (raw === undefined || raw === "\n" || raw === "\r")
    p.error("Incomplete escape sequence", { span: p.span(i, i + 1) });
  const location = { span: p.span(i, Math.min(i + 2, p.source.length)) };
  if (raw !== "u" && raw !== "x")
    p.error(`Unknown escape sequence '\\${raw}'`, location);
  const code =
    /^(?:u\{([\da-fA-F]{1,6})\}|u([\da-fA-F]{4})|x([\da-fA-F]{2}))/.exec(
      p.source.slice(i + 1, i + 10),
    );
  if (!code) p.error("Invalid character escape", location);
  const scalar = Number.parseInt(code[1] ?? code[2] ?? code[3], 16);
  if (scalar > 0x10ffff || (scalar >= 0xd800 && scalar <= 0xdfff)) {
    p.error("Expected a Unicode scalar", location);
  }
  return { value: String.fromCodePoint(scalar), width: code[0].length + 1 };
};

/** Tags and attributes are unresolved library names, not a built-in element list. */
export const html = (p: Cursor, read: ReadExpr): Expression<"html"> => {
  const opening = p.expect("<");
  const { name } = markupName(p);
  const attrs: (Named & { value: Expr })[] = [];
  const names = new Set<string>();
  while (!p.at("/") && !p.at(">")) {
    if (p.eof) p.error(`Unclosed opening tag <${name}>`, opening, "/>");
    const key = markupName(p);
    if (names.has(key.name)) p.error(`Duplicate attribute '${key.name}'`, key);
    names.add(key.name);
    const value: Expr = p.eat("=")
      ? p.at('"')
        ? stringLiteral(p, read)
        : embedded(p, read)
      : { kind: "bool", value: true, span: key.span };
    attrs.push({ ...key, value, span: p.from(key) });
  }
  const empty = p.eat("/");
  p.expect(">");
  const children: Expr[] = [];
  while (!empty) {
    if (p.offset === p.source.length)
      p.error(`Expected closing tag </${name}>`, opening, `</${name}>`);
    if (p.source.startsWith("</", p.offset)) {
      p.raw(p.offset + 2);
      const close = markupName(p);
      if (close.name !== name)
        p.error(
          `Expected closing tag </${name}>, found </${close.name}>`,
          close,
        );
      p.expect(">");
      break;
    }
    if (p.source.startsWith("<!--", p.offset)) {
      const end = p.source.indexOf("-->", p.offset + 4);
      if (end < 0) p.error("Unterminated HTML comment", opening);
      p.raw(end + 3);
      continue;
    }
    const char = p.source[p.offset];
    if (char === "<") children.push(p.nested(() => html(p, read)));
    else if (char === "{") children.push(embedded(p, read));
    else {
      const text = markupText(p);
      if (text) children.push(text);
    }
  }
  return { kind: "html", name, attrs, children, span: p.from(opening) };
};

const markupName = (p: Cursor): Named => {
  const start = p.name();
  let name = start.name;
  while (p.at("-") || p.at(":") || p.at("::")) {
    name += p.advance().value + p.name().name;
  }
  return { name, span: p.from(start), nameSpan: p.from(start) };
};

const embedded = (p: Cursor, read: ReadExpr) => {
  p.expect("{");
  const value = read();
  p.expect("}");
  return value;
};

const markupText = (p: Cursor): Expr | undefined => {
  const start = p.offset;
  let end = start;
  while (
    end < p.source.length &&
    p.source[end] !== "{" &&
    p.source[end] !== "<"
  )
    end++;
  p.raw(end);
  const raw = p.source.slice(start, end);
  const lines = raw.split(/\r\n?|\n/);
  const text = lines
    .map((line, index) => {
      const left = index === 0 ? line : line.trimStart();
      return index === lines.length - 1 ? left : left.trimEnd();
    })
    .filter(Boolean)
    .join(" ");
  if (!text) return undefined;
  return {
    kind: "string",
    parts: [decodeEntities(text)],
    span: p.span(start, end),
  };
};

const entities = new Map(
  Object.entries({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: "\u00a0",
  }),
);
const decodeEntities = (text: string) =>
  text.replace(/&(#(?:x[\da-fA-F]+|\d+)|\w+);/g, (raw, key: string) => {
    if (!key.startsWith("#")) return entities.get(key) ?? raw;
    const n =
      key[1] === "x" ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1));
    return n <= 0x10ffff && (n < 0xd800 || n > 0xdfff)
      ? String.fromCodePoint(n)
      : raw;
  });
