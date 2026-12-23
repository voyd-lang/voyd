import type { Names } from "./contract.js";
import { reader } from "./messagepack-reader.js";
import { writer } from "./messagepack-writer.js";

/**
 * The typed codec owns the schema, variant layout and custom methods.
 * MessagePack sees only the transport tree. Each operation owns a cursor
 * so that calls nested in a user codec cannot perturb an in-flight message.
 */
export function messagepack(r: Names): string {
  return `
    (func $mp.invalid (param $path eqref) (param $why i32) (result eqref)
      (call $codecError (i32.const ${r.id("InvalidEncoding")}) (local.get $path)
        (call $literal (i32.const ${r.id("one MessagePack value")}))
        (call $literal (local.get $why))))

    ${writer(r)}
    ${reader(r)}
  `;
}
