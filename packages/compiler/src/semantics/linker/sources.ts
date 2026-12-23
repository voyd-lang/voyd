import type { CompileOptions, SourceFile, Span } from "../../api.js";
import { fail } from "../../source.js";

export type ModuleSource = SourceFile & {
  name: string;
  package: string;
  trusted: boolean;
};

/** Source reads are memoized for one compilation. No negative lookup or
 * package selection survives a build, so adding a file invalidates ambiguity
 * checks even if every previously parsed file is unchanged. */
export class Sources {
  readonly #options: CompileOptions;
  readonly #root: string;
  readonly #files = new Map<string, string | undefined>();
  readonly #packages = new Map<string, string | undefined>();

  constructor(options: CompileOptions) {
    this.#options = options;
    const file = options.entryPath;
    const base = options.sourceRoot ?? file.slice(0, file.lastIndexOf("/") + 1);
    this.#root = prefix(base);
    if (options.source !== undefined) this.#files.set(file, options.source);
  }

  entry(): ModuleSource {
    const file = this.#options.entryPath;
    const source = this.#read(file);
    const span = { file, start: 0, end: 0 };
    if (source === undefined)
      fail(span, `Cannot resolve entry module '${file}'`, "resolve");

    const relative = file.startsWith(this.#root)
      ? file.slice(this.#root.length)
      : file.slice(file.lastIndexOf("/") + 1);
    const segments = relative.replace(/\.voyd$/, "").split("/");
    const root = segments.at(-1) === "pkg";
    if (root) segments.pop();
    const name = ["src", ...segments].join("::");

    // Direct file entries can start inside a subpackage without traversing its
    // root first. Use the same nearest enclosing package as an imported file.
    let owner = "src";
    for (let depth = 1; depth < segments.length; depth++) {
      const part = segments.slice(0, depth);
      if (
        this.#checkPair(this.#root + part.join("/"), span).manifest !==
        undefined
      ) {
        owner = ["src", ...part].join("::");
      }
    }
    if (segments.length) {
      const base = this.#root + segments.join("/");
      this.#checkPair(base, span);
    }
    return { file, source, name, package: root ? name : owner, trusted: false };
  }

  find(name: string, owner: string, span: Span): ModuleSource | undefined {
    if (this.hasBuiltin(name)) {
      return {
        name,
        file: name,
        source: this.#options.std![name],
        package: name.startsWith("std::")
          ? "std"
          : name.split("::").slice(0, 2).join("::"),
        trusted: true,
      };
    }
    const [root, ...parts] = name.split("::");
    // Quoted names can denote operators. They never become path components.
    if (parts.some((part) => !identifier.test(part))) return;
    const dir =
      root === "src"
        ? this.#root
        : root === "pkg"
          ? this.#package(parts.shift())
          : undefined;
    if (dir === undefined) return;
    // A manifest denotes its containing directory, never a child named pkg.
    if (parts.at(-1) === "pkg") return;
    if (!parts.length) {
      const file = dir + "pkg.voyd";
      const source = this.#read(file);
      return source === undefined
        ? undefined
        : { file, source, name, package: name, trusted: false };
    }
    const base = dir + parts.join("/");
    const { module, manifest } = this.#checkPair(base, span);
    if (module !== undefined) {
      return {
        file: base + ".voyd",
        source: module,
        name,
        package: owner,
        trusted: false,
      };
    }
    if (manifest !== undefined) {
      return {
        file: base + "/pkg.voyd",
        source: manifest,
        name,
        package: name,
        trusted: false,
      };
    }
  }

  hasBuiltin(name: string): boolean {
    const builtins = this.#options.std;
    return (
      !!builtins &&
      (name === "std" ||
        name.startsWith("std::") ||
        name.startsWith("pkg::")) &&
      Object.hasOwn(builtins, name)
    );
  }

  #package(name?: string): string | undefined {
    if (!name || this.hasBuiltin("pkg::" + name)) return;
    if (!this.#packages.has(name)) {
      const { packages, resolvePackage } = this.#options;
      const path =
        packages && Object.hasOwn(packages, name)
          ? packages[name]
          : resolvePackage?.(name);
      this.#packages.set(name, path === undefined ? undefined : prefix(path));
    }
    return this.#packages.get(name);
  }

  #checkPair(base: string, span: Span) {
    const module = this.#read(base + ".voyd");
    const manifest = this.#read(base + "/pkg.voyd");
    if (module !== undefined && manifest !== undefined) {
      fail(
        span,
        `Ambiguous module: '${base}.voyd' and '${base}/pkg.voyd' define the same path`,
        "resolve",
      );
    }
    return { module, manifest };
  }

  #read(file: string) {
    if (!this.#files.has(file))
      this.#files.set(file, this.#options.readFile?.(file));
    return this.#files.get(file);
  }
}

const identifier = /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u;
const prefix = (path: string): string =>
  path && !path.endsWith("/") ? path + "/" : path;
