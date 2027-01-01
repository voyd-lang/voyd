import type { IncomingMessage } from "node:http";
import {
  resolvePolicy,
  type Grant,
  type OperationTable,
  type ResolvedPolicy,
  type SandboxOptions,
} from "@voyd-lang/js-host";
import { clientOnly } from "./client-only.generated.js";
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
  /** Available only with explicit host-only navigation cookie permissions. */
  navigation?: ReturnType<ResponseMetadata["navigation"]>;
};

export type RequestServices = {
  web?: WebPolicy;
  /** Add grants to this invocation only. Cannot replace static grants. */
  requestGrants?: (info: RequestInfo) => readonly Grant[];
};

export function requestServices({ web, requestGrants }: RequestServices) {
  const permissions = webPermissions(web);
  if (requestGrants !== undefined && typeof requestGrants !== "function")
    throw new TypeError("Expected a request grant provider");
  if (!permissions && !requestGrants) return;
  return {
    redact: !!(
      permissions?.origin ||
      permissions?.authorization ||
      permissions?.cookies.size
    ),
    authorization: permissions?.authorization,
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
      const metadata = new ResponseMetadata();
      const grants: Grant[] = permissions
        ? metadata.grants(permissions, request)
        : [];
      if (requestGrants) {
        const entries = requestGrants({
          method: request.method ?? "",
          path: request.url?.split("?", 1)[0] ?? "/",
          route,
          params: new Map(params),
          signal,
          navigation: permissions && metadata.navigation(permissions, request),
        });
        if (!Array.isArray(entries))
          throw new TypeError("Expected a request grant list");
        grants.push(...entries);
      }
      const additions = resolveRequestPolicy({ grants });
      return { metadata, policy: extend(policy, additions) };
    },
  };
}

/** Client credentials belong to one browser or native app. Sharing its
 * transport across callers would let any request use that session. */
export function resolveRequestPolicy(options: SandboxOptions): ResolvedPolicy {
  const policy = resolvePolicy(options);
  const check = (operations: OperationTable) => {
    for (const op of operations.values()) {
      if (blocked(op.id) || (op.contract && blocked(op.contract.effect)))
        reject();
    }
  };
  check(policy.operations);
  for (const { operations, external } of policy.externals.values()) {
    check(operations);
    if (
      external.capabilities.some(blocked) ||
      external.operations?.some(clientOperation)
    )
      reject();
  }
  return { ...policy, checkSite };
}

const blocked = (id: string) => clientOnly.includes(id);
const clientOperation = (op: { id: string; effect: string }) =>
  blocked(op.id) || blocked(op.effect);

// A linked adapter need not consume the caller's portable ports. An
// exact-ID handler may have no declared effect. Check both at dispatch.
const checkSite: NonNullable<ResolvedPolicy["checkSite"]> = (op) => {
  if (
    clientOperation(op) ||
    op.effects?.some(blocked) ||
    op.ports?.some(clientOperation)
  )
    reject();
};

function reject(): never {
  throw new TypeError(
    "Client-only operations cannot be granted to a web request",
  );
}

export function checkHeader(name: string, authorization = false) {
  if (sensitive.has(name) && !(authorization && name === "authorization"))
    throw new TypeError("Reserved request header " + name);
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
    checkSite,
    limits: base.limits,
    yieldTask: base.yieldTask ?? next.yieldTask,
  };
}
