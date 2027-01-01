import { AuthClient, grant, type OperationGrant } from "../grants.js";
import { authInvalidations } from "./invalidations.js";

/** Serve pkg::auth through a same-origin HTTP service. Only the browser
 * handles the session cookie. No credentials go through client storage. */
export function browserAuth(options: BrowserAuthOptions = {}): BrowserAuth {
  const { basePath = "/auth", promptReauthentication } = options;
  if (
    !/^\/[A-Za-z0-9_~-][A-Za-z0-9_.~-]*(?:\/[A-Za-z0-9_~-][A-Za-z0-9_.~-]*)*\/?$/.test(
      basePath,
    )
  )
    throw new TypeError("Expected an absolute, same-origin auth path");
  const { origin, protocol, hostname } = window.location;
  if (
    protocol !== "https:" &&
    !(
      protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
    )
  )
    throw new TypeError("Authentication requires HTTPS or loopback");
  const endpoint = origin + basePath.replace(/\/$/, "");
  const origins =
    options.authorizationOrigins && new Set(options.authorizationOrigins);
  const lifecycle = new AbortController();
  const invalidations = authInvalidations(endpoint);

  async function invoke(action: string, raw: string, signal: AbortSignal) {
    if (!actions.has(action)) return failure("Unsupported");
    if (raw.length > MAX_INPUT) return failure("Forbidden");
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return failure("Forbidden");
    }
    if (!isRecord(payload)) return failure("Forbidden");
    const version = invalidations.version;
    try {
      signal.throwIfAborted();
      if (action === "reauthenticate" && Object.keys(payload).length === 0) {
        if (!promptReauthentication) return failure("Unsupported");
        const proof = await promptReauthentication(signal);
        if (!proof || invalidations.version !== version)
          return failure("Cancelled");
        payload = proof;
      }
      const post = transport(endpoint, signal);
      const result = passkeys.has(action)
        ? await passkey({ action, payload, post, signal })
        : await post(routes.get(action) ?? action, payload);
      signal.throwIfAborted();
      // Do not restore the previous account from a read racing a change.
      const reading = action === "current" || action === "resume";
      if (reading && version !== invalidations.version)
        return failure("Cancelled");
      if (result.$variant === "Err") {
        // A provider callback can change the cookie even if the one-time
        // result is no longer valid when the browser collects it.
        if (
          action === "resume" ||
          (result.error.$variant === "SessionExpired" && !reading)
        )
          invalidations.invalidate();
        return result;
      }
      const value = result.value;
      if (isRecord(value) && value.$variant === "Redirecting") {
        if (!oidc.has(action) || typeof value.location !== "string")
          return failure("Forbidden");
        const destination = new URL(value.location);
        if (
          destination.protocol !== "https:" ||
          destination.username ||
          destination.password ||
          destination.hash ||
          (origins && !origins.has(destination.origin))
        )
          return failure("Forbidden");
        window.location.assign(destination.href);
        return result;
      }

      // Voyd validates the complete typed response. Inspect only the session
      // metadata needed for expiry and invalidation.
      if (action === "current") {
        if (!isRecord(value)) return failure("Unavailable");
        if (value.$variant === "Some" && isSession(value.value))
          invalidations.expiry(Number(value.value.expires_at_ms));
        else if (value.$variant === "None") invalidations.expiry(undefined);
        else return failure("Unavailable");
        return result;
      }
      if (mutations.has(action)) {
        invalidations.invalidate();
        return result;
      }
      const step = signInStep(action, value);
      if (isRecord(step) && step.$variant === "SignedIn") {
        if (!isSession(step.session)) return failure("Unavailable");
        invalidations.signedIn(
          Number(step.session.expires_at_ms),
          action === "resume",
        );
      } else if (
        isRecord(step) &&
        (step.$variant === "VerifyFactor" || step.$variant === "EnrollFactor")
      ) {
        // Primary proof may already have removed the previous session.
        // Never publish the pending challenge itself.
        invalidations.invalidate();
      }
      return result;
    } catch (error) {
      if (signal.aborted) return failure("Cancelled");
      if (error instanceof DOMException) {
        if (error.name === "AbortError" || error.name === "NotAllowedError")
          return failure("Cancelled");
        if (error.name === "NotSupportedError") return failure("Unsupported");
        if (error.name === "InvalidStateError") return failure("Conflict");
      }
      // Keep malformed provider responses and platform diagnostics private.
      return failure("Unavailable");
    }
  }

  return {
    grants: [
      grant.handler(AuthClient.invoke, async (control, action, payload) => {
        const signal = AbortSignal.any([lifecycle.signal, control.signal]);
        const result = await invoke(action, payload, signal);
        return control.tail(JSON.stringify(result));
      }),
    ],
    subscribe: invalidations.subscribe,
    invalidate: invalidations.invalidate,
    dispose() {
      lifecycle.abort();
      invalidations.dispose();
    },
  };
}

export type BrowserAuthOptions = {
  /** Absolute path of auth::web::routes on this origin. Defaults to /auth. */
  basePath?: string;
  /** Optionally pin OIDC authorization redirects to these HTTPS origins. */
  authorizationOrigins?: readonly string[];
  /** Supply proof directly to the host when reauthenticate() has no arguments.
   * Returning null cancels. Never use an unmasked browser prompt. */
  promptReauthentication?: (
    signal: AbortSignal,
  ) => Promise<{ password: string } | { provider: string } | null>;
};

export type BrowserAuth = {
  readonly grants: readonly OperationGrant[];
  /** Re-read current() when notified. No secrets or session data are sent. */
  subscribe(listener: () => void): () => void;
  /** Call after the application API reports that the session has expired. */
  invalidate(): void;
  dispose(): void;
};

/** For VX onForbidden. Forward only the public fields of a step-up
 * challenge and leave all other 403 bodies private. */
export function stepUpError(body: unknown): string | undefined {
  if (
    !isRecord(body) ||
    body.$variant !== "StepUpRequired" ||
    !isRecord(body.challenge)
  )
    return;
  const { id, methods, expires_at_ms } = body.challenge;
  if (
    typeof id !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
    !isExpiry(expires_at_ms) ||
    !Array.isArray(methods) ||
    methods.length < 1 ||
    methods.length > 2
  )
    return;
  // A recovery code can never approve a sensitive action.
  const allowed = new Set<string>();
  for (const method of methods) {
    if (!isRecord(method)) return;
    const kind = method.$variant;
    if ((kind !== "Totp" && kind !== "Passkey") || allowed.has(kind)) return;
    allowed.add(kind);
  }
  return JSON.stringify({
    $variant: "StepUpRequired",
    challenge: {
      id,
      methods: Array.from(allowed, ($variant) => ({ $variant })),
      expires_at_ms,
    },
  });
}

const MAX_INPUT = 64 * 1024;
const routes = new Map([
  ["begin_sign_up", "signup"],
  ["complete_sign_up", "signup/complete"],
]);
const passkeys = new Set([
  "sign_in_with_passkey",
  "verify_passkey",
  "enroll_passkey",
]);
const oidc = new Set(["sign_in_with", "link_provider", "reauthenticate"]);
const mutations = new Set([
  "reset_password",
  "change_password",
  "unlink_provider",
  "revoke_session",
  "sign_out",
  "sign_out_all",
  "remove_factor",
  "regenerate_recovery_codes",
]);
const actions = new Set([
  ...routes.keys(),
  ...passkeys,
  ...oidc,
  ...mutations,
  "current",
  "sign_in",
  "resume",
  "verify_email",
  "request_password_reset",
  "sessions",
  "factors",
  "begin_totp",
  "confirm_totp",
  "verify_totp",
  "use_recovery_code",
]);

type RecordValue = Record<string, unknown>;
type Result =
  | { $variant: "Ok"; value: unknown }
  | { $variant: "Err"; error: RecordValue };

function failure(
  kind:
    | "Unavailable"
    | "Cancelled"
    | "Conflict"
    | "Forbidden"
    | "SessionExpired"
    | "Unsupported",
) {
  return { $variant: "Err", error: { $variant: kind } } as const;
}

function isRecord(value: unknown): value is RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isExpiry(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9]\d{0,15}$/.test(value) &&
    Number.isSafeInteger(Number(value))
  );
}

function isSession(value: unknown): value is RecordValue {
  return (
    isRecord(value) &&
    typeof value.user_id === "string" &&
    isExpiry(value.expires_at_ms)
  );
}

function signInStep(action: string, value: unknown) {
  if (!isRecord(value)) return;
  if (action === "resume")
    return value.$variant === "Some" ? value.value : undefined;
  if (action === "confirm_totp" || action === "enroll_passkey")
    return value.next;
  return value;
}

function transport(endpoint: string, signal: AbortSignal) {
  return async (path: string, body: unknown): Promise<Result> => {
    signal.throwIfAborted();
    const response = await window.fetch(endpoint + "/" + path, {
      method: "POST",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "strict-origin",
      headers: { "Content-Type": "application/json", "X-Voyd-CSRF": "1" },
      body: JSON.stringify({ payload: JSON.stringify(body) }),
      signal,
    });
    signal.throwIfAborted();
    if (response.status === 401) return failure("SessionExpired");
    if (response.status === 403) return failure("Forbidden");
    if (
      !response.ok ||
      response.redirected ||
      response.headers
        .get("content-type")
        ?.split(";")[0]
        .trim()
        .toLowerCase() !== "application/json"
    )
      return failure("Unavailable");
    const envelope: unknown = await response.json();
    signal.throwIfAborted();
    if (!isRecord(envelope) || typeof envelope.result !== "string")
      return failure("Unavailable");
    const result: unknown = JSON.parse(envelope.result);
    if (!isRecord(result)) return failure("Unavailable");
    if (result.$variant === "Ok" && Object.hasOwn(result, "value"))
      return { $variant: "Ok", value: result.value } as const;
    if (
      result.$variant === "Err" &&
      isRecord(result.error) &&
      typeof result.error.$variant === "string"
    )
      return { $variant: "Err", error: result.error } as const;
    return failure("Unavailable");
  };
}

async function passkey({
  action,
  payload,
  post,
  signal,
}: {
  action: string;
  payload: unknown;
  post(path: string, body: unknown): Promise<Result>;
  signal: AbortSignal;
}): Promise<Result> {
  const register = action === "enroll_passkey";
  const type = window.PublicKeyCredential;
  const credentials = window.navigator.credentials;
  if (
    !type ||
    !credentials ||
    !type.prototype.toJSON ||
    !(register
      ? type.parseCreationOptionsFromJSON
      : type.parseRequestOptionsFromJSON)
  )
    return failure("Unsupported");
  if (!isRecord(payload)) return failure("Forbidden");
  const start = await post("passkey_start", { ...payload, purpose: action });
  if (start.$variant === "Err") return start;
  const options = start.value;
  if (
    !isRecord(options) ||
    typeof options.ceremony_id !== "string" ||
    !isRecord(options.publicKey)
  )
    return failure("Unavailable");
  signal.throwIfAborted();
  const credential = register
    ? await credentials.create({
        publicKey: type.parseCreationOptionsFromJSON(
          options.publicKey as unknown as PublicKeyCredentialCreationOptionsJSON,
        ),
        signal,
      })
    : await credentials.get({
        publicKey: type.parseRequestOptionsFromJSON(
          options.publicKey as unknown as PublicKeyCredentialRequestOptionsJSON,
        ),
        signal,
      });
  if (!(credential instanceof type)) return failure("Cancelled");
  return post(action, {
    ceremony_id: options.ceremony_id,
    credential: credential.toJSON(),
  });
}
