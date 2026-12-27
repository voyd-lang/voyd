import type {
  Artifact,
  Operation,
  RequestRequirements,
} from "@voyd-lang/lib/abi.js";
import {
  externalFunctionKey,
  type VoydExternalFunctionContract,
} from "@voyd-lang/package-adapter";
import { externalContracts } from "../runtime/external.js";
import { sameDeclaration } from "./adapters.js";
import { checkOperation } from "./contracts.js";
import type { OperationTable } from "./policy.js";

/** Metadata-only projections can compare permissions without loading a
 * provider. The actual contract is verified again at the invocation. */
export type InspectionPolicy = {
  operations: OperationTable;
  externals: ReadonlyMap<
    string,
    {
      external: VoydExternalFunctionContract;
      adapter: { transport?: string };
      operations: OperationTable;
    }
  >;
};

export type HostRequest =
  | { kind: "operation"; operation: Operation }
  | { kind: "external"; external: VoydExternalFunctionContract }
  | { kind: "service"; id: string };

export type MissingGrant = {
  kind: HostRequest["kind"];
  id: string;
  /** A delegated operation is checked in the named external function's scope. */
  via?: string;
  reason: "missing" | "contract";
};

export type Inspection = ScopeInspection & {
  scope: "entry" | "module";
  entries: string[];
  /** These callbacks have their own grants. Startup grants never satisfy them. */
  request?: ScopeInspection;
};

export type ScopeInspection = {
  capabilities: string[];
  operations: Operation[];
  externals: VoydExternalFunctionContract[];
  services: string[];
  requests: HostRequest[];
  /** Possible requests, including conditional calls and portable ports.
   * Never used to decide what to grant or to skip runtime checks. */
  missing: MissingGrant[];
};

export type InspectOptions = { entryName?: string };

/** Reading the immutable custom section requires neither instantiation nor
 * loading providers. Inspect all branches, including callbacks and tests. */
export function inspectArtifact(
  artifact: Artifact,
  { entryName }: InspectOptions = {},
  policies: { run?: InspectionPolicy; request?: InspectionPolicy } = {},
): Inspection {
  const entries = Object.keys(artifact.exports);
  if (entryName !== undefined && !Object.hasOwn(artifact.exports, entryName))
    throw new TypeError(`No public Voyd entry named ${entryName}`);
  const { requirements } = artifact;
  const scoped = entryName !== undefined && requirements !== undefined;
  const row =
    scoped && Object.hasOwn(requirements, entryName)
      ? requirements[entryName]
      : undefined;
  const rows = scoped ? (row ? [row] : []) : Object.values(requirements ?? {});
  const handlers = rows.flatMap((row) => (row.request ? [row.request] : []));
  const externals = externalContracts(artifact);
  return {
    scope: scoped ? "entry" : "module",
    entries,
    ...inspectScope({
      artifact,
      rows: requirements ? rows : undefined,
      externals,
      policy: policies.run,
    }),
    ...(handlers.length && {
      request: inspectScope({
        artifact,
        rows: handlers,
        externals,
        policy: policies.request,
      }),
    }),
  };
}

function inspectScope({
  artifact,
  rows,
  externals: contracts,
  policy,
}: {
  artifact: Artifact;
  rows?: RequestRequirements[];
  externals: VoydExternalFunctionContract[];
  policy?: InspectionPolicy;
}): ScopeInspection {
  const capabilities = new Set(rows?.flatMap((entry) => entry.capabilities));
  const escaping = rows && new Set(rows.flatMap((entry) => entry.operations));
  const servicesRequested =
    rows && new Set(rows.flatMap((entry) => entry.services));
  const externalIds = rows && new Set(rows.flatMap((entry) => entry.externals));
  const byId = new Map<string, Operation>();
  const services = new Set<string>();
  const missing: MissingGrant[] = [];
  const operationsByPort = new Map<string, Operation[]>();
  for (const site of artifact.sites) {
    const op = site.operation;
    if (site.op === "perform" && op && (!escaping || escaping.has(op.id))) {
      byId.set(op.id, op);
      capabilities.add(op.effect);
    }
    if (site.op === "external" && op?.ports)
      operationsByPort.set(op.id, op.ports);
    if (
      site.op.startsWith("web_") &&
      (!servicesRequested || servicesRequested.has(site.op))
    )
      services.add(site.op);
  }
  const operations = [...byId.values()];
  const externals = contracts.filter(
    (fn) => !externalIds || externalIds.has(key(fn)),
  );
  const requests: HostRequest[] = [];
  function check(op: Operation, grants?: OperationTable, via?: string) {
    const grant = grants?.get(op.id);
    const request = {
      kind: "operation" as const,
      id: op.id,
      ...(via && { via }),
    };
    if (!grant) missing.push({ ...request, reason: "missing" });
    else if (grant.contract) {
      try {
        checkOperation(artifact, op, grant.contract);
      } catch {
        missing.push({ ...request, reason: "contract" });
      }
    }
  }
  for (const operation of operations) {
    requests.push({ kind: "operation", operation });
    check(operation, policy?.operations);
  }
  for (const external of externals) {
    const id = key(external);
    requests.push({ kind: "external", external });
    external.capabilities.forEach((effect) => capabilities.add(effect));
    const approved = policy?.externals.get(id);
    if (!approved) {
      missing.push({ kind: "external", id, reason: "missing" });
      continue;
    }
    const portable = approved.adapter.transport === "component";
    if (!sameDeclaration(approved.external, external, portable))
      missing.push({ kind: "external", id, reason: "contract" });
    if (portable)
      for (const port of operationsByPort.get(id) ?? [])
        check(port, approved.operations, id);
  }
  for (const id of services) {
    requests.push({ kind: "service", id });
    missing.push({ kind: "service", id, reason: "missing" });
  }
  return {
    capabilities: [...capabilities].sort(),
    operations,
    externals,
    services: [...services],
    requests,
    missing,
  };
}

function key(fn: VoydExternalFunctionContract) {
  return externalFunctionKey(fn.interfaceId, fn.functionName);
}
