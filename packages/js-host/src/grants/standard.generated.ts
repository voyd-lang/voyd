// Generated from Voyd declarations. Do not edit.
import { defineCapability, defineOperation, type CapabilityImplementation } from "./operations.js";

export const Input = defineCapability("voyd.std.input", {
  ["readLine"]: defineOperation<[], { $variant: "Some"; "value": string } | { $variant: "None" }>({"id":"voyd.std.input.read_line","effect":"voyd.std.input","mode":"tail","params":[],"result":{"kind":"union","variants":[{"name":"Some","fields":[{"name":"value","schema":{"kind":"string"}}]},{"name":"None","fields":[]}]}}),
});
export type InputHandlers = CapabilityImplementation<typeof Input.operations>;

export const Output = defineCapability("voyd.std.output", {
  ["write"]: defineOperation<[text: string], void>({"id":"voyd.std.output.write","effect":"voyd.std.output","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"void"}}),
});
export type OutputHandlers = CapabilityImplementation<typeof Output.operations>;

export const Stderr = defineCapability("voyd.std.stderr", {
  ["write"]: defineOperation<[text: string], void>({"id":"voyd.std.stderr.write","effect":"voyd.std.stderr","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"void"}}),
});
export type StderrHandlers = CapabilityImplementation<typeof Stderr.operations>;

export const Exit = defineCapability("voyd.std.process", {
  ["exit"]: defineOperation<[code: number], void>({"id":"voyd.std.process.exit","effect":"voyd.std.process","mode":"resume","params":[{"kind":"i32"}],"result":{"kind":"void"}}),
});
export type ExitHandlers = CapabilityImplementation<typeof Exit.operations>;

export const Time = defineCapability("voyd.std.time", {
  ["sleep"]: defineOperation<[milliseconds: bigint], void>({"id":"voyd.std.time.sleep","effect":"voyd.std.time","mode":"tail","params":[{"kind":"i64"}],"result":{"kind":"void"}}),
  ["monotonicNow"]: defineOperation<[], bigint>({"id":"voyd.std.time.monotonic_now","effect":"voyd.std.time","mode":"tail","params":[],"result":{"kind":"i64"}}),
  ["systemNow"]: defineOperation<[], bigint>({"id":"voyd.std.time.system_now","effect":"voyd.std.time","mode":"tail","params":[],"result":{"kind":"i64"}}),
});
export type TimeHandlers = CapabilityImplementation<typeof Time.operations>;

export const Log = defineCapability("voyd.std.log", {
  ["write"]: defineOperation<[entry: { "level": { $variant: "Debug" } | { $variant: "Info" } | { $variant: "Warning" } | { $variant: "Error" }; "message": string }], void>({"id":"voyd.std.log.write","effect":"voyd.std.log","mode":"tail","params":[{"kind":"record","fields":[{"name":"level","schema":{"kind":"union","variants":[{"name":"Debug","fields":[]},{"name":"Info","fields":[]},{"name":"Warning","fields":[]},{"name":"Error","fields":[]}]}},{"name":"message","schema":{"kind":"string"}}]}],"result":{"kind":"void"}}),
});
export type LogHandlers = CapabilityImplementation<typeof Log.operations>;

export const Env = defineCapability("voyd.std.env", {
  ["get"]: defineOperation<[name: string], { $variant: "Some"; "value": string } | { $variant: "None" }>({"id":"voyd.std.env.get","effect":"voyd.std.env","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Some","fields":[{"name":"value","schema":{"kind":"string"}}]},{"name":"None","fields":[]}]}}),
});
export type EnvHandlers = CapabilityImplementation<typeof Env.operations>;

export const Fs = defineCapability("voyd.std.fs", {
  ["read"]: defineOperation<[path: string], { $variant: "Ok"; "value": Uint8Array } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.read","effect":"voyd.std.fs","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"bytes"}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
  ["write"]: defineOperation<[path: string, bytes: Uint8Array], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.write","effect":"voyd.std.fs","mode":"tail","params":[{"kind":"string"},{"kind":"bytes"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
});
export type FsHandlers = CapabilityImplementation<typeof Fs.operations>;

export const Directories = defineCapability("voyd.std.fs.directories", {
  ["readDir"]: defineOperation<[path: string], { $variant: "Ok"; "value": ReadonlyArray<{ "name": string; "is_file": boolean; "is_dir": boolean }> } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.read_dir","effect":"voyd.std.fs.directories","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"array","element":{"kind":"record","fields":[{"name":"name","schema":{"kind":"string"}},{"name":"is_file","schema":{"kind":"bool"}},{"name":"is_dir","schema":{"kind":"bool"}}]}}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
  ["createDir"]: defineOperation<[path: string], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.create_dir","effect":"voyd.std.fs.directories","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
});
export type DirectoriesHandlers = CapabilityImplementation<typeof Directories.operations>;

export const FileChanges = defineCapability("voyd.std.fs.changes", {
  ["removeFile"]: defineOperation<[path: string], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.remove_file","effect":"voyd.std.fs.changes","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
  ["removeDir"]: defineOperation<[path: string], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.remove_dir","effect":"voyd.std.fs.changes","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
  ["rename"]: defineOperation<[path: string, to: string], { $variant: "Ok"; "value": Record<string, never> } | { $variant: "Err"; "error": { "code": string; "message": string } }>({"id":"voyd.std.fs.rename","effect":"voyd.std.fs.changes","mode":"tail","params":[{"kind":"string"},{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"record","fields":[]}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"record","fields":[{"name":"code","schema":{"kind":"string"}},{"name":"message","schema":{"kind":"string"}}]}}]}]}}),
});
export type FileChangesHandlers = CapabilityImplementation<typeof FileChanges.operations>;

export const VxRenderer = defineCapability("voyd.std.vx", {
  ["render"]: defineOperation<[treeJson: string], { $variant: "Ok"; "value": string } | { $variant: "Err"; "error": string }>({"id":"voyd.std.vx.render","effect":"voyd.std.vx","mode":"tail","params":[{"kind":"string"}],"result":{"kind":"union","variants":[{"name":"Ok","fields":[{"name":"value","schema":{"kind":"string"}}]},{"name":"Err","fields":[{"name":"error","schema":{"kind":"string"}}]}]}}),
});
export type VxRendererHandlers = CapabilityImplementation<typeof VxRenderer.operations>;
