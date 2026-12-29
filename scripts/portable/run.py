"""Run conformance cases and native Voyd tests directly in Wasmtime.

Install wasmtime==51.0.0 in a virtual environment and run this file with
Node 26 on PATH after npm ci. Node exits before any Voyd code runs.
"""

import json
import subprocess
import tempfile
from collections import Counter
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path

from wasmtime import (
    Config, Engine, Func, FuncType, Instance, Linker, Module, Store, Trap, ValType,
)


HERE = Path(__file__).resolve().parent
CANCELLED = object()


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
    config.wasm_exceptions = False
    engine = Engine(config)
    driver = Module.from_file(engine, HERE / "driver.wat")
    counts = Counter()
    adapters = set()
    for build in json.loads((folder / "builds.json").read_text()):
        path = folder / build["file"]
        module = Module.from_file(engine, path)
        if build["adapter"]:
            with Store(engine) as store:
                check_adapter(store, module, driver, read_artifact(path))
            adapters.add(build["mode"])
            continue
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
    if adapters != {"debug", "optimized"}:
        raise AssertionError(f"Incomplete adapter coverage {adapters}")
    print(f"Wasmtime passed {dict(counts)} without guest imports")
    print("Native adapter, resumption, cancellation and panic isolation passed in both modes")
    print("Stack switching and Wasm exceptions disabled")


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
    panics = []
    try:
        value = execute(store, instance, driver, artifact, case, trace, panics)
    except Trap:
        exports = instance.exports(store)
        if exports["$panicSite"](store) < 0:
            raise
        if "$unwindPanic" in exports:
            # A direct entry cannot suspend, but its panic guard may run
            # synchronous cleanup. Only the unwind bridge is called here.
            with link_entry(store, instance, driver, exports["$detach"], panics) as step:
                panics.append(panic_message(store, instance))
                step("unwind")
                if step("status") != 0:
                    raise AssertionError("Direct cleanup suspended")
        else:
            panics.append(panic_message(store, instance))
            exports["$resetPanic"](store)
    if expected["kind"] == "cancelled":
        if value is not CANCELLED or panics != expected.get("suppressed", []):
            raise AssertionError(f"Expected cancellation, got {value}, {panics}")
    elif panics:
        if instance.exports(store)["$panicSite"](store) != -1:
            raise AssertionError("Panic state did not reset")
        if expected["kind"] != "panic" or expected["reason"] not in panics[0].lower():
            raise AssertionError(f"Unexpected panic {panics}")
        if expected.get("suppressed", []) != panics[1:]:
            raise AssertionError(f"Unexpected cleanup failures {panics[1:]}")
    elif expected["kind"] == "panic" or value != expected["value"]:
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


def execute(store, instance, driver, artifact, case, trace, panics):
    name = case["entryName"]
    signature = artifact["exports"][name]
    entry = instance.exports(store)[signature.get("wasmName", name)]
    result = signature["result"]
    if signature["params"]:
        raise TypeError(f"Expected a zero-argument entry, got {signature}")
    if not signature.get("suspending"):
        if result not in ("i32", "i64", "u32", "u64", "bool", "void"):
            raise TypeError(f"Expected a scalar direct entry, got {signature}")
        value = entry(store)
    else:
        with link_entry(store, instance, driver, entry, panics) as step:
            lane = {"u32": "i32", "u64": "i64"}.get(result, result)
            value = drive(step, lane, artifact, case, trace, panics)
            if value is CANCELLED:
                return value
            if panics:
                return None
    if result in ("u32", "u64"):
        return value % (1 << int(result[1:]))
    return value


@contextmanager
def link_entry(store, instance, driver, entry, panics=None):
    with Linker(store.engine) as linker:
        linker.define(store, "entry", "call", entry)
        linker.define_instance(store, "voyd", instance)
        linked = linker.instantiate(store, driver)
        bridge = dict(linked.exports(store))
        exports = instance.exports(store)
        if "$unwindPanic" in exports:
            linker.define_instance(store, "driver", linked)
            cleanup = Module.from_file(store.engine, HERE / "cleanup.wat")
            bridge.update(linker.instantiate(store, cleanup).exports(store))

        def step(name, *args):
            # Any engine-owned roots from the previous call are gone. Pending
            # requests and opaque task handles must survive a collection here.
            if name == "status":
                store.gc()
            while True:
                try:
                    return bridge[name](store, *args)
                except Trap:
                    if (panics is None or "unwind" not in bridge
                            or exports["$panicSite"](store) < 0):
                        raise
                    panics.append(panic_message(store, instance))
                    name, args = "unwind", ()

        yield step


def drive(step, result_type, artifact, case, trace, panics):
    """The probe runs the parent to await, then advances the requested child."""
    slot = 0
    tasks = {}
    cancelled = set()
    parents = []
    step("start")
    while True:
        status = step("status")
        if status == 0:
            if not parents:
                if slot in cancelled:
                    return CANCELLED
                if panics:
                    return None
                if result_type in ("i32", "i64", "bool", "void"):
                    return step(result_type)
                return unpack(step, artifact, result_type, step("result"))
            child = slot
            slot = parents.pop()
            step("select", slot)
            if child in cancelled:
                step("cancelled")
            else:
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
        elif op == "task_cancel":
            child = tasks[step("handle")]
            step("select", child)
            step("interrupt")
            cancelled.add(child)
            step("select", slot)
            step("accepted")
        elif op == "task_await":
            parents.append(slot)
            slot = tasks[step("handle")]
            step("select", slot)
            continue
        elif op == "perform":
            operation = site["operation"]
            response = grant(step, artifact, case, operation, trace)
            if response.get("cancelAt") == len(trace):
                cancelled.add(slot)
                if not step("interrupt"):
                    continue
            if response["action"] == "end":
                step("cancel")
                check_consumed(step)
                return response["value"]
            if response["action"] != "resume":
                raise AssertionError(f"Unexpected effect response {response}")
            if operation["result"] == "void":
                step("yield")  # Resume with the same null reference as a task yield.
            elif operation["result"] == "i32":
                step("resume", response["value"])
            else:
                step("reply", pack(step, artifact, operation["result"], response["value"]))
        else:
            raise AssertionError(f"Unexpected host service {op}")
        check_consumed(step)


def pack(step, artifact, name, value):
    """Build a manifest reply using the operation's concrete type metadata."""
    token = artifact["strings"].index
    types = artifact["types"]

    def vector(items):
        handle = step("vec", len(items))
        for index, item in enumerate(items):
            step("put", handle, index, item)
        return handle

    if name == "i32":
        return step("box", value)
    if name == "bool":
        return step("boolean", int(value))
    if name == "String":
        data = value.encode("utf-8")
        buffer = step("bytes", len(data))
        for index, byte in enumerate(data):
            step("storeByte", buffer, index, byte)
        return step("text", token(name), buffer, len(data))
    info = types[name]
    if info["kind"] == "union":
        (variant,) = (v for v in info["variants"] if types[v]["name"] == value["$variant"])
        return pack(step, artifact, variant, value)
    if info["name"] == "Array":
        items = [pack(step, artifact, info["args"][0], item) for item in value]
        return step("array", token(name), vector(items))
    fields = info["fields"]
    keys = [step("box", token(field["name"])) for field in fields]
    values = [pack(step, artifact, f["type"], value[f["name"]]) for f in fields]
    return step("record", token(name), vector(keys), vector(values))


def unpack(step, artifact, name, handle):
    strings = artifact["strings"]
    actual = strings[step("type", handle)]
    info = artifact["types"][name]
    if info["kind"] == "union" and actual in info["variants"]:
        fields = unpack(step, artifact, actual, handle)
        return {"$variant": artifact["types"][actual]["name"], **fields}
    if actual != name:
        raise TypeError(f"Expected {name}, got {actual}")
    if name == "String":
        data = bytes(step("byte", handle, i) for i in range(step("byteLen", handle)))
        return data.decode("utf-8")
    fields = {field["name"]: field["type"] for field in info["fields"]}
    result = {}
    for i in range(len(fields)):
        key = strings[step("fieldName", handle, i)]
        result[key] = unpack(step, artifact, fields[key], step("field", handle, i))
    return result


def grant(step, artifact, case, operation, trace):
    if len(trace) >= len(case.get("interactions", [])):
        raise AssertionError(f"Unexpected request {operation['id']}")
    responses = case["host"]["effects"]
    (label,) = (
        key for key in responses
        if operation["label"] == key or operation["label"].endswith("::" + key)
    )
    if step("arity") != len(operation["params"]):
        raise AssertionError(f"Incorrect argument count for {label}")
    args = [
        step("argument", i) if kind == "i32" else unpack(step, artifact, kind, step("arg", i))
        for i, kind in enumerate(operation["params"])
    ]
    trace.append({"kind": "effect", "label": label, "args": args})
    return responses[label]


def check_adapter(store, module, driver, artifact):
    """Exercise one declared import beside a returned request in one instance."""
    imports = [(item.module, item.name) for item in module.imports]
    if imports != [("voyd", "external")]:
        raise AssertionError(f"Unexpected adapter imports {imports}")
    calls = []
    available = True

    def triple(index, value):
        operation = artifact["sites"][index]["operation"]
        if operation["id"] != "tests:runtime/math@1::triple" or operation["effects"]:
            raise AssertionError(f"Unexpected synchronous call {operation}")
        calls.append(value)
        if not available:
            raise Trap("Adapter unavailable")
        return value * 3

    adapter = Module.from_file(store.engine, HERE / "external.wat")
    i32 = ValType.i32()
    callback = Func(store, FuncType([i32, i32], [i32]), triple)
    bridge = Instance(store, adapter, [callback]).exports(store)
    instance = Instance(store, module, [bridge["external"]])
    exports = instance.exports(store)
    for index, name in enumerate(["$at", "$unbox.i32", "$box.i32"]):
        bridge["accessors"].set(store, index, exports[name])

    if exports["triple"](store, 14) != 42:
        raise AssertionError("Direct adapter call failed")
    with link_entry(store, instance, driver, exports["via_adapter"]) as step:
        # An imported trap must clear the pending initializer on unwind.
        # The next entry retries, and only successful initialization sticks.
        available = False
        try:
            step("start")
        except Trap as error:
            if "Adapter unavailable" not in str(error):
                raise
            if exports["$panicSite"](store) != -1:
                raise AssertionError("Imported trap reported as a Voyd panic")
            step("reset")
            if exports["$metric.liveFrames"](store):
                raise AssertionError("Failed initializer retained its caller")
        else:
            raise AssertionError("Adapter failure did not abort initialization")
        available = True
        for _ in range(2):
            step("start")
            op = expect_request(step, artifact, "tests:runtime/math@1::remote", 21)
            if op["effects"] != ["voyd.tests.database"]:
                raise AssertionError(f"Wrong grants for remote call {op}")
            step("resume", 42)
            check_consumed(step)
            expect_done(step, 42)
    if calls != [14, 7, 7]:
        raise AssertionError(f"Unexpected initializer attempts, saw calls {calls}")

    check_isolation(store, instance, driver, artifact)


def check_isolation(store, instance, driver, artifact):
    """Keep one clause live while other callers on this instance unwind."""
    exports = instance.exports(store)
    entry = exports["resume_waiting"]
    frames = exports["$metric.liveFrames"]
    with link_entry(store, instance, driver, entry) as step:
        step("start")
        expect_request(step, artifact, "database.query", 3)
        parked = frames(store)
        if parked == 0:
            raise AssertionError("Expected suspended callers")
        with link_entry(store, instance, driver, entry) as other:
            other("start")
            expect_request(other, artifact, "database.query", 3)
            if frames(store) != 2 * parked:
                raise AssertionError("Overlapping requests lost saved callers")
            other("cancel")
            check_consumed(other)
            if frames(store) != parked:
                raise AssertionError("Cancellation disturbed another request")

            # Adding the response to the caller's captured 3 must overflow.
            other("start")
            expect_request(other, artifact, "database.query", 3)
            try:
                other("resume", 2**31 - 1)
            except Trap:
                if exports["$panicSite"](store) < 0:
                    raise
                if "overflow" not in panic_message(store, instance):
                    raise AssertionError("Expected an integer overflow")
                other("reset")
            else:
                raise AssertionError("Overflow did not trap on resume")
            check_consumed(other)
            if frames(store) != parked:
                raise AssertionError("Trap cleanup disturbed another request")

        expect_request(step, artifact, "database.query", 3)
        step("resume", 18)
        check_consumed(step)
        expect_request(step, artifact, "database.lookup", 21)
        step("resume", 42)
        check_consumed(step)
        expect_done(step, 42)
        if frames(store) != 0:
            raise AssertionError("Completion left live callers")


def expect_request(step, artifact, operation_id, value):
    if step("status") != 1 or step("arity") != 1 or step("argument", 0) != value:
        raise AssertionError(f"Expected {operation_id}({value})")
    operation = artifact["sites"][step("site")]["operation"]
    if operation["id"] != operation_id:
        raise AssertionError(f"Expected {operation_id}, got {operation}")
    return operation


def expect_done(step, expected):
    if step("status") != 0 or step("i32") != expected:
        raise AssertionError(f"Expected a final answer of {expected}")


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
