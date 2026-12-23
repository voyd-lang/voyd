import type { Analysis, Module, Span } from "@voyd-lang/compiler";

export type DocumentationModel = { entryModule: string; modules: ModuleDocumentationSection[] };
export type ModuleDocumentationSection = {
  id: string;
  documentation?: string;
  items: DocumentationItem[];
};
export type DocumentationItem = DocumentationMember & {
  kind: Declaration["kind"];
  members: DocumentationMember[];
};
export type DocumentationMember = {
  name: string;
  signature: string;
  documentation?: string;
  parameterDocs?: { name: string; documentation: string }[];
};

type Declaration = Module["declarations"][number];
type FunctionDecl = Extract<Declaration, {kind: "fn"}>;
type Export = NonNullable<Analysis["exports"]>[string][number];

/** Follow the compiler's resolved export graph, including aliases and cycles.
 * A public item in a dependency is not automatically part of this API. */
export const createDocumentationModel = ({
  analysis,
  entryPath,
}: { analysis: Analysis; entryPath: string }): DocumentationModel => {
  const exports = analysis.exports ?? {};
  const entryModule = Object.keys(exports)[0] ?? "src";
  const describe = indexDeclarations(analysis);
  const modules: ModuleDocumentationSection[] = [];
  const visited = new Set<string>();

  const visit = (logical: string, id: string, documentation?: string) => {
    if (visited.has(logical)) return;
    visited.add(logical);
    const bindings = exports[logical] ?? [];
    const items = bindings.flatMap((binding) => describe(binding) ?? []);
    modules.push({ id, documentation, items });
    for (const binding of bindings) {
      if (binding.module) {
        const doc = describe(binding)?.documentation;
        visit(binding.module, `${id}::${binding.name}`, doc);
      }
    }
  };
  visit(entryModule, entryModule, analysis.modules[entryPath]?.doc);
  return { entryModule, modules };
};

const spanKey = ({ file, start, end }: Span): string => `${file}:${start}:${end}`;

const indexDeclarations = (analysis: Analysis) => {
  const declarations = new Map<string, Declaration>();
  const methods = new Map<Declaration, FunctionDecl[]>();
  const source = (span: Span) => analysis.sources?.[span.file]?.slice(span.start, span.end) ?? "";
  const indexScope = (scope: Declaration[]) => {
    for (const decl of scope) {
      declarations.set(spanKey(decl.span), decl);
      if (decl.kind === "mod") indexScope(decl.declarations);
      if (decl.kind === "trait") {
        for (const method of decl.methods) declarations.set(spanKey(method.span), method);
      }
      if (decl.kind === "union") {
        for (const variant of decl.variants) {
          declarations.set(spanKey(variant.span), {
            ...variant, kind: "object", pub: decl.pub, attrs: [], generics: decl.generics,
          });
        }
      }
      if (decl.kind !== "impl" || decl.target.kind !== "name" || decl.trait) continue;
      const name = decl.target.name;
      const owner = scope.find((item) => item.kind !== "use" && item.name === name);
      if (!owner) continue;
      const publicMethods = decl.methods.filter((method) => method.pub);
      methods.set(owner, [...(methods.get(owner) ?? []), ...publicMethods]);
    }
  };
  for (const ast of Object.values(analysis.modules)) indexScope(ast.declarations);

  const member = (fn: FunctionDecl): DocumentationMember => ({
    name: fn.name,
    signature: signature(fn, source),
    documentation: fn.doc,
    parameterDocs: fn.params.flatMap(({ name, doc }) => doc ? [{ name, documentation: doc }] : []),
  });
  return (binding: Export): DocumentationItem | undefined => {
    const { name, definition } = binding;
    const decl = declarations.get(spanKey(definition));
    if (binding.module) {
      return {
        name, kind: "mod", signature: `pub mod ${name}`, members: [],
        documentation: decl?.doc ?? analysis.modules[definition.file]?.doc,
      };
    }
    if (!decl) return;
    const members: DocumentationMember[] = [];
    if (decl.kind === "object") {
      for (const field of decl.fields.filter((field) => field.pub)) {
        members.push({ name: field.name, signature: clean(source(field.span)), documentation: field.doc });
      }
    }
    if (decl.kind === "union") {
      for (const variant of decl.variants) {
        members.push({ name: variant.name, signature: clean(source(variant.span)), documentation: variant.doc });
      }
    }
    if (decl.kind === "trait") members.push(...decl.methods.map(member));
    members.push(...(methods.get(decl) ?? []).map(member));
    return {
      name,
      kind: decl.kind,
      signature: signature(decl, source, name),
      documentation: decl.doc,
      parameterDocs: decl.kind === "fn" ? member(decl).parameterDocs : undefined,
      members,
    };
  };
};

const clean = (source: string) => source
  .replace(/^\s*(?:@[^\n]*|\/\/\/[^\n]*)$/gm, "")
  .replace(/\s*\r?\n\s*/g, " ")
  .trim();

const signature = (
  decl: Declaration,
  source: (span: Span) => string,
  exportedName = decl.name,
): string => {
  // Slice signatures only. Initializers and bodies may contain private details.
  const end = decl.kind === "fn" ? decl.body?.span.start
    : decl.kind === "const" ? decl.value.span.start
    : decl.kind === "trait" ? decl.methods[0]?.span.start
    : decl.kind === "union" ? decl.variants[0]?.span.start
    : undefined;
  const span = { ...decl.span, end: end ?? decl.span.end };
  const name = decl.nameSpan;
  const text = clean(name && decl.name !== exportedName
    ? source({ ...span, end: name.start }) + exportedName + source({ ...span, start: name.end })
    : source(span));
  if (decl.kind === "object") return text.replace(/\s*\{.*$/s, "");
  return text.replace(/\s*=\s*$/, "");
};
