import { decodeHTML } from "entities";
import { Lexer, type MarkedToken, type Token, type Tokens } from "marked";
import {
  defineAdapter,
  type AdapterImplementation,
} from "../generated/voyd-adapter.js";

type Renderer = AdapterImplementation["voyd:markdown/renderer@2"]["to_static"];
export type StaticHtml = ReturnType<Renderer>;
type Node = StaticHtml[number];
type Attrs = Extract<Node, { $variant: "Element" }>["attrs"];

/** Parse without invoking a renderer or using global Marked extensions. */
export function parseMarkdown(source: string): StaticHtml {
  if (source.length > 1_000_000)
    throw new RangeError("Markdown input too long");
  const tokens = lex(source.replaceAll("\0", "\uFFFD"));
  const writer = new Writer();
  writer.append(tokens);
  return writer.nodes;
}

export default defineAdapter({
  "voyd:markdown/renderer@2": { to_static: parseMarkdown },
});

function lex(source: string) {
  try {
    return Lexer.lex(source, { gfm: true });
  } catch (error) {
    if (error instanceof RangeError)
      throw new RangeError("Markdown nesting limit reached", { cause: error });
    throw error;
  }
}

/**
 * Emit children before their parent. The counter counts complete sibling subtrees,
 * allowing parents to collect their children without pointers or back-references.
 */
class Writer {
  readonly nodes: Node[] = [];
  private siblings = 0;
  private depth = 0;
  private inLink = false;

  append(tokens: readonly Token[], loose = false): void {
    for (const token of tokens as readonly MarkedToken[]) {
      // Without extensions the lexer emits only the built-in token variants.
      if (loose && token.type === "text") {
        this.element("p", () => this.token(token));
      } else this.token(token);
    }
  }

  private push(node: Node) {
    if (this.nodes.length >= 50_000)
      throw new RangeError("Markdown output too large");
    this.nodes.push(node);
    this.siblings++;
  }

  private text(value: string) {
    if (value.length) this.push({ $variant: "Text", value });
  }

  private element(tag: string, write?: () => void, attrs: Attrs = {}) {
    if (this.depth >= 48)
      throw new RangeError("Markdown nesting limit reached");
    const previous = this.siblings;
    this.siblings = 0;
    this.depth++;
    write?.();
    this.depth--;
    const child_count = this.siblings;
    this.siblings = previous;
    this.push({ $variant: "Element", tag, attrs, child_count });
  }

  private token(token: MarkedToken): void {
    switch (token.type) {
      case "space":
      case "def":
        return;
      case "html":
        return this.text(token.raw);
      case "text":
        if ("tokens" in token && token.tokens) return this.append(token.tokens);
        return this.text(decodeHTML(token.text));
      case "escape":
        return this.text(decodeHTML(token.text));
      case "codespan":
        return this.element("code", () => this.text(decodeHTML(token.text)));
      case "code": {
        const language = token.lang?.split(/\s+/, 1)[0];
        const attrs =
          language && /^[\w+.-]+$/.test(language)
            ? { class: "language-" + language }
            : {};
        return this.element("pre", () =>
          this.element("code", () => this.text(token.text), attrs),
        );
      }
      case "br":
      case "hr":
        return this.element(token.type);
      case "strong":
      case "em":
      case "del":
      case "blockquote":
        return this.element(token.type, () => this.append(token.tokens));
      case "heading":
        return this.element("h" + token.depth, () => this.append(token.tokens));
      case "paragraph":
        return this.element("p", () => this.append(token.tokens));
      case "link":
      case "image":
        return this.link(token);
      case "table":
        return this.table(token);
      case "list":
        return this.element(
          token.ordered ? "ol" : "ul",
          () => this.append(token.items),
          typeof token.start === "number" && token.start !== 1
            ? { start: token.start }
            : {},
        );
      case "list_item":
        return this.element("li", () => {
          if (token.task)
            this.element("input", undefined, {
              checked: token.checked === true,
            });
          this.append(token.tokens, token.loose);
        });
    }
  }

  private table(table: Tokens.Table) {
    const row = (cells: Tokens.TableCell[]) =>
      this.element("tr", () => {
        for (const cell of cells) {
          this.element(
            cell.header ? "th" : "td",
            () => this.append(cell.tokens),
            cell.align ? { align: cell.align } : {},
          );
        }
      });
    this.element("table", () => {
      this.element("thead", () => row(table.header));
      this.element("tbody", () => table.rows.forEach(row));
    });
  }

  private link(token: Tokens.Link | Tokens.Image) {
    // An image is a link with its alt text. The view performs no fetches.
    const body = () =>
      token.type === "image"
        ? this.text(decodeHTML(token.text || "image"))
        : this.append(token.tokens);
    const href = decodeHTML(token.href);
    if (this.inLink || !allowed(href)) return body();
    const attrs: Attrs = { href };
    if (token.title) attrs.title = decodeHTML(token.title);
    this.inLink = true;
    this.element("a", body, attrs);
    this.inLink = false;
  }
}

const protocols = new Set(["https:", "http:", "mailto:", "tel:"]);

function allowed(href: string) {
  try {
    return protocols.has(new URL(href, "https://voyd.invalid/").protocol);
  } catch {
    return false;
  }
}
