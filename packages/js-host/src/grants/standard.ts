import type { Clock } from "../runtime/clock.js";
import { handler } from "./operations.js";
import type { CapabilityGrant, OperationGrant } from "./types.js";

import { Exit, Input, Output, Stderr, Time } from "./standard.generated.js";

export function output(write: (text: string) => void): OperationGrant {
  return Output.write(write);
}

export function stderr(write: (text: string) => void): OperationGrant {
  return Stderr.write(write);
}

/** End only this invocation. The embedding process owns its exit status. */
export function exit(): OperationGrant {
  return handler(Exit.exit, (control, code) => control.exit(code));
}

type Line = string | null | undefined;
export function input(
  read: (signal: AbortSignal) => Line | Promise<Line>,
): OperationGrant {
  return handler(Input.readLine, async (control) => {
    const line = await read(control.signal);
    return control.resume(
      line == null ? { $variant: "None" } : { $variant: "Some", value: line },
    );
  });
}

export function time(clock: Clock): CapabilityGrant {
  const sleep = clock.sleepMillis.bind(clock);
  const operations = [
    handler(Time.sleep, async (control, value) => {
      const ms = Number(value);
      if (!Number.isSafeInteger(ms) || ms < 0)
        throw new RangeError("Invalid sleep duration");
      await sleep(ms, control.signal);
      return control.resume();
    }),
  ];
  if (clock.monotonicNowMillis)
    operations.push(Time.monotonicNow(clock.monotonicNowMillis.bind(clock)));
  if (clock.systemNowMillis)
    operations.push(Time.systemNow(clock.systemNowMillis.bind(clock)));
  return {
    kind: "capability",
    id: Time.id,
    operations,
    scheduleTask: clock.scheduleTask?.bind(clock),
  };
}
