// Generated from apps/cli/policy.voyd by npm run generate:grants. Do not edit.

import type { ExecutionLimits } from "@voyd-lang/sdk/grants";
import {
  record,
  tagged,
  list,
  optional,
  id,
  readExecutionLimits,
} from "./policy-format.js";

export type Selection =
  | {
      kind: "external";
      external: string;
      provider?: string;
      capabilities?: string[];
      grants?: string[];
    }
  | {
      kind: "adapter";
      adapter: string;
      functions?: string[];
      provider?: string;
      capabilities?: string[];
      grants?: string[];
    };

export type Grant = string | Selection;

export type Request = {
  grants?: Grant[];
  limits?: ExecutionLimits;
};

export type Policy = {
  grants?: Grant[];
  limits?: ExecutionLimits;
  request?: Request;
};

export const readSelection = tagged<Selection>({
  external: {
    external: id,
    provider: optional(id),
    capabilities: optional(list(id)),
    grants: optional(list(id)),
  },
  adapter: {
    adapter: id,
    functions: optional(list(id)),
    provider: optional(id),
    capabilities: optional(list(id)),
    grants: optional(list(id)),
  },
});

function readGrant(value: unknown): Grant {
  return typeof value === "string" ? value : readSelection(value);
}

export const readRequest = record<Request>("Request", {
  grants: optional(list(readGrant)),
  limits: optional(readExecutionLimits),
});

export const readPolicy = record<Policy>("Policy", {
  grants: optional(list(readGrant)),
  limits: optional(readExecutionLimits),
  request: optional(readRequest),
});

export type StandardGrant = {
  id: string;
  names: string[];
  operations: string[];
  capabilities: string[];
  request: boolean;
  directory: boolean;
};

export const standardGrants: readonly StandardGrant[] = [
  {
    id: "voyd.std.input.read_line",
    names: [
      "input",
      "input.read_line",
      "voyd.std.input",
      "voyd.std.input.read_line",
    ],
    operations: ["voyd.std.input.read_line"],
    capabilities: [],
    request: false,
    directory: false,
  },
  {
    id: "voyd.std.output.write",
    names: [
      "output",
      "output.write",
      "voyd.std.output",
      "voyd.std.output.write",
    ],
    operations: ["voyd.std.output.write"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.stderr.write",
    names: [
      "stderr",
      "stderr.write",
      "voyd.std.stderr",
      "voyd.std.stderr.write",
    ],
    operations: ["voyd.std.stderr.write"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.log.write",
    names: ["log", "log.write", "voyd.std.log", "voyd.std.log.write"],
    operations: ["voyd.std.log.write"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.process.exit",
    names: ["process.exit", "voyd.std.process.exit", "exit", "voyd.std.exit"],
    operations: ["voyd.std.process.exit"],
    capabilities: [],
    request: false,
    directory: false,
  },
  {
    id: "voyd.std.vx.render",
    names: ["vx.render", "voyd.std.vx.render", "vx", "voyd.std.vx"],
    operations: ["voyd.std.vx.render"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.fs.read",
    names: ["fs.read_file", "voyd.std.fs.read"],
    operations: ["voyd.std.fs.read"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.write",
    names: ["fs.write_file", "voyd.std.fs.write"],
    operations: ["voyd.std.fs.write"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.read_dir",
    names: ["fs.read_dir", "voyd.std.fs.read_dir"],
    operations: ["voyd.std.fs.read_dir"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.create_dir",
    names: ["fs.create_dir", "voyd.std.fs.create_dir"],
    operations: ["voyd.std.fs.create_dir"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.remove_file",
    names: ["fs.remove_file", "voyd.std.fs.remove_file"],
    operations: ["voyd.std.fs.remove_file"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.remove_dir",
    names: ["fs.remove_dir", "voyd.std.fs.remove_dir"],
    operations: ["voyd.std.fs.remove_dir"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.rename",
    names: ["fs.rename", "voyd.std.fs.rename"],
    operations: ["voyd.std.fs.rename"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.reader",
    names: ["fs.read", "voyd.std.fs.reader"],
    operations: ["voyd.std.fs.read", "voyd.std.fs.read_dir"],
    capabilities: ["voyd.std.fs.reader"],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.writer",
    names: ["fs.write", "voyd.std.fs.writer"],
    operations: [
      "voyd.std.fs.write",
      "voyd.std.fs.create_dir",
      "voyd.std.fs.remove_file",
      "voyd.std.fs.remove_dir",
      "voyd.std.fs.rename",
    ],
    capabilities: ["voyd.std.fs.writer"],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs",
    names: ["fs", "voyd.std.fs"],
    operations: [
      "voyd.std.fs.read",
      "voyd.std.fs.read_dir",
      "voyd.std.fs.write",
      "voyd.std.fs.create_dir",
      "voyd.std.fs.remove_file",
      "voyd.std.fs.remove_dir",
      "voyd.std.fs.rename",
    ],
    capabilities: ["voyd.std.fs.reader", "voyd.std.fs.writer"],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.time.sleep",
    names: ["time.sleep", "voyd.std.time.sleep"],
    operations: ["voyd.std.time.sleep"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.time.monotonic_now",
    names: ["time.monotonic_now", "voyd.std.time.monotonic_now"],
    operations: ["voyd.std.time.monotonic_now"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.time.system_now",
    names: ["time.system_now", "voyd.std.time.system_now"],
    operations: ["voyd.std.time.system_now"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.time.clock",
    names: ["time.clock", "voyd.std.time.clock"],
    operations: ["voyd.std.time.monotonic_now", "voyd.std.time.system_now"],
    capabilities: ["voyd.std.time.clock"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.time",
    names: ["time", "voyd.std.time"],
    operations: [
      "voyd.std.time.sleep",
      "voyd.std.time.monotonic_now",
      "voyd.std.time.system_now",
    ],
    capabilities: ["voyd.std.time.clock", "voyd.std.time.timer"],
    request: true,
    directory: false,
  },
];
