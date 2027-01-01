import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, dirname } from "node:path";
import { promisify } from "node:util";
import type { VoydNativePackageProvider } from "@voyd-lang/sdk";
import { nativeRoot } from "./native-root.js";

const run = promisify(execFile);
const quote = (value: string | string[]) => JSON.stringify(value);

type Project = {
  cache: string;
  image: boolean;
  auth: boolean;
  aot?: boolean;
  providers: VoydNativePackageProvider[];
  storageAdapter?: { name: string; file: string };
};

/** Generate only the linkage. Argument parsing, validation and application
 * startup belong to the same Rust host used by the unextended runner. */
export async function linkedProject({
  cache,
  image,
  auth,
  aot,
  providers,
  storageAdapter,
}: Project) {
  const crate = image ? "image" : "runner";
  const host = join(nativeRoot, "crates", crate);
  const components = !image || providers.some((p) => p.kind === "portable");
  const features = [
    aot ? "aot" : "compiler",
    ...(components ? ["components"] : []),
    ...(auth ? ["auth-adapters"] : []),
  ];
  const bindings = await Promise.all(
    providers.map((provider, index) =>
      provider.kind === "portable"
        ? portableBinding(provider, index, !!aot)
        : providerBinding(provider, index),
    ),
  );
  if (storageAdapter) {
    const { dependency } = await providerDependency(
      storageAdapter,
      "storage_provider",
    );
    bindings.push({
      dependency,
      register: `    registry.link_storage(${quote(storageAdapter.name)}, storage_provider::storage)?;`,
    });
  }
  const compile = bindings.flatMap((binding) =>
    "build" in binding && binding.build ? [binding.build] : [],
  );
  const build = compile.length
    ? `fn main() -> anyhow::Result<()> {
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
${compile.join("\n")}
    Ok(())
}
`
    : "";
  const manifest = `version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = "voyd-linked"
path = "src/main.rs"

[profile.release]
strip = "symbols"

[dependencies]
anyhow = "1"
voyd-${crate} = { path = ${quote(host)}, default-features = false, features = ${quote(features)} }
${bindings.map((b) => b.dependency).join("\n")}
${
  build
    ? `[build-dependencies]
anyhow = "1"
voyd-wasmtime = { path = ${quote(join(nativeRoot, "crates/wasmtime"))}, features = ["components"] }`
    : ""
}
`;
  const main = `use ${image ? "voyd_image::host" : "voyd_runner"} as host;

fn install(registry: &mut host::Registry) -> anyhow::Result<()> {
${bindings.map((b) => b.register).join("\n")}
    Ok(())
}

fn main() -> anyhow::Result<std::process::ExitCode> {
    ${image ? "host::embedded_with(voyd_image::program, install)" : "host::file(install)"}
}
`;
  const lock = await readFile(join(nativeRoot, "Cargo.lock"));
  const key = createHash("sha256")
    .update(manifest)
    .update(main)
    .update(build)
    .update(lock)
    .digest("hex");
  const parent = join(cache, "registries");
  const dir = join(parent, key);
  // Cargo shares build script outputs across workspace roots with the
  // same package identity in CARGO_BUILD_BUILD_DIR. Include the registry
  // key in that identity, or a second project can replace our AOT providers.
  const project = `[workspace]
[package]
name = "voyd-linked-${key}"
${manifest}`;
  await mkdir(parent, { recursive: true });
  // Publish an entire registry atomically. Concurrent builds can race to
  // create it. They use separate target directories for the final products.
  const temp = await mkdtemp(join(parent, ".registry-"));
  try {
    await mkdir(join(temp, "src"));
    await writeFile(join(temp, "src/main.rs"), main);
    if (build) await writeFile(join(temp, "build.rs"), build);
    await writeFile(join(temp, "Cargo.toml"), project);
    await writeFile(join(temp, "Cargo.lock"), lock);
    await rename(temp, dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw error;
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  // Resolve the additional provider dependencies against the host lock
  // before doing the actual locked build. Prefer the existing local index.
  const resolve = ["tree", "--depth", "0", "--prefix", "none"];
  await run("cargo", [...resolve, "--offline"], { cwd: dir }).catch(() =>
    run("cargo", resolve, { cwd: dir }),
  );
  return dir;
}

function portableBinding(
  provider: VoydNativePackageProvider,
  index: number,
  aot: boolean,
) {
  const bytes = `include_bytes!(${quote(provider.file)})`;
  const embedded = (suffix: string) =>
    `include_bytes!(concat!(env!("OUT_DIR"), "/${index}.${suffix}"))`;
  const load = aot
    ? `// SAFETY: build.rs compiled the exact bundled module with this Wasmtime.
    let module = unsafe { host::Portable::from_embedded(${embedded("cwasm")}, ${embedded("json")})? };`
    : `let module = host::Portable::compile(${bytes})?;`;
  return {
    dependency: "",
    register: `    registry.link(${quote(provider.name)}, &[${provider.interfaces.map(quote).join(", ")}], || {
        ${load}
        module.adapter()
    })?;`,
    build: aot
      ? `    let (image, contract) = voyd_wasmtime::Portable::precompile(${bytes})?;
    std::fs::write(out.join("${index}.cwasm"), image)?;
    std::fs::write(out.join("${index}.json"), contract)?;`
      : "",
  };
}

async function providerBinding(
  provider: VoydNativePackageProvider,
  index: number,
) {
  const id = "provider_" + index;
  const { dependency } = await providerDependency(provider, id);
  const interfaces = provider.interfaces.map(quote).join(", ");
  return {
    dependency,
    register: `    registry.link(${quote(provider.name)}, &[${interfaces}], || {
        let provider = ${id}::adapter();
        host::Adapter::new(provider.contract, provider.sync, provider.asynchronous)
    })?;`,
  };
}

async function providerDependency(
  provider: { name: string; file: string },
  id: string,
) {
  const { stdout } = await run(
    "cargo",
    [
      "metadata",
      "--no-deps",
      "--format-version",
      "1",
      "--manifest-path",
      provider.file,
    ],
    { cwd: nativeRoot, maxBuffer: 16 * 1024 * 1024 },
  );
  const packages: { name: string; manifest_path: string }[] =
    JSON.parse(stdout).packages;
  const manifest = await realpath(provider.file);
  const pkg = packages.find((p) => p.manifest_path === manifest);
  if (!pkg)
    throw new Error(`Missing Rust package for ${provider.name} in ${manifest}`);
  return {
    dependency: `${id} = { package = ${quote(pkg.name)}, path = ${quote(dirname(manifest))} }`,
  };
}
