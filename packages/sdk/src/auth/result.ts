import type { PasswordHandlers } from "./operations.generated.js";

type ErrorCode = Extract<
  Awaited<ReturnType<PasswordHandlers["hash"]>>,
  { $variant: "Err" }
>["error"]["$variant"];

export const ok = <T>(value: T) => ({ $variant: "Ok", value }) as const;
export const fail = (code: ErrorCode) =>
  ({ $variant: "Err", error: { $variant: code } }) as const;

/** Never reflect a platform error containing private data into an application. */
export function guarded<T>(action: () => T) {
  try {
    return action();
  } catch {
    return fail("Unavailable");
  }
}
