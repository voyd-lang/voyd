import { dirname } from "node:path";
import { createInterface, type Interface } from "node:readline";
import {
  loadVoydPackageAdapters,
  type Analysis,
  type RunOptions,
  type EffectHandler,
} from "@voyd-lang/sdk";
import { systemClock } from "@voyd-lang/sdk/js-host";
import type { Options } from "./commands.js";
import { reportError } from "./diagnostics.js";

type Permissions = Pick<
  Options,
  | "allowAdapter"
  | "allowInput"
  | "allowOutput"
  | "allowTime"
  | "allowCapability"
  | "debug"
  | "runWasm"
> & {
  wasm?: Uint8Array;
  machineOutput?: boolean;
  sources?: Analysis["sources"];
  request?: boolean;
};
type Grants = Pick<
  RunOptions,
  "handlers" | "adapters" | "clock" | "capabilities" | "onDetachedFailure"
>;

/** Build only the capabilities explicitly selected for this execution. */
export const withGrants = async <T>(
  path: string,
  permissions: Permissions,
  execute: (options: Grants) => Promise<T>,
): Promise<T> => {
  const handlers: Record<string, EffectHandler> = {};
  const adapters = permissions.allowAdapter.length
    ? await loadVoydPackageAdapters({
        startDir: dirname(path),
        interfaceIds: permissions.allowAdapter,
        wasm: permissions.wasm,
      })
    : [];
  if (permissions.allowOutput) {
    handlers["voyd.std.output.write"] = (control, text) => {
      if (typeof text !== "string")
        throw new TypeError("Output.write expects text");
      const stream = permissions.machineOutput
        ? process.stderr
        : process.stdout;
      stream.write(text);
      return control.resume();
    };
  }
  let lines: Interface | undefined;
  let input: AsyncIterator<string> | undefined;
  if (permissions.allowInput) {
    handlers["voyd.std.input.read_line"] = async (control) => {
      lines ??= createInterface({ input: process.stdin, crlfDelay: Infinity });
      input ??= lines[Symbol.asyncIterator]();
      const line = await input.next();
      return control.resume(
        line.done
          ? { $variant: "None" }
          : { $variant: "Some", value: line.value },
      );
    };
  }
  try {
    return await execute({
      handlers,
      adapters,
      capabilities: permissions.allowCapability,
      clock: permissions.allowTime ? systemClock : undefined,
      onDetachedFailure: (error) => {
        console.error("Detached task failed");
        reportError(error, {
          debug: permissions.debug,
          showSource: !permissions.runWasm,
          sources: permissions.sources,
          wasm: permissions.wasm,
          request: permissions.request,
        });
      },
    });
  } finally {
    lines?.close();
  }
};
