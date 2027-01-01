import type {
  CollectionReadHandlers,
  VersionedScanHandlers,
  CollectionWriteHandlers,
} from "@voyd-lang/js-host";

// Derive the provider types from the generated Voyd contract. Every adapter
// operates on the same bytes, regardless of the codec selected by the caller.
export type Scan = Parameters<CollectionReadHandlers["scan"]>[1];
export type Change = Parameters<CollectionWriteHandlers["commit"]>[0][number];
type Get = Awaited<ReturnType<CollectionReadHandlers["get"]>>;
type ScanResult = Awaited<ReturnType<CollectionReadHandlers["scan"]>>;
export type StoreErrorCode = Extract<
  Get,
  { $variant: "Err" }
>["error"]["$variant"];
export type Versioned = Extract<
  Extract<Get, { $variant: "Ok" }>["value"],
  { $variant: "Some" }
>["value"];
export type VersionedPage = Extract<
  Awaited<ReturnType<VersionedScanHandlers["scanVersioned"]>>,
  { $variant: "Ok" }
>["value"];
export type Page = Extract<ScanResult, { $variant: "Ok" }>["value"];

export const ok = <T>(value: T) => ({ $variant: "Ok", value }) as const;
export const optional = <T>(value: T | undefined) =>
  value === undefined
    ? ({ $variant: "None" } as const)
    : ({ $variant: "Some", value } as const);

class StoreFailure extends Error {
  constructor(readonly code: StoreErrorCode) {
    super(code);
  }
}

export function fail(code: StoreErrorCode): never {
  throw new StoreFailure(code);
}

/** Return wire errors without leaking database paths, keys or host messages. */
export function failure(error: unknown) {
  const code = errorCode(error);
  return { $variant: "Err", error: { $variant: code } } as const;
}

function errorCode(error: unknown): StoreErrorCode {
  if (error instanceof StoreFailure) return error.code;
  if (error && typeof error === "object" && "name" in error) {
    switch (error.name) {
      case "SecurityError":
      case "NotAllowedError":
        return "Denied";
      case "QuotaExceededError":
        return "QuotaExceeded";
      case "InvalidStateError":
      case "NotSupportedError":
        return "Unavailable";
      case "ConstraintError":
        return "Conflict";
    }
  }
  return "Failed";
}

export const maxValueBytes = 8 * 1024 * 1024;
export const maxKeyBytes = 384;
const encoder = new TextEncoder();

function identifier(value: string, limit: number) {
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > limit ||
    !value.isWellFormed()
  )
    return;
  const bytes = encoder.encode(value);
  return bytes.length <= limit ? bytes : undefined;
}

export function validateNamespace(namespace: string): void {
  if (!identifier(namespace, 32))
    throw new TypeError("Expected a storage namespace of 1 to 32 UTF-8 bytes");
}

/** Snapshot the host allowlist before giving any grant to the guest. */
export function collectionNames(names: readonly string[]): ReadonlySet<string> {
  if (!Array.isArray(names))
    throw new TypeError("Expected an array of storage collections");
  const allowed = new Set(names);
  if (allowed.size !== names.length)
    throw new TypeError("Expected distinct storage collections");
  for (const name of allowed) {
    if (!identifier(name, 64))
      throw new TypeError(
        "Expected storage collection names of 1 to 64 UTF-8 bytes",
      );
  }
  return allowed;
}

export function validateCollection(
  collection: string,
  allowed: ReadonlySet<string>,
): void {
  if (!allowed.has(collection)) fail("Denied");
}

export function validateKey(key: string): Uint8Array<ArrayBuffer> {
  return identifier(key, maxKeyBytes) ?? fail("InvalidKey");
}

export function validateText(value: string): void {
  if (typeof value !== "string") fail("Failed");
  if (value.length > maxValueBytes) fail("LimitExceeded");
  if (!value.isWellFormed()) fail("Failed");
  if (encoder.encode(value).length > maxValueBytes) fail("LimitExceeded");
}

export function validateChanges(
  changes: readonly Change[],
  allowed: ReadonlySet<string>,
): void {
  if (changes.length > 1000) fail("LimitExceeded");
  let total = 0;
  for (const change of changes) {
    validateCollection(change.collection, allowed);
    validateKey(change.key);
    if (change.$variant === "Insert" || change.$variant === "Put") {
      if (!(change.value instanceof Uint8Array)) fail("Failed");
      total += change.value.byteLength;
      if (change.value.byteLength > maxValueBytes || total > 2 * maxValueBytes)
        fail("LimitExceeded");
    }
  }
}

/** Every new write has a fresh revision, even after deletion and recreation. */
export function applyChange(
  change: Change,
  current: Versioned | undefined,
): Versioned | undefined {
  switch (change.$variant) {
    case "CheckRevision":
      if (!current || current.revision !== change.revision) fail("Conflict");
      return current;
    case "Remove":
      return undefined;
    case "Insert":
    case "Put": {
      if (change.$variant === "Insert" && current) fail("Conflict");
      const random = crypto.getRandomValues(new Uint8Array(16));
      const revision = Array.from(random, (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      return { revision, value: Uint8Array.from(change.value) };
    }
    default:
      fail("Failed");
  }
}
