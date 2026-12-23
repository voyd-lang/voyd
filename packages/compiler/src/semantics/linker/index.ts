import type { Analysis, CompileOptions, Module, Span } from "../../api.js";
import { parse, type Decl, type Declaration } from "../../parser/index.js";
import { fail } from "../../source.js";
import type { BoundModule, Program, SymbolRef } from "../modules.js";
import { Sources, type ModuleSource } from "./sources.js";
import { Navigation, type SourcePath } from "./navigation.js";
import {
  bind,
  declare,
  moduleRef,
  namespace,
  type Namespace,
} from "./symbols.js";

/** Construct the reachable module graph. Bind declarations before imports so
 * cycles of declarations, including re-export cycles, need no loader order. */
export const link = (options: CompileOptions, analysis: Analysis): Program =>
  new Linker(options, analysis).link();

type Use = Declaration<"use">;
type Directory = { name: string; package: string };
type Selection = { refs: SymbolRef[]; directory?: Directory };
type Scope = {
  module: BoundModule;
  root: SymbolRef;
  uses: Use[];
  paths: SourcePath[];
};

class Linker {
  readonly #sources: Sources;
  readonly #navigation: Navigation;
  readonly #scopes = new Map<string, Scope>();
  readonly #members = new Map<SymbolRef, Namespace>();
  readonly #resolving = new Set<SymbolRef>();
  readonly #parseCache: CompileOptions["parseCache"];
  #prelude?: BoundModule;
  #complete = false;

  constructor(options: CompileOptions, analysis: Analysis) {
    this.#sources = new Sources(options);
    this.#navigation = new Navigation(analysis);
    this.#parseCache = options.parseCache;
  }

  link(): Program {
    const entry = this.#file(this.#sources.entry()).module;
    this.#imports();
    this.#complete = true;
    const modules: BoundModule[] = [];
    for (const { module, uses, paths } of this.#scopes.values()) {
      for (const use of uses) {
        const selected = this.#select(module, use);
        if (!selected) {
          fail(
            use.span,
            `Cannot resolve '${use.path}'. Check the module path and that the name is exported from its package`,
            "resolve",
          );
        }
        const ref = selected.values().next().value?.[0];
        this.#navigation.use(module, use, ref);
      }
      this.#implicit(module)?.exports.forEach((refs, name) => {
        if (!module.symbols.has(name)) module.symbols.set(name, refs);
      });
      this.#navigation.bindings(module);
      for (const path of paths) this.#navigation.path(module, path);
      modules.push(module);
    }
    const roots = modules.filter((m) => m === entry || m.name === m.package);
    return { modules, entry, api: publicApi(roots, this.#members) };
  }

  #imports() {
    // A pass can only add declarations, overloads or modules. Defer reporting
    // absent names until every export table has reached its fixed point.
    let changed: boolean;
    do {
      const before = this.#scopes.size;
      changed = false;
      for (const { module, uses, paths } of this.#scopes.values()) {
        if (
          !module.ast.noPrelude &&
          !this.#prelude &&
          this.#sources.hasBuiltin("std::prelude")
        ) {
          this.#prelude = this.#load(
            "std::prelude",
            "std",
            module.ast.span,
          )?.module;
        }
        for (const use of uses) {
          this.#select(module, use)?.forEach((refs, name) => {
            for (const ref of refs) {
              const binding = { name, span: use.span };
              if (bind(module.symbols, ref, binding)) changed = true;
              if (use.pub && bind(module.exports, ref, binding)) changed = true;
            }
          });
        }
        for (const path of paths)
          if (path.name.includes("::"))
            this.#walk(module, path.name, path.span);
      }
      changed ||= this.#scopes.size !== before;
    } while (changed);
  }

  #implicit(module: BoundModule): BoundModule | undefined {
    return module.ast.noPrelude || module === this.#prelude
      ? undefined
      : this.#prelude;
  }

  #select(module: BoundModule, use: Use): Namespace | undefined {
    if (!use.path.includes("::")) return;
    const suffix = use.path.split("::").at(-1)!;
    const grouped = suffix === "all" || suffix === "self";
    const path = grouped ? use.path.slice(0, -suffix.length - 2) : use.path;
    const { refs } = this.#walk(module, path, use.span);
    if (!refs.length) return;
    if (suffix !== "all") {
      const name = use.alias ?? path.split("::").at(-1)!;
      return new Map([[name, refs]]);
    }
    if (use.alias)
      fail(use.span, "A wildcard import cannot have one alias", "resolve");
    const ref = refs[0];
    if (ref.decl.kind !== "mod") return this.#namespace(ref);
    // A module wildcard carries module values and nested modules one level.
    // Explicit operation re-exports remain available by selected name only.
    const result: Namespace = new Map();
    ref.module.exports.forEach((items, name) => {
      const visible = items.filter((item) => item.owner?.decl.kind !== "trait");
      if (visible.length) result.set(name, visible);
    });
    return result;
  }

  #namespace(ref: SymbolRef): Namespace | undefined {
    const { decl } = ref;
    if (decl.kind !== "alias" || decl.type.kind !== "name")
      return this.#members.get(ref);
    if (this.#resolving.has(ref)) return;
    this.#resolving.add(ref);
    try {
      const target = this.#walk(ref.module, decl.type.name, decl.type.span)
        .refs[0];
      return target && this.#namespace(target);
    } finally {
      this.#resolving.delete(ref);
    }
  }

  #walk(module: BoundModule, path: string, span: Span): Selection {
    const parts = path.split("::");
    let current = this.#anchor(module, parts, span);
    for (const part of parts) {
      const target = current.refs[0];
      const directory: Directory | undefined =
        target?.decl.kind === "mod" ? target.module : current.directory;
      if (directory)
        current = this.#member({ caller: module, directory, part, span });
      else
        current = {
          refs: target ? (this.#namespace(target)?.get(part) ?? []) : [],
        };
      if (!current.directory && !current.refs.length) return empty;
    }
    return current;
  }

  #anchor(module: BoundModule, parts: string[], span: Span): Selection {
    const first = parts.shift()!;
    if (first === "self") return this.#root(module.name, module.package);
    if (first === "super") {
      const parent = module.name.split("::");
      parent.pop();
      while (parts[0] === "super") {
        parent.pop();
        parts.shift();
      }
      const name = parent.join("::");
      if (name !== module.package && !name.startsWith(module.package + "::"))
        return empty;
      this.#load(name, module.package, span);
      return this.#root(name, module.package);
    }
    if (first === "std") {
      // A direct library path need not import the entire standard package.
      // Root selections such as std::all and std::Array use the manifest.
      if (!parts.length || !this.#sources.hasBuiltin("std::" + parts[0]))
        this.#load("std", "std", span);
      return this.#root("std", "std");
    }
    if (first === "src") {
      this.#load(module.package, module.package, span);
      return this.#root(module.package, module.package);
    }
    if (first === "pkg") {
      const dependency = parts.shift();
      if (!dependency) return empty;
      const name = `pkg::${dependency}`;
      if (!this.#load(name, name, span)) return empty;
      return this.#root(name, name);
    }
    return {
      refs:
        module.symbols.get(first) ??
        this.#implicit(module)?.exports.get(first) ??
        [],
    };
  }

  #root(name: string, owner: string): Selection {
    const scope = this.#scopes.get(name);
    return scope
      ? { refs: [scope.root] }
      : { refs: [], directory: { name, package: owner } };
  }

  #member({
    caller,
    directory,
    part,
    span,
  }: {
    caller: BoundModule;
    directory: Directory;
    part: string;
    span: Span;
  }): Selection {
    const scope = this.#scopes.get(directory.name)?.module;
    const visible = scope === caller ? scope.symbols : scope?.exports;
    const refs = visible?.get(part);
    if (refs) return { refs };
    // Unexported inline children are private to their declaring file. Nested
    // package roots are opaque even to files in the enclosing package.
    if (scope?.symbols.has(part)) return empty;
    if (caller.package !== directory.package && directory.package !== "std")
      return empty;
    const name = `${directory.name}::${part}`;
    this.#load(name, directory.package, span);
    return this.#root(name, directory.package);
  }

  #load(name: string, owner: string, span: Span): Scope | undefined {
    const known = this.#scopes.get(name);
    if (known || this.#complete) return known;
    const source = this.#sources.find(name, owner, span);
    return source && this.#file(source);
  }

  #file(input: ModuleSource): Scope {
    const { source, file } = input;
    const cached = this.#parseCache?.get(file);
    const ast = cached?.source === source ? cached.module : parse(input);
    this.#parseCache?.set(file, { source, module: ast });
    this.#navigation.source(input, ast);
    return this.#register(input, ast);
  }

  #register(input: ModuleSource, ast: Module, inline?: Decl): Scope {
    const module: BoundModule = {
      name: input.name,
      package: input.package,
      trusted: input.trusted,
      ast,
      source: input.source,
      symbols: new Map(),
      exports: new Map(),
      lookup: (name, span) => {
        const items = this.#walk(module, name, span ?? ast.span).refs;
        if (span && items.length === 1)
          this.#navigation.lookup(name, span, items[0]);
        return items;
      },
    };
    const scope: Scope = {
      module,
      root: moduleRef(module, inline),
      uses: [],
      paths: [],
    };
    if (this.#scopes.has(module.name)) {
      fail(ast.span, `Duplicate module '${module.name}'`, "resolve");
    }
    this.#scopes.set(module.name, scope);
    this.#navigation.declarations(module);
    for (const decl of ast.declarations) {
      if (decl.kind === "use") {
        scope.uses.push(decl);
        continue;
      }
      if (decl.kind === "mod") {
        const child = this.#register(
          { ...input, name: module.name + "::" + decl.name },
          {
            declarations: decl.declarations,
            noPrelude: ast.noPrelude,
            span: decl.span,
            doc: decl.doc,
          },
          decl,
        );
        bind(module.symbols, child.root);
        if (decl.pub) bind(module.exports, child.root);
        continue;
      }
      discover(decl, scope.paths);
      if (decl.kind === "impl") continue;
      const ref = declare(module, decl);
      bind(module.symbols, ref);
      if (decl.pub) bind(module.exports, ref);
      const members = namespace(ref);
      if (members) this.#members.set(ref, members);
    }
    return scope;
  }
}

const empty: Selection = { refs: [] };

/** Public methods travel with their receiver, including receivers exposed
 * through transparent aliases and the nominal variants of exported unions. */
const publicApi = (
  roots: BoundModule[],
  members: Map<SymbolRef, Namespace>,
) => {
  const api = new Set<Decl>();
  const visit = (ref: SymbolRef) => {
    const { decl, module } = ref;
    if (api.has(decl)) return;
    api.add(decl);
    if (decl.kind === "mod") module.exports.forEach(visitGroup);
    if (decl.kind === "union") members.get(ref)?.forEach(visitGroup);
    if (decl.kind === "alias" && decl.type.kind === "name") {
      const name = decl.type.name;
      if (!decl.generics.some((g) => g.name === name))
        visitGroup(module.lookup(name));
    }
  };
  const visitGroup = (refs: SymbolRef[]) => refs.forEach(visit);
  roots.forEach((root) => root.exports.forEach(visitGroup));
  return api;
};

/** A qualified use in a type or expression may be the only dependency edge.
 * Discover those before semantics enumerates implementations and exports. */
const discover = (node: unknown, paths: Scope["paths"]): void => {
  if (!node || typeof node !== "object") return;
  const path = node as Partial<SourcePath>;
  if (path.name && path.span && path.pathSpans?.length)
    paths.push(path as SourcePath);
  for (const [key, child] of Object.entries(node)) {
    if (["span", "pathSpans", "nameSpan", "ownerSpan"].includes(key)) continue;
    discover(child, paths);
  }
};
