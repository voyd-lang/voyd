"""Run conformance cases and native Voyd tests directly in Wasmtime.

Install wasmtime==51.0.0 in a virtual environment and run this file with
Node 26 on PATH after npm ci. Node exits before any Voyd code runs.
"""

import json
import subprocess
import tempfile
from collections import Counter
from io import BytesIO
from pathlib import Path

from wasmtime import Config, Engine, Instance, Linker, Module, Store, Trap


HERE = Path(__file__).resolve().parent


def main():
    with tempfile.TemporaryDirectory(prefix="voyd-wasmtime-") as folder:
        subprocess.run(
            [
                "node",
                "--conditions=voyd-source",
                "--import",
                "tsx",
                "scripts/portable/compile.mjs",
                folder,
            ],
            cwd=HERE.parent.parent,
            check=True,
        )
        run_builds(Path(folder))


def run_builds(folder):
    config = Config()
    config.wasm_gc = True
    config.wasm_function_references = True
    config.wasm_bulk_memory = True
    config.wasm_tail_call = True
    config.wasm_stack_switching = False
    engine = Engine(config)
    driver = Module.from_file(engine, HERE / "driver.wat")
    counts = Counter()
    for build in json.loads((folder / "builds.json").read_text()):
        path = folder / build["file"]
        module = Module.from_file(engine, path)
        if module.imports:
            names = [f"{item.module}.{item.name}" for item in module.imports]
            raise AssertionError(f"{path.name} requires imports {names}")
        artifact = read_artifact(path)
        cases = build.get("cases") or native_tests(artifact)
        for case in cases:
            with Store(engine) as store:
                instance = Instance(store, module, [])
                try:
                    check_case(store, instance, driver, artifact, case)
                except Exception as error:
                    raise AssertionError(f"{path.name} failed {case['id']}") from error
            counts[build["mode"]] += 1
    if not counts["debug"] or counts["debug"] != counts["optimized"]:
        raise AssertionError(f"Incomplete build coverage {counts}")
    print(f"Wasmtime passed {dict(counts)} with no imports or stack switching")


def native_tests(artifact):
    tests = artifact["tests"]
    if not tests:
        raise AssertionError("Expected native Voyd test declarations")
    for test in tests:
        yield {
            "id": test["title"],
            "entryName": test["entryName"],
            "expect": {"kind": "equals", "value": None},
        }


def read_size(reader):
    """A core Wasm section size or string length is an unsigned LEB128."""
    size = 0
    for shift in range(0, 35, 7):
        byte = reader.read(1)[0]
        size |= (byte & 127) << shift
        if byte < 128:
            return size
    raise ValueError("Invalid Wasm length")


def read_artifact(path):
    # Wasmtime already validated this binary. Read only the public custom
    # section, independently of the compiler's in-memory representation.
    with path.open("rb") as module:
        module.seek(8)
        while kind := module.read(1):
            size = read_size(module)
            if kind != b"\x00":
                module.seek(size, 1)
                continue
            section = BytesIO(module.read(size))
            if section.read(read_size(section)) == b"voyd.2":
                return json.load(section)
    raise ValueError(f"{path.name} lacks voyd.2 metadata")


def check_case(store, instance, driver, artifact, case):
    expected = case["expect"]
    trace = []
    try:
        value = execute(store, instance, driver, artifact, case, trace)
    except Trap as error:
        exports = instance.exports(store)
        index = exports["$panicSite"](store)
        if index < 0:
            raise
        span = artifact["sites"][index]["span"]
        message = panic_message(store, instance)
        exports["$resetPanic"](store)
        if exports["$panicSite"](store) != -1:
            raise AssertionError("Panic state did not reset")
        if expected["kind"] != "panic" or expected["reason"] not in message.lower():
            raise AssertionError(f"{message} at {span}") from error
    else:
        if expected["kind"] == "panic" or value != expected["value"]:
            raise AssertionError(f"Expected {expected}, got {value}")
    if trace != case.get("interactions", []):
        raise AssertionError(f"Unexpected effect trace {trace}")


def panic_message(store, instance):
    with Linker(store.engine) as linker:
        linker.define_instance(store, "voyd", instance)
        reader = Module.from_file(store.engine, HERE / "panic.wat")
        bridge = linker.instantiate(store, reader).exports(store)
        size = bridge["read"](store)
        return bytes(bridge["byte"](store, i) for i in range(size)).decode("utf-8")


def execute(store, instance, driver, artifact, case, trace):
    name = case["entryName"]
    signature = artifact["exports"][name]
    entry = instance.exports(store)[signature.get("wasmName", name)]
    if signature["params"] or signature["result"] not in ("i32", "bool", "void"):
        raise TypeError(f"Expected scalar entry, got {signature}")
    if not signature.get("suspending"):
        return entry(store)
    with Linker(store.engine) as linker:
        linker.define(store, "entry", "call", entry)
        linker.define_instance(store, "voyd", instance)
        bridge = linker.instantiate(store, driver).exports(store)

        def step(name, *args):
            # Any engine-owned roots from the previous call are gone. Pending
            # requests and opaque task handles must survive a collection here.
            if name == "status":
                store.gc()
            return bridge[name](store, *args)

        return drive(step, signature["result"], artifact, case, trace)


def drive(step, result_type, artifact, case, trace):
    """The probe runs the parent to await, then advances the requested child."""
    slot = 0
    tasks = {}
    parents = []
    step("start")
    while True:
        status = step("status")
        if status == 0:
            if not parents:
                return step(result_type)
            child = slot
            slot = parents.pop()
            step("select", slot)
            step("join", child)
            check_consumed(step)
            continue
        if status != 1:
            raise AssertionError(f"Unexpected outcome status {status}")
        index = step("site")
        if not 0 <= index < len(artifact["sites"]):
            raise AssertionError(f"Request refers to invalid site {index}")
        site = artifact["sites"][index]
        op = site["op"]
        if op in ("task_spawn", "task_detach"):
            handle = object()
            tasks[handle] = step("fork")
            reject_reuse(step, "fork")
            step("grant_handle", artifact["strings"].index(site["type"]), handle)
        elif op == "task_yield":
            step("yield")
        elif op == "task_await":
            parents.append(slot)
            slot = tasks[step("handle")]
            step("select", slot)
            continue
        elif op == "perform":
            response = grant(step, case, site["operation"], trace)
            if response["action"] == "end":
                step("cancel")
                check_consumed(step)
                return response["value"]
            if response["action"] != "resume":
                raise AssertionError(f"Unexpected effect response {response}")
            step("resume", response["value"])
        else:
            raise AssertionError(f"Unexpected host service {op}")
        check_consumed(step)


def grant(step, case, operation, trace):
    if len(trace) >= len(case.get("interactions", [])):
        raise AssertionError(f"Unexpected request {operation['id']}")
    responses = case["host"]["effects"]
    (label,) = (
        key for key in responses
        if operation["label"] == key or operation["label"].endswith("::" + key)
    )
    args = [step("argument", i) for i in range(step("arity"))]
    trace.append({"kind": "effect", "label": label, "args": args})
    return responses[label]


def check_consumed(step):
    if step("previous_status") != 2:
        raise AssertionError("Request remained active")
    reject_reuse(step, "repeat_resume")
    reject_reuse(step, "repeat_cancel")


def reject_reuse(step, operation):
    try:
        step(operation)
    except Trap:
        step("reset")
        return
    raise AssertionError(f"Request allowed another {operation}")


if __name__ == "__main__":
    main()
