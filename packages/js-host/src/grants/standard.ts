import type { Clock as RuntimeClock } from "../runtime/clock.js";
import { handler } from "./operations.js";
import type { CapabilityGrant, OperationGrant } from "./types.js";

import {
  Clock,
  Exit,
  Input,
  Output,
  Sleep,
  Stderr,
} from "./standard.generated.js";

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

/** The scheduler travels with Sleep. A timer alone grants no clock readings. */
export function time(clock: RuntimeClock): CapabilityGrant[] {
  const sleep = clock.sleepMillis.bind(clock);
  const timer = handler(Sleep.sleep, async (control, value) => {
    const ms = Number(value);
    if (!Number.isSafeInteger(ms) || ms < 0)
      throw new RangeError("Invalid sleep duration");
    await sleep(ms, control.signal);
    return control.resume();
  });
  const grants: CapabilityGrant[] = [
    {
      kind: "capability",
      id: Sleep.id,
      operations: [timer],
      scheduleTask: clock.scheduleTask?.bind(clock),
    },
  ];
  const readings: OperationGrant[] = [];
  if (clock.monotonicNowMillis)
    readings.push(Clock.monotonicNow(clock.monotonicNowMillis.bind(clock)));
  if (clock.systemNowMillis)
    readings.push(Clock.systemNow(clock.systemNowMillis.bind(clock)));
  if (readings.length)
    grants.push({ kind: "capability", id: Clock.id, operations: readings });
  return grants;
}
