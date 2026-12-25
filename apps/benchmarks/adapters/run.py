"""Measure a prebuilt Voyd application. Each observation runs in a fresh process."""
import argparse
import csv
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[3]
BUILD = ROOT / "apps/benchmarks/build/adapters"
GRANTS = ["--grant", "time.monotonic_now", "--grant", "adapter:bench:portable/values@1",
          "--grant", "adapter:voyd:markdown/renderer@2"]
HOSTS = {
    "node": ["node", str(ROOT / "apps/cli/bin/voyd.js"), "run", "app.wasm"],
    "aot": ["./aot"],
    "jit": ["./jit"],
}
# Include a cold single call and keep validation inside every hot loop.
CASES = ["cold", "scalar", "bytes4096", "bytes65536", "rows32", "markdown"]


def report_sizes():
    writer = csv.writer(sys.stdout, lineterminator="\n")
    writer.writerow(["artifact", "bytes"])
    for folder, file in [
        (BUILD, "app.wasm"),
        (BUILD / "node_modules/values", "values.wasm"),
        (ROOT / "packages/markdown/host/portable", "renderer.wasm"),
        (BUILD, "aot"),
        (BUILD, "jit"),
    ]:
        writer.writerow([file, (folder / file).stat().st_size])
        bindings = folder / (file + ".mjs")
        if bindings.is_file():
            writer.writerow([bindings.name, bindings.stat().st_size])


def measure(host, case, count):
    cold = case == "cold"
    task = 0 if cold else CASES.index(case) - 1
    warm = 0 if cold else max(1, count // 4)
    generated = host == "node-generated"
    cmd = HOSTS["node" if generated else host]
    args = [*cmd, *GRANTS, "--args", f"[{task},{warm},{count}]"]
    with tempfile.TemporaryFile() as out:
        start = time.perf_counter_ns()
        cwd = BUILD / "generated" if generated else BUILD
        with subprocess.Popen(args, cwd=cwd, stdout=out) as proc:
            _, status, usage = os.wait4(proc.pid, 0)
            proc.returncode = os.waitstatus_to_exitcode(status)
        wall = (time.perf_counter_ns() - start) / 1e6
        if proc.returncode:
            raise subprocess.CalledProcessError(proc.returncode, args)
        out.seek(0)
        ms = int(out.read())
    rss = usage.ru_maxrss / (1048576 if sys.platform == "darwin" else 1024)
    cpu = (usage.ru_utime + usage.ru_stime) * 1000
    return dict(host=host, case=case, warm=warm, calls=count, elapsed_ms=ms,
                wall_ms=round(wall, 3), cpu_ms=round(cpu, 3), peak_mib=round(rss, 3))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--rounds", type=int, default=6)
    parser.add_argument("--cases", nargs="+", choices=CASES, default=CASES)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--match", type=Path, help="use the exact iteration counts in this CSV")
    mode.add_argument("--startup", action="store_true", help="compare shipped and locally generated Node bindings")
    mode.add_argument("--sizes", action="store_true", help="report uncompressed artifact sizes")
    args = parser.parse_args()
    if args.sizes:
        return report_sizes()
    if args.rounds < 1 or len(set(args.cases)) != len(args.cases):
        parser.error("Use a positive round count and unique cases")
    counts = dict(zip(CASES, [1, 20000, 100, 8, 300, 300]))
    jobs = [(host, case) for case in args.cases for host in HOSTS]
    if args.startup:
        jobs = [("node", "cold"), ("node-generated", "cold")]
    writer = None
    sizes = {}
    if args.match:
        with args.match.open() as handle:
            for row in csv.DictReader(handle):
                key = (row["host"], row["case"])
                calls = int(row["calls"])
                if sizes.setdefault(key, calls) != calls:
                    raise ValueError("Counts vary between rounds")
        if not set(jobs).issubset(sizes):
            raise ValueError("The reference must include each selected case on every host")
    for index in range(1 if args.quick else args.rounds):
        for host, case in (jobs if index % 2 == 0 else reversed(jobs)):
            count = sizes.get((host, case), counts[case])
            obs = measure(host, case, count)
            if not args.quick and not args.match and not index and case != "cold":
                # Calibrate to avoid timing fast paths at the clock's 1 ms floor.
                while obs["elapsed_ms"] < 30 and count < 1_000_000:
                    count *= 8
                    obs = measure(host, case, count)
                count = max(1, round(count * 350 / max(1, obs["elapsed_ms"])))
                sizes[host, case] = count
                obs = measure(host, case, count)
            row = dict(round=index + 1, **obs)
            if writer is None:
                writer = csv.DictWriter(sys.stdout, fieldnames=row.keys(), lineterminator="\n")
                writer.writeheader()
            writer.writerow(row)
            sys.stdout.flush()


if __name__ == "__main__":
    main()
