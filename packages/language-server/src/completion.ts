import {
  bundledSources,
  type Definition,
  type Span,
} from "@voyd-lang/sdk/analysis";
import {
  CompletionItemKind as Kind,
  type CompletionItem,
} from "vscode-languageserver/node";
import {
  completionContext,
  type CompletionContext as Context,
} from "./completion-context.js";
import { declarationAt, moduleScope } from "./declarations.js";
import { markupCompletions } from "./markup.js";
import { autoImports, localModuleNames } from "./imports.js";
import { isName } from "./navigation.js";
import {
  covers,
  definitionFor,
  spanKey,
  type Cursor,
  type ProjectAnalysis,
} from "./project.js";

type Binding = { name: string; definition: Definition; module?: string };

export function completionsAtPosition(
  cursor: Cursor & { triggerCharacter?: string },
): CompletionItem[] {
  const context = completionContext(cursor);
  if (!context) return [];
  if (
    !context.markup &&
    (cursor.triggerCharacter === "<" || cursor.triggerCharacter === "/")
  )
    return [];
  const { analysis, file, offset, receiver, operator, prefix } = context;
  const scope = moduleScope(analysis.modules[file], file, offset);
  const names =
    !context.projection && (operator === "." || operator === "?.")
      ? []
      : visibleBindings(context, scope);
  if (context.markup) return markupCompletions(analysis, names, context.markup);
  if (context.projection) {
    const { path, token } = context.projection;
    const target =
      referencedDefinition(analysis, file, token) ??
      names.find(
        ({ name, definition }) =>
          definition.kind === "attribute" && name === path,
      )?.definition;
    if (target?.kind !== "attribute") return [];
    const decl = declarationAt(analysis, target.span);
    return (
      decl?.params
        .filter((param) => param.name.startsWith(prefix))
        .map((param) => ({
          label: param.name,
          kind: Kind.Property,
          detail: param.type,
        })) ?? []
    );
  }
  const candidates = operator
    ? memberCompletions(context, names, scope)
    : context.deriving || context.attribute
      ? names
          .filter(
            ({ definition }) =>
              definition.kind === (context.attribute ? "attribute" : "derive"),
          )
          .map(completion)
      : [
          ...names
            .filter(
              ({ definition }) =>
                definition.kind !== "derive" && definition.kind !== "attribute",
            )
            .map(completion),
          ...keywords.map(keyword),
        ];
  if (operator === ".") candidates.push(keyword("match"));
  if (
    operator === "::" &&
    (receiver === "src" || receiver === "self" || receiver === "super")
  ) {
    for (const label of localModuleNames(analysis, file, receiver)) {
      candidates.push({ label, kind: Kind.Module });
    }
  }
  if (operator === "::" && (receiver === "std" || receiver === "pkg")) {
    if (receiver === "pkg")
      for (const label of analysis.packageNames(prefix))
        if (isName(label)) candidates.push({ label, kind: Kind.Module });
    const namespace = receiver + "::";
    for (const key of Object.keys(bundledSources)) {
      if (key.startsWith(namespace)) {
        candidates.push({
          label: key.slice(namespace.length).split("::")[0]!,
          kind: Kind.Module,
        });
      }
    }
  }
  const unique = new Map<string, CompletionItem>();
  for (const item of candidates) {
    if (
      !item.label.startsWith(prefix) ||
      unique.has(item.label) ||
      context.supplied?.has(item.label)
    )
      continue;
    unique.set(item.label, item);
  }
  const items = [...unique.values()];
  if (context.autoImport && !context.deriving) {
    for (const item of autoImports(context)) {
      if (unique.has(item.name)) continue;
      items.push({
        label: item.name,
        kind: item.kind && kinds[item.kind],
        detail: "use " + item.path,
        labelDetails: { description: item.path },
        additionalTextEdits: [item.edit],
      });
    }
  }
  return items;
}

function visibleBindings(
  { analysis, file, offset }: Context,
  scope: Span | undefined,
): Binding[] {
  const local = (analysis.modules[file]?.definitions ?? [])
    .filter((d) => {
      if (d.owner) return false;
      if (d.kind === "variable" || d.kind === "parameter")
        return covers(d.scope, file, offset) && d.span.end <= offset;
      return d.scope === scope;
    })
    .sort(
      (a, b) => b.scope.start - a.scope.start || b.span.start - a.span.start,
    )
    .map((definition) => ({ name: definition.name, definition }));
  const imported = (analysis.imports ?? []).flatMap((item) => {
    if (item.scope !== scope) return [];
    const definition = definitionFor(analysis, item.definition);
    return definition
      ? [{ name: item.name, definition, module: item.module }]
      : [];
  });
  const prelude = analysis.modules[file]?.prelude
    ? (analysis.exports["std::prelude"] ?? []).flatMap((item) => {
        const definition = definitionFor(analysis, item.definition);
        return definition
          ? [{ name: item.name, definition, module: item.module }]
          : [];
      })
    : [];
  return [...local, ...imported, ...prelude];
}

function memberCompletions(
  context: Context,
  names: Binding[],
  scope: Span | undefined,
): CompletionItem[] {
  const { analysis, file, receiver, receiverOffset, operator } = context;
  if (context.importModule)
    return exportedBindings(analysis, context.importModule).map(completion);
  if (operator !== "::")
    return (analysis.members ?? []).map((member) => {
      const { name, declaration, type, optional } = member;
      const definition = declaration && definitionFor(analysis, declaration);
      if (member.kind === "method" && definition)
        return completion({ name, definition });
      const token = /^\d+$/.test(name)
        ? { label: name, insertText: undefined }
        : spelling(name);
      return {
        ...token,
        kind: member.kind === "method" ? Kind.Method : Kind.Field,
        detail:
          type && (token.insertText ?? name) + (optional ? "?: " : ": ") + type,
        documentation: definition?.doc
          ? { kind: "markdown", value: definition.doc }
          : undefined,
      };
    });
  if (!receiver) return [];
  const resolved =
    receiverOffset !== undefined && receiverOffset < context.offset
      ? referencedDefinition(analysis, file, receiverOffset)
      : undefined;
  const binding = names.find((item) => item.name === receiver);
  const target = resolved ?? binding?.definition;
  if (!target) return [];
  const type = unwrapAlias(analysis, target);
  if (type.kind === "module")
    return binding ? moduleMembers(analysis, binding).map(completion) : [];
  const owner = type.owner ? type.owner + "::" + type.name : type.name;
  const members = analysis.definitions.filter((item) => {
    if (!item.owner || (!item.exported && item.scope !== scope)) return false;
    const sameOwner = item.owner === owner && item.scope === type.scope;
    if (item.kind === "type") return sameOwner;
    if (
      item.kind !== "method" ||
      (type.kind === "trait" ? item.static : !item.static)
    )
      return false;
    return sameOwner || extendsType(analysis, item, type);
  });
  // Prefer extensions in this scope to methods from another module.
  members.sort((a, b) => Number(b.scope === scope) - Number(a.scope === scope));
  return members.map((definition) =>
    completion({ name: definition.name, definition }),
  );
}

function extendsType(
  analysis: ProjectAnalysis,
  item: Definition,
  type: Definition,
) {
  if (item.kind !== "method" || type.kind === "trait") return false;
  const decl = declarationAt(analysis, item.span);
  if (decl?.kind !== "impl" || !decl.target) return false;
  const target = definitionFor(analysis, decl.target);
  return (
    target && spanKey(unwrapAlias(analysis, target).span) === spanKey(type.span)
  );
}

function referencedDefinition(
  analysis: ProjectAnalysis,
  file: string,
  start: number,
) {
  const reference = analysis.references.find(
    (r) => r.span.file === file && r.span.start === start,
  );
  return reference && definitionFor(analysis, reference.definition);
}

function unwrapAlias(analysis: ProjectAnalysis, subject: Definition) {
  const visited = new Set<Definition>();
  while (subject.kind === "type" && !visited.has(subject)) {
    visited.add(subject);
    const decl = declarationAt(analysis, subject.span);
    if (decl?.kind !== "type" || !decl.target) break;
    const target = definitionFor(analysis, decl.target);
    if (!target) break;
    subject = target;
  }
  return subject;
}

function moduleMembers(analysis: ProjectAnalysis, binding: Binding): Binding[] {
  if (binding.module) return exportedBindings(analysis, binding.module);
  const decl = declarationAt(analysis, binding.definition.span);
  if (decl?.kind !== "mod") return [];
  return analysis.definitions.flatMap((definition) =>
    definition.exported && !definition.owner && definition.scope === decl.span
      ? [{ name: definition.name, definition }]
      : [],
  );
}

// Re-exported declarations can live in an entirely different source file.
function exportedBindings(analysis: ProjectAnalysis, owner: string): Binding[] {
  return (analysis.exports[owner] ?? []).flatMap(
    ({ name, definition: span, module }) => {
      const definition = definitionFor(analysis, span);
      return definition ? [{ name, definition, module }] : [];
    },
  );
}

const kinds: Record<Definition["kind"], Kind> = {
  type: Kind.Struct,
  trait: Kind.Interface,
  derive: Kind.Snippet,
  attribute: Kind.Property,
  module: Kind.Module,
  function: Kind.Function,
  method: Kind.Method,
  variable: Kind.Variable,
  parameter: Kind.Variable,
  constant: Kind.Constant,
  field: Kind.Field,
};

const completion = ({ name, definition }: Binding): CompletionItem => ({
  ...spelling(name),
  kind:
    definition.owner && definition.kind === "type"
      ? Kind.EnumMember
      : kinds[definition.kind],
  detail: definition.signature,
  documentation: definition.doc
    ? { kind: "markdown", value: definition.doc }
    : undefined,
});

function spelling(name: string) {
  return isName(name)
    ? { label: name }
    : { label: name, insertText: "'" + name + "'" };
}

const keywords = [
  "obj",
  "union",
  "derive",
  "attribute",
  "trait",
  "type",
  "impl",
  "test",
  "pub",
  "priv",
  "mod",
  "fn",
  "use",
  "var",
  "let",
  "if",
  "else",
  "match",
  "is",
  "as",
  "in",
  "for",
  "while",
  "break",
  "continue",
  "return",
  "with",
  "do",
  "try",
  "finally",
  "resume",
  "tail",
  "open",
  "true",
  "false",
  "not",
  "and",
  "or",
  "self",
  "super",
  "src",
  "std",
  "pkg",
  "i32",
  "i64",
  "u32",
  "u64",
  "f32",
  "f64",
  "void",
  "bool",
];
const keyword = (label: string): CompletionItem => ({
  label,
  kind: Kind.Keyword,
});
