import { CompileError, fail, type SourceFile, type Span } from "../source.js";
import type { Named, Node } from "./ast.js";

export type Token = Node & {
  kind: "word" | "quoted" | "number" | "syntax" | "eof";
  value: string;
  line: number;
  indent: number;
  doc?: string;
  moduleDoc?: string;
};

const identifier = /[\p{ID_Start}_][\p{ID_Continue}_]*/uy;
const basedInteger =
  /0(?:[xX][\da-fA-F](?:_?[\da-fA-F])*|[bB][01](?:_?[01])*)(?:i(?:32|64))?/y;
const number =
  /\d(?:_?\d)*(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?(?:[if](?:32|64))?/y;
const index = /[0-9]+/y;
const numberTail = /[eE][+-][\p{ID_Continue}_]*|[\p{ID_Continue}_]+/uy;
const punctuation = /\.\.\.|\.\.[<=]?|::|->|=>|\?\?|\?\.|[+\-*/%=!<>]=|./uy;
const quoted = /'([^'\r\n]+)'/uy;
const spaces = /[ \t\n\r]+/y;
const indentation = /[ \t]*/y;
const comment = /\/\/[^\r\n]*/y;
const nestingLimit = 256;
const read = (pattern: RegExp, source: string, offset: number) => {
  pattern.lastIndex = offset;
  return pattern.exec(source)?.[0];
};

/**
 * Lex lazily. Inside a string or element the parser consumes raw text, then
 * resumes normal tokenization at an embedded expression, with the same offsets.
 * A line break belongs to the next token, so a parser can choose layout rules
 * locally (block, delimiter or operator continuation) without synthetic tokens.
 */
export class Cursor {
  readonly source: string;
  readonly file: string;
  readonly #starts: number[] = [0];
  #last?: Token;
  #next?: Token;
  #nesting = 0;

  constructor({ file, source }: SourceFile) {
    this.file = file;
    this.source = source;
    if (source.startsWith("\ufeff")) this.#starts[0] = 1;
    for (const match of source.matchAll(/\r\n?|\n/g)) {
      this.#starts.push(match.index + match[0].length);
    }
  }

  get offset() {
    return this.#last?.span.end ?? this.#starts[0];
  }

  get token(): Token {
    return (this.#next ??= this.#scan());
  }

  get newline(): boolean {
    return this.token.line > (this.#last?.line ?? -1);
  }

  get eof(): boolean {
    return this.token.kind === "eof";
  }

  /** Quoted names such as 'is' and '..' can never act as keywords. */
  at(value: string): boolean {
    return this.token.kind !== "quoted" && this.token.value === value;
  }

  follows(value: string): boolean {
    return !this.newline && this.at(value);
  }

  advance(): Token {
    if (this.eof) this.error("Unexpected end of file");
    this.#last = this.token;
    this.#next = undefined;
    return this.#last;
  }

  /** Skip a region whose extent was determined by the markup or string grammar. */
  raw(end: number) {
    if (end <= this.offset || end > this.source.length) {
      throw new Error("Invalid raw token boundary");
    }
    this.#last = {
      kind: "syntax",
      value: "",
      span: this.span(this.offset, end),
      line: this.#line(end - 1),
      indent: 0,
    };
    this.#next = undefined;
  }

  eat(value: string): boolean {
    if (!this.at(value)) return false;
    this.advance();
    return true;
  }

  expect(value: string): Token {
    if (!this.at(value))
      this.error(
        `Expected '${value}', found ${this.describe()}`,
        this.token,
        this.eof && [")", "}", "]", ">"].includes(value) ? value : undefined,
      );
    return this.advance();
  }

  /** A declaration or clause head cannot absorb the next line by accident. */
  sameLine() {
    if (this.newline && !this.eof)
      this.error(`Unexpected line break before ${this.describe()}`);
  }

  /** A keyword that needs more of its head before the line may end. */
  head(keyword: string): boolean {
    if (!this.eat(keyword)) return false;
    this.sameLine();
    return true;
  }

  visibility(allowPrivate: boolean): "pub" | "priv" | undefined {
    if (!this.at("pub") && !this.at("priv")) return;
    const modifier = this.advance();
    if (modifier.value === "priv" && !allowPrivate)
      this.error(
        "Only object fields, variant fields and impl methods can be marked 'priv'",
        modifier,
      );
    if (this.newline)
      this.error(
        `Write the declaration on the same line as '${modifier.value}'`,
        modifier,
      );
    if (this.at("pub") || this.at("priv"))
      this.error("Use only one visibility modifier");
    return modifier.value === "pub" ? "pub" : "priv";
  }

  expectInline(value: string) {
    if (this.at(value)) this.sameLine();
    return this.expect(value);
  }

  /** The operand after a trailing operator can start on the next line. */
  continuation(operator: Token, indent = operator.indent) {
    if (this.eof)
      this.error(`Expected an operand after '${operator.value}'`, operator);
    if (this.newline && this.token.indent !== indent + 2)
      this.error("Indent a continued expression by two spaces");
  }

  name(): Named {
    if (this.token.kind !== "word" && this.token.kind !== "quoted") {
      this.error(`Expected a name, found ${this.describe()}`);
    }
    if (this.token.kind === "quoted" && this.token.value.includes("::")) {
      this.error("An individual name cannot contain a path separator");
    }
    const { span, value: name, doc } = this.advance();
    return { span, name, nameSpan: span, doc };
  }

  /** Bound recursive descent before it can exhaust the host call stack. */
  nested<T>(parse: () => T): T {
    if (this.#nesting === nestingLimit) {
      fail(
        this.token.span,
        `Syntax nesting exceeds ${nestingLimit} levels`,
        "parse.depth",
      );
    }
    this.#nesting++;
    try {
      return parse();
    } finally {
      this.#nesting--;
    }
  }

  /** Speculate only on a short grammar prefix, never on a whole body. */
  attempt<T>(readPrefix: () => T | undefined): T | undefined {
    const last = this.#last;
    const next = this.#next;
    try {
      const result = readPrefix();
      if (result !== undefined) return result;
    } catch (error) {
      if (!(error instanceof CompileError) || error.diagnostic.code !== "parse")
        throw error;
    }
    this.#last = last;
    this.#next = next;
    return undefined;
  }

  /** A comma-separated list, including an optional trailing comma. */
  list<T>(open: string, close: string, item: () => T): T[] {
    return this.delimited({ open, close, item });
  }

  delimited<T>({
    open,
    close,
    item,
    allowNewlines,
  }: {
    open: string;
    close: string;
    item: () => T;
    allowNewlines?: boolean;
  }): T[] {
    const opening = this.expect(open);
    const items: T[] = [];
    while (!this.eof && !this.at(close)) {
      // In a type annotation, the close can touch a following '='.
      if (close === ">" && this.at(">=")) break;
      items.push(item());
      if (!this.eat(",") && !(allowNewlines && this.newline)) break;
    }
    if (this.eof)
      this.error(`Unclosed '${open}'. Expected '${close}'`, opening, close);
    if (close === ">" && this.at(">=")) this.raw(this.token.span.start + 1);
    else this.expect(close);
    return items;
  }

  /** A nonempty sequence one indentation level below the header. */
  indented<T>(header: Token, item: () => T): T[] {
    const indent = header.indent + 2;
    if (this.eof || !this.newline || this.token.indent !== indent) {
      this.error(
        `Expected a block indented by two spaces (${indent} total)`,
        this.eof ? header : this.token,
      );
    }
    const items: T[] = [];
    do {
      items.push(item());
      if (
        this.eof ||
        this.at(")") ||
        this.at("]") ||
        this.at("}") ||
        this.at(",")
      )
        break;
      this.lineEnd();
      if (this.token.indent > indent)
        this.error("Unexpected indentation in block");
    } while (this.token.indent === indent);
    return items;
  }

  lineEnd() {
    if (!this.newline && !this.eof) {
      this.error(
        `Unexpected ${this.describe()} at end of line. Calls require parentheses`,
      );
    }
  }

  describe() {
    return this.eof ? "end of file" : `'${this.token.value}'`;
  }

  span(start: number, end: number): Span {
    return { file: this.file, start, end };
  }

  from(first: Node): Span {
    return this.span(first.span.start, this.offset);
  }

  error(message: string, node: Node = this.token, expectedEnd?: string): never {
    throw new CompileError({
      code: "parse",
      phase: "parse",
      severity: "error",
      span: node.span,
      message,
      ...(expectedEnd ? { expectedEnd } : {}),
    });
  }

  #line(offset: number): number {
    let low = 0;
    let high = this.#starts.length;
    while (low + 1 < high) {
      const mid = (low + high) >>> 1;
      if (this.#starts[mid] <= offset) low = mid;
      else high = mid;
    }
    return low;
  }

  #scan(): Token {
    let start = this.offset;
    let docLine = -2;
    const docs: string[] = [];
    const moduleDocs: string[] = [];
    for (;;) {
      start += read(spaces, this.source, start)?.length ?? 0;
      const text = read(comment, this.source, start);
      if (!text) break;
      if (text.startsWith("///")) {
        const line = this.#line(start);
        if (line !== docLine + 1) docs.length = 0;
        docs.push(text.slice(3).replace(/^ /, ""));
        docLine = line;
      }
      if (text.startsWith("//!"))
        moduleDocs.push(text.slice(3).replace(/^ /, ""));
      start += text.length;
    }
    const line = this.#line(start);
    const doc = docLine + 1 === line ? docs.join("\n") : undefined;
    const moduleDoc = moduleDocs.length ? moduleDocs.join("\n") : undefined;
    const eof = start >= this.source.length;
    const lineStart = this.#starts[line];
    const margin = read(indentation, this.source, lineStart)!;
    const indent = margin.length;
    if (!eof && (indent % 2 || margin.includes("\t"))) {
      this.error("Indentation must use two spaces per block", {
        span: this.span(lineStart, lineStart + indent),
      });
    }
    const token = (kind: Token["kind"], text: string, value = text): Token => ({
      kind,
      value,
      line,
      indent,
      doc,
      moduleDoc,
      span: this.span(start, start + text.length),
    });
    if (eof) return token("eof", "");
    const word = read(identifier, this.source, start);
    if (word) return token("word", word);
    const projection = this.#last?.value === "." || this.#last?.value === "?.";
    const numeric = projection
      ? read(index, this.source, start)
      : (read(basedInteger, this.source, start) ??
        read(number, this.source, start));
    if (numeric) {
      // Never backtrack into a smaller number and consume the rest as a
      // keyword, e.g. turning "1else" into a valid conditional branch.
      const tail = read(numberTail, this.source, start + numeric.length);
      if (tail) {
        this.error(
          projection
            ? "Invalid tuple position"
            : "Invalid numeric literal or missing separator",
          { span: this.span(start, start + numeric.length + tail.length) },
        );
      }
      return token("number", numeric);
    }
    const name = read(quoted, this.source, start);
    if (name) return token("quoted", name, name.slice(1, -1));
    if (this.source[start] === "'") {
      const empty = this.source[start + 1] === "'";
      this.error(
        empty ? "A quoted name cannot be empty" : "Unterminated quoted name",
        {
          span: this.span(start, start + (empty ? 2 : 1)),
        },
      );
    }
    return token(
      "syntax",
      read(punctuation, this.source, start) ?? this.source[start],
    );
  }
}
