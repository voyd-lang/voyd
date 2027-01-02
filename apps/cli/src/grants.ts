import { dirname } from "node:path";
import { standardInput, writeBytes } from "./streams.js";
import {
  describeVoydPackageAdapters,
  loadVoydPackageAdapters,
  grant,
  Input,
  ReadStdin,
  WriteStdout,
  Output,
  Stderr,
  Exit,
  Log,
  type CapabilityGrant,
  type OperationGrant,
  systemClock,
  type Analysis,
  type Inspection,
  type SandboxOptions,
  type TestCase,
  type VoydPackageAdapter,
} from "@voyd-lang/sdk";
import {
  approvedCapabilities,
  externalContracts,
  resolvePolicy,
  type Artifact,
  type InspectionPolicy,
} from "@voyd-lang/sdk/js-host";
import {
  externalFunctionKey,
  type VoydExternalFunctionContract,
} from "@voyd-lang/package-adapter";
import {
  isOidc,
  standardGrant,
  type Policy,
  type Scope,
  type Selection,
} from "./policy.js";
import type {
  Policy as PolicyFile,
  Request as ScopeFile,
  Selection as FileSelection,
} from "./policy.generated.js";
import { logLevels, type LogLevel } from "./commands.js";
import { filesystemGrants } from "./filesystem.js";
import { reportError } from "./diagnostics.js";
import type { ServeWebModuleOptions } from "@voyd-lang/sdk/web";
import { openStorage, inspectStorage } from "./storage.js";
import { inspectAuthAdapters, openAuthAdapters } from "./auth-adapters.js";

type Binding = {
  external: VoydExternalFunctionContract;
  portable: boolean;
  selection: Selection;
};
type PlanScope = Pick<Scope, "limits" | "operations"> & {
  bindings: Map<string, Binding>;
};
export type Plan = {
  run: PlanScope;
  request: PlanScope;
  providers: Map<string, string>;
  unresolved: string[];
};
type Planning = {
  input: string;
  runtime: "node" | "native";
  artifact: Artifact;
  policy: Policy;
} & (
  | { mode: "test"; tests: readonly TestCase[] }
  | { mode: "run" | "serve" | "inspect"; inspection: Inspection }
);

/** Resolve only metadata here. A provider import (including a Rust build
 * script) is permitted only after both scopes have been validated. */
export async function planGrants(options: Planning): Promise<Plan> {
  const { input, runtime, artifact, policy, mode } = options;
  const contracts = externalContracts(artifact);
  const directMethods =
    mode === "test"
      ? testMethods(artifact, contracts, options.tests)
      : options.inspection.externals;
  const requestMethods =
    mode === "test"
      ? []
      : (options.inspection.request?.externals ??
        (artifact.requirements ? [] : contracts));
  const direct = selectMethods({
    scope: policy,
    contracts,
    requested: directMethods,
    mode,
  });
  const http = selectMethods({
    scope: policy.request,
    contracts,
    requested: requestMethods,
    mode,
  });
  const interfaceIds = [
    ...new Set([...direct, ...http].map((item) => item.external.interfaceId)),
  ];
  const available = await describeVoydPackageAdapters({
    interfaceIds,
    startDir: dirname(input),
    runtime,
  });
  const providers = new Map<string, string>();
  const unresolved = new Set<string>();
  function bind(scope: Scope, methods: typeof direct): PlanScope {
    const bindings = new Map<string, Binding>();
    for (const { external, selection } of methods) {
      const id = key(external);
      const info = available.find(
        (item) => item.interfaceId === external.interfaceId,
      );
      if (info && selection.provider && info.name !== selection.provider)
        throw new Error(
          `Expected provider ${selection.provider} for ${id}, found ${info.name}`,
        );
      const approved = approvedCapabilities(
        { transport: info?.portable ? "component" : undefined },
        {
          capabilities: selection.capabilities,
          grants: standard(selection.grants, inspectionIO),
        },
      );
      const missing = external.capabilities.find((cap) => !approved.has(cap));
      if (missing && (!selection.functions || mode === "inspect")) continue;
      if (!info) {
        if (mode !== "inspect")
          throw new Error(
            `Missing installed Voyd package adapter for ${external.interfaceId} on ${runtime}`,
          );
        unresolved.add(external.interfaceId);
        continue;
      }
      if (missing)
        throw new Error(
          `Missing capability ${missing} for ${id}. Approve it on this external in --grants.`,
        );
      if (bindings.has(id))
        throw new Error("Duplicate external grant for " + id);
      providers.set(external.interfaceId, info.name);
      bindings.set(id, { external, selection, portable: info.portable });
    }
    return { limits: scope.limits, operations: scope.operations, bindings };
  }
  const run = bind(policy, direct);
  const request = bind(policy.request, http);
  return { run, request, providers, unresolved: [...unresolved] };
}

function selectMethods({
  scope,
  contracts,
  requested,
  mode,
}: {
  scope: Scope;
  contracts: VoydExternalFunctionContract[];
  requested: VoydExternalFunctionContract[];
  mode: Planning["mode"];
}) {
  const active = new Set(requested.map(key));
  return scope.selections.flatMap((selection) => {
    const methods = contracts.filter(
      (fn) => fn.interfaceId === selection.adapter,
    );
    // A single test policy can cover multiple separately compiled files.
    if (mode !== "test") {
      if (!methods.length)
        throw new Error("Unknown adapter interface " + selection.adapter);
      for (const name of selection.functions ?? [])
        if (!methods.some((fn) => fn.functionName === name))
          throw new Error(
            "Unknown external " + selection.adapter + "::" + name,
          );
    }
    return methods
      .filter(
        (fn) =>
          active.has(key(fn)) &&
          (!selection.functions ||
            selection.functions.includes(fn.functionName)),
      )
      .map((external) => ({ external, selection }));
  });
}

function testMethods(
  artifact: Artifact,
  methods: VoydExternalFunctionContract[],
  tests: readonly TestCase[],
) {
  const { requirements } = artifact;
  if (!requirements) return methods;
  const ids = new Set(
    tests.flatMap((test) => requirements[test.entryName]?.externals ?? []),
  );
  return methods.filter((fn) => ids.has(key(fn)));
}

export type ExecutionContext = {
  input: string;
  wasm: Uint8Array;
  module: WebAssembly.Module;
  plan: Plan;
  debug?: boolean;
  machineOutput?: boolean;
  logLevel?: LogLevel;
  storage?: string;
  authAdapters?: string;
  sources?: Analysis["sources"];
};

export type Authority = SandboxOptions & {
  requestGrants?: ServeWebModuleOptions["requestGrants"];
  onDetachedFailure(error: unknown): void;
};

export async function withGrants<T>(
  {
    input,
    wasm,
    module,
    plan,
    machineOutput,
    logLevel = "info",
    storage,
    authAdapters,
    debug,
    sources,
  }: ExecutionContext,
  execute: (run: Authority, request: Authority) => Promise<T>,
): Promise<T> {
  const adapters = plan.providers.size
    ? await loadVoydPackageAdapters({
        startDir: dirname(input),
        wasm: module,
        interfaceIds: [...plan.providers.keys()],
        providers: plan.providers,
      })
    : [];
  const stdin = standardInput();
  const stdout = machineOutput ? process.stderr : process.stdout;
  const io: IO = {
    error: (text) => {
      process.stderr.write(text);
    },
    logLevel,
    filesystem: filesystemGrants(),
    read: stdin.line,
    readBytes: stdin.bytes,
    writeBytes: (bytes) => writeBytes(stdout, bytes),
    write: (text) => {
      stdout.write(text);
    },
  };
  const scope = (
    { operations, bindings, limits }: PlanScope,
    request: boolean,
  ): Authority => ({
    grants: [
      ...standard(
        operations.filter((name) => !isOidc(name)),
        io,
      ),
      ...[...bindings.values()].map((binding) =>
        authorize(binding, adapters, io),
      ),
    ],
    limits,
    onDetachedFailure(error) {
      console.error("Detached task failed");
      reportError(error, { debug, sources, wasm, request });
    },
  });
  const needsStorage = usesStorage(plan);
  const provider = needsStorage ? await openStorage(storage) : undefined;
  try {
    io.storage = provider?.grants;
    const selected = authOperations(plan);
    const auth = selected.length
      ? await openAuthAdapters(selected, authAdapters)
      : undefined;
    io.auth = auth?.providers;
    const request = scope(plan.request, true);
    const dynamic = plan.request.operations.filter(isOidc);
    if (dynamic.length) {
      const bind = auth?.navigation;
      if (!bind) throw new Error("Missing OIDC adapter");
      request.requestGrants = (info) =>
        standard(dynamic, { ...io, auth: bind(info) });
    }
    return await execute(scope(plan.run, false), request);
  } finally {
    io.filesystem.close();
    stdin.close();
    await provider?.close();
  }
}

export function authOperations(plan: Plan) {
  return [plan.run, plan.request]
    .flatMap(({ operations, bindings }) => [
      ...operations,
      ...[...bindings.values()].flatMap(({ selection }) => selection.grants),
    ])
    .filter((name) => name.startsWith("voyd.auth."));
}

export function usesStorage(plan: Plan) {
  return [plan.run, plan.request].some(
    ({ operations, bindings }) =>
      operations.some(isStorageGrant) ||
      [...bindings.values()].some(({ selection }) =>
        selection.grants.some(isStorageGrant),
      ),
  );
}

const isStorageGrant = (name: string) => name.startsWith("voyd.std.storage.");

const inspectionIO: IO = {
  filesystem: filesystemGrants(),
  storage: inspectStorage(),
  auth: inspectAuthAdapters(),
  error: () => {},
  logLevel: "info",
  read: async () => undefined,
  readBytes: async () => undefined,
  writeBytes: async () => {},
  write: () => {},
};

/** Project a proposed policy into the SDK inspector without importing providers. */
export function inspectionPolicy(scope: PlanScope): InspectionPolicy {
  const operations = (names: string[]) =>
    resolvePolicy({ grants: standard(names, inspectionIO) }).operations;
  return {
    operations: operations(scope.operations),
    externals: new Map(
      [...scope.bindings].map(([id, { external, selection, portable }]) => [
        id,
        {
          external,
          adapter: { transport: portable ? "component" : undefined },
          operations: operations(selection.grants),
        },
      ]),
    ),
  };
}

/** Transfer exact functions to the native runner. Its registry checks the
 * contract and enforces per-call delegation against the same Wasm bytes. */
export function nativePolicy(plan: Plan, serve: boolean): PolicyFile {
  const scope = ({ operations, limits, bindings }: PlanScope): ScopeFile => ({
    limits,
    grants: [
      ...operations,
      ...[...bindings.values()].map(
        ({ external, selection }): FileSelection => ({
          kind: "external",
          external: key(external),
          capabilities: selection.capabilities,
          grants: selection.grants,
        }),
      ),
    ],
  });
  return { ...scope(plan.run), ...(serve && { request: scope(plan.request) }) };
}

type IO = {
  filesystem: ReturnType<typeof filesystemGrants>;
  storage?: readonly CapabilityGrant[];
  auth?: readonly CapabilityGrant[];
  logLevel: LogLevel;
  error(text: string): void;
  read(signal: AbortSignal): Promise<string | undefined>;
  readBytes(max: number, signal: AbortSignal): Promise<Uint8Array | undefined>;
  writeBytes(bytes: Uint8Array): Promise<void>;
  write(text: string): void;
};

function authorize(
  { external, selection, portable }: Binding,
  adapters: VoydPackageAdapter[],
  io: IO,
) {
  const provider = adapters.find((adapter) =>
    Object.hasOwn(adapter.implementation, external.interfaceId),
  );
  if (!provider || (provider.transport === "component") !== portable)
    throw new Error("Unexpected provider for " + key(external));
  return grant.external(external, provider, {
    capabilities: selection.capabilities,
    grants: standard(selection.grants, io),
  });
}

function standard(names: string[], io: IO) {
  const services = [
    ...grant.time(systemClock),
    ...(io.storage ?? []),
    ...(io.auth ?? []),
  ];
  const operations = services.flatMap((group) => group.operations);
  // Each SDK operation has one handler, even when several directories are visible.
  const groups = Map.groupBy(names, (name) => name.split(":", 1)[0]);
  return [...groups].flatMap<OperationGrant | CapabilityGrant>(
    ([name, entries]) => {
      if (entries[0].includes(":"))
        return io.filesystem.grant(
          name,
          entries.map((entry) => entry.slice(name.length + 1)),
        );
      if (name === Output.write.contract.id) return grant.output(io.write);
      if (name === Stderr.write.contract.id) return grant.stderr(io.error);
      if (name === Exit.exit.contract.id) return grant.exit();
      if (name === Log.write.contract.id) {
        const minimum = logLevels.indexOf(io.logLevel);
        const labels = {
          Debug: "debug",
          Info: "info",
          Warning: "warn",
          Error: "error",
        } as const;
        return Log.write(({ level, message }) => {
          const severity = labels[level.$variant];
          if (logLevels.indexOf(severity) >= minimum)
            io.error(`[${severity}] ${message}\n`);
        });
      }
      if (name === Input.readLine.contract.id) return grant.input(io.read);
      if (name === ReadStdin.readBytes.contract.id)
        return grant.inputBytes(io.readBytes);
      if (name === WriteStdout.writeBytes.contract.id)
        return grant.outputBytes(io.writeBytes);
      const capabilities = standardGrant(name)?.capabilities;
      if (capabilities?.length)
        return capabilities.map((id) => {
          const provider = services.find((group) => group.id === id);
          if (!provider) throw new Error("Unknown host capability " + id);
          return provider;
        });
      const operation = operations.find((member) => member.id === name);
      if (!operation) throw new Error("Unknown host grant " + name);
      return operation;
    },
  );
}

export function key(fn: VoydExternalFunctionContract) {
  return externalFunctionKey(fn.interfaceId, fn.functionName);
}
