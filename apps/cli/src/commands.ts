import { createRequire } from "node:module";
import { Argument, Command, InvalidArgumentError, Option } from "commander";
import type { ExecutionLimits } from "@voyd-lang/sdk/grants";
import { templates } from "./templates.js";

// Keep the original JSON for subprocesses. Serializing parsed numbers
// again would silently turn a floating-point -0 into 0.
type EntryArguments = { json: string; values: unknown[] };

export type SourceOptions = {
  compiler?: string;
  opt?: boolean;
  optLevel?: "none" | "voyd" | "release";
  pkgDir: string[];
};
export const logLevels = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof logLevels)[number];

export type PolicyOptions = ExecutionLimits & {
  grant: string[];
  logLevel?: LogLevel;
  grants?: string;
  requestGrant?: string[];
  requestMaxTasks?: number;
  requestMaxOutputBytes?: number;
};
export type ExecutionOptions = SourceOptions &
  PolicyOptions & {
    runtime: "native" | "node";
    storage?: string;
    authAdapters?: string;
    debug?: boolean;
  };
export type InvocationOptions = ExecutionOptions & {
  entry: string;
  args?: EntryArguments;
  measure?: boolean;
};

export type Shard = { index: number; count: number };

export function createCli(): Command {
  const { version } = createRequire(import.meta.url)("../package.json");
  const cli = new Command()
    .name("voyd")
    .version(version, "-v, --version")
    .description(
      "Check, inspect, build and run Voyd programs. A bare path means check.",
    )
    .configureHelp({ showGlobalOptions: true })
    .option(
      "--debug",
      "include Voyd call sites and JavaScript stacks for failures",
    )
    .showHelpAfterError()
    .addHelpText(
      "after",
      "\n  voyd run src --grant output\n  voyd inspect build/main.wasm --entry main\n  voyd serve build/main.wasm --request-grant time.sleep",
    );

  source(cli.command("check", { isDefault: true }))
    .description("Check a source program without executing it (default).")
    .argument("[path]", "source file or directory", "./src")
    .action(async (path, options) => {
      const { check } = await import("./execute.js");
      await check(path, options);
    });

  source(cli.command("expand"))
    .description("Display derived implementations without running the program.")
    .argument("[path]", "source file or directory", "./src")
    .action(async (path, options) => {
      const { expand } = await import("./inspect.js");
      await expand(path, options);
    });

  invocation(cli.command("run"))
    .description("Invoke a public function without implicit host access.")
    .option(
      "--measure",
      "run with counters (Wasm must be built with --instrument)",
    )
    .option(
      "--timeout-ms <number>",
      "hard execution deadline in milliseconds",
      parseLimit,
    )
    .action(async (path, options) => {
      const { execute } = await import("./execute.js");
      await execute(path, { ...options, debug: cli.opts().debug });
    });

  requestOptions(invocation(cli.command("serve")))
    .description(
      "Grant one HTTP listener and run until stopped. Requests have separate grants.",
    )
    .option("--host <address>", "listen address", "127.0.0.1")
    .option("--client <path>", "serve a browser module for VX hydration")
    .option(
      "--web <file>",
      "allow request cookies, response headers and redirects by policy",
      singleFile,
    )
    .option(
      "--port <number>",
      "override the program's port (0 selects a free port)",
      parsePort,
    )
    .option("--openapi", "publish the generated document at /openapi.json")
    .option(
      "--max-body-bytes <number>",
      "request body limit in bytes (default 1048576)",
      parseLimit,
    )
    .option(
      "--request-max-tasks <number>",
      "child task limit per request",
      parseLimit,
    )
    .option(
      "--request-max-output-bytes <number>",
      "UTF-8 output limit per request",
      parseLimit,
    )
    .action(async (path, options) => {
      const { execute } = await import("./execute.js");
      await execute(path, { ...options, debug: cli.opts().debug }, options);
    });

  const inspect = requestOptions(authority(source(cli.command("inspect"))))
    .description(
      "Show possible host requests without running the program or providers.",
    )
    .argument("[path]", "source file, directory or Voyd .wasm", "./src")
    .option("--entry <name>", "inspect a single exported entry")
    .option("--json", "emit a machine-readable report");
  const views = {
    ast: "parsed source tree",
    ir: "typed program",
    costs: "compiler cost report for Voyd source",
    abi: "Wasm interface and source spans",
    wat: "Wasm text from source",
  };
  for (const [key, description] of Object.entries(views))
    inspect.addOption(
      new Option("--" + key, "print the " + description).conflicts([
        ...Object.keys(views).filter((other) => other !== key),
        "entry",
        "grant",
        "grants",
        "requestGrant",
        "runtime",
        ...(key === "wat" ? ["json"] : []),
      ]),
    );
  inspect.action(async (path, options) => {
    const { inspect } = await import("./inspect.js");
    await inspect(path, options);
  });

  execution(cli.command("test"))
    .description("Discover and run Voyd test declarations.")
    .argument("[path]", "file or directory", ".")
    .option(
      "--timeout-ms <number>",
      "hard execution deadline per test",
      parseLimit,
    )
    .option("-t, --filter <text>", "run tests whose titles contain this text")
    .addOption(
      new Option(
        "--exact <title>",
        "run tests with this exact title",
      ).conflicts("filter"),
    )
    .addOption(
      new Option(
        "--list",
        "list matching tests without running them",
      ).conflicts([
        "grants",
        "grant",
        "storage",
        "authAdapters",
        "timeoutMs",
        "maxTasks",
        "maxOutputBytes",
      ]),
    )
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
    .action(async (path, options) => {
      const { test } = await import("./test.js");
      await test(path, { ...options, debug: cli.opts().debug });
    });

  addBuildCommand(cli);
  compiler(packages(cli.command("doc")))
    .description("Generate API documentation.")
    .argument("[path]", "source file or directory", "./src")
    .addOption(
      new Option("--format <format>", "output format")
        .choices(["json", "html"])
        .default("html"),
    )
    .option(
      "--out <path>",
      "entry file (default docs.html or docs.json). HTML writes sibling module pages",
    )
    .option("--namespace <name>", "display this namespace instead of src")
    .action(async (path, options) => {
      const { document } = await import("./execute.js");
      await document(path, options);
    });

  compiler(packages(cli.command("generate")))
    .description(
      "Generate typed package bindings or a static adapter registry.",
    )
    .addArgument(
      new Argument("<kind>").choices(["adapter", "bindings", "registry"]),
    )
    .argument("[path]", "package file or directory", "./src")
    .option("--out <path>", "adapter directory or bindings/registry file")
    .option("--check", "verify generated files without writing")
    .option(
      "--portable <file>",
      "also verify a portable module's contract with adapter --check",
    )
    .action(async (kind, path, { out, check, portable, pkgDir, compiler }) => {
      const { generate } = await import("./generate.js");
      await generate({
        kind,
        path,
        out,
        check,
        portable,
        pkgDirs: pkgDir,
        compiler,
      });
    });
  addBootstrapCommand(cli);
  return cli;
}

function packages(command: Command) {
  return command.option(
    "--pkg-dir <path>",
    "add a package directory relative to the source root (repeatable)",
    append,
    [],
  );
}
function compiler(command: Command) {
  return command.option(
    "--compiler <compiler>",
    "select a trusted compiler .wasm with adjacent runtime.wasm",
  );
}
function source(command: Command) {
  return compiler(packages(command))
    .addOption(
      new Option("-o, --opt", "enable release optimization").conflicts(
        "optLevel",
      ),
    )
    .addOption(
      new Option(
        "--opt-level <level>",
        "optimization level (release includes Binaryen)",
      ).choices(["none", "voyd", "release"]),
    );
}
function authority(command: Command) {
  return command
    .addOption(
      new Option("--runtime <name>", "execution host")
        .choices(["node", "native"])
        .default("node"),
    )
    .addOption(
      new Option("--log-level <level>", "minimum severity for granted logs")
        .choices(logLevels)
        .default("info"),
    )
    .option(
      "--grant <selector>",
      "grant an operation, group or package method (repeatable)",
      append,
      [],
    )
    .addHelpText(
      "after",
      "\n  Grants start empty. Use --grant output, stderr, log, process.exit or input.\n  Binary pipelines use input.bytes and output.bytes.\n  time includes time.clock (monotonic_now and system_now) and time.sleep.\n  fs.read:articles lists articles and reads its immediate files.\n  fs.write:dist creates dist and allows changes to immediate entries.\n  fs:dist/** includes both groups recursively. Quote globs in the shell.\n  For individual operations use fs.read_file, fs.read_dir, fs.create_dir,\n  fs.write_file, fs.remove_file, fs.remove_dir or fs.rename with a path,\n  e.g. --grant 'fs.read_file:articles/*.md'. Repeat for distinct scopes.\n  Use --grant external:<interface>::<method> for one pure method or\n  --grant adapter:<interface> for pure methods on that interface.\n  Put approvals for effectful methods in --grants <file>. A file replaces\n  inline grants and limits. Inspect the program before granting access.",
    )
    .addOption(
      new Option(
        "--grants <file>",
        "read a JSON policy or named profile (file#profile)",
      )
        .argParser((path: string, previous?: string) => {
          if (previous !== undefined)
            throw new InvalidArgumentError("only one grants file can be used");
          return path;
        })
        .conflicts([
          "grant",
          "requestGrant",
          "timeoutMs",
          "maxTasks",
          "maxOutputBytes",
          "requestMaxTasks",
          "requestMaxOutputBytes",
        ]),
    );
}
function requestOptions(command: Command) {
  return command.option(
    "--request-grant <selector>",
    "grant access only to HTTP request handlers (repeatable)",
    append,
    [],
  );
}
function execution(command: Command) {
  return authority(source(command))
    .option(
      "--auth-adapters <file>",
      "configure keys and protocol endpoints for selected auth adapters",
      singleFile,
    )
    .option(
      "--storage <file>",
      "select a storage provider for explicit grants such as storage.collection.read",
      singleFile,
    )
    .option(
      "--max-tasks <number>",
      "cumulative number of child and detached tasks per run",
      parseLimit,
    )
    .option(
      "--max-output-bytes <number>",
      "Byte limit for stdout, stderr and log messages per run",
      parseLimit,
    );
}
function invocation(command: Command) {
  return execution(command)
    .argument("[path]", "source file, directory or Voyd .wasm", "./src")
    .option("--entry <name>", "public function to invoke", "main")
    .option(
      "--args <json>",
      "entry arguments as a JSON array (decimal strings for i64, base64 for Bytes)",
      parseArguments,
    );
}

function addBuildCommand(cli: Command) {
  const build = source(cli.command("build"))
    .description(
      "Create a portable Wasm module or standalone native executable.",
    )
    .argument("[path]", "source file or directory", "./src")
    .addOption(
      new Option("--target <target>", "output format")
        .choices(["wasm", "native"])
        .default("wasm"),
    )
    .option(
      "--out <file>",
      "output path, or - for Wasm on stdout (default build/<source name>)",
    )
    .option("--instrument", "include counters for run --measure")
    .option(
      "--include-storage <package>",
      "link a trusted storage package into a native image without granting it",
      singleFile,
    )
    .option(
      "--include-adapter <id>",
      "link a trusted adapter into a native image without granting it (repeatable)",
      append,
      [],
    )
    .option(
      "--aot",
      "precompile for this machine, omitting the native executable's Wasm compiler",
    )
    .action(async (path, options) => {
      const { build } = await import("./native.js");
      await build(path, options);
    });
  build
    .command("adapter <module>")
    .description(
      "Build a Wasm component and its prebuilt synchronous Jco bindings.",
    )
    .option(
      "--out <file>",
      "component output (.wasm) with adjacent bindings (.wasm.mjs)",
    )
    .option("--check", "check the outputs without writing")
    .action(async (input, options) => {
      for (const key of [
        "target",
        "compiler",
        "opt",
        "optLevel",
        "aot",
        "instrument",
        "includeAdapter",
        "includeStorage",
        "pkgDir",
      ])
        if (build.getOptionValueSource(key) === "cli")
          throw new Error(
            "Application build options do not apply to build adapter",
          );
      const { buildAdapter } = await import("./build-adapter.js");
      await buildAdapter(
        input,
        options.out ?? build.opts().out ?? "provider.wasm",
        !!options.check,
      );
    });
}

const addBootstrapCommand = (cli: Command) => {
  cli
    .command("bootstrap")
    .description("Create a project with a runnable example and tests.")
    .argument("[directory]", "project directory", ".")
    .addOption(
      new Option("--template <name>", "starter template")
        .choices(Object.keys(templates))
        .default("console"),
    )
    .option("--dry-run", "list files without writing")
    .option("--published", "use registry packages instead of local packages")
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

function singleFile(path: string, previous?: string) {
  if (previous !== undefined || !path)
    throw new InvalidArgumentError(
      "supply a non-empty provider file only once",
    );
  return path;
}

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

const parseLimit = (value: string, previous?: number) => {
  if (previous !== undefined)
    throw new InvalidArgumentError("each limit can be supplied only once");
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new InvalidArgumentError("expected a nonnegative safe integer");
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
