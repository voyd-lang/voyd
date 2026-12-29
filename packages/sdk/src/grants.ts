import { VxRenderer } from "@voyd-lang/js-host";
import { renderNodeToString } from "@voyd-lang/vx-dom/server";

/** Grant static rendering with the same validation and escaping as web routes. */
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
  Time,
  Env,
  Fs,
  Directories,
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
  Clock,
  InspectOptions,
  Inspection,
  ScopeInspection,
  MissingGrant,
  HostRequest,
  EnvHandlers,
  FsHandlers,
  DirectoriesHandlers,
  LogHandlers,
  TimeHandlers,
  InputHandlers,
  OutputHandlers,
  StderrHandlers,
  ExitHandlers,
  VxRendererHandlers,
} from "@voyd-lang/js-host";
