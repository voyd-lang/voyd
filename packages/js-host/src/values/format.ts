import type { TypeInfo } from "@voyd-lang/lib/abi.js";
import type { Primitive } from "../contract.js";
import { typeOf } from "./core.js";

const maxDepth = 6;
const maxItems = 32;
const maxLength = 4096;

/** Scalar interpolations are exact. Only generated compound displays are
 * abbreviated. Consult the declared type, never enumerate JS properties. */
export const interpolate: Primitive = (ctx, site, args) =>
  args
    .map((value: unknown, index) => {
      if (value == null) return "void";
      if (typeof value === "function") return "<function>";
      if (typeof value !== "object") return String(value);
      if (value instanceof Uint8Array && typeOf(value) === "StringSlice")
        return String(value);
      const output = new Display(ctx.artifact.types);
      output.write(value, site.types?.[index] ?? site.inputs[index], 0);
      return output.result();
    })
    .join("");

class Display {
  private text = "";

  constructor(private readonly types: Record<string, TypeInfo>) {}

  result(): string {
    if (this.text.length <= maxLength) return this.text;
    // Leave one code unit for the ellipsis and preserve surrogate pairs.
    const cut = maxLength - 1;
    const last = this.text.charCodeAt(cut - 1);
    const paired = last >= 0xd800 && last <= 0xdbff;
    return this.text.slice(0, cut - Number(paired)) + "…";
  }

  write(value: unknown, type: string, depth: number): void {
    if (this.full) return;
    if (value == null) return this.append("void");
    if (typeof value === "string") return this.quote(value);
    if (typeof value === "function") return this.append("<function>");
    if (typeof value !== "object") return this.append(String(value));
    if (depth === maxDepth) return this.append("…");
    if (value instanceof Uint8Array && typeOf(value) === "StringSlice") {
      const bytes = value.subarray(0, maxLength);
      const more = bytes.length < value.length;
      const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes, {
        stream: more,
      });
      return this.quote(text + (more ? "…" : ""));
    }
    const declared = this.types[type];
    const info =
      declared?.kind === "union" ? this.types[typeOf(value)] : declared;
    if (!info) return this.append("<value>");
    if (info.kind === "fn") return this.append("<function>");
    if (info.kind === "record" || info.kind === "object")
      return this.fields(value as Record<string, unknown>, info, depth);
    if (
      info.kind === "tuple" ||
      (info.kind === "builtin" &&
        ["Array", "FixedArray", "Bytes"].includes(info.name))
    ) {
      if (Array.isArray(value) || value instanceof Uint8Array)
        return this.sequence(value, info, depth);
    }
    this.append("<" + info.name + ">");
  }

  private fields(
    value: Record<string, unknown>,
    info: TypeInfo,
    depth: number,
  ) {
    if (info.kind === "object") this.append(info.name + " ");
    this.append("{");
    const fields = info.fields ?? [];
    let count = 0;
    for (const field of fields) {
      if (field.private) continue;
      if (this.full) return;
      if (count === maxItems) {
        this.append(", …");
        break;
      }
      this.append((count++ ? ", " : " ") + field.name + ": ");
      const child = value[field.name];
      this.write(child, field.optional ? typeOf(child) : field.type, depth + 1);
    }
    this.append(count ? " }" : "}");
  }

  private sequence(
    items: unknown[] | Uint8Array,
    info: TypeInfo,
    depth: number,
  ) {
    const tuple = info.kind === "tuple";
    if (!tuple && info.name !== "Array") this.append(info.name);
    this.append(tuple ? "(" : "[");
    const n = Math.min(items.length, maxItems);
    for (let i = 0; i < n && !this.full; i++) {
      if (i) this.append(", ");
      this.write(items[i], info.args?.[tuple ? i : 0] ?? "i32", depth + 1);
    }
    if (items.length > n) this.append(", …");
    this.append(tuple ? ")" : "]");
  }

  private quote(value: string) {
    this.append(JSON.stringify(value.slice(0, maxLength)));
  }

  private append(part: string) {
    if (!this.full)
      this.text += part.slice(0, maxLength + 1 - this.text.length);
  }

  private get full() {
    return this.text.length > maxLength;
  }
}
