import type { Diagnostic, Span } from "./diagnostics.js";
import type { CompileOptions, CreateSdkOptions } from "./shared.js";

export class SourceError extends Error {
  constructor(
    readonly file: string,
    message: string,
    readonly span?: Span,
  ) {
    super(message);
  }

  get diagnostic(): Diagnostic {
    return {
      code: "resolve",
      phase: "resolve",
      severity: "error",
      message: this.message,
      span: this.span ?? { file: this.file, start: 0, end: 0 },
    };
  }
}

export function useParseCache({ compilerCache = "memory" }: CreateSdkOptions) {
  if (compilerCache !== "memory" && compilerCache !== "none")
    throw new TypeError(`Invalid compiler cache policy ${compilerCache}`);
  return compilerCache === "memory";
}

export type SourceInputs = CompileOptions & {
  entryPath: string;
  sourceRoot: string;
  optimizeWasm?: boolean;
  readFile?: (path: string) => string | undefined;
  realPath?: (path: string) => string | undefined;
  resolvePackage?: (name: string) => string | undefined;
  /** Complete virtual source tree with no package or filesystem fallback. */
  workspace?: ReadonlyMap<string, string>;
};
export type SourceLoader = (options: CompileOptions) => SourceInputs;

export const loadMemorySources: SourceLoader = (options) => {
  const entry = entryFile(options);
  const root = normalizePath(options.roots?.src ?? "/src");
  const entryPath = normalizePath(entry, root);
  const sourceRoot =
    !options.roots?.src && !entryPath.startsWith(`${root}/`)
      ? virtualRoot(entryPath)
      : root;
  const inputs = loadSources({ options, entryPath, sourceRoot });
  if (inputs.source === undefined) {
    throw new SourceError(
      entryPath,
      "Compilation requires source or an in-memory entry file",
    );
  }
  return inputs;
};

const virtualRoot = (entry: string) => {
  const at = entry.lastIndexOf("/src/");
  return entry.slice(0, at >= 0 ? at + 4 : entry.lastIndexOf("/")) || "/";
};

export const loadSources = ({
  options,
  entryPath,
  sourceRoot,
  filesystem = false,
}: {
  options: CompileOptions;
  entryPath: string;
  sourceRoot: string;
  filesystem?: boolean;
}): SourceInputs => {
  if (options.roots?.std !== undefined) {
    throw new SourceError(
      entryPath,
      "The trusted standard library is bundled with the compiler",
    );
  }
  const {
    optimizationLevel,
    optimize,
    includeTests,
    testScope,
    instrument,
    emitWasmText,
  } = options;
  if (
    optimizationLevel !== undefined &&
    !["none", "voyd", "release"].includes(optimizationLevel)
  ) {
    throw new SourceError(
      entryPath,
      `Unknown optimization level ${optimizationLevel}`,
    );
  }
  const level = optimizationLevel ?? (optimize ? "release" : "none");
  const files = new Map<string, string>();
  for (const [path, source] of Object.entries(options.files ?? {})) {
    files.set(normalizePath(withExtension(path), sourceRoot), source);
  }
  if (options.source !== undefined) files.set(entryPath, options.source);
  const packages = Object.fromEntries(
    Object.entries(options.packages ?? {}).map(([name, path]) => [
      name,
      normalizePath(path, sourceRoot),
    ]),
  );
  const pkgDirs = packageDirectories(options, sourceRoot);
  return {
    entryPath,
    sourceRoot,
    sourcePolicy: options.sourcePolicy,
    source: files.get(entryPath),
    workspace:
      !filesystem && pkgDirs.length === 0 && Object.keys(packages).length === 0
        ? files
        : undefined,
    readFile: (path) => files.get(normalizePath(path)),
    packages,
    resolvePackage(name) {
      for (const root of pkgDirs) {
        for (const entry of [name, `@voyd-lang/${name}`]) {
          const dir = normalizePath(entry, root);
          for (const candidate of [`${dir}/src`, dir]) {
            if (files.has(`${candidate}/pkg.voyd`)) return candidate;
          }
        }
      }
    },
    optimize: level !== "none",
    optimizeWasm: level === "release",
    includeTests,
    testScope,
    instrument,
    emitWasmText,
  };
};

export const packageDirectories = (
  options: CompileOptions,
  sourceRoot: string,
) =>
  [...(options.pkgDirs ?? []), ...(options.roots?.pkgDirs ?? [])].map((path) =>
    normalizePath(path, sourceRoot),
  );

export const entryFile = (options: CompileOptions): string => {
  if (options.entryPath) return withExtension(options.entryPath);
  if (options.source !== undefined) return "main.voyd";
  const files = Object.keys(options.files ?? {});
  const roots = files.filter((path) => /^(main|pkg)(\.voyd)?$/.test(path));
  const entries = roots.length ? roots : files;
  if (entries.length === 1) return withExtension(entries[0]!);
  throw new SourceError("<sdk>", "Compilation requires an entryPath or source");
};

const withExtension = (file: string): string =>
  file.endsWith(".voyd") ? file : `${file}.voyd`;

/** Normalize virtual paths the same way on the playground and on disk. */
export const normalizePath = (input: string, root = "/"): string => {
  // Editor workspaces repeatedly supply already normalized absolute paths.
  if (
    input.startsWith("/") &&
    !input.endsWith("/") &&
    !input.includes("\\") &&
    !input.includes("//") &&
    !input.includes("/.")
  )
    return input;
  const path = input.replaceAll("\\", "/");
  const absolute =
    path.startsWith("/") || /^[a-z]:\//i.test(path) ? path : `${root}/${path}`;
  const parts: string[] = [];
  for (const part of absolute.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return (absolute.startsWith("/") ? "/" : "") + parts.join("/");
};
