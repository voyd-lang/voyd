import type { Analysis, Module, SourceFile, Span } from "../../api.js";
import type { Declaration } from "../../parser/ast.js";
import { scan, type SourcePath } from "./syntax.js";
import type { BoundModule, SymbolRef } from "../modules.js";

export class Navigation {
  readonly #tokens = new WeakMap<Span, Span[]>();
  readonly #seen = new Set<string>();

  constructor(
    readonly analysis: Analysis,
    private readonly cacheSyntax: boolean,
  ) {}

  source({ file, source }: SourceFile, ast: Module) {
    this.analysis.modules[file] = ast;
    (this.analysis.sources ??= Object.create(null))[file] = source;
  }

  bindings(module: BoundModule) {
    const exports = (this.analysis.exports ??= Object.create(null));
    exports[module.name] = [...module.exports].flatMap(([name, refs]) =>
      refs.map((ref) => ({
        name,
        definition: ref.decl.span,
        ...(ref.decl.kind === "mod" ? { module: ref.module.name } : {}),
      })),
    );
    if (module.trusted) return;
    const imports = (this.analysis.imports ??= []);
    module.symbols.forEach((refs, name) => {
      for (const ref of refs) {
        if (ref.module === module && ref.decl.name === name && !ref.owner)
          continue;
        imports.push({
          name,
          definition: ref.decl.nameSpan ?? ref.decl.span,
          scope: module.ast.span,
          ...(ref.decl.kind === "mod" ? { module: ref.module.name } : {}),
        });
      }
    });
  }

  declarations(module: BoundModule) {
    const { definitions, paths } = scan(module, this.cacheSyntax);
    for (const def of definitions) {
      // Inference can complete a signature on this analysis only.
      this.analysis.definitions.push(this.cacheSyntax ? { ...def } : def);
    }
    return paths;
  }

  use(module: BoundModule, use: Declaration<"use">, target?: SymbolRef) {
    this.path(module, {
      name: use.path,
      span: use.span,
      pathSpans: use.pathSpans,
    });
    if (!target || use.path.endsWith("::all")) return;
    const terminal = use.pathSpans?.at(-1);
    if (terminal) this.reference(terminal, target);
    if (use.nameSpan) this.reference(use.nameSpan, target);
  }

  /** Each path segment navigates independently. The semantic checker resolves
   * the terminal, including any overload selected using argument types. */
  path(module: BoundModule, { name, span, pathSpans }: SourcePath) {
    if (!pathSpans) return;
    this.#tokens.set(span, pathSpans);
    const parts = name.split("::");
    for (let i = 0; i < pathSpans.length - 1; i++) {
      const path = parts.slice(0, i + 1).join("::");
      if (i === 0 && ["src", "std", "pkg", "self", "super"].includes(path))
        continue;
      const refs = module.lookup(path);
      if (refs.length === 1) this.reference(pathSpans[i]!, refs[0]!);
    }
  }

  /** A parser type span includes qualifiers and type arguments. Editor
   * navigation and rename need the selected identifier token only. */
  lookup(path: string, span: Span, target: SymbolRef) {
    const tokens = this.#tokens.get(span);
    const terminal = tokens?.[path.split("::").length - 1] ?? span;
    this.reference(terminal, target);
  }

  reference(span: Span, target: SymbolRef) {
    const definition = target.decl.nameSpan ?? target.decl.span;
    const key = [
      span.file,
      span.start,
      span.end,
      definition.file,
      definition.start,
    ].join("\0");
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.analysis.references.push({ span, definition });
  }
}
