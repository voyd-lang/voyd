import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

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
    directories ??= searchPath(sourceRoot, pkgDirs, discover);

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

/** Discover names only for an explicit editor query. Normal builds never
 * enumerate the contents of a package directory. */
export function packageNames({
  sourceRoot,
  pkgDirs = [],
  prefix,
}: {
  sourceRoot: string;
  pkgDirs?: readonly string[];
  prefix: string;
}): string[] {
  const names = new Set<string>();
  const directories = searchPath(sourceRoot, pkgDirs, true);
  const resolve = createPackageResolver({
    sourceRoot,
    pkgDirs: directories,
    discover: false,
  });
  for (const root of directories) {
    for (const dir of [root, path.join(root, "@voyd-lang")]) {
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        if (names.has(name) || !name.startsWith(prefix)) continue;
        try {
          if (resolve(name)) names.add(name);
        } catch {
          // A malformed manifest cannot supply a usable import.
        }
      }
    }
  }
  return [...names];
}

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

/** The explicit roots win, followed by the nearest package's settings,
 * settings inherited from its ancestors, then ordinary npm installations. */
function searchPath(
  sourceRoot: string,
  explicit: readonly string[],
  discover: boolean,
): string[] {
  const root = path.resolve(sourceRoot);
  const result = new Set(explicit.map((dir) => path.resolve(root, dir)));
  if (!discover) return [...result];
  const installations: string[] = [];
  for (let dir = root; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (statSync(manifest, { throwIfNoEntry: false })?.isFile()) {
      let configured: unknown;
      try {
        configured = JSON.parse(readFileSync(manifest, "utf8"))?.voyd
          ?.packageDirectories;
      } catch (error) {
        throw new Error("Cannot read " + manifest, { cause: error });
      }
      if (configured !== undefined) {
        if (
          !Array.isArray(configured) ||
          configured.some((entry) => typeof entry !== "string" || !entry.trim())
        )
          throw new Error(
            "Expected voyd.packageDirectories in " +
              manifest +
              " to be an array of non-empty strings",
          );
        for (const entry of configured) result.add(path.resolve(dir, entry));
      }
    }
    installations.push(path.join(dir, "node_modules"));
    if (dir === path.dirname(dir)) break;
  }
  for (const installation of installations) result.add(installation);
  return [...result];
}
