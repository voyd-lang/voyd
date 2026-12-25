import type { Decl, Module } from "../parser/ast.js";
import type { Span } from "../source.js";
export type SymbolRef = {
  module: BoundModule;
  decl: Decl;
  /** Qualified name before any renaming. */
  id: string;
  /** Name of the owning trait for an imported operation or union for a variant. */
  owner?: SymbolRef;
};
export type BoundModule = {
  name: string;
  /** Logical package root. */
  package: string;
  /** Only for compiler-owned bundled modules. */
  trusted: boolean;
  ast: Module;
  source: string;
  symbols: Map<string, SymbolRef[]>;
  exports: Map<string, SymbolRef[]>;
  /** Modules whose extensions are in scope at calls written in this module. */
  extensions: Set<BoundModule>;
  /** Lookup a possibly qualified name. Return [] for unresolved names. */
  lookup(name: string, span?: Span): SymbolRef[];
};
export type Program = {
  modules: BoundModule[];
  entry: BoundModule;
  /** Root exports that require a concrete effect annotation, including re-exports. */
  api: Set<Decl>;
};
