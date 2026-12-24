"""Check and summarize the recorded Bunny runs using only Python's stdlib."""
import argparse
import csv
from collections import defaultdict
from itertools import product
from math import isfinite
from pathlib import Path
from statistics import median

DEFAULT = Path(__file__).resolve().parents[3] / "docs/rewrite/adapters"
HOSTS = ("node", "aot", "jit")
CASES = ("cold", "scalar", "bytes4096", "bytes65536", "rows32", "markdown")


def read(folder, name):
    with (folder / (name + ".csv")).open(newline="") as file:
        return list(csv.DictReader(file))


def samples(folder, name, *, hosts=HOSTS, cases=CASES, match=None):
    jobs = list(product(cases, hosts))
    rows = read(folder, name)
    if len(rows) != 6 * len(jobs):
        raise ValueError(f"{name} needs six complete rounds")
    groups = defaultdict(list)
    for i, row in enumerate(rows):
        round_id, offset = divmod(i, len(jobs))
        key = (row["case"], row["host"])
        expected = jobs[-1 - offset] if round_id % 2 else jobs[offset]
        if key != expected or int(row["round"]) != round_id + 1:
            raise ValueError(f"Wrong order or missing sample in {name} line {i + 2}")
        calls = int(row["calls"])
        warm = int(row["warm"])
        if calls <= 0 or warm != (0 if key[0] == "cold" else max(1, calls // 4)):
            raise ValueError(f"Incorrect iteration count for {key} in {name}")
        if key[0] == "cold" and calls != 1:
            raise ValueError(f"Expected one cold call for {key}")
        if match is not None and calls != match[key]["calls"]:
            raise ValueError(f"Mismatched count for {key} in {name}")
        values = {k: float(row[k]) for k in ("wall_ms", "cpu_ms", "peak_mib")}
        elapsed = int(row["elapsed_ms"])
        if any(not isfinite(v) or v <= 0 for v in values.values()) or elapsed < 0:
            raise ValueError(f"Invalid observation in {name} line {i + 2}")
        groups[key].append(dict(**values, calls=calls, us=elapsed * 1000 / calls))

    result = {}
    for key, group in groups.items():
        if len({row["calls"] for row in group}) != 1:
            raise ValueError(f"Iteration counts varied in {name} for {key}")
        result[key] = {k: median(row[k] for row in group) for k in group[0]}
    return result


def report(folder):
    base = samples(folder, "json")
    first = samples(folder, "component-only", match=base)
    equal = samples(folder, "component-matched", match=base)
    final = samples(folder, "components")
    startup = samples(folder, "startup", hosts=("node", "node-generated"), cases=("cold",))
    print("Per operation, microseconds, speedup and final calls per second")
    print("host case json component-only final speedup calls/s")
    for host, case in product(HOSTS, CASES[1:]):
        key = (case, host)
        before, step, after = (s[key]["us"] for s in (base, first, final))
        print(f"{host} {case} {before:.4f} {step:.4f} {after:.4f} "
              f"{before/after:.2f}x {1e6/after:.0f}")

    print("\nEqual work, whole processes")
    print("host case calls wall_ms(before after) cpu_ms(before after) peak_mib(before after)")
    for host, case in product(HOSTS, CASES):
        key = (case, host)
        pairs = [s[key][field] for field in ("wall_ms", "cpu_ms", "peak_mib")
                 for s in (base, equal)]
        print(host, case, int(base[key]["calls"]), *(f"{n:.2f}" for n in pairs))

    print("\nNode startup with both grants")
    for (_, host), row in startup.items():
        print(f"{host} {row['wall_ms']:.2f} ms wall, {row['cpu_ms']:.2f} ms CPU, "
              f"{row['peak_mib']:.2f} MiB peak")

    print("\nProvider requests and requested bytes per call")
    for version in ("json", "component"):
        allocations = read(folder, version + "-allocations")
        if tuple(r["case"] for r in allocations) != CASES[1:]:
            raise ValueError(f"Incomplete allocation probe for {version}")
        for row in allocations:
            if int(row["calls"]) != 100:
                raise ValueError("Expected 100 calls after warmup")
            print(version, row["case"], int(row["allocations"]) / 100,
                  int(row["requested_bytes"]) / 100)
        sizes = read(folder, version + "-sizes")
        print(version, "artifact bytes", {r["artifact"]: int(r["bytes"]) for r in sizes})

    print("\nRecord projection experiments, microseconds")
    stages = ("before-projections", "record-projections", "direct-jco")
    projections = [samples(folder, name, cases=CASES[-2:], match=base) for name in stages]
    print("host case", *stages)
    for host, case in product(HOSTS, CASES[-2:]):
        print(host, case, *(f"{s[case, host]['us']:.3f}" for s in projections))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, nargs="?", default=DEFAULT)
    report(parser.parse_args().folder)
