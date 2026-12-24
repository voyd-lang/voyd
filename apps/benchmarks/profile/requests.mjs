import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { preflight } from "../requests/cases.mjs";
import { server } from "../runner/server.mjs";
import { samples } from "./samples.mjs";

// Use fresh processes for counters, CPU samples and allocation samples.
// The isolated general-path control is never part of the timed comparison.
export async function measureProfiles({
  names,
  cases,
  target,
  profile,
  out,
  observe,
}) {
  const rows = [];
  for (const workload of cases) {
    for (const name of names) {
      const job = {
        target: target(name),
        profile: { ...profile, workload },
        out,
        observe,
      };
      rows.push(await measure(job));
      if (name === "voyd" && workload === "local")
        rows.push(await measure({ ...job, control: true }));
    }
  }
  console.table(
    rows.map(({ name, workload, mean, gcPercent }) => ({
      name,
      workload,
      threadUs: +mean.threadUs.toFixed(2),
      cpuUs: +mean.cpuUs.toFixed(2),
      bytes: Math.round(mean.bytesPerRequest),
      gcPercent: +gcPercent.toFixed(2),
    })),
  );
  return rows;
}

async function measure({ target, profile, out, observe, control }) {
  const { workload } = profile;
  const name = control ? "general" : target.name;
  const data = {};
  for (const kind of observe === "full"
    ? ["counters", "cpu", "heap"]
    : ["counters"]) {
    const file = join(out, [workload, name, kind].join("-") + ".json");
    rmSync(file, { force: true });
    const hook = new URL("./observe.mjs", import.meta.url);
    hook.search = new URLSearchParams({
      kind,
      file,
      skip: preflight(workload).length + profile.warmup,
      size: profile.requests,
    });
    const flags = control
      ? ["--import", new URL("./general.mjs", import.meta.url).href]
      : [];
    console.log("Observing", workload, name, kind);
    const { audit } = await server(
      { ...target, args: [...flags, "--import", hook.href, ...target.args] },
      profile,
    );
    data.audit = audit;
    data[kind] = JSON.parse(readFileSync(file, "utf8"));
  }
  const { counters, cpu, heap, audit } = data;
  const mean = Object.fromEntries(
    Object.keys(counters[0]).map((k) => [
      k,
      counters.reduce((sum, row) => sum + row[k], 0) / counters.length,
    ]),
  );
  return {
    workload,
    name,
    audit,
    mean,
    gcPercent: (100 * mean.gcMs) / mean.elapsedMs,
    ...(cpu && samples(cpu, heap, profile.requests * counters.length)),
  };
}
