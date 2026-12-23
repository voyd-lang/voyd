import path from "node:path";
import {
  createPackageResolver,
  createSourceReader,
  detectSrcRootForPath,
} from "@voyd-lang/lib/resolve-package.js";
import {
  entryFile,
  loadSources,
  packageDirectories,
  type SourceLoader,
  SourceError,
} from "./sources.js";

const absolute = (file: string) => path.resolve(file).replaceAll("\\", "/");

export const loadNodeSources: SourceLoader = (options) => {
  const entry = entryFile(options);
  const virtual = options.source !== undefined || options.files !== undefined;
  const sourceRoot = absolute(
    options.roots?.src ??
      (virtual && !path.isAbsolute(entry)
        ? ".voyd/src"
        : detectSrcRootForPath(entry)),
  );
  const entryPath = absolute(virtual ? path.resolve(sourceRoot, entry) : entry);
  const inputs = loadSources({ options, entryPath, sourceRoot });
  const packageRoots = new Set(Object.values(inputs.packages ?? {}));
  const pkgDirs = packageDirectories(options, sourceRoot);
  const filesystem = !virtual || options.roots?.src !== undefined;
  const resolvePackage = createPackageResolver({
    sourceRoot,
    pkgDirs,
    discover: filesystem,
  });
  const readDisk = createSourceReader(sourceRoot);
  const read = (file: string) => {
    const source = inputs.readFile?.(file);
    if (source !== undefined) return source;
    const packageRoot = [...packageRoots].find((root) =>
      file.startsWith(`${root}/`),
    );
    if (!filesystem && !packageRoot) return undefined;
    try {
      return readDisk(file, packageRoot);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw new SourceError(file, String(error));
    }
  };
  const source = read(entryPath);
  if (source === undefined)
    throw new SourceError(entryPath, `No entry file at ${entryPath}`);
  return {
    ...inputs,
    source,
    readFile: read,
    resolvePackage(name) {
      const memory = inputs.resolvePackage?.(name);
      if (memory) return memory;
      try {
        const root = resolvePackage(name);
        if (root) packageRoots.add(root);
        return root;
      } catch (error) {
        throw new SourceError(entryPath, String(error));
      }
    },
  };
};
