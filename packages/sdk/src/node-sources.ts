import { readFileSync } from "node:fs";
import path from "node:path";
import { createPackageResolver, detectSrcRootForPath } from "@voyd-lang/lib/resolve-package.js";
import { entryFile, loadSources, type SourceLoader, SourceError } from "./sources.js";

const absolute = (file: string) => path.resolve(file).replaceAll("\\", "/");

export const loadNodeSources: SourceLoader = (options) => {
  const entry = entryFile(options);
  const virtual = options.source !== undefined || options.files !== undefined;
  const sourceRoot = absolute(options.roots?.src ??
    (virtual && !path.isAbsolute(entry) ? ".voyd/src" : detectSrcRootForPath(entry)));
  const entryPath = absolute(virtual ? path.resolve(sourceRoot, entry) : entry);
  const packages = Object.fromEntries(
    Object.entries(options.packages ?? {}).map(([name, root]) => [name, absolute(root)]),
  );
  const inputs = loadSources({ options: { ...options, packages }, entryPath, sourceRoot });
  const packageRoots = new Set(Object.values(packages));
  const pkgDirs = [
    ...(options.pkgDirs ?? []),
    ...(options.roots?.pkgDirs ?? []),
    ...(options.roots?.pkg ? [options.roots.pkg] : []),
  ].map((dir) => absolute(path.resolve(sourceRoot, dir)));
  const filesystem = inputs.source === undefined || options.roots?.src !== undefined;
  const resolvePackage = createPackageResolver({ sourceRoot, pkgDirs, discover: filesystem });
  const read = (file: string) => {
    const source = inputs.readFile?.(file);
    if (source !== undefined) return source;
    if (!filesystem && ![...packageRoots].some((root) => file.startsWith(`${root}/`))) return undefined;
    try {
      return readFileSync(file, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return undefined;
      throw new SourceError(file, String(error));
    }
  };
  const source = read(entryPath);
  if (source === undefined) throw new SourceError(entryPath, `No entry file at ${entryPath}`);
  return {
    ...inputs,
    source,
    readFile: read,
    resolvePackage(name) {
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
