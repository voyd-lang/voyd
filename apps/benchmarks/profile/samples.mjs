export function samples(cpu, heap, requests) {
  const nodes = new Map(cpu.nodes.map((n) => [n.id, n]));
  const ticks = count(
    cpu.nodes[0],
    (id) => nodes.get(id),
    (n) => n.hitCount,
  );
  const allocations = count(
    heap.head,
    (n) => n,
    (n) => n.selfSize,
  );
  const active =
    Object.values(ticks).reduce((a, b) => a + b, 0) - (ticks.idle ?? 0);
  const groups = Object.fromEntries(
    new Set([...Object.keys(ticks), ...Object.keys(allocations)])
      .values()
      .filter((k) => k !== "idle")
      .map((k) => [
        k,
        {
          cpuPercent: Math.round((1000 * (ticks[k] ?? 0)) / active) / 10,
          sampledBytesPerRequest: Math.round((allocations[k] ?? 0) / requests),
        },
      ]),
  );
  return { active, groups };
}

function count(root, resolve, weight) {
  const groups = {};
  function walk(node, parent) {
    const group = category(node.callFrame, parent);
    groups[group] = (groups[group] ?? 0) + weight(node);
    for (const child of node.children ?? []) walk(resolve(child), group);
  }
  walk(root, "other");
  return groups;
}

// Exclusive weight per leaf. Unclassified helpers inherit the closest
// classified caller, including anonymous VM helpers in allocation stacks.
function category({ url, functionName: name }, parent) {
  if (name === "(idle)") return "idle";
  if (name === "(garbage collector)") return "GC";
  if (url.startsWith("wasm:"))
    return name.startsWith("js-to-wasm") ? "Wasm wrappers" : "Wasm";
  if (
    /abort_controller|domexception/.test(url) ||
    url.endsWith("/runtime/cancellation.js") ||
    url.endsWith("/request-scope.js")
  )
    return "cancellation";
  if (url.includes("/javascript/")) return "JS application";
  if (url.endsWith("/requests/customers.mjs")) return "customer lookup";
  if (
    url.endsWith("/web/request.js") ||
    url.endsWith("/web/scalar-body.js") ||
    url.endsWith("/web/compact-json.js") ||
    (url.endsWith("/web/decoder.js") &&
      ["readBody", "readJson", "checkKeys", "parseBody"].includes(name))
  )
    return "body and JSON input";
  if (
    url.endsWith("/runtime/requests.js") ||
    url.endsWith("/runtime/host-call.js") ||
    url.endsWith("/runtime/suspension.js")
  )
    return "effects and resumption";
  if (url.includes("/sdk/dist/web/"))
    return url.endsWith("listener.js")
      ? "SDK listener"
      : "SDK routing and HTTP conversion";
  if (url.endsWith("/data/json.js")) return "JSON policy";
  if (
    url.endsWith("/runtime/scalar-callback.js") ||
    url.endsWith("/runtime/request-callback.js")
  )
    return "scalar invocation";
  if (url.endsWith("/runtime/machine.js"))
    return name === "withRequest" ? "tasks" : "invocation";
  if (url.endsWith("/runtime/task.js")) return "tasks";
  if (url.endsWith("/runtime/bridge.js")) return "bridge";
  if (url.endsWith("/values.js")) return "record and brand";
  if (
    url.includes("/js-host/dist/data/") ||
    url.endsWith("/lib/dist/data-plan.js")
  )
    return "DTO";
  if (
    name === "writeUtf8String" ||
    /^node:(internal\/(http|stream)|net)/.test(url)
  )
    return "Node HTTP and streams";
  return parent;
}
