import type { Analysis, Module, Span } from "@voyd-lang/compiler";

export type DocumentationModel = {
  entryModule: string;
  modules: ModuleDocumentationSection[];
};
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
type FunctionDecl = Extract<Declaration, { kind: "fn" }>;
type Export = NonNullable<Analysis["exports"]>[string][number];

/** Follow the compiler's resolved export graph, including aliases and cycles.
 * A public item in a dependency is not automatically part of this API. */
export const createDocumentationModel = ({
  analysis,
  entryPath,
  namespace,
}: {
  analysis: Analysis;
  entryPath: string;
  namespace?: string;
}): DocumentationModel => {
  const exports = analysis.exports ?? {};
  const entryName = Object.keys(exports)[0] ?? "src";
  const entryModule = namespace ?? entryName;
  const { describe, extensions, moduleDoc } = indexDeclarations(analysis);
  const modules: ModuleDocumentationSection[] = [];
  const visited = new Set<string>();

  const visit = (logical: string, id: string, scope: Span) => {
    if (visited.has(logical)) return;
    visited.add(logical);
    const bindings = exports[logical] ?? [];
    const items = bindings.flatMap((binding) => describe(binding) ?? []);
    items.push(...extensions(scope));
    modules.push({ id, documentation: moduleDoc(scope), items });
    for (const binding of bindings) {
      if (binding.module) {
        visit(binding.module, `${id}::${binding.name}`, binding.definition);
      }
    }
  };
  visit(entryName, entryModule, { file: entryPath, start: 0, end: 0 });
  return { entryModule, modules };
};

const spanKey = ({ file, start, end }: Span): string =>
  `${file}:${start}:${end}`;

const collectScopes = (analysis: Analysis) => {
  const declarations = new Map<string, Declaration>();
  const scopes = new Map<string, Declaration[]>();
  const owners = new Map<string, Declaration>();
  const indexScope = (scope: Declaration[], span: Span) => {
    scopes.set(spanKey(span), scope);
    for (const decl of scope) {
      declarations.set(spanKey(decl.span), decl);
      if (decl.nameSpan) owners.set(spanKey(decl.nameSpan), decl);
      if (decl.kind === "mod") indexScope(decl.declarations, decl.span);
      if (decl.kind === "trait") {
        for (const method of decl.methods)
          declarations.set(spanKey(method.span), method);
      }
      if (decl.kind === "union") {
        for (const variant of decl.variants) {
          const variantDecl: Declaration = {
            ...variant,
            kind: "object",
            pub: decl.pub,
            attrs: [],
            generics: decl.generics,
          };
          declarations.set(spanKey(variant.span), variantDecl);
          if (variant.nameSpan)
            owners.set(spanKey(variant.nameSpan), variantDecl);
        }
      }
    }
  };
  for (const [file, ast] of Object.entries(analysis.modules)) {
    indexScope(ast.declarations, { file, start: 0, end: 0 });
  }
  return { declarations, scopes, owners };
};

const collectMethods = (
  analysis: Analysis,
  source: (span: Span) => string,
  member: (fn: FunctionDecl) => DocumentationMember,
) => {
  const { declarations, scopes, owners } = collectScopes(analysis);
  const references = new Map(
    analysis.references.map((ref) => [
      spanKey(ref.span),
      spanKey(ref.definition),
    ]),
  );
  const methods = new Map<Declaration, FunctionDecl[]>();
  const exported = new Set(
    analysis.definitions
      .filter((def) => def.kind === "method" && def.exported)
      .map((def) => spanKey(def.span)),
  );
  const standalone = new Map<string, DocumentationItem[]>();
  for (const [key, scope] of scopes) {
    for (const decl of scope) {
      if (decl.kind !== "impl" || decl.target.kind !== "name") continue;
      // Inherited trait requirements are documented on the trait. An
      // explicit public override can also expose a method of a private trait.
      const publicMethods = decl.methods.filter(
        (method) =>
          (!decl.trait || method.pub) &&
          exported.has(spanKey(method.nameSpan ?? method.span)),
      );
      if (!publicMethods.length) continue;
      const { name, nameSpan } = decl.target;
      const definition = nameSpan && references.get(spanKey(nameSpan));
      const owner = definition
        ? owners.get(definition)
        : scope.find((item) => item.kind !== "use" && item.name === name);
      if (owner) {
        methods.set(owner, [...(methods.get(owner) ?? []), ...publicMethods]);
        continue;
      }
      // A primitive such as String has no declaration to attach methods to.
      const item: DocumentationItem = {
        name,
        kind: "impl",
        signature: `impl ${clean(source(decl.target.span))}`,
        documentation: decl.doc,
        members: publicMethods.map(member),
      };
      standalone.set(key, [...(standalone.get(key) ?? []), item]);
    }
  }
  return { declarations, methods, standalone };
};

const indexDeclarations = (analysis: Analysis) => {
  const source = (span: Span) =>
    analysis.sources?.[span.file]?.slice(span.start, span.end) ?? "";
  const member = (fn: FunctionDecl): DocumentationMember => ({
    name: fn.name,
    signature: signature(fn, source),
    documentation: fn.doc,
    parameterDocs: fn.params.flatMap(({ name, doc }) =>
      doc ? [{ name, documentation: doc }] : [],
    ),
  });
  const { declarations, methods, standalone } = collectMethods(
    analysis,
    source,
    member,
  );
  const moduleDoc = (scope: Span) =>
    scope.start === scope.end
      ? analysis.modules[scope.file]?.doc
      : declarations.get(spanKey(scope))?.doc;
  const describe = (binding: Export): DocumentationItem | undefined => {
    const { name, definition } = binding;
    const decl = declarations.get(spanKey(definition));
    if (binding.module) {
      return {
        name,
        kind: "mod",
        signature: `pub mod ${name}`,
        members: [],
        documentation: moduleDoc(definition),
      };
    }
    if (!decl) return;
    const members: DocumentationMember[] = [];
    if (decl.kind === "object") {
      for (const field of decl.fields.filter((field) => field.pub)) {
        members.push({
          name: field.name,
          signature: clean(source(field.span)),
          documentation: field.doc,
        });
      }
    }
    if (decl.kind === "union") {
      for (const variant of decl.variants) {
        const fields = variant.fields
          .filter((field) => field.pub)
          .map((field) => clean(source(field.span)));
        if (fields.length < variant.fields.length) fields.push("...");
        const name = source(variant.nameSpan ?? variant.span);
        members.push({
          name: variant.name,
          signature: fields.length ? `${name} { ${fields.join(", ")} }` : name,
          documentation: variant.doc,
        });
      }
    }
    if (decl.kind === "trait") members.push(...decl.methods.map(member));
    members.push(...(methods.get(decl) ?? []).map(member));
    return {
      name,
      kind: decl.kind,
      signature: signature(decl, source, name),
      documentation: decl.doc,
      parameterDocs:
        decl.kind === "fn" ? member(decl).parameterDocs : undefined,
      members,
    };
  };
  return {
    describe,
    moduleDoc,
    extensions: (scope: Span) => standalone.get(spanKey(scope)) ?? [],
  };
};

const clean = (source: string) =>
  source
    .replace(/^\s*(?:@intrinsic[^\n]*|\/\/\/[^\n]*)$/gm, "")
    .replace(/\s*\r?\n\s*/g, " ")
    .trim();

const signature = (
  decl: Declaration,
  source: (span: Span) => string,
  exportedName = decl.name,
): string => {
  // Slice signatures only. Initializers and bodies may contain private details.
  const end =
    decl.kind === "fn"
      ? decl.body?.span.start
      : decl.kind === "const"
        ? decl.value.span.start
        : decl.kind === "trait"
          ? decl.methods[0]?.span.start
          : decl.kind === "union"
            ? decl.variants[0]?.span.start
            : undefined;
  const span = decl.header ?? { ...decl.span, end: end ?? decl.span.end };
  const name = decl.nameSpan;
  const text = clean(
    name && decl.name !== exportedName
      ? source({ ...span, end: name.start }) +
          exportedName +
          source({ ...span, start: name.end })
      : source(span),
  );
  if (decl.kind === "object") {
    const params = decl.generics.map((generic) => source(generic.span));
    return `pub obj ${exportedName}${params.length ? `<${params.join(", ")}>` : ""}`;
  }
  return text.replace(/\s*=\s*$/, "");
};
