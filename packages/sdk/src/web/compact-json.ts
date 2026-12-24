import type { ScalarSlot } from "@voyd-lang/js-host";

type Cursor = { text: string; at: number; arrays: number[][] };
type Token = { prefix: string; index: number } & (
  | { type: ScalarSlot["type"] }
  | { type: "array"; element: CompactJson; width: number }
);

/** Match one unambiguous spelling of a closed schema. Every delimiter and
 * quoted key is literal. A miss anywhere, including a single trailing byte,
 * leaves the entire text to the ordinary JSON reader. */
export class CompactJson {
  readonly #tokens: Token[] = [];
  #literal = "";

  text(literal: string) {
    this.#literal += literal;
  }

  scalar(type: ScalarSlot["type"], index: number) {
    this.#tokens.push({ prefix: this.#literal, index, type });
    this.#literal = "";
  }

  array(element: CompactJson, index: number, width: number) {
    this.#tokens.push({
      prefix: this.#literal + "[",
      type: "array",
      index,
      element,
      width,
    });
    this.#literal = "";
  }

  read(text: string, values: number[], arrays: number[][]) {
    const cursor = { text, at: 0, arrays };
    return this.#match(cursor, values, 0) && cursor.at === text.length;
  }

  #match(cursor: Cursor, values: number[], offset: number): boolean {
    const { text } = cursor;
    for (const token of this.#tokens) {
      if (!text.startsWith(token.prefix, cursor.at)) return false;
      cursor.at += token.prefix.length;
      if (token.type === "array") {
        const items: number[] = [];
        if (text[cursor.at] !== "]") {
          for (let row = 0; ; row++) {
            if (!token.element.#match(cursor, items, row * token.width))
              return false;
            if (text[cursor.at] !== ",") break;
            cursor.at++;
          }
        }
        if (text[cursor.at++] !== "]") return false;
        cursor.arrays[token.index] = items;
        continue;
      }
      const n =
        token.type === "i32"
          ? integer(cursor)
          : token.type === "bool"
            ? boolean(cursor)
            : undefined;
      if (n === undefined) return false;
      values[offset + token.index] = n;
    }
    if (!text.startsWith(this.#literal, cursor.at)) return false;
    cursor.at += this.#literal.length;
    return true;
  }
}

// Decimal points and exponents are left to JSON.parse, including valid i32
// spellings such as 1e3. The next delimiter rejects a second leading zero.
function integer(cursor: Cursor) {
  const { text } = cursor;
  let pos = cursor.at;
  const negative = text.charCodeAt(pos) === 45;
  if (negative) pos++;
  let n = text.charCodeAt(pos++) - 48;
  if (!(n >= 0 && n <= 9)) return;
  if (n !== 0) {
    for (;;) {
      const digit = text.charCodeAt(pos) - 48;
      if (!(digit >= 0 && digit <= 9)) break;
      n = n * 10 + digit;
      if (n > 2147483648) return;
      pos++;
    }
  }
  if (!negative && n > 2147483647) return;
  cursor.at = pos;
  return negative ? -n | 0 : n;
}

function boolean(cursor: Cursor) {
  if (cursor.text.startsWith("true", cursor.at)) {
    cursor.at += 4;
    return 1;
  }
  if (cursor.text.startsWith("false", cursor.at)) {
    cursor.at += 5;
    return 0;
  }
}
