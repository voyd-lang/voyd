import { VxRenderer } from "@voyd-lang/js-host";
import { renderNodeToString } from "@voyd-lang/vx-dom/server";

/** Support the legacy JSON operation. Pure render_static needs no grant. */
export function vxRenderer() {
  return VxRenderer.render((treeJson) => {
    try {
      return {
        $variant: "Ok",
        value: renderNodeToString(JSON.parse(treeJson)),
      };
    } catch (error) {
      return {
        $variant: "Err",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

export { VxRenderer };

/** Grant constructors are also available without the compiler dependency. */
export {
  grant,
  defineCapability,
  defineOperation,
  defineExternal,
  Input,
  Output,
  Stderr,
  Exit,
  Clock,
  Sleep,
  Env,
  Read,
  Write,
  Log,
  systemClock,
  createDeterministicRuntime,
  VoydExit,
  ExecutionLimitError,
  UnhandledCapabilityError,
  CancelledRunError,
} from "@voyd-lang/js-host";
export type {
  Grant,
  SandboxOptions,
  ExecutionLimits,
  CapabilityGrant,
  ExternalGrant,
  AdapterGrant,
  OperationGrant,
  OperationContract,
  OperationBinding,
  CapabilityBinding,
  CapabilityImplementation,
  ValueHandler,
  OperationHandler,
  Delegation,
  ExternalBinding,
  ExternalSelector,
  AdapterOptions,
  InvocationOptions,
  ManagedRun,
  RunStats,
  EffectControl,
  RuntimeClock,
  InspectOptions,
  Inspection,
  ScopeInspection,
  MissingGrant,
  HostRequest,
  EnvHandlers,
  ReadHandlers,
  WriteHandlers,
  LogHandlers,
  ClockHandlers,
  SleepHandlers,
  InputHandlers,
  OutputHandlers,
  StderrHandlers,
  ExitHandlers,
  VxRendererHandlers,
} from "@voyd-lang/js-host";

export {
  PersistentRead,
  PersistentWrite,
  TemporaryRead,
  TemporaryWrite,
  CollectionRead,
  VersionedScan,
  CollectionWrite,
  type PersistentReadHandlers,
  type PersistentWriteHandlers,
  type TemporaryReadHandlers,
  type TemporaryWriteHandlers,
  type CollectionReadHandlers,
  type VersionedScanHandlers,
  type CollectionWriteHandlers,
} from "@voyd-lang/js-host";

export * from "./web/grants.generated.js";

export * from "./auth/legacy.generated.js";
export * from "./auth/operations.generated.js";
