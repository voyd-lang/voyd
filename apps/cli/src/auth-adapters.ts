import { readFile } from "node:fs/promises";
import {
  OpenId,
  Password,
  Passkeys,
  Random,
  Lookup,
  ShortCodes,
  Totp,
  grant,
  type CapabilityGrant,
} from "@voyd-lang/sdk/grants";
import { parseFile, isOidc } from "./policy.js";

/** Selection never opens a database and the inspector never reads secret files. */
export async function openAuthAdapters(
  names: readonly string[],
  path?: string,
) {
  const {
    passwordGrant,
    tokenGrants,
    codeGrant,
    totpGrant,
    passkeyGrant,
    oidcGrants,
  } = await import("@voyd-lang/sdk/auth");
  const providers: CapabilityGrant[] = [passwordGrant(), ...tokenGrants()];
  const oidc = names.some(isOidc);
  let navigation: ReturnType<typeof oidcGrants> | undefined;
  const keyed = names.some((name) =>
    /^voyd\.auth\.(codes|totp)(\.|$)/.test(name),
  );
  const passkeys = names.some((name) =>
    /^voyd\.auth\.passkey(\.|$)/.test(name),
  );
  if ((keyed || passkeys || oidc) && !path)
    throw new Error(
      "Configure the selected operations with --auth-adapters <file>",
    );
  if (path) {
    try {
      const input = parseFile(await readFile(path));
      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input) ||
        Object.keys(input).some(
          (k) => !["key", "relyingParties", "providers"].includes(k),
        )
      )
        throw new TypeError();
      if (Object.hasOwn(input, "key")) {
        if (!("key" in input) || typeof input.key !== "string")
          throw new TypeError();
        providers.push(codeGrant(input.key), totpGrant(input.key));
      } else if (keyed) throw new TypeError();
      if (Object.hasOwn(input, "relyingParties")) {
        if (
          !("relyingParties" in input) ||
          !Array.isArray(input.relyingParties)
        )
          throw new TypeError();
        providers.push(passkeyGrant(input.relyingParties));
      } else if (passkeys) throw new TypeError();
      if (Object.hasOwn(input, "providers")) {
        if (
          !("providers" in input) ||
          !Array.isArray(input.providers) ||
          !("key" in input) ||
          typeof input.key !== "string"
        )
          throw new TypeError();
        navigation = oidcGrants(input.key, input.providers);
      } else if (oidc) throw new TypeError();
    } catch {
      throw new Error("Invalid auth adapter configuration");
    }
  }
  return { providers, navigation };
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
    grant.capability(OpenId, {
      prepare: unavailable,
      navigate: unavailable,
      check: unavailable,
      redeem: unavailable,
      cancel: unavailable,
    }),
    grant.capability(Passkeys, {
      register: unavailable,
      enroll: unavailable,
      start: unavailable,
      key: unavailable,
      verify: unavailable,
    }),
  ];
}
