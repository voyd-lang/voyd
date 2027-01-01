import type { OperationGrant } from "@voyd-lang/js-host";
import {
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
      (k) => !["cookies", "headers", "redirects"].includes(k),
    ) ||
    (policy.redirects !== undefined && typeof policy.redirects !== "boolean")
  )
    throw new TypeError("Invalid web policy");
  const cookies = allowlist(
    Object.hasOwn(policy, "cookies") ? policy.cookies : undefined,
    false,
  );
  const headers = allowlist(
    Object.hasOwn(policy, "headers") ? policy.headers : undefined,
    true,
  );
  const redirects = Object.hasOwn(policy, "redirects") && policy.redirects;
  if (cookies.size || headers.size || redirects) {
    return { cookies, headers, redirects };
  }
}

type Permissions = NonNullable<ReturnType<typeof webPermissions>>;
type Options = Parameters<CookieWriteHandlers["set"]>[2];
type WriteResult = Awaited<ReturnType<CookieWriteHandlers["set"]>>;
type ErrorName = Extract<WriteResult, { $variant: "Err" }>["error"]["$variant"];
const failure = (kind: ErrorName): WriteResult => ({
  $variant: "Err",
  error: { $variant: kind },
});
const cookieName = /^[a-zA-Z0-9_.-]{1,128}$/;
const headerName = /^[a-zA-Z][a-zA-Z0-9-]{0,127}$/;
const reservedCookie = /^__(?:host|secure)-/i;
const reservedHeader =
  /^(?:connection|keep-alive|transfer-encoding|te|trailer|upgrade|host|content-length|content-type|content-encoding|set-cookie2?|cookie2?|location|refresh|authorization|x-sendfile|x-content-type-options|cache-control)$|^(?:proxy|access-control|sec|x-accel)-/;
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
    if (
      granted.has(key) ||
      (header ? reservedHeader : reservedCookie).test(key)
    )
      throw new TypeError("Reserved or duplicate web grant " + key);
    granted.add(key);
  }
  return granted;
}

function readCookie(header: string, name: string): string | undefined {
  let found: string | undefined;
  for (const part of header.split(";")) {
    const item = part.trim();
    const i = item.indexOf("=");
    if (i < 0 || item.slice(0, i) !== name) continue;
    const value = item.slice(i + 1);
    if (found !== undefined || invalidOctet.test(value)) return;
    found = value;
  }
  return found;
}

/** Metadata stays here until the handler, children and reply encoder succeed.
 * No response object or request cookie jar is ever passed into guest code. */
export class ResponseMetadata {
  #fields: [string, string][] = [];
  #redirect?: { status: number; auth: boolean };

  grants(policy: Permissions, cookie: string): OperationGrant[] {
    const grants: OperationGrant[] = [];
    if (policy.cookies.size) {
      grants.push(
        CookieRead.get((name) => {
          const value = policy.cookies.has(name)
            ? readCookie(cookie, name)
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
          this.#location(location, status, false),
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
    if (!cookieName.test(name) || reservedCookie.test(name))
      return failure("InvalidName");
    if (!policy.cookies.has(name)) return failure("Denied");
    const { path, secure, http_only, same_site, max_age } = options;
    if (
      invalidOctet.test(value) ||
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

  #location(location: string, status: number, auth: boolean) {
    if (
      (this.#redirect && (!auth || this.#redirect.auth)) ||
      ![301, 302, 303, 307, 308].includes(status) ||
      !location.startsWith("/") ||
      location.startsWith("//") ||
      invalidPath.test(location) ||
      location.length > 2048 ||
      this.#stage("location", location, true).$variant !== "Ok"
    )
      throw new Error("Invalid redirect");
    this.#redirect = { status, auth };
  }

  /** The trusted service owns the auth cookie names. */
  privateResponse(cookies: readonly string[] = [], redirect?: string) {
    if (
      !Array.isArray(cookies) ||
      this.#stage("cache-control", "no-store", true).$variant !== "Ok"
    )
      throw new Error("Invalid authentication response");
    for (const field of cookies) {
      if (
        typeof field !== "string" ||
        invalidField.test(field) ||
        this.#stage("set-cookie", field, false).$variant !== "Ok"
      )
        throw new Error("Invalid authentication response");
    }
    if (redirect !== undefined) this.#location(redirect, 303, true);
  }

  finish(reply: Reply): Reply {
    if (this.#redirect) {
      const { status, auth } = this.#redirect;
      if (auth)
        reply = { status, body: "", contentType: "text/plain; charset=utf-8" };
      if (reply.status !== status)
        throw new Error("Mismatched redirect status");
    }
    return { ...reply, headers: this.#fields.slice() };
  }
}
