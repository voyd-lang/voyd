import type { Primitives } from "./contract.js";
import { arrayPrimitives } from "./values/array.js";
import { dequePrimitives } from "./values/deque.js";
import { corePrimitives } from "./values/core.js";
import { refPrimitives } from "./values/ref.js";
import { textPrimitives } from "./values/text.js";
import { equalityPrimitives } from "./values/equality.js";
import { tablePrimitives } from "./values/table.js";
import { iterationPrimitives } from "./values/iteration.js";

export {
  record,
  specialize,
  typeOf,
  variant,
  cell,
  copy,
  tuple,
  brand,
} from "./values/core.js";

export const valuePrimitives: Primitives = {
  ...corePrimitives,
  ...arrayPrimitives,
  ...dequePrimitives,
  ...refPrimitives,
  ...textPrimitives,
  ...equalityPrimitives,
  ...tablePrimitives,
  ...iterationPrimitives,
};
