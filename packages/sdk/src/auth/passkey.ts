import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { grant } from "@voyd-lang/js-host";
import { Passkeys, type PasskeysHandlers } from "./operations.generated.js";
import { decode, validText } from "./crypto.js";
import { fail, ok } from "./result.js";

/** One exact origin per named RP. The RP ID is its hostname. */
export function passkeyGrant(parties: readonly RelyingParty[]) {
  const registered = new Map<string, Party>();
  if (!Array.isArray(parties) || !parties.length)
    throw new TypeError("Expected relying parties");
  for (const value of parties) {
    const party = validateParty(value);
    if (registered.has(party.name))
      throw new TypeError("Duplicate relying party");
    registered.set(party.name, party);
  }

  const handlers: PasskeysHandlers = {
    async register(name, handle, label, displayName) {
      const party = registered.get(name);
      if (!party) return fail("Forbidden");
      const bytes = decode(handle, 32);
      if (!bytes || !validText(label, 256) || !validText(displayName, 256))
        return fail("InvalidInput");
      try {
        const { generateRegistrationOptions } =
          await import("@simplewebauthn/server");
        const options = await generateRegistrationOptions({
          rpName: name,
          rpID: party.id,
          userName: label,
          userDisplayName: displayName,
          userID: Uint8Array.from(bytes.subarray(0, 16)),
          timeout: 120000,
          attestationType: "none",
          authenticatorSelection: {
            residentKey: "required",
            requireResidentKey: true,
            userVerification: "required",
          },
        });
        return ceremony(party, options, options.user.id);
      } catch {
        return fail("Unavailable");
      }
    },
    async start(name) {
      const party = registered.get(name);
      if (!party) return fail("Forbidden");
      try {
        const { generateAuthenticationOptions } =
          await import("@simplewebauthn/server");
        const options = await generateAuthenticationOptions({
          rpID: party.id,
          timeout: 120000,
          userVerification: "required",
          allowCredentials: [],
        });
        return ceremony(party, options);
      } catch {
        return fail("Unavailable");
      }
    },
    key(name, id) {
      const party = registered.get(name);
      if (!party) return fail("Forbidden");
      const raw = canonical(id, 1023);
      if (!raw) return fail("Rejected");
      return ok(
        createHash("sha256")
          .update("voyd.auth.credential.v2\0")
          .update(party.id)
          .update("\0")
          .update(raw)
          .digest("base64url"),
      );
    },
    async enroll(name, state, proof) {
      const party = registered.get(name);
      if (!party) return fail("Forbidden");
      const stored = readState(state, party);
      if (!stored?.handle || !decode(stored.handle, 16))
        return fail("InvalidRecord");
      const object = canonical(proof.attestation_object, 131072);
      if (
        !canonical(proof.id, 1023) ||
        !sameOrigin(proof.client_data_json, party) ||
        !object
      )
        return fail("Rejected");
      const platform = await Promise.all([
        import("@simplewebauthn/server"),
        import("@simplewebauthn/server/helpers"),
      ]).catch(() => undefined);
      if (!platform) return fail("Unavailable");
      const [{ verifyRegistrationResponse }, { decodeAttestationObject }] =
        platform;
      try {
        // Only anonymous attestation was requested. Other formats may
        // trigger independent certificate or revocation-list lookups.
        const attestation = decodeAttestationObject(Uint8Array.from(object));
        const statement = attestation.get("attStmt");
        if (
          attestation.get("fmt") !== "none" ||
          !(statement instanceof Map) ||
          statement.size !== 0
        )
          return fail("Rejected");
        const result = await verifyRegistrationResponse({
          response: {
            id: proof.id,
            rawId: proof.id,
            type: "public-key",
            clientExtensionResults: {},
            response: {
              clientDataJSON: proof.client_data_json,
              attestationObject: proof.attestation_object,
            },
          },
          expectedOrigin: party.origin,
          expectedRPID: party.id,
          expectedChallenge: stored.challenge,
          requireUserVerification: true,
          requireUserPresence: true,
        });
        if (!result.verified || !result.registrationInfo.userVerified)
          return fail("Rejected");
        const { credential, credentialDeviceType, credentialBackedUp } =
          result.registrationInfo;
        if (credential.id !== proof.id) return fail("Rejected");
        return ok({
          id: credential.id,
          handle: stored.handle,
          format,
          material: JSON.stringify({
            rp: party.id,
            publicKey: Buffer.from(credential.publicKey).toString("base64url"),
            counter: credential.counter,
            device: credentialDeviceType,
            backedUp: credentialBackedUp,
          }),
        });
      } catch {
        return fail("Rejected");
      }
    },
    async verify(name, state, credential, proof) {
      const party = registered.get(name);
      if (!party) return fail("Forbidden");
      const stored = readState(state, party);
      if (
        !stored ||
        stored.handle !== undefined ||
        credential.format !== format ||
        !decode(credential.handle, 16)
      )
        return fail("InvalidRecord");
      if (
        !canonical(proof.id, 1023) ||
        !sameOrigin(proof.client_data_json, party) ||
        credential.id !== proof.id ||
        credential.handle !== proof.user_handle ||
        !canonical(proof.authenticator_data, 65536) ||
        !canonical(proof.signature, 4096)
      )
        return fail("Rejected");
      const saved = readMaterial(credential.material, party);
      if (!saved) return fail("InvalidRecord");
      const platform = await import("@simplewebauthn/server").catch(
        () => undefined,
      );
      if (!platform) return fail("Unavailable");
      const { verifyAuthenticationResponse } = platform;
      try {
        const result = await verifyAuthenticationResponse({
          response: {
            id: proof.id,
            rawId: proof.id,
            type: "public-key",
            clientExtensionResults: {},
            response: {
              clientDataJSON: proof.client_data_json,
              authenticatorData: proof.authenticator_data,
              signature: proof.signature,
              userHandle: proof.user_handle,
            },
          },
          expectedOrigin: party.origin,
          expectedRPID: party.id,
          expectedChallenge: stored.challenge,
          requireUserVerification: true,
          credential: {
            id: credential.id,
            publicKey: Uint8Array.from(saved.key),
            counter: saved.data.counter,
          },
        });
        const info = result.authenticationInfo;
        if (
          !result.verified ||
          !info.userVerified ||
          info.credentialID !== proof.id ||
          info.credentialDeviceType !== saved.data.device ||
          ((info.newCounter || saved.data.counter) &&
            info.newCounter <= saved.data.counter)
        )
          return fail("Rejected");
        return ok({
          ...credential,
          material: JSON.stringify({
            ...saved.data,
            counter: info.newCounter,
            backedUp: info.credentialBackedUp,
          }),
        });
      } catch {
        return fail("Rejected");
      }
    },
  };
  return grant.capability(Passkeys, handlers);
}

export type RelyingParty = { name: string; origin: string };
type Party = RelyingParty & { id: string };
const format = "simplewebauthn-v1";
function validateParty(input: RelyingParty) {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).length !== 2 ||
    !Object.hasOwn(input, "name") ||
    !Object.hasOwn(input, "origin") ||
    typeof input.name !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(input.name) ||
    typeof input.origin !== "string" ||
    input.origin.length > 2048
  )
    throw new TypeError("Invalid relying party");
  const url = new URL(input.origin);
  if (
    url.origin !== input.origin ||
    !url.hostname ||
    url.hostname.includes(":") ||
    isIP(url.hostname) ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.hostname === "localhost"))
  )
    throw new TypeError(
      "Expected an exact HTTPS relying party origin or http://localhost",
    );
  return { ...input, id: url.hostname };
}
function ceremony(
  party: Party,
  options: { challenge: string },
  handle?: string,
) {
  return ok({
    options: { public_key: JSON.stringify(options) },
    state: JSON.stringify({
      format,
      origin: party.origin,
      challenge: options.challenge,
      handle,
    }),
  });
}
function readState(json: string, party: Party) {
  try {
    const state = JSON.parse(json);
    if (
      state.format === format &&
      state.origin === party.origin &&
      typeof state.challenge === "string" &&
      decode(state.challenge, 32)
    )
      return state as { challenge: string; handle?: string };
  } catch {
    return;
  }
}
function readMaterial(json: string, party: Party) {
  try {
    const data = JSON.parse(json);
    const key = canonical(data.publicKey, 8192);
    if (
      !key ||
      data.rp !== party.id ||
      !Number.isSafeInteger(data.counter) ||
      data.counter < 0 ||
      data.counter > 0xffffffff ||
      !["singleDevice", "multiDevice"].includes(data.device) ||
      typeof data.backedUp !== "boolean"
    )
      return;
    return { key, data };
  } catch {
    return;
  }
}
function canonical(value: string, limit: number) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > Math.ceil((limit * 4) / 3)
  )
    return;
  return decode(value, Math.floor((value.length * 3) / 4));
}
function sameOrigin(encoded: string, party: Party) {
  const raw = canonical(encoded, 8192);
  if (!raw) return false;
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(raw),
    );
    return (
      value.origin === party.origin &&
      (value.crossOrigin === undefined || value.crossOrigin === false) &&
      !Object.hasOwn(value, "topOrigin")
    );
  } catch {
    return false;
  }
}
