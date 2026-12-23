import type { Names } from "./contract.js";
import { floatLimbs } from "./float-limbs.js";
import { decimalReader } from "./float-parse.js";
import { decimalWriter } from "./float-print.js";

/** Decimal conversion runs in the module, including when the only consumer
 * is string interpolation. The linker drops unused directions independently. */
export function floats(r: Names): string {
  return floatLimbs + decimalReader + decimalWriter(r);
}
