/** Immutable length-prefixed vectors, addressed by word offset. Row zero is
 * the empty vector. Repeated records, such as the signature of a field read
 * in many expressions, share the same row independently of their spans. */
export class MetadataImage {
  private readonly words = [0];
  private readonly rows = new Map<string, number>();

  constructor(private readonly relocatable = false) {}

  // A separately assembled runtime reads its roots from the beginning
  // of the image. A whole-program build can bake the same addresses in.
  address(value: number, root: number): string {
    return this.relocatable
      ? `(call $meta.word (i32.const ${root}))`
      : `(i32.const ${value})`;
  }

  row(items: readonly number[]): number {
    if (!items.length) return 0;
    const key = items.join(",");
    const previous = this.rows.get(key);
    if (previous !== undefined) return previous;
    const address = this.words.length;
    this.rows.set(key, address);
    this.words.push(items.length);
    for (const item of items) this.words.push(item);
    return address;
  }

  /** Missing cells read as zero. Trim trailing gaps from indexed tables
   * only, preserving the actual length of vectors such as field names. */
  sparse(items: number[]): number {
    while (items.at(-1) === 0) items.pop();
    return this.row(items);
  }

  index<T>(
    table: Record<string, T>,
    token: (key: string) => number,
    encode: (item: T, key: string) => number,
  ) {
    const entries: number[] = [];
    for (const [key, item] of Object.entries(table)) {
      const id = token(key);
      const data = encode(item, key);
      if (!data) continue;
      while (entries.length <= id) entries.push(0);
      entries[id] = data;
    }
    return this.row(entries);
  }

  /** One declaration fixes both storage order and accessor offsets. */
  layout<T, K extends number | string = number>(
    columns: Record<string, (item: T, key: K) => number>,
  ) {
    const encoders = Object.values(columns);
    return {
      encode: (item: T, key: K): number =>
        this.sparse(encoders.map((encode) => encode(item, key))),
      accessors(source: { address: string } | string): string {
        const [params, address] =
          typeof source === "object"
            ? ["i32", `(call $meta.get ${source.address} (local.get 0))`]
            : [
                "i32 i32",
                `(call $meta.get (call $${source} (local.get 0)) (local.get 1))`,
              ];
        return Object.keys(columns)
          .map(
            (name, column) =>
              `(func $${name} (param ${params}) (result i32)
                (call $meta.get ${address} (i32.const ${column})))`,
          )
          .join("\n");
      },
    };
  }

  emit(strings: readonly string[], stringType: number, lazy = false): string {
    const encoder = new TextEncoder();
    const offsets = [0];
    const chunks = strings.map((value) => {
      const bytes = encoder.encode(value);
      offsets.push(offsets.at(-1)! + bytes.length);
      return escapedBytes(bytes);
    });
    const offsetsRow = this.address(this.row(offsets), 1);
    const narrow =
      !this.relocatable && this.words.every((word) => word <= 65535);
    const bytes = littleEndian(
      this.relocatable ? [0, 0, 0, 0, 0, 0, 8, 0] : this.words,
      narrow,
    );
    const array = narrow ? "$Meta16" : "$Ints";
    const load = narrow ? "array.get_u" : "array.get";
    const wordCount = this.relocatable
      ? "(array.get $Ints (array.new_data $Ints $meta.rows (i32.const 24) (i32.const 1)) (i32.const 0))"
      : `(i32.const ${this.words.length})`;
    const stringCount = this.relocatable
      ? `(i32.sub (call $meta.word ${offsetsRow}) (i32.const 1))`
      : `(i32.const ${strings.length})`;
    return `
      ${narrow || this.relocatable ? "(type $Meta16 (array (mut i16)))" : ""}
      (data $meta.rows "${escapedBytes(bytes)}")
      (data $meta.strings "${this.relocatable ? "" : chunks.join("")}")
      (global $meta.words (mut (ref null ${array})) (ref.null ${array}))
      (global $meta.bytes (mut (ref null $Bytes)) (ref.null $Bytes))
      (func $meta.init
        (global.set $meta.words
          (array.new_data ${array} $meta.rows (i32.const 0) ${wordCount}))
        (global.set $meta.bytes
          (array.new_data $Bytes $meta.strings (i32.const 0) ${this.address(offsets.at(-1)!, 7)}))
        (data.drop $meta.rows)
        (data.drop $meta.strings))
      ${this.relocatable ? compactAccessors : ""}
      ${lazy ? "" : "(start $meta.init)"}
      (func $meta.word (param i32) (result i32)
        (${load} ${array} (global.get $meta.words) (local.get 0)))
      (func $meta.get (param $row i32) (param $index i32) (result i32)
        (if (result i32) (i32.lt_u (local.get $index) (call $meta.word (local.get $row)))
          (then
            (call $meta.word
              (i32.add (i32.add (local.get $row) (local.get $index)) (i32.const 1))))
          (else (i32.const 0))))
      (func $meta.find (param $row i32) (param $key i32) (result i32)
        (local $i i32)
        (local.set $i (call $meta.word (local.get $row)))
        (loop $search
          (if (i32.eqz (local.get $i)) (then (return (i32.const 0))))
          (local.set $i (i32.sub (local.get $i) (i32.const 2)))
          (if (i32.eq (call $meta.get (local.get $row) (local.get $i)) (local.get $key))
            (then
              (return (call $meta.get (local.get $row) (i32.add (local.get $i) (i32.const 1))))))
          (br $search))
        unreachable)
      (func $literal (param $token i32) (result eqref) (local $offset i32)
        ${lazy || this.relocatable ? "(if (ref.is_null (global.get $meta.bytes)) (then (call $meta.init)))" : ""}
        (if (i32.ge_u (local.get $token) ${stringCount})
          (then (local.set $token (i32.const 0))))
        (local.set $offset (call $meta.get ${offsetsRow} (local.get $token)))
        (call $text (i32.const ${stringType}) (global.get $meta.bytes) (local.get $offset)
          (i32.sub
            (call $meta.get ${offsetsRow} (i32.add (local.get $token) (i32.const 1)))
            (local.get $offset))))
    `;
  }
}

// In a shared object the image width is known only at final link. The
// linker selects these two bodies together and prunes the unused pair.
// Root 6 is the number of words, root 7 the number of UTF-8 bytes.
const compactAccessors = `
  (global $meta.short (mut (ref null $Meta16)) (ref.null $Meta16))
  (func $meta.init16
    (global.set $meta.short
      (array.new_data $Meta16 $meta.rows (i32.const 0)
        (array.get_u $Meta16
          (array.new_data $Meta16 $meta.rows (i32.const 12) (i32.const 1))
          (i32.const 0))))
    (global.set $meta.bytes
      (array.new_data $Bytes $meta.strings (i32.const 0)
        (call $meta.word (i32.const 7))))
    (data.drop $meta.rows)
    (data.drop $meta.strings))
  (func $meta.word16 (param i32) (result i32)
    (array.get_u $Meta16 (global.get $meta.short) (local.get 0)))`;

function littleEndian(words: readonly number[], narrow: boolean) {
  const width = narrow ? 2 : 4;
  const bytes = new Uint8Array(words.length * width);
  const data = new DataView(bytes.buffer);
  words.forEach((word, i) => {
    if (narrow) data.setUint16(i * width, word, true);
    else data.setUint32(i * width, word, true);
  });
  return bytes;
}

// Never interpolate program text into WAT, even inside a quoted string.
const escapes = Array.from(
  { length: 256 },
  (_, i) => "\\" + i.toString(16).padStart(2, "0"),
);
function escapedBytes(bytes: Uint8Array): string {
  let escaped = "";
  for (const byte of bytes) escaped += escapes[byte];
  return escaped;
}
