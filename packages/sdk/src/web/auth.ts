import type { IncomingMessage } from "node:http";
import type { OperationGrant } from "@voyd-lang/js-host";
import type {
  AuthRequest,
  AuthResponse,
  AuthService as Provider,
} from "../auth/service.js";
import {
  AuthService,
  RequestIdentity,
  type RequestIdentityHandlers,
} from "./grants.generated.js";
import type { ResponseMetadata } from "./metadata.js";
import { checkKeys, parseJson, Rejection } from "./request.js";

/** Only the host supplies the transport fields. No request DTO, decoded URL
 * or caller-supplied operation argument can replace them. */
export function authGrants({
  auth,
  request,
  cookie,
  metadata,
  signal,
}: {
  auth: Provider;
  request: IncomingMessage;
  cookie?: string;
  metadata: ResponseMetadata;
  signal: AbortSignal;
}): OperationGrant[] {
  const method = request.method ?? "";
  const transport = {
    method,
    path: requestPath(request),
    cookie,
    origin: singleHeader(request, "origin", 2048),
    csrf: singleHeader(request, "x-voyd-csrf", 128),
    fetch_site: singleHeader(request, "sec-fetch-site", 128),
  };
  let executed = false;
  async function handle(
    args: Pick<AuthRequest, "action" | "payload" | "registration" | "mfa">,
  ) {
    signal.throwIfAborted();
    metadata.privateResponse();
    let response: AuthResponse;
    try {
      response = await auth.handle({ ...transport, ...args });
    } catch {
      return failure("Unavailable");
    }
    signal.throwIfAborted();
    if (
      !response.result ||
      typeof response.result !== "object" ||
      Array.isArray(response.result)
    )
      throw new Error("Invalid authentication result");
    if (response.redirect !== undefined && args.action !== "oidc_callback")
      throw new Error("Unexpected authentication redirect");
    metadata.privateResponse(response.cookies, response.redirect);
    return response.result;
  }
  return [
    RequestIdentity.userId(
      async () =>
        (await handle({ action: "user_id", payload: {} })) as Identity,
    ),
    RequestIdentity.recentMfa(async (action) =>
      JSON.stringify(
        await handle({ action: "recent_mfa", payload: { action } }),
      ),
    ),
    AuthService.execute(async (action, text, registration, mfa) => {
      metadata.privateResponse();
      if (executed) return forbidden;
      executed = true;
      if (
        action === "user_id" ||
        action === "recent_mfa" ||
        method !== (action === "oidc_callback" ? "GET" : "POST") ||
        !["open", "closed", "invite"].includes(registration) ||
        !["optional", "required"].includes(mfa) ||
        Buffer.byteLength(text) > 128 * 1024
      )
        return forbidden;
      let payload;
      try {
        payload = parseJson(text);
        checkKeys(text);
      } catch {
        return forbidden;
      }
      if (
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        !validJson(payload, 0)
      )
        return forbidden;
      return JSON.stringify(
        await handle({
          action,
          payload: payload as Record<string, unknown>,
          registration,
          mfa,
        }),
      );
    }),
  ];
}

type Identity = Awaited<ReturnType<RequestIdentityHandlers["userId"]>>;
const failure = (kind: "Forbidden" | "Unavailable"): Identity => ({
  $variant: "Err",
  error: { $variant: kind },
});
const forbidden = JSON.stringify(failure("Forbidden"));

/** Bound arrays as well as records and leave room for the provider's JSON
 * envelope. Escaped lone surrogates and overflowing numbers survive JSON.parse
 * but cannot be faithfully forwarded to a strict UTF-8 JSON consumer. */
function validJson(value: unknown, depth: number): boolean {
  if (depth > 120) return false;
  if (typeof value === "string") return value.isWellFormed();
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((child) => validJson(child, depth + 1));
  if (typeof value !== "object" || value === null) return true;
  return Object.entries(value).every(
    ([name, child]) => name.isWellFormed() && validJson(child, depth + 1),
  );
}

export function requestPath(request: IncomingMessage) {
  return request.url?.split("?", 1)[0] ?? "/";
}

export function singleHeader(
  request: IncomingMessage,
  key: string,
  limit: number,
) {
  const values = request.headersDistinct[key];
  if (!values) return;
  if (
    values.length !== 1 ||
    values[0].length > limit ||
    /[^ -~]/.test(values[0])
  )
    throw new Rejection(400, "Duplicate or invalid request header");
  return values[0];
}
