import type { IncomingMessage } from "node:http";
import { Rejection } from "./request.js";
import type { OperationGrant } from "@voyd-lang/js-host";
import {
  Authorization,
  CredentialRead,
  CredentialWrite,
  RequestProtection,
  CookieRead,
  CookieWrite,
  type CookieWriteHandlers,
  Redirect,
  ResponseHeaders,
} from "./grants.generated.js";
import type { Reply } from "./response.js";

/** Explicit names only. Neither a wildcard nor a cookie prefix grants access. */
export type WebPolicy = {
  cookies?: readonly string[];
  /** Allow the Authorization operation and typed Authorization header reads. */
  authorization?: boolean;
  /** Exact public origin used for protected, same-origin mutations. */
  origin?: string;
  /** Names isolated from ordinary cookies. Requires a pinned public origin. */
  credentialCookies?: readonly string[];
  /** Reserved for trusted navigation adapters. Initiate and verify on GET,
   * cancel on a protected write. Never accessible as ordinary cookies. */
  navigationCookies?: readonly string[];
  headers?: readonly string[];
  redirects?: boolean;
};

export function webPermissions(policy: WebPolicy = {}) {
  if (
    !policy ||
    typeof policy !== "object" ||
    Array.isArray(policy) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(policy)) ||
    Object.keys(policy).some(
      (k) =>
        ![
          "cookies",
          "headers",
          "redirects",
          "authorization",
          "credentialCookies",
          "navigationCookies",
          "origin",
        ].includes(k),
    ) ||
    (policy.authorization !== undefined &&
      typeof policy.authorization !== "boolean") ||
    (policy.redirects !== undefined && typeof policy.redirects !== "boolean")
  )
    throw new TypeError("Invalid web policy");
  const cookies = allowlist(
    Object.hasOwn(policy, "cookies") ? policy.cookies : undefined,
    false,
  );
  const credentials = allowlist(
    Object.hasOwn(policy, "credentialCookies")
      ? policy.credentialCookies
      : undefined,
    false,
  );
  const navigation = allowlist(
    Object.hasOwn(policy, "navigationCookies")
      ? policy.navigationCookies
      : undefined,
    false,
  );
  for (const name of navigation)
    if (
      !name.startsWith("__Host-") ||
      cookies.has(name) ||
      credentials.has(name)
    )
      throw new TypeError("Overlapping or invalid navigation cookie grants");
  const authorization =
    Object.hasOwn(policy, "authorization") && policy.authorization === true;
  const origin = Object.hasOwn(policy, "origin") ? policy.origin : undefined;
  if (origin !== undefined || credentials.size || navigation.size) {
    if (typeof origin !== "string" || origin.length > 2048)
      throw new TypeError("Expected a public origin");
    const url = new URL(origin);
    if (
      url.origin !== origin ||
      (url.protocol !== "https:" &&
        !(url.protocol === "http:" && url.hostname === "localhost"))
    )
      throw new TypeError("Expected an exact HTTPS origin or http://localhost");
  }
  for (const name of credentials) {
    if (cookies.has(name)) throw new TypeError("Overlapping cookie grants");
  }
  const headers = allowlist(
    Object.hasOwn(policy, "headers") ? policy.headers : undefined,
    true,
  );
  const redirects = Object.hasOwn(policy, "redirects") && policy.redirects;
  if (cookies.size || headers.size || redirects || authorization || origin) {
    return {
      cookies,
      headers,
      redirects,
      credentials,
      navigation,
      authorization,
      origin,
    };
  }
}

type Permissions = NonNullable<ReturnType<typeof webPermissions>>;
type Options = Parameters<CookieWriteHandlers["set"]>[2];
type WriteResult = Awaited<ReturnType<CookieWriteHandlers["set"]>>;
type ErrorName = Extract<WriteResult, { $variant: "Err" }>["error"]["$variant"];
const accepted = { $variant: "Ok", value: {} } as const;
const failure = (kind: ErrorName) =>
  ({
    $variant: "Err",
    error: { $variant: kind },
  }) as const;
const cookieName = /^[a-zA-Z0-9_.-]{1,128}$/;
const headerName = /^[a-zA-Z][a-zA-Z0-9-]{0,127}$/;
const reservedHeader =
  /^(?:connection|keep-alive|transfer-encoding|te|trailer|upgrade|host|content-length|content-type|content-encoding|set-cookie2?|cookie2?|location|refresh|authorization|x-sendfile|x-content-type-options|cache-control|referrer-policy)$|^(?:proxy|access-control|sec|x-accel)-/;
const invalidOctet = /[^\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]/;
const invalidField = /[^ -~]/;
const invalidPath = /[^!-~]|\\/;

function allowlist(names: readonly string[] = [], header: boolean) {
  if (!Array.isArray(names))
    throw new TypeError("Expected a list of web grants");
  const granted = new Set<string>();
  for (const name of names) {
    if (
      typeof name !== "string" ||
      !(header ? headerName : cookieName).test(name)
    )
      throw new TypeError("Invalid web grant name");
    const key = header ? name.toLowerCase() : name;
    if (granted.has(key) || (header && reservedHeader.test(key)))
      throw new TypeError("Reserved or duplicate web grant " + key);
    granted.add(key);
  }
  return granted;
}

function readCookie(header: string, name: string): string | undefined | null {
  let found: string | undefined;
  for (const part of header.split(";")) {
    const item = part.trim();
    const i = item.indexOf("=");
    if (i < 0 || item.slice(0, i) !== name) continue;
    const value = item.slice(i + 1);
    if (found !== undefined || invalidOctet.test(value)) return null;
    found = value;
  }
  return found;
}

function protectedRequest(request: IncomingMessage, origin: string) {
  const supplied = singleHeader(request, "origin", 2048);
  const csrf = singleHeader(request, "x-voyd-csrf", 128);
  const site = singleHeader(request, "sec-fetch-site", 128);
  return (
    ["POST", "PUT", "PATCH", "DELETE"].includes(request.method ?? "") &&
    supplied === origin &&
    csrf === "1" &&
    (site === undefined || site === "same-origin")
  );
}

/** Metadata stays here until the handler, children and reply encoder succeed.
 * No response object or request cookie jar is ever passed into guest code. */
export class ResponseMetadata {
  #fields: [string, string][] = [];
  #redirect?: number;
  #private = false;
  #credentialFields = new Set<string>();
  #verifiedNavigation = false;

  /** This object is given only to trusted host code, never to a guest. An
   * adapter supplies its verified HTTPS destination and authenticates the
   * returning browser before allowing a credential on this one GET. */
  navigation(policy: Permissions, request: IncomingMessage) {
    if (!policy.origin || !policy.navigation.size) return;
    const get = request.method === "GET";
    if (!get && !protectedRequest(request, policy.origin)) return;
    const raw = singleHeader(request, "cookie", 16384) ?? "";
    const url = request.url ?? "";
    const parameters = new URLSearchParams(
      url.includes("?") ? url.slice(url.indexOf("?") + 1) : "",
    );
    // One GET can navigate or verify once. A protected write may cancel
    // multiple independent flows, each under its own exact cookie grant.
    let used = false;
    const cancelled = new Set<string>();
    const allowed = (name: string) => {
      this.#private = true;
      if (used || cancelled.has(name) || !policy.navigation.has(name))
        return false;
      // Ambiguity is not absence: beginning or cancelling must never
      // silently discard the identity of an earlier pending flow.
      const previous = readCookie(raw, name);
      return previous !== null && previous !== "";
    };
    return {
      origin: policy.origin,
      get,
      parameter(name: string) {
        const fields = parameters.getAll(name);
        if (fields.length > 1)
          throw new Error("Ambiguous navigation parameter");
        return fields[0] as string | undefined;
      },
      allowed,
      read: (name: string) =>
        allowed(name) ? (readCookie(raw, name) ?? undefined) : undefined,
      cancel: (name: string) => {
        if (
          get ||
          !allowed(name) ||
          this.#credential(name, "", 0).$variant !== "Ok"
        )
          return false;
        cancelled.add(name);
        return true;
      },
      begin: ({
        name,
        value,
        age,
        destination,
      }: {
        name: string;
        value: string;
        age: number;
        destination: string;
      }) => {
        const target = new URL(destination);
        if (
          !get ||
          !allowed(name) ||
          target.protocol !== "https:" ||
          target.username ||
          target.password ||
          target.hash ||
          target.href !== destination ||
          invalidPath.test(destination) ||
          !Number.isSafeInteger(age) ||
          age < 1 ||
          age > 2147483647 ||
          this.#redirect !== undefined
        )
          return false;
        const count = this.#fields.length;
        if (this.#stage("location", destination, false).$variant !== "Ok")
          return false;
        if (this.#credential(name, value, age).$variant !== "Ok") {
          this.#fields.length = count;
          return false;
        }
        this.#redirect = 303;
        used = true;
        return true;
      },
      verified: (name: string) => {
        if (
          !get ||
          !allowed(name) ||
          !readCookie(raw, name) ||
          this.#credential(name, "", 0).$variant !== "Ok"
        )
          return false;
        this.#verifiedNavigation = true;
        used = true;
        return true;
      },
    };
  }

  grants(policy: Permissions, request: IncomingMessage): OperationGrant[] {
    const cookie =
      policy.credentials.size || policy.cookies.size
        ? (singleHeader(request, "cookie", 16384) ?? "")
        : "";
    const grants: OperationGrant[] = [];
    if (policy.authorization) {
      const value = singleHeader(request, "authorization", 8192);
      this.#private = true;
      grants.push(
        Authorization.get(() =>
          value === undefined
            ? { $variant: "None" }
            : { $variant: "Some", value },
        ),
      );
    }
    if (policy.origin) {
      const method = request.method ?? "";
      const safe = method === "GET" || method === "HEAD";
      const protectedWrite = protectedRequest(request, policy.origin);
      const canIssue = () =>
        protectedWrite || (method === "GET" && this.#verifiedNavigation);
      grants.push(
        RequestProtection.checkWrite(() => {
          this.#private = true;
          return protectedWrite ? accepted : failure("Denied");
        }),
      );
      if (policy.credentials.size) {
        const allowed = (name: string) => {
          this.#private = true;
          return policy.credentials.has(name);
        };
        grants.push(
          CredentialRead.get((name) => {
            if (!allowed(name) || (!safe && !protectedWrite))
              return failure("Denied");
            const value = readCookie(cookie, name);
            if (value === null || value === "") return failure("Denied");
            return {
              $variant: "Ok",
              value:
                value === undefined
                  ? { $variant: "None" }
                  : { $variant: "Some", value },
            };
          }),
          CredentialWrite.check((name) =>
            allowed(name) && canIssue() ? accepted : failure("Denied"),
          ),
          CredentialWrite.set((name, value, age) =>
            allowed(name) && canIssue()
              ? age > 0
                ? this.#credential(name, value, age)
                : failure("InvalidValue")
              : failure("Denied"),
          ),
          CredentialWrite.clear((name) =>
            allowed(name) && canIssue()
              ? this.#credential(name, "", 0)
              : failure("Denied"),
          ),
        );
      }
    }
    if (policy.cookies.size) {
      grants.push(
        CookieRead.get((name) => {
          const value = policy.cookies.has(name)
            ? (readCookie(cookie, name) ?? undefined)
            : undefined;
          return value === undefined
            ? { $variant: "None" }
            : { $variant: "Some", value };
        }),
        CookieWrite.set((name, value, options) =>
          this.#cookie(policy, { name, value, options }),
        ),
        CookieWrite.remove((name, options) =>
          this.#cookie(policy, {
            name,
            value: "",
            options,
            remove: true,
          }),
        ),
      );
    }
    if (policy.headers.size) {
      const write =
        (replace: boolean) =>
        (name: string, value: string): WriteResult => {
          if (!headerName.test(name) || reservedHeader.test(name.toLowerCase()))
            return failure("InvalidName");
          const key = name.toLowerCase();
          if (!policy.headers.has(key)) return failure("Denied");
          if (invalidField.test(value)) return failure("InvalidValue");
          return this.#stage(key, value, replace);
        };
      grants.push(
        ResponseHeaders.set(write(true)),
        ResponseHeaders.append(write(false)),
      );
    }
    if (policy.redirects)
      grants.push(
        Redirect.redirect((location, status) =>
          this.#location(location, status),
        ),
      );
    return grants;
  }

  #cookie(
    policy: Permissions,
    {
      name,
      value,
      options,
      remove,
    }: {
      name: string;
      value: string;
      options: Options;
      remove?: boolean;
    },
  ): WriteResult {
    if (!cookieName.test(name)) return failure("InvalidName");
    if (!policy.cookies.has(name)) return failure("Denied");
    const { path, secure, http_only, same_site, max_age } = options;
    if (
      invalidOctet.test(value) ||
      (/^__(?:host|secure|http)-/i.test(name) && !secure) ||
      (/^__host-/i.test(name) && path !== "/") ||
      (/^__(?:host-)?http-/i.test(name) && !http_only) ||
      !path.startsWith("/") ||
      invalidPath.test(path) ||
      path.includes(";") ||
      !["Lax", "Strict", "None"].includes(same_site) ||
      (same_site === "None" && !secure) ||
      (max_age !== undefined && max_age < 0)
    )
      return failure("InvalidValue");
    let field = name + "=" + value + "; Path=" + path;
    if (secure) field += "; Secure";
    if (http_only) field += "; HttpOnly";
    field += "; SameSite=" + same_site;
    if (remove) field += "; Max-Age=0";
    else if (max_age !== undefined) field += "; Max-Age=" + max_age;
    return this.#stage("set-cookie", field, false);
  }

  #stage(name: string, value: string, replace: boolean): WriteResult {
    const fields = replace
      ? this.#fields.filter(([key]) => key !== name)
      : this.#fields;
    const bytes = fields.reduce((n, [k, v]) => n + k.length + v.length + 4, 0);
    if (
      value.length > 4096 ||
      fields.length >= 64 ||
      bytes + name.length + value.length + 4 > 16384
    )
      return failure("LimitExceeded");
    fields.push([name, value]);
    this.#fields = fields;
    return { $variant: "Ok", value: {} };
  }

  #location(location: string, status: number) {
    if (
      this.#redirect !== undefined ||
      ![301, 302, 303, 307, 308].includes(status) ||
      !location.startsWith("/") ||
      location.startsWith("//") ||
      invalidPath.test(location) ||
      location.length > 2048 ||
      this.#stage("location", location, true).$variant !== "Ok"
    )
      throw new Error("Invalid redirect");
    this.#redirect = status;
  }

  #credential(name: string, value: string, age: number): WriteResult {
    if (invalidOctet.test(value) || age < 0 || !value !== (age === 0))
      return failure("InvalidValue");
    const field =
      name +
      "=" +
      value +
      "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
      age;
    const result = this.#stage("set-cookie", field, false);
    if (result.$variant === "Ok") this.#credentialFields.add(field);
    return result;
  }

  finish(reply: Reply): Reply {
    if (this.#redirect !== undefined && reply.status !== this.#redirect)
      throw new Error("Mismatched redirect status");
    const headers = this.#fields.filter(
      ([name, value]) =>
        reply.status < 400 ||
        name !== "set-cookie" ||
        !this.#credentialFields.has(value),
    );
    if (this.#private)
      headers.push(
        ["cache-control", "private, no-store"],
        ["referrer-policy", "no-referrer"],
      );
    return { ...reply, headers };
  }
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
