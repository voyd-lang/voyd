import { createRequire } from "node:module";
import { Argument, Command, InvalidArgumentError, Option } from "commander";

// Keep the original JSON for subprocesses. Serializing parsed numbers
// again would silently turn a floating-point -0 into 0.
type EntryArguments = { json: string; values: unknown[] };

export type Options = {
  run?: boolean;
  runWasm?: boolean;
  runtime?: "native" | "node";
  check?: boolean;
  emitParserAst?: boolean;
  emitIrAst?: boolean;
  emitWasm?: boolean;
  emitWasmText?: boolean;
  emitAbi?: boolean;
  measure?: boolean;
  opt?: boolean;
  optLevel?: "none" | "release";
  entry: string;
  args?: EntryArguments;
  pkgDir: string[];
  allowAdapter: string[];
  allowCapability: string[];
  allowOutput?: boolean;
  allowInput?: boolean;
  allowTime?: boolean;
  debug?: boolean;
};

export type Shard = { index: number; count: number };

export const createCli = (): Command => {
  const { version } = createRequire(import.meta.url)("../package.json");
  const cli = new Command()
    .name("voyd")
    .version(version, "-v, --version")
    .description("Compile, run and test Voyd programs.")
    .argument("[path]", "source file or directory", "./src")
    .option("-r, --run", "compile and invoke a public function")
    .option("--run-wasm", "run an emitted Voyd Wasm module")
    .addOption(
      new Option("--runtime <name>", "execution host for run, serve and test")
        .choices(["node", "native"])
        .default("node"),
    )
    .option("--check", "check the program without running it (default)")
    .option("--entry <name>", "public function to invoke", "main")
    .option(
      "--args <json>",
      "entry arguments as a JSON array (decimal strings for i64, base64 for Bytes)",
      parseArguments,
    )
    .option("--emit-parser-ast", "print the parsed source tree as JSON")
    .option("--emit-ir-ast", "print the typed program as JSON")
    .option(
      "--emit-abi",
      "print the Wasm host interface and source spans as JSON",
    )
    .option("--emit-wasm", "write the Wasm module to stdout")
    .option("--emit-wasm-text", "print the Wasm text representation")
    .option("--measure", "instrument and run, printing the result and counters")
    .addOption(
      new Option("-o, --opt", "enable release optimization").conflicts(
        "optLevel",
      ),
    )
    .addOption(
      new Option("--opt-level <level>", "optimization level").choices([
        "none",
        "release",
      ]),
    )
    .option(
      "--pkg-dir <path>",
      "add a package directory relative to the source root (repeatable)",
      append,
      [],
    )
    .option("--allow-output", "grant line output to stdout")
    .option("--allow-input", "grant line input from stdin")
    .option("--allow-time", "grant access to the system clock")
    .option(
      "--allow-adapter <id>",
      "grant a package interface ID (repeatable)",
      append,
      [],
    )
    .option(
      "--allow-capability <id>",
      "grant an external adapter's declared capability (repeatable)",
      append,
      [],
    )
    .option(
      "--debug",
      "include Voyd call sites and JavaScript stacks for failures",
    )
    .showHelpAfterError()
    .action(async (path: string, options: Options) => {
      const { execute } = await import("./execute.js");
      await execute(path, options);
    });

  addTestCommand(cli);
  addServeCommand(cli);
  addBuildCommand(cli);
  addDocCommand(cli);
  addGenerateCommand(cli);
  addBootstrapCommand(cli);
  return cli;
};

const addTestCommand = (cli: Command) => {
  cli
    .command("test")
    .description("Discover and run native test declarations.")
    .argument("[path]", "file or directory", ".")
    .option("-t, --filter <text>", "run tests whose titles contain this text")
    .addOption(
      new Option(
        "--exact <title>",
        "run tests with this exact title",
      ).conflicts("filter"),
    )
    .option("--list", "list matching tests without running them")
    .option("--fail-empty-tests", "fail if no tests match")
    .option(
      "--shard <index/count>",
      "select a one-based file shard, e.g. 1/4",
      parseShard,
    )
    .addOption(
      new Option("--reporter <name>", "test output")
        .choices(["default", "minimal", "silent", "json"])
        .default("default"),
    )
    .action(async (path: string, options) => {
      const { test } = await import("./test.js");
      await test(path, cli.opts<Options>(), options);
    });
};

const addBuildCommand = (cli: Command) => {
  const build = cli
    .command("build")
    .addHelpText(
      "after",
      "\nUse -o to optimize the Voyd module. Native builds require Cargo and Rust 1.97 or newer.\n  voyd build src -o --target native --aot --out build/server",
    )
    .description(
      "Create a portable Wasm module or a standalone native executable.",
    )
    .argument("[path]", "source file or directory", "./src")
    .addOption(
      new Option("--target <target>", "output format")
        .choices(["wasm", "native"])
        .default("wasm"),
    )
    .option("--out <file>", "output file (defaults to build/<source name>)")
    .option(
      "--include-adapter <id>",
      "link a trusted adapter into the native image without granting it (repeatable)",
      append,
      [],
    )
    .option(
      "--aot",
      "precompile for this machine, omitting the Wasm compiler from the native executable",
    )
    .action(async (path: string, options) => {
      const { build } = await import("./native.js");
      await build(path, cli.opts<Options>(), options);
    });
  build
    .command("adapter <module>")
    .description(
      "Build a Wasm component and its prebuilt synchronous Jco bindings. Ship both files.",
    )
    .option(
      "--out <file>",
      "component output (.wasm) with adjacent bindings (.wasm.mjs)",
    )
    .option("--check", "check the outputs without writing")
    .action(async (input: string, options) => {
      const { buildAdapter } = await import("./build-adapter.js");
      await buildAdapter(
        input,
        options.out ?? build.opts().out ?? "provider.wasm",
        !!(options.check || cli.opts().check),
      );
    });
};

const addServeCommand = (cli: Command) => {
  cli
    .command("serve")
    .description("Register web routes and grant the program an HTTP listener.")
    .argument("[path]", "source file, directory, or compiled .wasm", "./src")
    .addHelpText(
      "after",
      "\nChoose the host with --runtime node (default) or --runtime native.\n  voyd serve src -o --runtime native --request-time",
    )
    .option("--host <address>", "listen address", "127.0.0.1")
    .option("--client <path>", "serve a browser module for VX hydration")
    .option(
      "--port <number>",
      "override the program's port (0 selects a free port)",
      parsePort,
    )
    .option("--no-openapi", "disable the OpenAPI endpoint")
    .option(
      "--max-body-bytes <number>",
      "request body limit in bytes (default 1048576)",
      parseLimit,
    )
    .option("--request-output", "grant stdout to request handlers")
    .option("--request-time", "grant the system clock to request handlers")
    .option(
      "--request-adapter <id>",
      "grant an adapter to request handlers (repeatable)",
      append,
      [],
    )
    .option(
      "--request-capability <id>",
      "grant an adapter capability to request handlers (repeatable)",
      append,
      [],
    )
    .action(async (path: string, options) => {
      const { serve } = await import("./serve.js");
      await serve(path, cli.opts<Options>(), options);
    });
};

const addDocCommand = (cli: Command) => {
  cli
    .command("doc")
    .alias("docs")
    .description("Generate API documentation.")
    .argument("[path]", "source file or directory", "./src")
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["json", "html"])
        .default("html"),
    )
    .option("--out <path>", "output file (default docs.html or docs.json)")
    .option("--namespace <name>", "display this namespace instead of src")
    .action(async (path: string, options) => {
      const { document } = await import("./execute.js");
      await document(path, cli.opts<Options>(), options);
    });
};

const addGenerateCommand = (cli: Command) => {
  cli
    .command("generate")
    .description(
      "Generate typed package bindings or a static adapter registry.",
    )
    .addArgument(new Argument("<kind>").choices(["adapter", "registry"]))
    .argument("[path]", "package file or directory", "./src")
    .option("--out <path>", "adapter directory or registry file")
    .option("--check", "verify generated files without writing")
    .option(
      "--portable <file>",
      "also verify a portable module's contract with adapter --check",
    )
    .action(async (kind, path, options) => {
      const { generate } = await import("./generate.js");
      await generate({
        kind,
        path,
        out: options.out,
        check: options.check || cli.opts<Options>().check,
        portable: options.portable,
        pkgDirs: cli.opts<Options>().pkgDir,
      });
    });
};

const addBootstrapCommand = (cli: Command) => {
  cli
    .command("bootstrap")
    .description("Create a project with a runnable example and tests.")
    .argument("[directory]", "project directory", ".")
    .addOption(
      new Option("--template <name>", "starter template")
        .choices(["console", "web-ssr", "vx-spa"])
        .default("console"),
    )
    .option("--dry-run", "list files without writing")
    .option("--published", "use published packages instead of this checkout")
    .option(
      "-f, --force",
      "allow replacing starter files in a non-empty directory",
    )
    .action(async (directory: string, options) => {
      const { bootstrap } = await import("./bootstrap.js");
      await bootstrap(directory, options);
    });
};

const append = (value: string, previous: string[]) => [...previous, value];

export const parseShard = (value: string): Shard => {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (
    !Number.isSafeInteger(index) ||
    !Number.isSafeInteger(count) ||
    index < 1 ||
    index > count
  ) {
    throw new InvalidArgumentError("expected a one-based shard such as 1/4");
  }
  return { index: index - 1, count };
};

const parseLimit = (value: string) => {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InvalidArgumentError("expected a nonnegative byte limit");
  return Number(value);
};

const parsePort = (value: string) => {
  if (!/^\d+$/.test(value) || Number(value) > 65535) {
    throw new InvalidArgumentError("expected a port in 0..65535");
  }
  return Number(value);
};

const parseArguments = (json: string): EntryArguments => {
  let args: unknown;
  try {
    args = JSON.parse(json);
  } catch {
    throw new InvalidArgumentError("expected valid JSON");
  }
  if (!Array.isArray(args))
    throw new InvalidArgumentError("expected a JSON array");
  return { json, values: args };
};
