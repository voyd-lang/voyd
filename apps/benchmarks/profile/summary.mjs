import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../runner/build.mjs";
import { median } from "../runner/stats.mjs";

const read = (name) =>
  JSON.parse(readFileSync(join(root, "out/profile", name + ".json"), "utf8"));
for (const name of process.argv.slice(2)) {
  const batches = read(name + "-counters");
  const elapsed = batches.reduce((total, b) => total + b.elapsedMs, 0);
  const gc = batches.reduce((total, b) => total + b.gcMs, 0);
  console.log(
    name,
    ((100 * gc) / elapsed).toFixed(2) + "% in GC",
    Object.fromEntries(
      Object.keys(batches[0]).map((key) => [
        key,
        median(batches.map((b) => b[key])),
      ]),
    ),
  );
  if (!existsSync(join(root, "out/profile", name + "-cpu.json"))) continue;
  const cpu = read(name + "-cpu");
  const nodes = new Map(cpu.nodes.map((n) => [n.id, n]));
  const ticks = count(
    cpu.nodes[0],
    (id) => nodes.get(id),
    (n) => n.hitCount,
  );
  const allocations = count(
    read(name + "-heap").head,
    (n) => n,
    (n) => n.selfSize,
  );
  const active =
    Object.values(ticks).reduce((a, b) => a + b, 0) - (ticks.idle ?? 0);
  console.log("non-idle ticks", active);
  console.table(
    Object.fromEntries(
      new Set([...Object.keys(ticks), ...Object.keys(allocations)])
        .values()
        .filter((k) => k !== "idle")
        .map((k) => [
          k,
          {
            cpuPercent: Math.round((1000 * (ticks[k] ?? 0)) / active) / 10,
            sampledBytesPerRequest: Math.round((allocations[k] ?? 0) / 96000),
          },
        ]),
    ),
  );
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
  if (/abort_controller|domexception/.test(url)) return "cancellation";
  if (url.includes("/javascript/")) return "JS application";
  if (url.includes("/sdk/dist/web/"))
    return url.endsWith("listener.js")
      ? "SDK listener"
      : "SDK routing and HTTP conversion";
  if (url.endsWith("/data/json.js")) return "JSON policy";
  if (url.endsWith("/runtime/scalar-callback.js")) return "scalar invocation";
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
