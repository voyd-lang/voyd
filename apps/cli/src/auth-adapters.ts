import { readFile } from "node:fs/promises";
import {
  Password,
  Random,
  Lookup,
  ShortCodes,
  Totp,
  grant,
  type CapabilityGrant,
} from "@voyd-lang/sdk/grants";
import { parseFile } from "./policy.js";

/** Selection never opens a database and the inspector never reads secret files. */
export async function openAuthAdapters(
  names: readonly string[],
  path?: string,
): Promise<CapabilityGrant[]> {
  const { passwordGrant, tokenGrants, codeGrant, totpGrant } =
    await import("@voyd-lang/sdk/auth");
  const providers = [passwordGrant(), ...tokenGrants()];
  if (
    names.some((name) => /^voyd\.auth\.(codes|totp)(\.|$)/.test(name)) &&
    !path
  )
    throw new Error("Keyed auth adapters require --auth-adapters <file>");
  if (path) {
    try {
      const input = parseFile(await readFile(path));
      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).some((k) => k !== "key") ||
        !Object.hasOwn(input, "key") ||
        !("key" in input) ||
        typeof input.key !== "string"
      )
        throw new TypeError();
      providers.push(codeGrant(input.key), totpGrant(input.key));
    } catch {
      throw new Error("Invalid auth adapter configuration");
    }
  }
  return providers;
}

export function inspectAuthAdapters() {
  function unavailable(): never {
    throw new Error("Inspection cannot execute an adapter");
  }
  return [
    grant.capability(Password, {
      hash: unavailable,
      verify: unavailable,
      needsRehash: unavailable,
    }),
    grant.capability(Random, { generate: unavailable }),
    grant.capability(Lookup, { digest: unavailable }),
    grant.capability(ShortCodes, {
      generate: unavailable,
      verify: unavailable,
    }),
    grant.capability(Totp, { enroll: unavailable, matchStep: unavailable }),
  ];
}
