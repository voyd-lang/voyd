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
    id: "voyd.std.input.read_bytes",
    names: [
      "input.bytes",
      "input.read_bytes",
      "voyd.std.input.bytes",
      "voyd.std.input.read_bytes",
    ],
    operations: ["voyd.std.input.read_bytes"],
    capabilities: [],
    request: false,
    directory: false,
  },
  {
    id: "voyd.std.output.write_bytes",
    names: [
      "output.bytes",
      "output.write_bytes",
      "voyd.std.output.bytes",
      "voyd.std.output.write_bytes",
    ],
    operations: ["voyd.std.output.write_bytes"],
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
    id: "voyd.std.fs.read_at",
    names: ["fs.read_at", "voyd.std.fs.read_at"],
    operations: ["voyd.std.fs.read_at"],
    capabilities: [],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs.append",
    names: ["fs.append", "voyd.std.fs.append"],
    operations: ["voyd.std.fs.append"],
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
    operations: [
      "voyd.std.fs.read",
      "voyd.std.fs.read_dir",
      "voyd.std.fs.read_at",
    ],
    capabilities: ["voyd.std.fs.reader", "voyd.std.fs.range"],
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
      "voyd.std.fs.append",
    ],
    capabilities: ["voyd.std.fs.writer", "voyd.std.fs.appender"],
    request: false,
    directory: true,
  },
  {
    id: "voyd.std.fs",
    names: ["fs", "voyd.std.fs"],
    operations: [
      "voyd.std.fs.read",
      "voyd.std.fs.read_dir",
      "voyd.std.fs.read_at",
      "voyd.std.fs.write",
      "voyd.std.fs.create_dir",
      "voyd.std.fs.remove_file",
      "voyd.std.fs.remove_dir",
      "voyd.std.fs.rename",
      "voyd.std.fs.append",
    ],
    capabilities: [
      "voyd.std.fs.reader",
      "voyd.std.fs.range",
      "voyd.std.fs.writer",
      "voyd.std.fs.appender",
    ],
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
  {
    id: "voyd.std.storage.persistent.get",
    names: ["storage.persistent.get", "voyd.std.storage.persistent.get"],
    operations: ["voyd.std.storage.persistent.get"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.persistent.read",
    names: ["storage.persistent.read", "voyd.std.storage.persistent.read"],
    operations: ["voyd.std.storage.persistent.get"],
    capabilities: ["voyd.std.storage.persistent.read"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.persistent.set",
    names: ["storage.persistent.set", "voyd.std.storage.persistent.set"],
    operations: ["voyd.std.storage.persistent.set"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.persistent.remove",
    names: ["storage.persistent.remove", "voyd.std.storage.persistent.remove"],
    operations: ["voyd.std.storage.persistent.remove"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.persistent.write",
    names: ["storage.persistent.write", "voyd.std.storage.persistent.write"],
    operations: [
      "voyd.std.storage.persistent.set",
      "voyd.std.storage.persistent.remove",
    ],
    capabilities: ["voyd.std.storage.persistent.write"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.persistent",
    names: ["storage.persistent", "voyd.std.storage.persistent"],
    operations: [
      "voyd.std.storage.persistent.get",
      "voyd.std.storage.persistent.set",
      "voyd.std.storage.persistent.remove",
    ],
    capabilities: [
      "voyd.std.storage.persistent.read",
      "voyd.std.storage.persistent.write",
    ],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.temporary.get",
    names: ["storage.temporary.get", "voyd.std.storage.temporary.get"],
    operations: ["voyd.std.storage.temporary.get"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.temporary.read",
    names: ["storage.temporary.read", "voyd.std.storage.temporary.read"],
    operations: ["voyd.std.storage.temporary.get"],
    capabilities: ["voyd.std.storage.temporary.read"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.temporary.set",
    names: ["storage.temporary.set", "voyd.std.storage.temporary.set"],
    operations: ["voyd.std.storage.temporary.set"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.temporary.remove",
    names: ["storage.temporary.remove", "voyd.std.storage.temporary.remove"],
    operations: ["voyd.std.storage.temporary.remove"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.temporary.write",
    names: ["storage.temporary.write", "voyd.std.storage.temporary.write"],
    operations: [
      "voyd.std.storage.temporary.set",
      "voyd.std.storage.temporary.remove",
    ],
    capabilities: ["voyd.std.storage.temporary.write"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.temporary",
    names: ["storage.temporary", "voyd.std.storage.temporary"],
    operations: [
      "voyd.std.storage.temporary.get",
      "voyd.std.storage.temporary.set",
      "voyd.std.storage.temporary.remove",
    ],
    capabilities: [
      "voyd.std.storage.temporary.read",
      "voyd.std.storage.temporary.write",
    ],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection.get",
    names: ["storage.collection.get", "voyd.std.storage.collection.get"],
    operations: ["voyd.std.storage.collection.get"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection.scan",
    names: ["storage.collection.scan", "voyd.std.storage.collection.scan"],
    operations: ["voyd.std.storage.collection.scan"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection.scan_versioned",
    names: [
      "storage.collection.scan_versioned",
      "voyd.std.storage.collection.scan_versioned",
    ],
    operations: ["voyd.std.storage.collection.scan_versioned"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection.read",
    names: ["storage.collection.read", "voyd.std.storage.collection.read"],
    operations: [
      "voyd.std.storage.collection.get",
      "voyd.std.storage.collection.scan",
      "voyd.std.storage.collection.scan_versioned",
    ],
    capabilities: [
      "voyd.std.storage.collection.read",
      "voyd.std.storage.collection.versions",
    ],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection.commit",
    names: ["storage.collection.commit", "voyd.std.storage.collection.commit"],
    operations: ["voyd.std.storage.collection.commit"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection.write",
    names: ["storage.collection.write", "voyd.std.storage.collection.write"],
    operations: ["voyd.std.storage.collection.commit"],
    capabilities: ["voyd.std.storage.collection.write"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.std.storage.collection",
    names: ["storage.collection", "voyd.std.storage.collection"],
    operations: [
      "voyd.std.storage.collection.get",
      "voyd.std.storage.collection.scan",
      "voyd.std.storage.collection.scan_versioned",
      "voyd.std.storage.collection.commit",
    ],
    capabilities: [
      "voyd.std.storage.collection.read",
      "voyd.std.storage.collection.versions",
      "voyd.std.storage.collection.write",
    ],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.password.hash",
    names: ["auth.password.hash", "voyd.auth.password.hash"],
    operations: ["voyd.auth.password.hash"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.password.verify",
    names: ["auth.password.verify", "voyd.auth.password.verify"],
    operations: ["voyd.auth.password.verify"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.password.needs_rehash",
    names: ["auth.password.needs_rehash", "voyd.auth.password.needs_rehash"],
    operations: ["voyd.auth.password.needs_rehash"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.password",
    names: ["auth.password", "voyd.auth.password"],
    operations: [
      "voyd.auth.password.hash",
      "voyd.auth.password.verify",
      "voyd.auth.password.needs_rehash",
    ],
    capabilities: ["voyd.auth.password"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.random.generate",
    names: ["auth.random.generate", "voyd.auth.random.generate"],
    operations: ["voyd.auth.random.generate"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.random",
    names: ["auth.random", "voyd.auth.random"],
    operations: ["voyd.auth.random.generate"],
    capabilities: ["voyd.auth.random"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.lookup.digest",
    names: ["auth.lookup.digest", "voyd.auth.lookup.digest"],
    operations: ["voyd.auth.lookup.digest"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.lookup",
    names: ["auth.lookup", "voyd.auth.lookup"],
    operations: ["voyd.auth.lookup.digest"],
    capabilities: ["voyd.auth.lookup"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.codes.generate",
    names: ["auth.codes.generate", "voyd.auth.codes.generate"],
    operations: ["voyd.auth.codes.generate"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.codes.verify",
    names: ["auth.codes.verify", "voyd.auth.codes.verify"],
    operations: ["voyd.auth.codes.verify"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.codes",
    names: ["auth.codes", "voyd.auth.codes"],
    operations: ["voyd.auth.codes.generate", "voyd.auth.codes.verify"],
    capabilities: ["voyd.auth.codes"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.totp.enroll",
    names: ["auth.totp.enroll", "voyd.auth.totp.enroll"],
    operations: ["voyd.auth.totp.enroll"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.totp.match_step",
    names: ["auth.totp.match_step", "voyd.auth.totp.match_step"],
    operations: ["voyd.auth.totp.match_step"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.totp",
    names: ["auth.totp", "voyd.auth.totp"],
    operations: ["voyd.auth.totp.enroll", "voyd.auth.totp.match_step"],
    capabilities: ["voyd.auth.totp"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.oidc.prepare",
    names: ["auth.oidc.prepare", "voyd.auth.oidc.prepare"],
    operations: ["voyd.auth.oidc.prepare"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.oidc.navigate",
    names: ["auth.oidc.navigate", "voyd.auth.oidc.navigate"],
    operations: ["voyd.auth.oidc.navigate"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.oidc.check",
    names: ["auth.oidc.check", "voyd.auth.oidc.check"],
    operations: ["voyd.auth.oidc.check"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.oidc.redeem",
    names: ["auth.oidc.redeem", "voyd.auth.oidc.redeem"],
    operations: ["voyd.auth.oidc.redeem"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.oidc.cancel",
    names: ["auth.oidc.cancel", "voyd.auth.oidc.cancel"],
    operations: ["voyd.auth.oidc.cancel"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.oidc",
    names: ["auth.oidc", "voyd.auth.oidc"],
    operations: [
      "voyd.auth.oidc.prepare",
      "voyd.auth.oidc.navigate",
      "voyd.auth.oidc.check",
      "voyd.auth.oidc.redeem",
      "voyd.auth.oidc.cancel",
    ],
    capabilities: ["voyd.auth.oidc"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.passkey.register",
    names: ["auth.passkey.register", "voyd.auth.passkey.register"],
    operations: ["voyd.auth.passkey.register"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.passkey.enroll",
    names: ["auth.passkey.enroll", "voyd.auth.passkey.enroll"],
    operations: ["voyd.auth.passkey.enroll"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.passkey.start",
    names: ["auth.passkey.start", "voyd.auth.passkey.start"],
    operations: ["voyd.auth.passkey.start"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.passkey.key",
    names: ["auth.passkey.key", "voyd.auth.passkey.key"],
    operations: ["voyd.auth.passkey.key"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.passkey.verify",
    names: ["auth.passkey.verify", "voyd.auth.passkey.verify"],
    operations: ["voyd.auth.passkey.verify"],
    capabilities: [],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.passkey",
    names: ["auth.passkey", "voyd.auth.passkey"],
    operations: [
      "voyd.auth.passkey.register",
      "voyd.auth.passkey.enroll",
      "voyd.auth.passkey.start",
      "voyd.auth.passkey.key",
      "voyd.auth.passkey.verify",
    ],
    capabilities: ["voyd.auth.passkey"],
    request: true,
    directory: false,
  },
  {
    id: "voyd.auth.token",
    names: ["auth.token", "voyd.auth.token"],
    operations: ["voyd.auth.random.generate", "voyd.auth.lookup.digest"],
    capabilities: ["voyd.auth.random", "voyd.auth.lookup"],
    request: true,
    directory: false,
  },
];
