import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootstrap } from "../bootstrap.js";
import { createCli, parseShard } from "../commands.js";
import { readPolicy } from "../policy.js";
import { CompilationFailure, locate, reportError } from "../diagnostics.js";
import { discoverTests, entryFile, json } from "../files.js";

describe("CLI command wiring", () => {
  it("allows -o on a serve invocation with a port override", async () => {
    const cli = createCli();
    const action = vi.fn();
    cli.commands.find((command) => command.name() === "serve")!.action(action);
    await cli.parseAsync(["serve", "app.voyd", "-o", "--port", "0"], {
      from: "user",
    });
    expect(action.mock.calls[0]!.slice(0, 2)).toMatchObject([
      "app.voyd",
      { port: 0, opt: true },
    ]);
  });

  it("checks a bare path without executing it", async () => {
    const cli = createCli();
    const check = vi.fn();
    cli.commands.find((command) => command.name() === "check")!.action(check);
    await cli.parseAsync(["main.voyd"], { from: "user" });
    expect(check.mock.calls[0]![0]).toBe("main.voyd");
  });

  it("uses the same grants and package paths on each executable command", async () => {
    for (const name of ["run", "serve", "test", "inspect"]) {
      const cli = createCli();
      const action = vi.fn();
      cli.commands.find((command) => command.name() === name)!.action(action);
      await cli.parseAsync(
        [
          name,
          "project",
          "--pkg-dir",
          "vendor",
          "--pkg-dir",
          "extras",
          "--grant",
          "time.sleep",
          "--grant",
          "output",
          "--opt",
        ],
        { from: "user" },
      );
      expect(action.mock.calls[0]!.slice(0, 2)).toMatchObject([
        "project",
        {
          pkgDir: ["vendor", "extras"],
          opt: true,
          grant: ["time.sleep", "output"],
        },
      ]);
    }
  });

  it("rejects conflicting or irrelevant flags before dispatch", async () => {
    for (const args of [
      ["check", "app", "--grant", "output"],
      ["run", "app", "--grants", "one.json", "--grants", "two.json"],
      ["run", "app", "--storage", "one.json", "--storage", "two.json"],
      ["run", "app", "--auth", "secrets.json"],
      ["test", "app", "--web", "api.json"],
      ["test", "app", "--list", "--storage", "store.json"],
      ["serve", "app", "--web", "one.json", "--web", "two.json"],
      ["serve", "app", "--auth", "one.json", "--auth", "two.json"],
      ["serve", "app", "--request-max-tasks", "0", "--request-max-tasks", "2"],
      ["serve", "app.wasm", "--check"],
      ["serve", "app", "--timeout-ms", "50"],
      ["build", "app", "--grant", "time"],
      ["test", "app", "--entry", "private"],
      ["test", "app", "--list", "--grant", "output"],
      ["run", "app", "--grant", "time", "--grants", "access.json"],
      ["inspect", "app", "--abi", "--ir"],
      ["run", "app", "--request-grant", "output"],
    ]) {
      const cli = createCli();
      const action = vi.fn();
      for (const child of cli.commands)
        child
          .exitOverride()
          .configureOutput({ writeErr: () => {} })
          .action(action);
      await expect(cli.parseAsync(args, { from: "user" })).rejects.toThrow(
        /unknown option|cannot be used|only one grants file|only once/,
      );
      expect(action).not.toHaveBeenCalled();
    }
  });

  it("normalizes inline grants separately for each scope", async () => {
    const policy = await readPolicy(
      { grant: ["voyd.std.output.write"], requestGrant: ["time.sleep"] },
      "serve",
    );
    expect(policy.operations).toEqual(["voyd.std.output.write"]);
    expect(policy.request.operations).toEqual(["voyd.std.time.sleep"]);
  });

  it("rejects invalid shard boundaries before discovery", () => {
    for (const value of [
      "1",
      "0/2",
      "3/2",
      "1/0",
      "1/2.5",
      "1/1000000000000000000",
    ]) {
      expect(() => parseShard(value)).toThrow(/one-based/);
    }
  });

  it("reports one-based UTF-16 columns and limits a multiline highlight to its first line", () => {
    const source = "first\r\n😃 error\r\nlast";
    expect(
      locate({ file: "example.voyd", start: 10, end: source.length }, source),
    ).toMatchObject({ line: 2, column: 4, text: "😃 error", width: 5 });
  });

  it("highlights diagnostic tokens without changing the plain source frame", () => {
    const file = "demo.voyd";
    const source = 'let value: i32 = "fn // text" // note';
    const start = source.indexOf('"');
    const failure = new CompilationFailure(
      [
        {
          severity: "error",
          code: "type",
          phase: "type",
          message: "Expected i32",
          span: { file, start, end: start + 12 },
        },
      ],
      { [file]: source },
    );
    const stderr = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      vi.stubEnv("NO_COLOR", undefined);
      vi.stubEnv("NODE_DISABLE_COLORS", undefined);
      vi.stubEnv("FORCE_COLOR", "1");
      reportError(failure);
      const colored = stderr.mock.calls[0]![0] as string;
      expect(colored).toContain("\x1b[35mlet");
      expect(colored).toContain("\x1b[36mi32");
      expect(colored).toContain('\x1b[32m"fn // text"');
      expect(colored).toContain("\x1b[90m// note");
      expect(colored).toContain("\x1b[31m^^^^^^^^^^^^");
      vi.stubEnv("FORCE_COLOR", undefined);
      vi.stubEnv("NO_COLOR", "1");
      reportError(failure);
      const plain = stderr.mock.calls[1]![0];
      expect(plain).toBe(stripVTControlCharacters(colored));
      expect(plain).toContain("1 | " + source);
    } finally {
      stderr.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("shows source snapshots from this compilation and treats raw Wasm spans as metadata only", () => {
    const file = import.meta.filename;
    const error = Object.assign(new Error("panic"), {
      span: { file, start: 6, end: 11 },
    });
    const sources = { [file]: "fn\n   panic()" };
    const stderr = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      reportError(error, { sources });
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining(file + ":2:4 Error: panic"),
      );
      expect(stderr).toHaveBeenCalledWith(
        expect.stringContaining("   panic()"),
      );
      stderr.mockClear();
      reportError(error);
      expect(stderr).toHaveBeenCalledExactlyOnceWith(file + "@6 Error: panic");
    } finally {
      stderr.mockRestore();
    }
  });

  it("emits exact i64s and byte arrays in typed output", () => {
    const value = { large: 9223372036854775807n, data: Uint8Array.of(0, 255) };
    expect(JSON.parse(json(value))).toEqual({
      large: "9223372036854775807n",
      data: [0, 255],
    });
  });
});

describe("CLI filesystem contracts", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "voyd-commands-"));
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it("reads a policy only when explicitly selected", async () => {
    const grants = join(root, "grants.json");
    await writeFile(grants, '{"grants":["output"]}');
    expect((await readPolicy({ grant: [] }, "run")).operations).toEqual([]);
    expect((await readPolicy({ grant: [], grants }, "run")).operations).toEqual(
      ["voyd.std.output.write"],
    );
  });

  it("validates the shared standalone policy fixtures", async () => {
    const file = new URL("../../fixtures/grant-policies.json", import.meta.url);
    const cases: {
      name: string;
      serve?: boolean;
      source?: string;
      profile?: string;
      policy?: unknown;
      expected: unknown;
    }[] = JSON.parse(await readFile(file, "utf8"));
    expect(cases.length).toBeGreaterThan(0);
    const grants = join(root, "grants.json");
    for (const { name, serve, source, profile, policy, expected } of cases) {
      await writeFile(grants, source ?? JSON.stringify(policy));
      const actual = readPolicy(
        { grant: [], grants: profile ? grants + "#" + profile : grants },
        serve ? "serve" : "run",
      );
      if (expected === null) await expect(actual, name).rejects.toThrow();
      else expect(await actual, name).toEqual(expected);
    }
  });

  it("shards candidate files once, skips dependencies and honors companion file paths", async () => {
    const body = 'test "native"\n  assert(true)\n';
    const dir = join(root, "src");
    const dep = join(root, "node_modules", "unrelated");
    await mkdir(dir);
    await mkdir(dep, { recursive: true });
    const primary = join(dir, "main.voyd");
    const first = join(dir, "main.test.voyd");
    const second = join(dir, "other.voyd");
    await writeFile(primary, "// test with no declaration");
    await writeFile(first, body);
    await writeFile(second, body);
    await writeFile(join(dep, "tests.voyd"), body);
    expect(entryFile(root)).toBe(primary);
    expect(await discoverTests(primary)).toEqual([first]);
    expect(await discoverTests(root)).toEqual([first, second]);
    expect(await discoverTests(root, parseShard("2/2"))).toEqual([second]);
  });

  it("keeps a dry run clean and refuses to overwrite a starter by default", async () => {
    const target = join(root, "demo");
    await bootstrap(target, { template: "console", dryRun: true });
    await expect(readFile(join(target, "package.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await bootstrap(target, { template: "console", published: true });
    expect(
      JSON.parse(await readFile(join(target, "package.json"), "utf8"))
        .devDependencies["@voyd-lang/cli"],
    ).toMatch(/^\^/);
    await expect(bootstrap(target, { template: "web-ssr" })).rejects.toThrow(
      /not empty/,
    );
  });

  it("ships a standalone SSR starter with private server sources and public assets", async () => {
    const target = join(root, "pages");
    await bootstrap(target, { template: "vx-ssr", published: true });
    const read = (file: string) => readFile(join(target, file), "utf8");
    const pkg = JSON.parse(await read("package.json"));
    expect(pkg.scripts.check).toContain("voyd check src/browser.voyd");
    expect(pkg.devDependencies["@voyd-lang/sdk"]).toMatch(/^\^/);
    expect(pkg.devDependencies["@voyd-lang/vx-dom"]).toMatch(/^\^/);
    expect(await read("src/pages/profile/server/load.voyd")).toContain(
      "Route::Profile",
    );
    expect(await read("client/style.css")).toContain("../src/**/*.voyd");
    expect(await read("vite.config.js")).toContain("@voyd-lang/sdk/vx-ssr");
    expect(pkg.devDependencies["@voyd-lang/auth"]).toMatch(/^\^/);
    expect(pkg.devDependencies["@voyd-lang/storage-lmdb"]).toMatch(/^\^/);
    expect(await read(".gitignore")).toContain("client/generated/");
    expect(await read(".gitignore")).toContain(".data/");
  });

  it("resolves checkout browser imports from source before the first build", async () => {
    const target = join(root, "counter");
    await bootstrap(target, { template: "vx-spa" });
    const pkg = JSON.parse(
      await readFile(join(target, "package.json"), "utf8"),
    );
    expect(pkg.scripts.compile).toMatch(/^vt /);
    expect(pkg.devDependencies["@voyd-lang/cli"]).toMatch(/^file:/);
    expect(await readFile(join(target, ".npmrc"), "utf8")).toContain(
      "install-links=false",
    );

    const modules = join(target, "node_modules");
    await mkdir(join(modules, "@voyd-lang"), { recursive: true });
    await mkdir(join(modules, "@tailwindcss"));
    for (const name of [
      "vite",
      "@tailwindcss/vite",
      "@tailwindcss/typography",
      "tailwindcss",
    ]) {
      const source = join(
        import.meta.dirname,
        "../../../../node_modules",
        name,
      );
      await symlink(source, join(modules, name), "junction");
    }
    for (const name of ["@voyd-lang/sdk", "@voyd-lang/vx-dom"]) {
      await symlink(
        fileURLToPath(pkg.devDependencies[name]),
        join(modules, name),
        "junction",
      );
    }
    const { createServer } = await import("vite");
    const server = await createServer({
      root: target,
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
    });
    try {
      const client = server.environments.client.pluginContainer;
      const style = join(target, "style.css");
      const css = await client.transform(
        await readFile(style, "utf8"),
        style + "?direct",
      );
      expect(css?.code).toContain(".tabular-nums");
      expect(css?.code).toContain(".prose");
      const entry = join(target, "client.js");
      const sdk = await client.resolveId("@voyd-lang/sdk/js-host", entry);
      const vx = await client.resolveId("@voyd-lang/vx-dom/browser", entry);
      expect(sdk?.id).toMatch(/\/sdk\/src\/js-host\.ts$/);
      expect(vx?.id).toMatch(/\/vx-dom\/src\/browser\.ts$/);
    } finally {
      await server.close();
    }
  });

  it("leaves published browser consumers on the default npm and Vite resolution paths", async () => {
    const target = join(root, "published");
    await bootstrap(target, { template: "vx-spa", published: true });
    const pkg = JSON.parse(
      await readFile(join(target, "package.json"), "utf8"),
    );
    expect(pkg.scripts.compile).toMatch(/^voyd /);
    for (const name of [
      "@voyd-lang/cli",
      "@voyd-lang/sdk",
      "@voyd-lang/vx-dom",
      "tailwindcss",
      "@tailwindcss/vite",
      "@tailwindcss/typography",
    ]) {
      expect(pkg.devDependencies[name]).toMatch(/^\^/);
    }
    await expect(readFile(join(target, ".npmrc"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    const config = await readFile(join(target, "vite.config.js"), "utf8");
    expect(config).not.toContain("voyd-source");
    expect(config).toContain("tailwindcss()");
  });

  it("never follows a symlink into another project even when replacing starter files", async () => {
    const target = join(root, "demo");
    await mkdir(target);
    await symlink(root, join(target, "src"), "dir");
    await expect(
      bootstrap(target, { template: "vx-spa", force: true }),
    ).rejects.toThrow(/starter file/);
    await expect(readFile(join(root, "main.voyd"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
