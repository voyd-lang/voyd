import type { IncomingMessage } from "node:http";
import {
  resolvePolicy,
  type Grant,
  type OperationTable,
  type ResolvedPolicy,
} from "@voyd-lang/js-host";
import type { AuthService } from "../auth/service.js";
import { authGrants, requestPath, singleHeader } from "./auth.js";
import { AuthClient } from "./grants.generated.js";
import {
  ResponseMetadata,
  webPermissions,
  type WebPolicy,
} from "./metadata.js";

export type RequestInfo = {
  method: string;
  /** Encoded request path, excluding the query string. */
  path: string;
  /** Registered route, including placeholders. */
  route: string;
  params: ReadonlyMap<string, string>;
  signal: AbortSignal;
};

export type RequestServices = {
  web?: WebPolicy;
  auth?: AuthService;
  /** Add grants to this invocation only. Cannot replace static grants. */
  requestGrants?: (info: RequestInfo) => readonly Grant[];
};

export function requestServices({ web, auth, requestGrants }: RequestServices) {
  const permissions = webPermissions(web);
  if (auth !== undefined && typeof auth?.handle !== "function")
    throw new TypeError("Invalid authentication service");
  if (requestGrants !== undefined && typeof requestGrants !== "function")
    throw new TypeError("Expected a request grant provider");
  if (!permissions && !auth && !requestGrants) return;
  return {
    redact: !!auth,
    checkHeader(name: string) {
      if ((permissions || auth) && sensitive.has(name))
        throw new TypeError("Reserved request header " + name);
    },
    bind({
      request,
      route,
      params,
      signal,
      policy,
    }: {
      request: IncomingMessage;
      route: string;
      params: Map<string, string>;
      signal: AbortSignal;
      policy?: ResolvedPolicy;
    }) {
      signal.throwIfAborted();
      const cookie =
        auth || permissions?.cookies.size
          ? singleHeader(request, "cookie", 16384)
          : undefined;
      const metadata = new ResponseMetadata();
      const grants: Grant[] = permissions
        ? metadata.grants(permissions, cookie ?? "")
        : [];
      if (auth)
        grants.push(...authGrants({ auth, request, cookie, metadata, signal }));
      if (requestGrants) {
        const entries = requestGrants({
          method: request.method ?? "",
          path: requestPath(request),
          route,
          params: new Map(params),
          signal,
        });
        if (!Array.isArray(entries))
          throw new TypeError("Expected a request grant list");
        grants.push(...entries);
      }
      const additions = resolvePolicy({ grants });
      assertRequestPolicy(additions);
      return { metadata, policy: extend(policy, additions) };
    },
  };
}

/** Client credentials belong to one browser or native app. Sharing its
 * transport across callers would let any request use that session. */
export function assertRequestPolicy(policy: ResolvedPolicy) {
  const invoke = AuthClient.invoke.contract.id;
  const reject = () => {
    throw new TypeError("AuthClient cannot be granted to a web request");
  };
  const check = (operations: OperationTable) => {
    for (const op of operations.values()) {
      if (op.id === invoke || op.contract?.effect === AuthClient.id) reject();
    }
  };
  check(policy.operations);
  for (const { operations, external } of policy.externals.values()) {
    check(operations);
    if (
      external.capabilities.includes(AuthClient.id) ||
      external.operations?.some(
        (op) => op.id === invoke || op.effect === AuthClient.id,
      )
    )
      reject();
  }
}

const sensitive = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "cookie2",
  "set-cookie",
  "set-cookie2",
]);

/** Keep the server's snapshots and limits. A request may add capabilities
 * but never install a different provider for an existing grant. */
function extend(
  base: ResolvedPolicy | undefined,
  next: ResolvedPolicy,
): ResolvedPolicy {
  if (!base) return next;
  const operations = new Map(base.operations);
  for (const [id, op] of next.operations) {
    if (operations.has(id))
      throw new TypeError("Duplicate operation grant for " + id);
    operations.set(id, op);
  }
  const externals = new Map(base.externals);
  if (next.externals.size) {
    const interfaces = new Set(
      Array.from(base.externals.values(), (v) => v.external.interfaceId),
    );
    for (const [id, binding] of next.externals) {
      if (interfaces.has(binding.external.interfaceId))
        throw new TypeError(
          "Duplicate adapter for " + binding.external.interfaceId,
        );
      externals.set(id, binding);
    }
  }
  if (base.yieldTask && next.yieldTask)
    throw new TypeError("Duplicate task scheduler");
  return {
    operations,
    externals,
    limits: base.limits,
    yieldTask: base.yieldTask ?? next.yieldTask,
  };
}
