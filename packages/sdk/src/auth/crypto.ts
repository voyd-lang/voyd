import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { grant } from "@voyd-lang/js-host";
import {
  Lookup,
  Random,
  ShortCodes,
  Totp,
  type TotpHandlers,
} from "./operations.generated.js";
import { fail, guarded, ok } from "./result.js";

/** Unkeyed digests are only for uniformly random 256-bit credentials. */
export function tokenGrants() {
  return [
    grant.capability(Random, {
      generate: () => guarded(() => ok(randomBytes(32).toString("base64url"))),
    }),
    grant.capability(Lookup, {
      digest: (domain, value) =>
        guarded(() => {
          if (!validText(domain, 256)) return fail("InvalidInput");
          const raw = decode(value, 32);
          if (!raw) return fail("Rejected");
          return ok(
            createHash("sha256")
              .update("voyd.auth.v2\0")
              .update(domain)
              .update("\0")
              .update(raw)
              .digest("base64url"),
          );
        }),
    }),
  ];
}

export function codeGrant(key: string) {
  const secret = derive(key, "codes");
  const tag = (id: string, code: string) =>
    createHmac("sha256", secret).update(id).update("\0").update(code).digest();
  return grant.capability(ShortCodes, {
    generate: (id) =>
      guarded(() => {
        if (!decode(id, 32)) return fail("InvalidInput");
        const value = String(randomInt(1000000)).padStart(6, "0");
        return ok({ value, verifier: tag(id, value).toString("base64url") });
      }),
    verify: (id, verifier, candidate) =>
      guarded(() => {
        const expected = decode(verifier, 32);
        if (!expected || !decode(id, 32)) return fail("InvalidRecord");
        return ok(
          digits(candidate) && timingSafeEqual(expected, tag(id, candidate)),
        );
      }),
  });
}

export function totpGrant(key: string) {
  const secret = derive(key, "totp");
  const handlers: TotpHandlers = {
    async enroll(issuer, label, binding) {
      if (
        !validText(issuer, 256) ||
        !validText(label, 256) ||
        !validText(binding, 1024) ||
        issuer.includes(":") ||
        label.includes(":")
      )
        return fail("InvalidInput");
      try {
        const { TOTP, Secret } = await import("otpauth");
        const seed = new Secret({ size: 20 });
        try {
          const uri = new TOTP({
            issuer,
            label,
            secret: seed,
            ...params,
          }).toString();
          return ok({ uri, sealed: seal(secret, binding, seed.bytes) });
        } finally {
          seed.bytes.fill(0);
        }
      } catch {
        return fail("Unavailable");
      }
    },
    async matchStep(sealed, binding, code, now) {
      if (!digits(code)) return fail("Rejected");
      if (now < 0n || now > 9007199254740991n) return fail("Unavailable");
      if (!validText(binding, 1024)) return fail("InvalidRecord");
      const raw = unseal(secret, binding, sealed, 20);
      if (!raw) return fail("InvalidRecord");
      try {
        const { TOTP, Secret } = await import("otpauth");
        const seed = new Secret({ buffer: Uint8Array.from(raw).buffer });
        try {
          const otp = new TOTP({ secret: seed, ...params });
          const current = now / 30000n;
          let accepted: bigint | undefined;
          for (let step = current - 1n; step <= current + 1n; step++) {
            if (step < 0n) continue;
            const candidate = otp.generate({
              timestamp: Number(step * 30000n),
            });
            if (timingSafeEqual(Buffer.from(candidate), Buffer.from(code)))
              accepted = step;
          }
          return accepted === undefined ? fail("Rejected") : ok(accepted);
        } finally {
          seed.bytes.fill(0);
        }
      } catch {
        return fail("Unavailable");
      } finally {
        raw.fill(0);
      }
    },
  };
  return grant.capability(Totp, handlers);
}

const params = { algorithm: "SHA1", digits: 6, period: 30 };
const digits = (code: string) => code.length === 6 && /^[0-9]+$/.test(code);

export function validText(text: string, limit: number) {
  return (
    !!text && Buffer.byteLength(text) <= limit && !/[\x00-\x1f\x7f]/.test(text)
  );
}

export function decode(value: string, size: number) {
  if (value.length !== Math.ceil((size * 4) / 3)) return;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === size && bytes.toString("base64url") === value
    ? bytes
    : undefined;
}

export function derive(master: string, purpose: string) {
  const root = decode(master, 32);
  if (!root) throw new TypeError("Expected a 32-byte base64url adapter key");
  try {
    return Buffer.from(
      hkdfSync("sha256", root, "", "voyd.auth." + purpose + ".v2", 32),
    );
  } finally {
    root.fill(0);
  }
}

export function seal(key: Buffer, binding: string, raw: Uint8Array) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(binding));
  return (
    "v2." +
    Buffer.concat([
      iv,
      cipher.update(raw),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64url")
  );
}

export function unseal(
  key: Buffer,
  binding: string,
  encoded: string,
  length?: number,
) {
  if (!encoded.startsWith("v2.") || encoded.length > 32768) return;
  const packed = encoded.slice(3);
  const data = decode(
    packed,
    length === undefined ? Math.floor((packed.length * 3) / 4) : length + 28,
  );
  if (!data || data.length < 28) return;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(binding));
    decipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([
      decipher.update(data.subarray(12, -16)),
      decipher.final(),
    ]);
  } catch {
    return;
  }
}
