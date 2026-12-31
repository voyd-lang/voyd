/** These checks catch mismatched build inputs before calling the compiler.
 * Both the compiler and runtime must still come from a trusted source. */
export function compilerModule(
  input: Uint8Array | WebAssembly.Module,
): WebAssembly.Module {
  const module = standalone(input, "compiler");
  const entries = functions(module);
  for (const name of [
    "compile",
    "compile_project",
    "inspect_project",
    "document_project",
    "parse_file",
  ]) {
    if (!entries.has(name))
      throw new TypeError("Missing compiler entry " + name);
  }
  return module;
}

export function validateRuntimeObjects(
  runtime: Uint8Array,
  instrumented?: Uint8Array,
  compiler?: WebAssembly.Module,
): void {
  const version = compiler
    ? compilerRuntimeVersion(compiler)
    : runtimeObjectVersion;
  const normal = library(runtime, false, version);
  if (!instrumented) return;
  const measured = library(instrumented, true, version);
  if (
    normal.length !== measured.length ||
    !normal.every((byte, i) => byte === measured[i])
  ) {
    throw new TypeError("Runtime objects bundle different libraries");
  }
}

// The first byte of voyd.runtime identifies the private linker format.
// Keep the runtime builder, record supertype and linker in sync with
// compiler/src/runtime_schema.voyd. The public host ABI is independent.
export const runtimeObjectVersion = 4;

// Check for the queries introduced with each format without running
// compiler code before the complete set of files has been validated.
export function compilerRuntimeVersion(compiler: WebAssembly.Module) {
  const entries = functions(compiler);
  if (entries.has("runtime_layout_capacity")) return 4;
  return entries.has("runtime_object_version") ? 3 : 2;
}

function standalone(input: Uint8Array | WebAssembly.Module, name: string) {
  const module =
    input instanceof WebAssembly.Module
      ? input
      : new WebAssembly.Module(Uint8Array.from(input));
  if (WebAssembly.Module.imports(module).length) {
    throw new TypeError("The " + name + " must have no Wasm imports");
  }
  return module;
}

function functions(module: WebAssembly.Module) {
  return new Set(
    WebAssembly.Module.exports(module)
      .filter((entry) => entry.kind === "function")
      .map((entry) => entry.name),
  );
}

function library(bytes: Uint8Array, instrumented: boolean, version: number) {
  const module = standalone(bytes, "runtime");
  const names = functions(module);
  if (!names.has("@op.external"))
    throw new TypeError("Missing runtime relocation stub");
  if (names.has("$metric.liveFrames") !== instrumented) {
    throw new TypeError("Incorrect runtime instrumentation");
  }
  const section = (name: string) => {
    const sections = WebAssembly.Module.customSections(module, name);
    if (sections.length !== 1)
      throw new TypeError("Expected one " + name + " section in runtime");
    return new Uint8Array(sections[0]!);
  };
  const table = section("voyd.runtime");
  if (table[0] !== version)
    throw new TypeError("Unsupported Voyd runtime object version");
  if (table[1] !== 0)
    throw new TypeError("Expected the empty string at runtime index zero");
  return section("voyd.library");
}
