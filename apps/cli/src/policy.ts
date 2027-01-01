import { readFile } from "node:fs/promises";
import { type ExecutionLimits } from "@voyd-lang/sdk/grants";
import { assertHttpLimits } from "@voyd-lang/sdk/js-host";
import { filePattern } from "./filesystem.js";
import type { PolicyOptions } from "./commands.js";
import {
  readPolicy as decodePolicy,
  readSelection,
  standardGrants,
  type Request as ScopeFile,
  type Selection as FileSelection,
} from "./policy.generated.js";

export type Policy = Scope & { request: Scope };
export type Scope = {
  operations: string[];
  selections: Selection[];
  limits: ExecutionLimits;
};

export type Selection = {
  adapter: string;
  functions?: string[];
  provider?: string;
  capabilities: string[];
  grants: string[];
};

/** Only a file explicitly chosen by the caller can replace the empty policy.
 * Parse once, before discovery, compilation or importing any providers. */
export async function readPolicy(
  options: PolicyOptions,
  mode: "run" | "test" | "serve" | "inspect",
): Promise<Policy> {
  const {
    grant,
    requestGrant = [],
    grants,
    timeoutMs,
    maxTasks,
    maxOutputBytes,
    requestMaxTasks,
    requestMaxOutputBytes,
  } = options;
  const limits = compact({ timeoutMs, maxTasks, maxOutputBytes });
  const requestLimits = compact({
    maxTasks: requestMaxTasks,
    maxOutputBytes: requestMaxOutputBytes,
  });
  const hasRequest =
    requestGrant.length > 0 || Object.keys(requestLimits).length > 0;
  if (
    grants !== undefined &&
    (grant.length || hasRequest || Object.keys(limits).length)
  )
    throw new Error("Choose --grants or inline grants and limits");
  const policy = decodePolicy(
    grants === undefined
      ? {
          grants: grant,
          limits,
          ...(hasRequest && {
            request: { grants: requestGrant, limits: requestLimits },
          }),
        }
      : await policyFile(grants),
  );
  if (mode !== "serve" && mode !== "inspect" && policy.request !== undefined)
    throw new Error("Request grants require serve or inspect");
  const run = scope(policy, mode === "serve" ? "listener" : "run");
  const http = scope(policy.request ?? {}, "request");
  return { ...run, request: http };
}

function scope(
  { grants = [], limits = {} }: ScopeFile,
  mode: "listener" | "request" | "run",
): Scope {
  const request = mode === "request";
  if (mode !== "run") assertHttpLimits(limits);
  const operations: string[] = [];
  const selections: Selection[] = [];
  const seen = new Set<string>();
  for (const item of grants) {
    if (
      typeof item === "string" &&
      (!item.includes(":") || aliases.has(item.split(":", 1)[0]))
    ) {
      operations.push(...standard(item, seen, { request }));
      continue;
    }
    selections.push(
      selection(typeof item === "string" ? selector(item) : item, request),
    );
  }
  return { operations, selections, limits };
}

function selection(entry: FileSelection, request: boolean): Selection {
  const { provider, capabilities = [] } = entry;
  unique(capabilities, "capabilities");
  const delegated = new Set<string>();
  const grants = (entry.grants ?? []).flatMap((name) =>
    standard(name, delegated, { request, delegated: true }),
  );
  const external = entry.kind === "external";
  const [adapter, method, ...rest] = (
    external ? entry.external : entry.adapter
  ).split("::");
  if (!adapter || (external ? !method : method !== undefined) || rest.length)
    throw new Error(
      "Use adapter:<interface> or external:<interface>::<function>",
    );
  const functions = external ? [method] : entry.functions;
  if (functions) {
    if (!functions.length) throw new Error("Expected at least one function");
    unique(functions, "functions");
  }
  return { adapter, functions, provider, capabilities, grants };
}

function selector(value: string) {
  const colon = value.indexOf(":");
  const kind = value.slice(0, colon);
  return readSelection({ [kind]: value.slice(colon + 1), kind });
}

const aliases = new Map(
  standardGrants.flatMap((grant) =>
    grant.names.map((name) => [name, grant] as const),
  ),
);

export function standardGrant(operation: string) {
  const grant = aliases.get(operation);
  return grant?.id === operation ? grant : undefined;
}

function standard(
  value: string,
  seen: Set<string>,
  { request, delegated }: { request: boolean; delegated?: boolean },
) {
  const [name, directory, ...extra] = value.split(":");
  const grant = aliases.get(name);
  if (!grant) throw new Error("Unknown host grant " + value);
  if (grant.directory) {
    if (request || delegated)
      throw new Error(
        "Filesystem grants are only available directly to the program",
      );
    if (!directory || extra.length)
      throw new Error("Expected " + name + ":<relative-path>");
  } else if (directory !== undefined)
    throw new Error("Unknown host grant " + value);
  if (request && !grant.request)
    throw new Error(
      "HTTP requests cannot read process stdin or exit the program",
    );
  const keys = grant.operations.map((operation) => {
    const key = directory
      ? operation +
        ":" +
        filePattern(operation, directory, !!grant.capabilities.length)
      : operation;
    if (seen.has(key)) throw new Error("Duplicate operation grant for " + key);
    seen.add(key);
    return key;
  });
  // Retain capability approvals for explicit groups in portable adapter policies.
  return directory ? keys : [grant.id];
}

function unique(entries: string[], name: string) {
  if (new Set(entries).size !== entries.length)
    throw new Error("Duplicate ID in " + name);
}

function compact(limits: ExecutionLimits) {
  return Object.fromEntries(
    Object.entries(limits).filter(([, value]) => value !== undefined),
  );
}

async function policyFile(selector: string) {
  const [file, profile, ...rest] = selector.split("#");
  if (!file || rest.length || profile === "")
    throw new Error("Expected file[#profile]");
  const value = parseFile(await readFile(file));
  if (profile === undefined) return value;
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, "profiles") ||
    !("profiles" in value)
  )
    throw new Error("Expected a profiles object");
  const profiles = value.profiles;
  if (!profiles || typeof profiles !== "object" || Array.isArray(profiles))
    throw new Error("Expected named grant profiles");
  for (const [name, policy] of Object.entries(profiles)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name))
      throw new Error("Invalid profile name " + name);
    decodePolicy(policy);
  }
  if (!Object.hasOwn(profiles, profile))
    throw new Error("Unknown grants profile " + profile);
  return (profiles as Record<string, unknown>)[profile];
}

export async function readAuthConfig(file: string) {
  const bytes = await readFile(file);
  try {
    const config = parseFile(bytes);
    if (
      config &&
      typeof config === "object" &&
      !Array.isArray(config) &&
      "path" in config &&
      typeof config.path === "string" &&
      config.path &&
      !config.path.includes("\0")
    )
      return config as { path: string };
  } catch {
    // JSON parser diagnostics can contain snippets of secrets.
  }
  throw new Error("Invalid authentication configuration");
}

export function parseFile(bytes: Uint8Array): unknown {
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const value: unknown = JSON.parse(text);
  // JSON.parse keeps the last duplicate. A policy must have one interpretation.
  // Keep the original number tokens too. JSON.parse can round a fraction to an integer.
  const stack: Set<string>[] = [];
  for (const [token] of text.matchAll(
    /"(?:[^"\\]|\\.)*"\s*:?|[{}]|-?\d[\d.eE+-]*/g,
  )) {
    if (
      /^[-\d]/.test(token) &&
      (!/^\d+$/.test(token) || !Number.isSafeInteger(Number(token)))
    )
      throw new Error("Expected an unsigned integer limit");
    if (token.startsWith('"') && token.includes("\\u")) {
      const text = JSON.parse(token.replace(/:$/, "")) as string;
      if (!text.isWellFormed())
        throw new Error("Invalid Unicode in configuration");
    }
    if (token === "{") stack.push(new Set());
    else if (token === "}") stack.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const fields = stack.at(-1)!;
      if (fields.has(key)) throw new Error("Duplicate policy field " + key);
      fields.add(key);
    }
  }
  return value;
}
