import type { Clock as RuntimeClock } from "../runtime/clock.js";
import { handler } from "./operations.js";
import type { CapabilityGrant, OperationGrant } from "./types.js";

import {
  Clock,
  Exit,
  Input,
  Output,
  ReadStdin,
  WriteStdout,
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

type Chunk = Uint8Array | null | undefined;

/** Unstable. Return a nonempty chunk of at most max bytes, or nullish at EOF. */
export function inputBytes(
  read: (max: number, signal: AbortSignal) => Chunk | Promise<Chunk>,
): OperationGrant {
  return handler(ReadStdin.readBytes, async (control, max) => {
    if (max <= 0)
      return control.resume(ioError("EINVAL", "Expected a positive read size"));
    const { signal } = control;
    let bytes: Chunk;
    try {
      bytes = await read(max, signal);
    } catch {
      signal.throwIfAborted();
      return control.resume(ioError("EIO", "Could not read standard input"));
    }
    if (bytes != null && (!bytes.byteLength || bytes.byteLength > max))
      return control.resume(
        ioError("EIO", "Reader returned an invalid chunk size"),
      );
    return control.resume({
      $variant: "Ok",
      value:
        bytes == null
          ? { $variant: "None" }
          : { $variant: "Some", value: bytes },
    });
  });
}

/** Unstable. Resolve after accepting the entire chunk, including any backpressure. */
export function outputBytes(
  write: (bytes: Uint8Array, signal: AbortSignal) => void | Promise<void>,
): OperationGrant {
  return handler(WriteStdout.writeBytes, async (control, bytes) => {
    const { signal } = control;
    const size = bytes.byteLength;
    try {
      if (size) await write(bytes, signal);
    } catch {
      signal.throwIfAborted();
      return control.resume(ioError("EIO", "Could not write standard output"));
    }
    return control.resume({ $variant: "Ok", value: size });
  });
}

function ioError(code: string, message: string) {
  return { $variant: "Err", error: { code, message } } as const;
}

/** The scheduler travels with Sleep. A timer alone grants no clock readings. */
export function sleep(
  clock: Pick<RuntimeClock, "sleepMillis" | "scheduleTask">,
): CapabilityGrant {
  const sleep = clock.sleepMillis.bind(clock);
  const timer = handler(Sleep.sleep, async (control, value) => {
    const ms = Number(value);
    if (!Number.isSafeInteger(ms) || ms < 0)
      throw new RangeError("Invalid sleep duration");
    await sleep(ms, control.signal);
    return control.resume();
  });
  return {
    kind: "capability",
    id: Sleep.id,
    operations: [timer],
    scheduleTask: clock.scheduleTask?.bind(clock),
  };
}

type Readings = Pick<RuntimeClock, "monotonicNowMillis" | "systemNowMillis">;

export function clock(source: Readings): CapabilityGrant {
  const readings: OperationGrant[] = [];
  if (source.monotonicNowMillis)
    readings.push(Clock.monotonicNow(source.monotonicNowMillis.bind(source)));
  if (source.systemNowMillis)
    readings.push(Clock.systemNow(source.systemNowMillis.bind(source)));
  if (!readings.length) throw new Error("Expected at least one clock reading");
  return { kind: "capability", id: Clock.id, operations: readings };
}

export function time(source: RuntimeClock): CapabilityGrant[] {
  const grants = [sleep(source)];
  if (source.monotonicNowMillis || source.systemNowMillis)
    grants.push(clock(source));
  return grants;
}
