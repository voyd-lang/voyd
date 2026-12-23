import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { resolveVoydPackageDirectories } from "./package-directories.js";

/** Resolve only requested package names. Cache the search path for one build,
 * so changes to package.json, new packages and removals show up on the next. */
export const createPackageResolver = ({
  sourceRoot,
  pkgDirs = [],
  discover = true,
}: {
  sourceRoot: string;
  pkgDirs?: readonly string[];
  discover?: boolean;
}): ((name: string) => string | undefined) => {
  let directories: string[] | undefined;
  const exactFile = createFileLookup();
  return (name) => {
    if (!/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name)) return undefined;
    directories ??= discover
      ? resolveVoydPackageDirectories({
          sourceRoot,
          additionalPackageDirectories: pkgDirs,
        })
      : pkgDirs.map((dir) => path.resolve(sourceRoot, dir));

    for (const directory of directories) {
      for (const candidate of [name, `@voyd-lang/${name}`]) {
        const root = findPackageSource(
          path.join(directory, candidate),
          (file) => exactFile(directory, file),
        );
        if (root) return root.replaceAll("\\", "/");
      }
    }
    return undefined;
  };
};

/** Create once per compilation. The language treats module names as
 * case-sensitive even when the host filesystem folds case. */
export const createSourceReader = (sourceRoot?: string) => {
  const exactFile = createFileLookup();
  return (file: string, packageRoot?: string): string | undefined => {
    const absolute = path.resolve(file);
    const root = packageRoot ?? sourceRoot;
    const base =
      root && absolute.startsWith(path.resolve(root) + path.sep)
        ? root
        : detectSrcRootForPath(absolute);
    if (!exactFile(base, absolute)) return;
    return readFileSync(absolute, "utf8");
  };
};

/** A file outside a src tree starts its own source root in its directory. */
export const detectSrcRootForPath = (targetPath: string): string => {
  const target = path.resolve(targetPath);
  const start = target.endsWith(".voyd") ? path.dirname(target) : target;
  for (let current = start; ; current = path.dirname(current)) {
    if (path.basename(current) === "src") return current;
    if (path.dirname(current) === current) return start;
  }
};

const createFileLookup = () => {
  const names = new Map<string, Set<string>>();
  return (root: string, file: string) => {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    let directory = root;
    for (const part of path.relative(root, file).split(path.sep)) {
      let children = names.get(directory);
      if (!children) {
        children = new Set(readdirSync(directory));
        names.set(directory, children);
      }
      if (!children.has(part)) return false;
      directory = path.join(directory, part);
    }
    return true;
  };
};

const findPackageSource = (
  root: string,
  isFile: (file: string) => boolean,
): string | undefined => {
  const manifest = path.join(root, "package.json");
  if (isFile(manifest)) {
    const source = JSON.parse(readFileSync(manifest, "utf8"))?.voyd?.source;
    if (source !== undefined) {
      if (typeof source !== "string" || path.isAbsolute(source)) {
        throw new Error(`Expected a relative voyd.source path in ${manifest}`);
      }
      const entry = path.resolve(root, source);
      if (
        !entry.startsWith(root + path.sep) ||
        path.basename(entry) !== "pkg.voyd" ||
        !isFile(entry)
      ) {
        throw new Error(
          `voyd.source in ${manifest} must point to a pkg.voyd inside the package`,
        );
      }
      return path.dirname(entry);
    }
  }
  return [path.join(root, "src"), root].find((directory) =>
    isFile(path.join(directory, "pkg.voyd")),
  );
};
