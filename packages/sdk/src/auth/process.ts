import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import type { AuthRequest, AuthResponse, AuthService } from "./service.js";

/** Run the native auth engine on private pipes. No credentials in argv,
 * environment variables or error messages. The owner must close it. */
export function openAuthService({
  binary,
  config,
}: {
  binary: string;
  config: unknown;
}): ManagedAuthService {
  if (!isAbsolute(binary))
    throw new TypeError("Expected an absolute auth executable path");
  const init = frame({ id: 0, config });
  const child = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  const pending = new Map<number, Pending>();
  let sequence = 0;
  let closing = false;

  function stop() {
    closing = true;
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(unavailable());
    }
    pending.clear();
    if (!child.killed && child.exitCode === null && child.signalCode === null)
      child.kill();
  }

  child.once("error", stop);
  child.stdin.once("error", stop);
  child.stdout.once("error", stop);
  child.once("close", stop);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.once("error", stop);
  lines.on("line", (line) => {
    try {
      const { id, reply } = JSON.parse(line);
      const call = pending.get(id);
      if (!call) return stop();
      pending.delete(id);
      clearTimeout(call.timer);
      if (reply && typeof reply.result === "object" && reply.result !== null)
        call.resolve(reply);
      else call.reject(unavailable());
    } catch {
      stop();
    }
  });

  function send(id: number, message: string): Promise<AuthResponse> {
    if (closing || pending.size >= 32) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(stop, 60_000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(message);
    });
  }

  const ready = send(0, init).then(
    () => undefined,
    () => {
      stop();
      throw new Error(
        "Could not initialize the Voyd authentication provider. Check the executable, private store and configuration.",
      );
    },
  );
  return {
    ready,
    async handle(request: AuthRequest) {
      await ready;
      const id = ++sequence;
      // The envelope must still parse if serde rejects a caller's JSON.
      return send(id, frame({ id, request: JSON.stringify(request) }));
    },
    async close() {
      if (!closing) {
        closing = true;
        child.stdin.end();
      }
      const timer = setTimeout(stop, 5000);
      await closed;
      clearTimeout(timer);
    },
  };
}

export type ManagedAuthService = AuthService & {
  ready: Promise<void>;
  close(): Promise<void>;
};

type Pending = {
  resolve: (reply: AuthResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

function unavailable() {
  return new Error("Authentication provider unavailable");
}

function frame(value: unknown) {
  const line = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(line) > 2 * 1024 * 1024)
    throw new RangeError("Authentication request too large");
  return line;
}
