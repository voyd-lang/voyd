import { grant, type CapabilityGrant } from "@voyd-lang/js-host";
import { Authenticator } from "./operations.generated.js";
import { fail, ok } from "./result.js";

/** Only browser credential interaction. No HTTP, cookies or routes.
 * The RP is pinned to the current secure, top-level page. */
export function browserAuthenticator(): CapabilityGrant {
  return {
    kind: "capability",
    id: Authenticator.id,
    operations: [
      grant.handler(Authenticator.get, async (control, options) => {
        const { signal } = control;
        const result = await interact(async () => {
          const input = parse(options.public_key);
          if (!supportedExtensions(input.extensions, false))
            return fail("Forbidden");
          const publicKey =
            PublicKeyCredential.parseRequestOptionsFromJSON(input);
          if (
            publicKey.rpId !== location.hostname ||
            publicKey.userVerification !== "required" ||
            publicKey.allowCredentials?.length
          )
            return fail("Forbidden");
          const credential = await navigator.credentials.get({
            publicKey,
            signal,
          });
          if (
            !valid(credential) ||
            !(credential.response instanceof AuthenticatorAssertionResponse)
          )
            return fail("Rejected");
          const response = credential.response;
          if (!response.userHandle?.byteLength) return fail("Rejected");
          return ok({
            id: credential.id,
            client_data_json: encode(response.clientDataJSON),
            user_handle: encode(response.userHandle),
            signature: encode(response.signature),
            authenticator_data: encode(response.authenticatorData),
          });
        });
        signal.throwIfAborted();
        return control.resume(result);
      }),
      grant.handler(Authenticator.create, async (control, options) => {
        const { signal } = control;
        const result = await interact(async () => {
          const input = parse(options.public_key);
          if (!supportedExtensions(input.extensions, true))
            return fail("Forbidden");
          const publicKey =
            PublicKeyCredential.parseCreationOptionsFromJSON(input);
          if (
            publicKey.rp.id !== location.hostname ||
            publicKey.authenticatorSelection?.userVerification !== "required" ||
            publicKey.authenticatorSelection.residentKey !== "required" ||
            (publicKey.attestation && publicKey.attestation !== "none")
          )
            return fail("Forbidden");
          const credential = await navigator.credentials.create({
            publicKey,
            signal,
          });
          if (
            !valid(credential) ||
            !(credential.response instanceof AuthenticatorAttestationResponse)
          )
            return fail("Rejected");
          return ok({
            id: credential.id,
            client_data_json: encode(credential.response.clientDataJSON),
            attestation_object: encode(credential.response.attestationObject),
          });
        });
        signal.throwIfAborted();
        return control.resume(result);
      }),
    ],
  };
}

async function interact<T>(action: () => Promise<T>) {
  if (typeof window === "undefined" || typeof navigator === "undefined")
    return fail("Unavailable");
  if (!window.isSecureContext || window.top !== window)
    return fail("Forbidden");
  if (
    !navigator.credentials ||
    typeof PublicKeyCredential === "undefined" ||
    !PublicKeyCredential.parseCreationOptionsFromJSON ||
    !PublicKeyCredential.parseRequestOptionsFromJSON
  )
    return fail("Unavailable");
  try {
    return await action();
  } catch (error) {
    if (
      error instanceof DOMException &&
      (error.name === "AbortError" || error.name === "NotAllowedError")
    )
      return fail("Cancelled");
    return fail(
      error instanceof TypeError || error instanceof SyntaxError
        ? "InvalidInput"
        : "Unavailable",
    );
  }
}

// A get grant does not authorize credential writes (e.g. largeBlob) or
// alternate RP IDs. Inspect the JSON before a browser drops unknown fields.
function supportedExtensions(value: unknown, enrollment: boolean) {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(
    ([key, option]) =>
      enrollment &&
      ((key === "credProps" && option === true) ||
        (key === "credentialProtectionPolicy" &&
          option === "userVerificationRequired") ||
        (key === "enforceCredentialProtectionPolicy" && option === false)),
  );
}

function parse(json: string) {
  if (json.length > 65536) throw new TypeError();
  return JSON.parse(json);
}
function valid(value: Credential | null): value is PublicKeyCredential {
  return (
    value instanceof PublicKeyCredential &&
    value.type === "public-key" &&
    value.id === encode(value.rawId)
  );
}
function encode(bytes: ArrayBuffer) {
  if (!bytes.byteLength || bytes.byteLength > 131072) throw new TypeError();
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
