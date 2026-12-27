import type {
  VoydExternalFunctionContract,
  VoydPackageAdapterInvocationContext,
} from "./adapter.js";
import { codec, Transfer, jsName } from "./component-codec.js";

type ComponentContext = VoydPackageAdapterInvocationContext & {
  perform?: (port: number, args: unknown[]) => unknown;
};

type Interface = Record<string, (...args: unknown[]) => unknown>;

/** Engine-specific typed step transport, isolated from platform providers
 * and from the application scheduler. Native async bindings can supply
 * another implementation of the same promise-returning method. */
export function componentTask(
  fn: VoydExternalFunctionContract,
  instantiate: () => Interface,
) {
  const key = jsName(fn.functionName);
  const resume = jsName("resume-" + fn.functionName);
  const lower = fn.params.map((p) => codec(p, true));
  const lift = codec(fn.result, false);
  const ports =
    fn.operations?.map((op) => ({
      inputs: op.params.map((p) => codec(p, false)),
      answer: codec(op.result, true),
    })) ?? [];
  return async function (this: ComponentContext, ...args: unknown[]) {
    if (args.length !== lower.length)
      throw new Error("Unexpected portable adapter arity");
    const budget = new Transfer();
    const inputs = lower.map((convert, i) => convert(args[i], budget));
    this.signal?.throwIfAborted();
    // The instance owns exactly one pending future. No global handle
    // table, cross-request reply or explicit guest destructor is needed.
    const api = instantiate();
    let step = api[key]!(...inputs);
    for (;;) {
      const { tag, val } = step as { tag: string; val?: unknown };
      if (tag === "done") return lift(val, new Transfer());
      const index = Number(tag.slice(2));
      const port = ports[index];
      if (!port || tag !== "op" + index || !this.perform)
        throw new Error("Undeclared or ungranted portable operation " + tag);
      const tuple = val === undefined ? [] : val;
      if (!Array.isArray(tuple) || tuple.length !== port.inputs.length)
        throw new Error("Unexpected portable operation arity");
      const read = new Transfer();
      const result = await this.perform(
        index,
        port.inputs.map((convert, i) => convert(tuple[i], read)),
      );
      this.signal?.throwIfAborted();
      step = api[resume]!({
        tag,
        val: port.answer(result, new Transfer()),
      });
    }
  };
}
