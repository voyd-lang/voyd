import { readFileSync, statSync } from "node:fs";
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
        const root = findPackageSource(path.join(directory, candidate));
        if (root) return root.replaceAll("\\", "/");
      }
    }
    return undefined;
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

const isFile = (file: string) =>
  statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

const findPackageSource = (root: string): string | undefined => {
  const manifest = path.join(root, "package.json");
  if (isFile(manifest)) {
    const source = JSON.parse(readFileSync(manifest, "utf8"))?.voyd?.source;
    if (source !== undefined) {
      if (typeof source !== "string" || path.isAbsolute(source)) {
        throw new Error(`Expected a relative voyd.source path in ${manifest}`);
      }
      const entry = path.resolve(root, source);
      if (!entry.startsWith(root + path.sep) || path.basename(entry) !== "pkg.voyd" || !isFile(entry)) {
        throw new Error(`voyd.source in ${manifest} must point to a pkg.voyd inside the package`);
      }
      return path.dirname(entry);
    }
  }
  return [path.join(root, "src"), root].find((directory) => isFile(path.join(directory, "pkg.voyd")));
};
