import crypto, { randomBytes, timingSafeEqual } from "node:crypto";
import { grant } from "@voyd-lang/js-host";
import { Password, type PasswordHandlers } from "./operations.generated.js";
import { fail, ok } from "./result.js";

/** No disk, HTTP or key configuration. Use a narrower binding such as
 * Password.verify(passwordHandlers.verify) to grant just verification. */
export function passwordGrant() {
  return grant.capability(Password, passwordHandlers);
}

const defaults = { memory: 19456, passes: 2, parallelism: 1 };
type Params = typeof defaults;
const maxBytes = 65536;

// The minimum supported CLI is Node 26. The monorepo also builds packages
// against older Node declaration files that predate the asynchronous KDF.
const { argon2 } = crypto as typeof crypto & {
  argon2(
    algorithm: "argon2id",
    params: Params & {
      message: string;
      nonce: Buffer;
      tagLength: number;
    },
    done: (error: Error | null, key: Buffer) => void,
  ): void;
};

export const passwordHandlers: PasswordHandlers = {
  async hash(secret) {
    if (Buffer.byteLength(secret) > maxBytes) return fail("InvalidInput");
    return withSlot(async () => {
      const salt = randomBytes(16);
      const hash = await derive(secret, salt, defaults);
      return ok(
        "$argon2id$v=19$m=19456,t=2,p=1$" + encode(salt) + "$" + encode(hash),
      );
    });
  },
  async verify(secret, encoded) {
    if (Buffer.byteLength(secret) > maxBytes) return fail("Rejected");
    const record =
      encoded.$variant === "Some" ? parse(encoded.value) : undefined;
    if (encoded.$variant === "Some" && !record) return fail("InvalidRecord");
    return withSlot(async () => {
      const result = await derive(
        secret,
        record?.salt ?? randomBytes(16),
        record?.params ?? defaults,
      );
      const equal = timingSafeEqual(result, record?.hash ?? Buffer.alloc(32));
      return ok(!!record && equal);
    });
  },
  needsRehash(encoded) {
    const record = parse(encoded);
    if (!record) return fail("InvalidRecord");
    const { memory, passes } = record.params;
    return ok(memory < defaults.memory || passes < defaults.passes);
  },
};

// A corrupt database row cannot request arbitrary memory or CPU. Only v19
// Argon2id PHC strings with canonical decimal and base64 fields are accepted.
function parse(encoded: string) {
  if (encoded.length > 160) return;
  const parts =
    /^\$argon2id\$v=19\$m=([1-9]\d{3,4}),t=([1-4]),p=([1-4])\$([a-zA-Z0-9+/]{22,43})\$([a-zA-Z0-9+/]{43})$/.exec(
      encoded,
    );
  if (!parts || parts[0] !== encoded) return;
  const memory = Number(parts[1]);
  if (memory < 8192 || memory > 65536) return;
  const salt = Buffer.from(parts[4], "base64");
  const hash = Buffer.from(parts[5], "base64");
  if (encode(salt) !== parts[4] || encode(hash) !== parts[5]) return;
  return {
    salt,
    hash,
    params: { memory, passes: Number(parts[2]), parallelism: Number(parts[3]) },
  };
}

function encode(bytes: Buffer) {
  return bytes.toString("base64").replace(/=+$/, "");
}

function derive(message: string, nonce: Buffer, params: Params) {
  return new Promise<Buffer>((resolve, reject) => {
    argon2(
      "argon2id",
      { ...params, message, nonce, tagLength: 32 },
      (err, hash) => (err ? reject(err) : resolve(hash)),
    );
  });
}

// Bound outstanding libuv work per isolate, including cancelled callers whose
// native work is still running. Never release a permit on client disconnect.
let outstanding = 0;
async function withSlot<T>(work: () => Promise<T>) {
  if (outstanding >= 4) return fail("RateLimited");
  outstanding++;
  try {
    return await work();
  } catch {
    return fail("Unavailable");
  } finally {
    outstanding--;
  }
}
