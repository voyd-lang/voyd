// Consumers and the ordinary workspace build use the checked-in module.
// Only renderer maintainers and the adapter CI lane need a Wasm Rust target.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const cwd = import.meta.dirname;
const target = "wasm32-unknown-unknown";
const cargoHome = resolve(process.env.CARGO_HOME || join(homedir(), ".cargo"));
const env = {
  ...process.env,
  RUSTC_WRAPPER: join(cwd, "portable-rustc.sh"),
  CARGO_ENCODED_RUSTFLAGS: [
    "-Ccodegen-units=1",
    `--remap-path-prefix=${cargoHome}=/cargo`,
    `--remap-path-prefix=${resolve(cwd, "../../../..")}=/voyd`,
  ].join("\x1f"),
};
const cargo = (...args) =>
  execFileSync("cargo", [...args, "--locked"], {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 8 * 1024 * 1024,
  });

const { packages } = JSON.parse(
  cargo("metadata", "--format-version", "1", "--filter-platform", target),
);
const output = cargo(
  "build",
  "--release",
  "--target",
  target,
  "--message-format=json-render-diagnostics",
);
const file = output
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .flatMap((msg) => msg.filenames ?? [])
  .find((path) => path.endsWith("voyd_markdown.wasm"));
const bytes = readFileSync(file);
const module = new WebAssembly.Module(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const [contract] = WebAssembly.Module.customSections(module, "voyd.adapter.1");
assert(
  Buffer.from(contract).equals(
    readFileSync(join(cwd, "../generated/contract.json")),
  ),
);
execFileSync(
  process.execPath,
  [
    resolve(cwd, "../../../../apps/cli/bin/vt.js"),
    "build",
    "adapter",
    file,
    "--out",
    join(cwd, "../portable/renderer.wasm"),
    ...(process.argv.includes("--check") ? ["--check"] : []),
  ],
  { stdio: "inherit", cwd },
);
emit("THIRD-PARTY.txt", Buffer.from(notices(packages)));

function emit(name, content) {
  const path = join(cwd, "../portable", name);
  if (process.argv.includes("--check")) {
    assert(
      content.equals(readFileSync(path)),
      `Stale ${name}. Rebuild with npm run build:renderer -w @voyd-lang/markdown using Rust 1.99.1`,
    );
  } else writeFileSync(path, content);
  console.log(name, content.length, "bytes");
}

function notices(packages) {
  const groups = new Map();
  for (const pkg of packages) {
    if (!pkg.source) continue;
    const directory = dirname(pkg.manifest_path);
    const files = readdirSync(directory).filter((name) =>
      /^license(?:-mit|-unicode)?$/i.test(name),
    );
    // Saphyr's top-level LICENSE points to both authors' notices.
    if (pkg.name === "saphyr-parser") {
      files.push(".licenses/ChenYuheng-MIT", ".licenses/Ethiraric-MIT");
    }
    assert(
      files.length && /MIT|Unicode-3.0|^Zlib$/.test(pkg.license),
      `Review ${pkg.name}'s license`,
    );
    for (const file of files.sort()) {
      const text = readFileSync(join(directory, file), "utf8")
        .replace(/[ \t]+$/gm, "")
        .trim();
      const names = groups.get(text) ?? [];
      names.push(`${pkg.name} ${pkg.version}`);
      groups.set(text, names);
    }
  }
  return (
    [
      "Third-party dependencies of the portable Markdown renderer",
      "Built with the Rust standard library (https://www.rust-lang.org/policies/licenses).",
      "Generated JavaScript bindings from Jco (https://github.com/bytecodealliance/jco)",
      readFileSync(
        new URL(
          "../LICENSE",
          import.meta.resolve("@bytecodealliance/jco-transpile"),
        ),
        "utf8",
      )
        .trim()
        .replace(/[ \t]+$/gm, ""),
      ...Array.from(
        groups,
        ([text, names]) => names.join(", ") + "\n\n" + text,
      ),
    ].join("\n\n") + "\n"
  );
}
