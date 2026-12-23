import type { Analysis, Definition, Module, SourceFile, Span } from "../../api.js";
import type { Decl, Declaration, FnDecl, Named } from "../../parser/ast.js";
import type { BoundModule, SymbolRef } from "../modules.js";

export class Navigation {
  readonly #seen = new Set<string>();

  constructor(readonly analysis: Analysis) {}

  source({ file, source }: SourceFile, ast: Module) {
    this.analysis.modules[file] = ast;
    (this.analysis.sources ??= Object.create(null))[file] = source;
  }

  bindings(module: BoundModule) {
    const exports = this.analysis.exports ??= Object.create(null);
    exports[module.name] = [...module.exports].flatMap(([name, refs]) =>
      refs.map((ref) => ({
        name, definition: ref.decl.span,
        ...(ref.decl.kind === "mod" ? { module: ref.module.name } : {}),
      })),
    );
    if (module.trusted) return;
    const imports = this.analysis.imports ??= [];
    module.symbols.forEach((refs, name) => {
      for (const ref of refs) {
        if (ref.module === module && ref.decl.name === name && !ref.owner) continue;
        imports.push({ name, definition: ref.decl.nameSpan ?? ref.decl.span, scope: module.ast.span });
      }
    });
  }

  declarations(module: BoundModule) {
    const { ast, source } = module;
    const section = (span: Span) => source.slice(span.start, span.end).replace(/\s+/g, " ").trim();
    const describe = (node: Named, kind: Definition["kind"], details: Partial<Definition> = {}) => {
      this.analysis.definitions.push({
        name: node.name,
        kind,
        span: node.nameSpan ?? node.span,
        scope: ast.span,
        signature: section(node.span),
        doc: node.doc,
        ...details,
      });
    };
    const method = (fn: FnDecl, owner: string, exported: boolean) =>
      describe(fn, "method", {
        owner, exported, static: fn.params[0]?.name !== "self",
        signature: signature(fn, source),
        type: fn.result && section(fn.result.span),
      });

    for (const decl of ast.declarations) {
      if (decl.kind === "use") continue;
      const exported = decl.pub;
      if (decl.kind === "impl") {
        const owner = decl.target.kind === "name" ? decl.target.name : section(decl.target.span);
        decl.methods.forEach((fn) => method(fn, owner, fn.pub));
        continue;
      }
      if (decl.kind === "fn") {
        if (decl.test === undefined) {
          describe(decl, "function", {
            exported,
            signature: signature(decl, source),
            type: decl.result && section(decl.result.span),
          });
        }
        continue;
      }
      if (decl.kind === "mod") {
        describe(decl, "module", { exported, signature: `mod ${decl.name}` });
        continue;
      }
      if (decl.kind === "const") {
        describe(decl, "constant", { exported, type: decl.type && section(decl.type.span) });
        continue;
      }
      if (decl.kind === "trait") {
        describe(decl, "trait", { exported, signature: header(decl, source) });
        decl.methods.forEach((fn) => method(fn, decl.name, exported));
        continue;
      }
      describe(decl, "type", {
        exported, signature: decl.kind === "union" ? header(decl, source) : section(decl.span),
      });
      if (decl.kind === "object") {
        decl.fields.forEach((field) => describe(field, "field", {
          owner: decl.name, exported: field.pub, type: section(field.type.span),
        }));
      }
      if (decl.kind === "union") {
        for (const variant of decl.variants) {
          describe(variant, "type", { owner: decl.name, exported });
          variant.fields.forEach((field) => describe(field, "field", {
            owner: `${decl.name}::${variant.name}`, exported, type: section(field.type.span),
          }));
        }
      }
    }
  }

  use(module: BoundModule, use: Declaration<"use">, target: SymbolRef) {
    this.reference(use.nameSpan ?? use.span, target);
    if (!use.alias || !use.nameSpan) return;
    const terminal = use.path.split("::").at(-1)!;
    const left = module.source.slice(use.span.start, use.nameSpan.start);
    const offset = left.lastIndexOf(terminal);
    if (offset >= 0) {
      const start = use.span.start + offset;
      this.reference({ file: use.span.file, start, end: start + terminal.length }, target);
    }
  }

  reference(span: Span, target: SymbolRef) {
    const definition = target.decl.nameSpan ?? target.decl.span;
    const key = [span.file, span.start, span.end, definition.file, definition.start].join("\0");
    if (this.#seen.has(key)) return;
    this.#seen.add(key);
    this.analysis.references.push({ span, definition });
  }
}

const header = (decl: Decl, source: string) =>
  source.slice(decl.span.start, decl.span.end).split(/\r?\n/).find((line) => !line.trim().startsWith("@"))?.trim() ?? decl.name;

const signature = (fn: FnDecl, source: string) =>
  source.slice(fn.span.start, fn.body?.span.start ?? fn.span.end)
    .replace(/^(@[^\n]*\n\s*)+/, "").replace(/\s+/g, " ").replace(/\s*=\s*$/, "").trim();
