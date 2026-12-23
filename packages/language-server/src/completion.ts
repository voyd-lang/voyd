import {
  bundledSources,
  type Definition,
} from "@voyd-lang/compiler/analysis.js";
import {
  CompletionItemKind as Kind,
  type CompletionItem,
} from "vscode-languageserver/lib/node/main.js";
import {
  completionContext,
  type CompletionContext as Context,
} from "./completion-context.js";
import { declarationAt } from "./declarations.js";
import { markupCompletions } from "./markup.js";
import { localModuleNames } from "./imports.js";
import { isName } from "./navigation.js";
import {
  covers,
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
  const { receiver, operator, prefix } = context;
  const names =
    operator === "." || operator === "?." ? [] : visibleBindings(context);
  if (context.markup)
    return markupCompletions(
      context.analysis,
      names.map((item) => item.definition),
      context.markup,
    );
  const candidates = operator
    ? memberCompletions(context, names)
    : [...names.map(completion), ...keywords.map(keyword)];
  if (operator === ".") candidates.push(keyword("match"));
  if (
    operator === "::" &&
    (receiver === "src" || receiver === "self" || receiver === "super")
  ) {
    for (const label of localModuleNames(
      context.analysis,
      context.file,
      receiver,
    )) {
      candidates.push({ label, kind: Kind.Module });
    }
  }
  if (operator === "::" && (receiver === "std" || receiver === "pkg")) {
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
    if (!item.label.startsWith(prefix) || unique.has(item.label)) continue;
    unique.set(item.label, item);
  }
  return [...unique.values()];
}

function visibleBindings({ analysis, file, offset }: Context): Binding[] {
  const local = analysis.definitions
    .filter(
      (d) =>
        !d.owner &&
        covers(d.scope, file, offset) &&
        ((d.kind !== "variable" && d.kind !== "parameter") ||
          d.span.end <= offset),
    )
    .sort(
      (a, b) => b.scope.start - a.scope.start || b.span.start - a.span.start,
    )
    .map((definition) => ({ name: definition.name, definition }));
  const imported = (analysis.imports ?? []).flatMap((item) => {
    if (!covers(item.scope, file, offset)) return [];
    const definition = analysis.byDeclaration.get(spanKey(item.definition));
    return definition
      ? [{ name: item.name, definition, module: item.module }]
      : [];
  });
  return [...local, ...imported];
}

function memberCompletions(
  context: Context,
  names: Binding[],
): CompletionItem[] {
  const { analysis, file, receiver, receiverOffset, operator } = context;
  if (operator !== "::")
    return (analysis.members ?? []).map((member) => {
      const { name, declaration, type, optional } = member;
      const definition =
        declaration && analysis.byDeclaration.get(spanKey(declaration));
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
    if (!item.owner || item.owner !== owner) return false;
    if (item.span.file !== file && !item.exported) return false;
    if (
      spanKey(item.scope) !== spanKey(type.scope) &&
      !extendsType(analysis, item, type)
    )
      return false;
    if (item.kind === "type") return true;
    return (
      item.kind === "method" &&
      (type.kind === "trait" ? !item.static : item.static)
    );
  });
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
  if (decl?.kind !== "impl" || decl.target.kind !== "name") return false;
  const span = decl.target.nameSpan ?? decl.target.span;
  const target = referencedDefinition(analysis, span.file, span.start);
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
  return reference && analysis.byDeclaration.get(spanKey(reference.definition));
}

function unwrapAlias(analysis: ProjectAnalysis, subject: Definition) {
  const visited = new Set<Definition>();
  while (subject.kind === "type" && !visited.has(subject)) {
    visited.add(subject);
    const decl = declarationAt(analysis, subject.span);
    if (decl?.kind !== "alias" || decl.type.kind !== "name") break;
    const span = decl.type.nameSpan ?? decl.type.span;
    const target = referencedDefinition(analysis, span.file, span.start);
    if (!target) break;
    subject = target;
  }
  return subject;
}

function moduleMembers(analysis: ProjectAnalysis, binding: Binding): Binding[] {
  if (binding.module) {
    // Re-exported declarations can live in an entirely different source
    // file. The compiler's export list determines the names in scope here.
    return (analysis.exports?.[binding.module] ?? []).flatMap(
      ({ name, definition: span, module }) => {
        const token = declarationAt(analysis, span)?.nameSpan ?? span;
        const definition = analysis.byDeclaration.get(spanKey(token));
        return definition ? [{ name, definition, module }] : [];
      },
    );
  }
  const target = binding.definition.span;
  const decl = analysis.modules[target.file]?.declarations.find(
    (item) => item.kind === "mod" && item.nameSpan?.start === target.start,
  );
  if (!decl) return [];
  return analysis.definitions.flatMap((definition) =>
    definition.exported &&
    !definition.owner &&
    spanKey(definition.scope) === spanKey(decl.span)
      ? [{ name: definition.name, definition }]
      : [],
  );
}

const kinds: Record<Definition["kind"], Kind> = {
  type: Kind.Struct,
  trait: Kind.Interface,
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
  "object",
  "union",
  "trait",
  "type",
  "impl",
  "test",
  "pub",
  "mod",
  "fn",
  "use",
  "var",
  "let",
  "if",
  "else",
  "then",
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
  "f32",
  "f64",
  "void",
  "bool",
];
const keyword = (label: string): CompletionItem => ({
  label,
  kind: Kind.Keyword,
});
