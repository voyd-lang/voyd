import {
  fail,
  maxKeyBytes,
  maxValueBytes,
  validateKey,
  type Page,
  type VersionedPage,
  type Scan,
} from "./protocol.js";

type Bound = Uint8Array<ArrayBuffer>;
type ScanOptions = {
  namespace: string;
  collection: string;
  query: Scan;
};

/** Compile once into a byte range for a database cursor. Read one row beyond
 * the page to determine whether a continuation actually exists. */
export function prepareScan({ namespace, collection, query }: ScanOptions) {
  const { start, end, prefix, after, limit, reverse } = query;
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    fail("InvalidRange");
  let lower = bound(start ?? "");
  let lowerOpen = false;
  let upper = end === undefined ? undefined : bound(end);
  if (upper && compareBytes(lower, upper) > 0) fail("InvalidRange");

  const bytes = bound(prefix ?? "");
  if (bytes.length) {
    if (compareBytes(lower, bytes) < 0) lower = bytes;
    // A valid UTF-8 byte is always < 255. This exclusive endpoint need
    // not itself be UTF-8, so keep it binary all the way to the database.
    const next = bytes.slice();
    next[next.length - 1]++;
    if (!upper || compareBytes(next, upper) < 0) upper = next;
  }

  const token = (key: string) =>
    encodeCursor([1, namespace, collection, prefix, start, end, reverse, key]);
  if (after !== undefined) {
    const last = decodeCursor(after);
    if (token(last) !== after) fail("InvalidCursor");
    const pivot = validateKey(last);
    if (
      compareBytes(pivot, lower) < 0 ||
      (upper && compareBytes(pivot, upper) >= 0)
    )
      fail("InvalidCursor");
    if (reverse) upper = pivot;
    else {
      lower = pivot;
      lowerOpen = true;
    }
  }

  const entries: { key: string; value: Uint8Array }[] = [];
  const revisions: string[] = [];
  let size = 0;
  let next: string | undefined;
  return {
    empty: upper !== undefined && compareBytes(lower, upper) >= 0,
    lower,
    lowerOpen,
    upper,
    reverse,
    add(key: Uint8Array, value: Uint8Array, revision?: string): boolean {
      if (entries.length === limit || size + value.byteLength > maxValueBytes) {
        if (!entries.length) fail("LimitExceeded");
        next = token(entries[entries.length - 1].key);
        return false;
      }
      size += value.byteLength;
      if (revision !== undefined) revisions.push(revision);
      entries.push({ key: decoder.decode(key), value: Uint8Array.from(value) });
      return true;
    },
    finishVersioned(): VersionedPage {
      if (entries.length !== revisions.length) fail("Failed");
      const rows = entries.map((row, index) => ({
        ...row,
        revision: revisions[index],
      }));
      return next === undefined ? { entries: rows } : { entries: rows, next };
    },
    finish(): Page {
      return next === undefined ? { entries } : { entries, next };
    },
  };
}

export function compareBytes(left: Uint8Array, right: Uint8Array) {
  const len = Math.min(left.length, right.length);
  for (let i = 0; i < len; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return left.length - right.length;
}

const encoder = new TextEncoder();
// U+FEFF is a valid first character of a key.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function bound(value: string): Bound {
  if (
    typeof value !== "string" ||
    value.length > maxKeyBytes ||
    !value.isWellFormed()
  )
    fail("InvalidRange");
  const bytes = encoder.encode(value);
  if (bytes.length > maxKeyBytes) fail("InvalidRange");
  return bytes;
}

// Cursors are untrusted, portable positions. Recheck authority and bounds
// on every request. A cursor never carries a grant or a database handle.
function encodeCursor(parts: unknown[]) {
  return btoa(String.fromCharCode(...encoder.encode(JSON.stringify(parts))))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function decodeCursor(encoded: string): string {
  try {
    // Worst case is six JSON escape bytes per input byte plus base64.
    if (encoded.length > 16384) fail("InvalidCursor");
    const raw = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
    const data: unknown = JSON.parse(
      decoder.decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))),
    );
    if (!Array.isArray(data) || data.length !== 8) fail("InvalidCursor");
    validateKey(data[7]);
    return data[7];
  } catch {
    fail("InvalidCursor");
  }
}
