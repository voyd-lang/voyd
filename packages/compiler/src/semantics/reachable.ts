import {
  isRouteRegistration,
  visitTargets,
  visitWitnesses,
} from "./codegen-view/index.js";
import type { Artifact, IR, ProgramCodegenView } from "./codegen-view/index.js";
import type { EntryRequirements } from "@voyd-lang/lib/abi.js";

type HostRequest = {
  kind: "operations" | "externals" | "services";
  id: string;
  effect?: string;
};

type Edges = Map<string, Set<string>>;

/** Run after all bodies and dispatch tables have been checked. Stable ids and
 * source order let the emitter reuse every retained reference and span. */
export function selectReachable(
  view: ProgramCodegenView,
  capabilityId?: (trait: string) => string,
): ProgramCodegenView {
  const functions = new Map(view.functions.map((fn) => [fn.id, fn]));
  const live = new Set<string>();
  const mark = (id: string) => live.add(id);
  for (const fn of view.functions) {
    if (fn.exportNames.length || fn.exportedExternal) mark(fn.id);
  }
  visitWitnesses(view.types, mark);

  const callers: Edges = new Map();
  const handlers: Edges = new Map();
  const closures: Edges = new Map();
  const indirect: Edges = new Map();
  const requests = new Map<
    string,
    { request: HostRequest; users: Set<string> }
  >();
  // Set iteration includes ids appended while tracing, once per function.
  for (const id of live) {
    const fn = functions.get(id);
    if (!fn) continue;
    trace(fn.body, {
      mark(target) {
        mark(target);
        if (capabilityId) add(callers, target, id);
      },
      closure(type, target) {
        add(closures, type, target);
      },
      route(type, target) {
        if (!target) return add(indirect, type, id);
        mark(target);
        add(handlers, target, id);
      },
      request(request) {
        if (!capabilityId) return;
        const key = request.kind + ":" + request.id;
        if (!requests.has(key))
          requests.set(key, { request, users: new Set() });
        requests.get(key)!.users.add(id);
      },
    });
  }
  const retained = view.functions.filter((fn) => live.has(fn.id));
  if (!capabilityId) return { ...view, functions: retained };
  // A first-class callback may come from more than one expression. Include
  // the possible targets of its specialized type without evaluating the app.
  for (const [type, sites] of indirect)
    for (const target of closures.get(type) ?? [])
      for (const id of sites) add(handlers, target, id);

  const requirements: NonNullable<Artifact["requirements"]> =
    Object.create(null);
  const entries = new Map<string, EntryRequirements>();
  const callbacks = new Map<string, EntryRequirements>();
  for (const fn of retained) {
    if (!fn.exportNames.length && !handlers.has(fn.id)) continue;
    const row = () => ({
      capabilities: [...new Set(fn.effects.map(capabilityId))].sort(),
      externals: [],
      operations: [],
      services: [],
    });
    if (fn.exportNames.length) entries.set(fn.id, row());
    if (handlers.has(fn.id)) callbacks.set(fn.id, row());
  }
  // A route callback is a second root. Stop at its registration boundary and
  // check its own escaping row, even when the same function is also an entry.
  for (const { request, users } of requests.values()) {
    for (const id of users) {
      collect(entries.get(id), request);
      collect(callbacks.get(id), request);
      callers.get(id)?.forEach((caller) => users.add(caller));
    }
  }
  for (const [target, sites] of handlers) {
    const callback = callbacks.get(target);
    if (!callback) continue;
    for (const id of sites) {
      callers.get(id)?.forEach((caller) => sites.add(caller));
      const entry = entries.get(id);
      if (!entry) continue;
      const row = (entry.request ??= {
        capabilities: [],
        externals: [],
        operations: [],
        services: [],
      });
      for (const key of [
        "capabilities",
        "operations",
        "externals",
        "services",
      ] as const)
        for (const value of callback[key])
          if (!row[key].includes(value)) row[key].push(value);
    }
  }
  for (const [id, info] of entries) {
    if (
      !info.request &&
      !info.capabilities.length &&
      !info.externals.length &&
      !info.operations.length &&
      !info.services.length
    )
      continue;
    for (const name of functions.get(id)!.exportNames)
      requirements[name] = info;
  }
  return { ...view, requirements, functions: retained };
}

function add(edges: Edges, target: string, id: string) {
  if (!edges.has(target)) edges.set(target, new Set());
  edges.get(target)!.add(id);
}

function collect(row: EntryRequirements | undefined, request: HostRequest) {
  if (row && (!request.effect || row.capabilities.includes(request.effect)))
    row[request.kind].push(request.id);
}

function trace(
  body: IR,
  {
    mark,
    closure,
    route,
    request,
  }: {
    mark(id: string): void;
    closure(type: string, target: string): void;
    route(type: string, target?: string): void;
    request(value: HostRequest): void;
  },
) {
  const pending = [body];
  while (pending.length) {
    const node = pending.pop()!;
    switch (node.kind) {
      case "literal":
      case "get":
      case "break":
      case "continue":
        break;
      case "while":
        pending.push(node.condition, node.body);
        break;
      case "if":
        pending.push(node.condition, node.yes, node.no);
        break;
      case "block":
        for (const item of node.items) pending.push(item);
        break;
      case "set":
      case "return":
      case "unary":
        pending.push(node.value);
        break;
      case "binary":
        pending.push(node.left, node.right);
        break;
      case "call":
        mark(node.target);
        pending.push(...node.args);
        break;
      case "runtime": {
        const op = node.data?.operation;
        if (node.op === "perform" && op) {
          request({ kind: "operations", id: op.id, effect: op.effect });
        } else if (node.op === "external" && op) {
          request({ kind: "externals", id: op.id });
        } else if (node.op.startsWith("web_")) {
          request({ kind: "services", id: node.op });
        }
        if (node.op === "closure" && node.data?.name)
          closure(node.type, node.data.name);
        if (isRouteRegistration(node.op)) {
          const handler = node.args[1]!;
          if (
            handler.kind === "runtime" &&
            handler.op === "closure" &&
            handler.data?.name
          ) {
            route(handler.type, handler.data.name);
            closure(handler.type, handler.data.name);
            // Capturing the handler's environment still happens during startup.
            pending.push(node.args[0]!, ...handler.args);
            break;
          }
          route(handler.type);
        }
        visitTargets(node.op, node.data, mark);
        pending.push(...node.args);
        break;
      }
    }
  }
}
